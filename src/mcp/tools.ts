import { Types } from 'mongoose';
import Clan from '../models/Clan';
import Character from '../models/Character';
import Attendance from '../models/Attendance';
import ClanMembership from '../models/ClanMembership';
import { SW_KINDS, type SWKind } from '../helpers/activityKinds';
import { SW_CATEGORIES } from '../helpers/activity';
import { completeExpiredActivities, completeExpiredById } from '../helpers/autoComplete';
import { resolveClanRead, getClanForActiveChar, isSystemAdmin, sameId } from '../helpers/clanScope';
import { getClanRoster, markAttendance } from '../helpers/attendance';
import type { IUser, IShadowWar } from '../types';

// Lógica de las herramientas MCP. Reutiliza los mismos helpers de permisos que la API
// REST: todo se evalúa sobre el personaje activo (`characterId`) que indique el agente,
// nunca sobre "cualquier personaje de la cuenta".

/** Error con mensaje pensado para el agente (se devuelve como resultado `isError`). */
export class ToolError extends Error {}

const KIND_LABEL: Record<SWKind, string> = {
  shadow_war: 'Guerra Sombría',
  vigil_of_blades: 'Vigilia de Espadas',
};

const ymd = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

function assertObjectId(id: string, field: string): void {
  if (!Types.ObjectId.isValid(id)) throw new ToolError(`${field} no es un ID válido.`);
}

async function readScope(user: IUser, characterId: string) {
  assertObjectId(characterId, 'characterId');
  const clanId = await resolveClanRead(user, characterId);
  if (!clanId) throw new ToolError('El personaje no te pertenece o no tiene clan.');
  return clanId;
}

async function loadInstance(kind: SWKind, instanceId: string) {
  assertObjectId(instanceId, 'instanceId');
  await completeExpiredById(kind, instanceId);
  const doc = await SW_KINDS[kind].Model.findById(instanceId)
    .select('clan date format result enemyClan completed battle finalBattle confirmed declined')
    .populate('enemyClan', 'name');
  if (!doc) throw new ToolError(`No existe esa instancia de ${KIND_LABEL[kind]}.`);
  return doc;
}

function instanceView(kind: SWKind, doc: IShadowWar) {
  const enemy = doc.enemyClan as unknown as { name?: string } | undefined;
  return {
    id: String(doc._id),
    kind,
    kindLabel: KIND_LABEL[kind],
    date: ymd(doc.date),
    enemyClan: enemy?.name ?? null,
    result: doc.result ?? 'pending',
    completed: !!doc.completed,
    format: doc.format === 'unified' ? '25v25' : '3 × 8v8',
  };
}

/** IDs de los personajes ubicados en la formación (batalla y batalla final). */
function assignedIds(doc: IShadowWar): Set<string> {
  const ids = new Set<string>();
  for (const battle of [doc.battle, doc.finalBattle]) {
    if (!battle) continue;
    for (const cat of SW_CATEGORIES) {
      for (const match of battle[cat] ?? []) {
        for (const id of [...(match.group1?.character ?? []), ...(match.group2?.character ?? [])]) {
          if (id) ids.add(String((id as { _id?: unknown })._id ?? id));
        }
      }
    }
  }
  return ids;
}

// ── get_my_account ──────────────────────────────────────────────────────────

export async function getMyAccount(user: IUser) {
  const chars = await Character.find({ _id: { $in: user.character ?? [] } })
    .select('name currentClass resonance clan').lean();
  const clanIds = [...new Set(chars.map(c => c.clan).filter(Boolean).map(String))];
  const clans = await Clan.find({ _id: { $in: clanIds } }).select('name leader officer').lean();
  const clanById = new Map(clans.map(c => [String(c._id), c]));

  return {
    battletag: user.battletag,
    systemRole: user.role,
    isSystemAdmin: isSystemAdmin(user),
    characters: chars.map(c => {
      const clan = c.clan ? clanById.get(String(c.clan)) : undefined;
      const clanRole = !clan ? null
        : sameId(clan.leader, c._id) ? 'leader'
        : (clan.officer ?? []).some(o => sameId(o, c._id)) ? 'officer'
        : 'member';
      return {
        characterId: String(c._id),
        name: c.name,
        class: c.currentClass ?? null,
        resonance: c.resonance ?? null,
        clan: clan ? { id: String(clan._id), name: clan.name } : null,
        clanRole,
        canManageAttendance: clanRole === 'leader' || clanRole === 'officer' || (!!clan && isSystemAdmin(user)),
      };
    }),
  };
}

