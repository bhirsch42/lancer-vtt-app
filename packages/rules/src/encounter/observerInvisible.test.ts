/**
 * `ll1-invade-options` 4.1, ruling 5: Invisible's pre-roll coin is observer-relative. An attacker
 * whose `Tracking Bug` rides the Invisible target skips the coin; anyone else still rolls it. The
 * real `ms_tracking_bug` golden is `packs/core-rulebook/entries/systems/tracking-bug.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type StatusInstance } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { diceInputSource, resolve } from "./resolve";

function mech(id: string, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

const invisible: StatusInstance = { name: "Invisible", expiry: { kind: "until_removed" } };
const bugBy = (source: string): StatusInstance => ({ name: "Tracking Bug", source, expiry: { kind: "scene" } });

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const attack = (attacker: string): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: "B" }, accuracy: 0 });

/** A's shot at B with `dice`: a coin first only if one is drawn, then the d20 and a d6 of damage. */
const shoot = (state: EncounterState, attacker: string, dice: number[]) => {
  const r = resolve({ state, intent: attack(attacker), input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: {} });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
};

describe("Invisible's coin is observer-relative", () => {
  test("the attacker whose tracking bug rides the target draws no coin", () => {
    const state = arena(mech("A"), mech("B", [invisible, bugBy("A")]), mech("C"));
    // d20 10 then a d6: no coin face scripted, so a drawn coin would read 10 and the d20 would read 4.
    const r = shoot(state, "A", [10, 4]);
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ d20: 10, result: "hit" });
  });

  test("another attacker still rolls it; the bug's owner is the only exception", () => {
    const state = arena(mech("A"), mech("B", [invisible, bugBy("A")]), mech("C"));
    expect(shoot(state, "C", [1]).steps).toEqual([{ op: "miss_chance", attacker: "C", target: "B", coin: 1, chance: 0.5 }]);
  });
});
