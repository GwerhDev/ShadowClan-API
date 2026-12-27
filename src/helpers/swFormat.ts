import type { SWKind } from './activityKinds';
import type { SWFormat } from '../types';
import { SW_CATEGORIES } from './activity';

/**
 * Formatos de formación de las instancias con salas de Guerra Sombría.
 *
 * - `squads` (clásico): por sala 3 partidas de 8v8, cada una con 2 grupos de 4.
 * - `unified` (parche 5.2, desde el 24-12-2026): por sala una sola batalla de 25v25.
 *   Se guarda con la misma forma (para no romper quien recorre `match.group1/group2`):
 *   una única partida cuyo `group1` lleva los 25 personajes y `group2` queda vacío.
 *
 * Los documentos sin `format` son siempre `squads` (historial anterior al cambio).
 */
export const SW_FORMATS = ['squads', 'unified'] as const;

/** Inicio del formato 25v25 en Guerra Sombría (fecha de la instancia, día UTC). */
export const UNIFIED_SINCE = new Date('2026-12-24T00:00:00.000Z');

export const SW_LAYOUT: Record<SWFormat, { matches: number; groups: Array<'group1' | 'group2'>; groupSize: number }> = {
  squads:  { matches: 3, groups: ['group1', 'group2'], groupSize: 4 },
  unified: { matches: 1, groups: ['group1'],           groupSize: 25 },
};

/** Formato de una instancia nueva según su tipo y fecha. La Vigilia de Espadas sigue con escuadras. */
export function formatFor(kind: SWKind, date: Date): SWFormat {
  return kind === 'shadow_war' && date.getTime() >= UNIFIED_SINCE.getTime() ? 'unified' : 'squads';
}

/** Formato de un documento existente (sin campo = clásico). */
export function formatOf(doc: { format?: string | null } | null | undefined): SWFormat {
  return doc?.format === 'unified' ? 'unified' : 'squads';
}

/** Formación vacía del formato dado. */
export function emptyBattle(format: SWFormat) {
  const { matches } = SW_LAYOUT[format];
  const empty = () => Array.from({ length: matches }, () => ({ group1: { character: [] }, group2: { character: [] }, result: 'pending' }));
  return { exalted: empty(), eminent: empty(), famed: empty(), proud: empty() };
}

type MatchLike = { group1?: { character?: unknown[] }; group2?: { character?: unknown[] }; result?: string };

/**
 * Ajusta una formación entrante a la forma de su formato: número de partidas, grupos
 * usados y cupo por grupo. Lo que sobra se descarta (un cliente viejo no puede colar
 * 3 partidas en una guerra 25v25 ni 25 personajes en un grupo de 4).
 */
export function normalizeBattle<T extends Record<string, MatchLike[] | undefined>>(battle: T, format: SWFormat): T {
  const { matches, groups, groupSize } = SW_LAYOUT[format];
  const out: Record<string, MatchLike[]> = {};
  for (const cat of SW_CATEGORIES) {
    const src = battle[cat] ?? [];
    out[cat] = Array.from({ length: matches }, (_, i) => {
      const m = src[i] ?? {};
      return {
        result: m.result ?? 'pending',
        group1: { character: groups.includes('group1') ? (m.group1?.character ?? []).slice(0, groupSize) : [] },
        group2: { character: groups.includes('group2') ? (m.group2?.character ?? []).slice(0, groupSize) : [] },
      };
    });
  }
  return out as T;
}