// ── list_pvp_instances ──────────────────────────────────────────────────────

export async function listPvpInstances(
  user: IUser,
  args: { characterId: string; kind: SWKind; date?: string; limit?: number },
) {
  const clanId = await readScope(user, args.characterId);
  const { Model } = SW_KINDS[args.kind];
  await completeExpiredActivities(clanId);

  const filter: Record<string, unknown> = { clan: clanId };
  if (args.date) {
    filter.date = { $gte: new Date(args.date + 'T00:00:00.000Z'), $lte: new Date(args.date + 'T23:59:59.999Z') };
  }
  const docs = await Model.find(filter).sort({ date: -1 }).limit(args.limit ?? 10).populate('enemyClan', 'name');
  return { kind: args.kind, instances: docs.map(d => instanceView(args.kind, d)) };
}

// ── get_instance_attendance ─────────────────────────────────────────────────

export async function getInstanceAttendance(
  user: IUser,
  args: { characterId: string; kind: SWKind; instanceId: string },
) {
  const clanId = await readScope(user, args.characterId);
  const doc = await loadInstance(args.kind, args.instanceId);
  if (!sameId(doc.clan, clanId)) throw new ToolError('La instancia no pertenece al clan de tu personaje.');

  const [roster, records] = await Promise.all([
    doc.clan ? getClanRoster(doc.clan) : Promise.resolve([]),
    Attendance.find({ shadowWar: doc._id }).select('character attended').lean(),
  ]);
  const attendedMap = new Map(records.map(r => [String(r.character), r.attended]));
  const assigned  = assignedIds(doc);
  const confirmed = new Set((doc.confirmed ?? []).map(String));
  const declined  = new Set((doc.declined ?? []).map(String));

  const members = roster.map(m => {
    const id = String(m._id);
    return {
      characterId: id,
      name: m.name,
      class: m.currentClass ?? null,
      clanRole: m.role,
      // Binaria: true = asistió; false/null = no marcado como asistente.
      attended: attendedMap.get(id) === true,
      inFormation: assigned.has(id),
      response: confirmed.has(id) ? 'confirmed' : declined.has(id) ? 'declined' : null,
    };
  });

  return {
    instance: instanceView(args.kind, doc),
    summary: {
      total: members.length,
      attended: members.filter(m => m.attended).length,
      inFormation: members.filter(m => m.inFormation).length,
    },
    members,
  };
}

// ── set_attendance ──────────────────────────────────────────────────────────

