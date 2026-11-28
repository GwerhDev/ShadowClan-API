import type { Types } from 'mongoose';
import Clan from '../models/Clan';
import Character from '../models/Character';
import Attendance from '../models/Attendance';
import ClanMembership from '../models/ClanMembership';
import { isCharacterInClan } from './clanScope';
import type { SWKindConfig } from './activityKinds';
import type { IShadowWar } from '../types';

// Lógica de asistencia compartida por la API REST (clan-management/attendance) y el
// servidor MCP: ambos deben aplicar exactamente las mismas reglas.

export type RosterRole = 'leader' | 'officer' | 'member';

export interface RosterMember {
  _id: Types.ObjectId;
  name: string;
  currentClass?: string;
  resonance?: number;
  score?: number;
  armor?: number;
  armorPenetration?: number;
  power?: number;
  resistance?: number;
  memberStatus?: string;
  role: RosterRole;
}

/** Plantilla actual del clan, ordenada por rol (líder → oficiales → miembros) y nombre. */
export async function getClanRoster(clanId: Types.ObjectId | string): Promise<RosterMember[]> {
  const clan = await Clan.findById(clanId).select('leader officer member');
  if (!clan) return [];

  const roleOrder: Record<string, number> = {};
  const roleLabel: Record<string, RosterRole> = {};
  if (clan.leader) { const k = String(clan.leader); roleOrder[k] = 0; roleLabel[k] = 'leader'; }
  for (const o of clan.officer ?? []) { const k = String(o); roleOrder[k] = 1; roleLabel[k] = 'officer'; }
  for (const m of clan.member ?? []) { const k = String(m); roleOrder[k] = 2; roleLabel[k] = 'member'; }
  const allIds = Object.keys(roleLabel);

  const chars = await Character.find({ _id: { $in: allIds } })
    .select('name currentClass resonance score armor armorPenetration power resistance memberStatus').lean();
  chars.sort((a, b) => {
    const ra = roleOrder[String(a._id)] ?? 2;
    const rb = roleOrder[String(b._id)] ?? 2;
    return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
  });

  return chars.map(c => ({ ...c, role: roleLabel[String(c._id)] ?? 'member' })) as unknown as RosterMember[];
}

/**
 * El personaje puede recibir asistencia en una instancia del clan: es miembro actual,
 * o exmiembro con membresía registrada en el historial del clan.
 */
export async function canReceiveAttendance(memberId: string, clanId: unknown): Promise<boolean> {
  if (await isCharacterInClan(memberId, clanId)) return true;
  return !!(await ClanMembership.exists({ clan: clanId, character: memberId }));
}

/** Registra (upsert) la asistencia de un personaje a una instancia. No valida permisos. */
export async function markAttendance(
  instance: Pick<IShadowWar, '_id' | 'clan' | 'date'>,
  memberId: string,
  attended: boolean,
  markedBy: unknown,
  kind: SWKindConfig['kind'],
): Promise<boolean> {
  const record = await Attendance.findOneAndUpdate(
    { shadowWar: instance._id, character: memberId },
    { attended, clan: instance.clan, date: instance.date, markedBy, activityType: kind },
    { upsert: true, new: true },
  );
  return record.attended;
}
