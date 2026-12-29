/**
 * A real spawned Everest for entry tests that read what the spawn freezes (a talent's weapon-scoped
 * bonuses, a weapon mod, a system's weapon bonuses): `talents` held, `systems` equipped, and one Main
 * and one Auxiliary mount filled; `prototype` is the mech's Engineer settings (`MechData.prototype`).
 */
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Combatant, PilotData, PrototypeConfig } from "@lancer-vtt/domain";
import { spawnMech } from "@lancer-vtt/rules";

const compendium = loadCoreCompendium();

export function spawnEverest(args: { id: string; talents?: Record<string, number>; main?: { weaponId: string; modId?: string }; aux?: string; systems?: string[]; prototype?: PrototypeConfig }): Combatant {
  const { id, talents = {}, main, aux, systems = [], prototype } = args;
  const mounts = [
    ...(main ? [{ type: "Main", slots: [{ weaponId: main.weaponId, modId: main.modId ?? null }] }] : []),
    ...(aux ? [{ type: "Auxiliary", slots: [{ weaponId: aux, modId: null }] }] : []),
  ];
  const pilot: PilotData = {
    id: `p-${id}`,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents,
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: id, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts, systems }], ...(prototype ? { prototype } : {}) }],
    owner: "actor-1",
  } as PilotData;
  const r = spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return r.value;
}
