import { formatFor, formatOf, emptyBattle, normalizeBattle, UNIFIED_SINCE } from '../helpers/swFormat';
import { autoAssignSW } from '../helpers/autoAssign';
import { shadowWarPatch } from '../validation/schemas';

const hex = (n: number) => n.toString(16).padStart(24, '0');
const members = Array.from({ length: 110 }, (_, i) => ({ _id: hex(i + 1), currentClass: 'wizard', score: 1000 - i }));

describe('formato de la Guerra Sombría', () => {
  it('las guerras desde el parche 5.2 son 25v25; las anteriores y la Vigilia, clásicas', () => {
    expect(formatFor('shadow_war', new Date('2026-12-23T12:00:00Z'))).toBe('squads');
    expect(formatFor('shadow_war', UNIFIED_SINCE)).toBe('unified');
    expect(formatFor('shadow_war', new Date('2027-01-10T12:00:00Z'))).toBe('unified');
    expect(formatFor('vigil_of_blades', new Date('2027-01-10T12:00:00Z'))).toBe('squads');
  });

  it('un documento sin formato es clásico', () => {
    expect(formatOf({})).toBe('squads');
    expect(formatOf(null)).toBe('squads');
    expect(formatOf({ format: 'unified' })).toBe('unified');
  });

  it('formación vacía: 3 partidas (clásica) o 1 (25v25) por sala', () => {
    expect(emptyBattle('squads').exalted).toHaveLength(3);
    expect(emptyBattle('unified').proud).toHaveLength(1);
  });

  it('normaliza una formación al formato: partidas, grupos y cupo', () => {
    const ids = Array.from({ length: 30 }, (_, i) => hex(i + 1));
    const incoming = { exalted: [0, 1, 2].map(() => ({ group1: { character: ids }, group2: { character: ids } })) };
    const unified = normalizeBattle(incoming as any, 'unified');
    expect(unified.exalted).toHaveLength(1);
    expect(unified.exalted![0].group1!.character).toHaveLength(25);
    expect(unified.exalted![0].group2!.character).toHaveLength(0);
    const squads = normalizeBattle(incoming as any, 'squads');
    expect(squads.exalted).toHaveLength(3);
    expect(squads.exalted![2].group2!.character).toHaveLength(4);
    expect(squads.famed).toHaveLength(3);
  });

  it('la validación acepta un grupo de 25', () => {
    const character = Array.from({ length: 25 }, (_, i) => hex(i + 1));
    expect(() => shadowWarPatch.parse({ battle: { exalted: [{ group1: { character } }] } })).not.toThrow();
  });
});

describe('autoAssignSW 25v25', () => {
  it('reparte los mejores 25 por sala, en orden de puntaje', () => {
    const r = autoAssignSW(members, undefined, 'unified');
    expect(r.exalted).toHaveLength(1);
    expect(r.exalted[0].group1.character).toEqual(members.slice(0, 25).map(m => m._id));
    expect(r.eminent[0].group1.character[0]).toBe(members[25]._id);
    expect(r.proud[0].group1.character).toHaveLength(25);
    expect(r.proud[0].group2.character).toEqual([]);
  });

  it('respeta a los ya asignados y solo completa cupos libres', () => {
    const existing = { exalted: [{ group1: { character: [members[100]._id, null] } }], eminent: [], famed: [], proud: [] };
    const r = autoAssignSW(members, existing, 'unified');
    expect(r.exalted[0].group1.character[0]).toBe(members[100]._id);
    expect(r.exalted[0].group1.character).toHaveLength(25);
    const all = Object.values(r).flatMap((t: any) => t[0].group1.character);
    expect(new Set(all).size).toBe(all.length); // nadie repetido
  });

  it('el formato clásico sigue igual (3 partidas × 2 grupos de 4)', () => {
    const r = autoAssignSW(members);
    expect(r.exalted).toHaveLength(3);
    expect(r.exalted[0].group1.character).toHaveLength(4);
  });
});