/** Normaliza un nombre para compararlo: minúsculas, sin tildes ni símbolos. */
export function normalizeName(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

interface Candidate { id: string; name: string; current: boolean }

export type MatchResult =
  | { status: 'matched'; candidate: Candidate; how: 'id' | 'exact' | 'normalized' }
  | { status: 'ambiguous'; candidates: Candidate[] }
  | { status: 'not_found'; suggestions: Candidate[] };

/**
 * Resuelve una referencia (ID o nombre tal como aparece en la captura) contra los
 * candidatos del clan. Nunca adivina: si no hay coincidencia única devuelve sugerencias
 * para que el agente confirme con el usuario.
 */
export function matchMember(ref: string, candidates: Candidate[]): MatchResult {
  const raw = ref.trim();
  const byId = candidates.find(c => c.id === raw);
  if (byId) return { status: 'matched', candidate: byId, how: 'id' };

  const lower = raw.toLowerCase();
  const exact = candidates.filter(c => c.name.toLowerCase() === lower);
  if (exact.length === 1) return { status: 'matched', candidate: exact[0], how: 'exact' };
  if (exact.length > 1) return { status: 'ambiguous', candidates: exact };

  const norm = normalizeName(raw);
  if (norm) {
    const normalized = candidates.filter(c => normalizeName(c.name) === norm);
    if (normalized.length === 1) return { status: 'matched', candidate: normalized[0], how: 'normalized' };
    if (normalized.length > 1) return { status: 'ambiguous', candidates: normalized };
  }

  const suggestions = candidates
    .map(c => ({ c, d: levenshtein(norm, normalizeName(c.name)) }))
    .filter(x => x.d <= Math.max(2, Math.floor(norm.length / 3)))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map(x => x.c);
  return { status: 'not_found', suggestions };
}

export async function setAttendance(
  user: IUser,
  args: {
    characterId: string;
    kind: SWKind;
    instanceId: string;
    entries: Array<{ member: string; attended: boolean }>;
    dryRun?: boolean;
  },
) {
  assertObjectId(args.characterId, 'characterId');
  const clanId = await getClanForActiveChar(user, args.characterId);
  if (!clanId) throw new ToolError('Solo el líder u oficiales del clan pueden marcar asistencia (evaluado sobre el personaje indicado).');

  const doc = await loadInstance(args.kind, args.instanceId);
  if (!sameId(doc.clan, clanId)) throw new ToolError('La instancia no pertenece al clan de tu personaje.');

  // Candidatos: plantilla actual + exmiembros con historial en el clan.
  const roster = await getClanRoster(clanId);
  const currentIds = new Set(roster.map(m => String(m._id)));
  const pastIds = (await ClanMembership.find({ clan: clanId }).distinct('character')).map(String).filter(id => !currentIds.has(id));
  const past = pastIds.length ? await Character.find({ _id: { $in: pastIds } }).select('name').lean() : [];
  const candidates: Candidate[] = [
    ...roster.map(m => ({ id: String(m._id), name: m.name, current: true })),
    ...past.map(c => ({ id: String(c._id), name: c.name, current: false })),
  ];

  const applied: Array<{ input: string; characterId: string; name: string; attended: boolean; matchedBy: string; formerMember?: true }> = [];
  const unresolved: Array<{ input: string; reason: 'ambiguous' | 'not_found'; options: Array<{ characterId: string; name: string }> }> = [];
  const seen = new Map<string, boolean>();

  for (const entry of args.entries) {
    const m = matchMember(entry.member, candidates);
    if (m.status !== 'matched') {
      const list = m.status === 'ambiguous' ? m.candidates : m.suggestions;
      unresolved.push({ input: entry.member, reason: m.status, options: list.map(c => ({ characterId: c.id, name: c.name })) });
      continue;
    }
    const prev = seen.get(m.candidate.id);
    if (prev !== undefined && prev !== entry.attended) {
      throw new ToolError(`"${m.candidate.name}" aparece dos veces con valores distintos. Corrige la lista.`);
    }
    if (prev !== undefined) continue;
    seen.set(m.candidate.id, entry.attended);
    applied.push({
      input: entry.member, characterId: m.candidate.id, name: m.candidate.name, attended: entry.attended, matchedBy: m.how,
      ...(m.candidate.current ? {} : { formerMember: true as const }),
    });
  }

  if (!args.dryRun) {
    // Los candidatos ya cumplen la regla de la API REST (miembro actual o con historial en el clan).
    for (const a of applied) await markAttendance(doc, a.characterId, a.attended, user._id, args.kind);
  }

  return {
    instance: instanceView(args.kind, doc),
    dryRun: !!args.dryRun,
    applied,
    unresolved,
    note: unresolved.length
      ? 'Hay nombres sin resolver: no se marcaron. Confirma con el usuario y reintenta usando el characterId.'
      : undefined,
  };
}
