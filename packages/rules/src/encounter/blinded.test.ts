/**
 * **Blinded** (`BLINDED_STATUS`, ll1-readiness 3.2): "[rules text omitted]
 * " (the Flash Mine, the Witch's Blind). Every line of sight drawn FROM a combatant reads it
 * through `sightCut` (`effects/spatialAnswerer.ts`). The weapon attack wall is pinned in the Flash
 * Charges entry test; this pins the rest: tech (Scan/Lock On), an area attack's origin cell, a granted
 * action aimed at a unit, and one aimed at a cell. Each wall passes for an adjacent target and for a
 * distant one when the viewer is not Blinded, so the refusal is the status, not the distance.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, BLINDED_STATUS, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { checkActivateSiteRange, checkActivateUnitReach, checkAttackCellLoS } from "./economy/attackGates";
import { checkTechLoS } from "./search";

const LAUNCHER: WeaponProfile = { id: "w_blast", name: "Launcher", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] };

function unit(id: string, x: number, blinded = false): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: id === "V" ? "pc" : "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, sensors: 10, weapons: [LAUNCHER], actionRanges: { "ms_test:0": [{ kind: "range", val: 5 }] } },
    current: { hp: 10, heat: 0 },
    statuses: blinded ? [{ name: BLINDED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" } }] : [],
    pos: squareCell(x, 0),
  };
}

function arena(blinded: boolean): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [unit("V", 0, blinded), unit("Near", 1), unit("Far", 3)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const walls = (s: EncounterState, target: "Near" | "Far") => {
  const cell = squareCell(target === "Near" ? 1 : 3, 0);
  return {
    tech: checkTechLoS({ state: s, actor: "V", target, verb: "scan" }).ok,
    areaOrigin: checkAttackCellLoS({ state: s, attacker: "V", cell, weapon: "w_blast" }).ok,
    activateUnit: checkActivateUnitReach({ state: s, actor: "V", action: "ms_test:0", target }).ok,
    activateSite: checkActivateSiteRange({ state: s, actor: "V", action: "ms_test:0", site: cell }).ok,
  };
};
const all = (ok: boolean) => ({ tech: ok, areaOrigin: ok, activateUnit: ok, activateSite: ok });

describe("a Blinded viewer draws line of sight only to adjacent spaces, at every wall", () => {
  test("Blinded: a target three spaces off is refused at every wall", () => {
    expect(walls(arena(true), "Far")).toEqual(all(false));
  });

  test("Blinded: an adjacent target passes every wall", () => {
    expect(walls(arena(true), "Near")).toEqual(all(true));
  });

  test("control: not Blinded, the same distant target passes every wall", () => {
    expect(walls(arena(false), "Far")).toEqual(all(true));
  });
});
