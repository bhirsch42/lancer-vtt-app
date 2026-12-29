/**
 * Restock's small atoms (`ll1-drones` 6.2): `reload { pick: "one" }`, `despawn`, and clearing heat by
 * a rolled amount (an enclosing `roll`'s `bind` read as `{ rolled, mult: -1 }` — the parent's
 * `rolled_magnitude_binding`, reused).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, loadedResourceKey, squareCell, weaponInstanceKey, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, promptingChoices, recordedChoices, type EffectAtom } from ".";
import { NeedsDecisionSignal, reloadPromptId } from "./interpret";

const loading = (id: string, name: string): WeaponProfile => ({ id, name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true });
const CANNON = loading("w_cannon", "Cannon");
const MORTAR = loading("w_mortar", "Mortar");
const unloadedKey = (w: WeaponProfile) => loadedResourceKey(weaponInstanceKey(w));

function mech(over: { heat?: number; weapons?: WeaponProfile[]; resources?: Record<string, number>; noHeat?: true } = {}): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "Mech",
    pos: squareCell(0, 0),
    base: { allegiance: "pc", maxHp: 20, ...(over.noHeat ? {} : { maxHeat: 8 }), armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: over.weapons ?? [] },
    current: { hp: 20, ...(over.noHeat ? {} : { heat: over.heat ?? 0 }), ...(over.resources ? { resources: over.resources } : {}) },
    statuses: [],
  };
}

function scene(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const run = (state: EncounterState, atoms: EffectAtom[], opts: { dice?: number[]; choices?: Record<string, string>; interactive?: true } = {}) =>
  interpretEffect(atoms, { state, actors: { self: "M", target: "M" }, dice: scriptedDiceSource(opts.dice ?? []), choices: opts.interactive ? promptingChoices(opts.choices) : recordedChoices(opts.choices) });

describe("reload { pick: one }", () => {
  test("nothing unloaded: no step", () => {
    expect(run(scene(mech({ weapons: [CANNON] })), [{ op: "reload", pick: "one", target: "self" }]).steps).toEqual([]);
  });

  test("one unloaded: it is cleared back to loaded", () => {
    const r = run(scene(mech({ weapons: [CANNON, MORTAR], resources: { [unloadedKey(MORTAR)]: 0 } })), [{ op: "reload", pick: "one", target: "self" }]);
    expect(r.steps).toEqual([{ op: "resource_clear", target: "M", key: unloadedKey(MORTAR), restoreVal: 0 }]);
  });

  test("two unloaded: an interactive pick asks; the answer reloads that one only", () => {
    const s = scene(mech({ weapons: [CANNON, MORTAR], resources: { [unloadedKey(CANNON)]: 0, [unloadedKey(MORTAR)]: 0 } }));
    expect(() => run(s, [{ op: "reload", pick: "one", target: "self" }], { interactive: true })).toThrow(NeedsDecisionSignal);
    const r = run(s, [{ op: "reload", pick: "one", target: "self" }], { interactive: true, choices: { [reloadPromptId("M")]: weaponInstanceKey(MORTAR) } });
    expect(r.steps).toEqual([{ op: "resource_clear", target: "M", key: unloadedKey(MORTAR), restoreVal: 0 }]);
  });
});

describe("despawn", () => {
  test("a system-deployed drone is despawned, not destroyed; anything else is a no-op", () => {
    const drone: Combatant = { ...mech(), id: "D", kind: "drone", name: "Drone", pos: squareCell(1, 0), deployedFrom: { combatantId: "M", entryId: "x" } };
    const s = scene(mech(), drone);
    const r = interpretEffect([{ op: "despawn", target: "target" }], { state: s, actors: { self: "M", target: "D" }, dice: scriptedDiceSource([]) });
    expect(r.steps).toEqual([{ op: "despawn_object", combatant: s.combatants.D! }]);
    expect(run(s, [{ op: "despawn", target: "self" }]).steps).toEqual([]);
  });
});

describe("clearing heat by a rolled amount", () => {
  const clear: EffectAtom[] = [{ op: "roll", count: 1, sides: 6, threshold: 0, bind: "restock", on_hit: [{ op: "add_heat", amount: { rolled: "restock", mult: -1 }, target: "self" }] }];
  test("5 heat, a 4: 1 heat left; 2 heat, a 6: none left, never below 0", () => {
    expect(run(scene(mech({ heat: 5 })), clear, { dice: [4] }).steps.find((x) => x.op === "heat_delta")).toEqual({ op: "heat_delta", target: "M", delta: -4 });
    expect(run(scene(mech({ heat: 2 })), clear, { dice: [6] }).steps.find((x) => x.op === "heat_delta")).toEqual({ op: "heat_delta", target: "M", delta: -2 });
  });

  test("no heat track: nothing to clear, and no damage", () => {
    const steps = run(scene(mech({ noHeat: true })), clear, { dice: [4] }).steps;
    expect(steps.some((x) => x.op === "heat_delta" || x.op === "hp_delta" || x.op === "damage")).toBe(false);
  });
});
