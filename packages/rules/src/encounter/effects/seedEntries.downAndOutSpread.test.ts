/**
 * Pins that `DOWN_AND_OUT`'s overlay entry spreads `STUNNED`'s `effects` array **by object
 * reference** (`...STUNNED.effects`, not a copy) — the same composite precedent as `SHUT_DOWN`
 * (`seedEntries.stunnedSpread.test.ts`). Checked two ways: (1) object IDENTITY at the
 * seed-entry level (not just deep-equality — a copy would pass a deep-equal check but
 * silently drift on a future edit), and (2) an end-to-end behavioral proof that a Down-and-Out
 * on-foot pilot's Evasion is capped exactly like a Stunned combatant's.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ToHitStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { resolve, diceInputSource } from "../resolve";
import { STUNNED, DOWN_AND_OUT } from "./seedEntries";

describe("Down and Out's by-reference spread carries Stunned's facets", () => {
  test("DOWN_AND_OUT.effects[0] IS (===) STUNNED.effects[0] — object identity, not a copy", () => {
    expect(DOWN_AND_OUT.effects[0]).toBe(STUNNED.effects[0]);
  });

  test("end-to-end: a Down-and-Out on-foot pilot's Evasion is capped exactly like a Stunned target's", () => {
    const attacker: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const downed: Combatant = {
      id: "B",
      kind: "pilot",
      name: "B",
      base: { allegiance: "pc", maxHp: 6, armor: 0, evasion: 10, edef: 8, speed: 4, size: 0.5, attackBonus: 0 },
      current: { hp: 0, heat: 0 },
      statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }],
    };
    let state: EncounterState = emptyEncounter("enc", "Arena");
    for (const c of [attacker, downed]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;

    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([3, 4])), actorId: "authority", effects: {} });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    if (!toHit) throw new Error("no to_hit step");
    // The same d20=3(+2=5) that misses a natural evasion of 10 hits the Down-and-Out
    // target's capped 5 — the exact Stunned outcome-flip, inherited for free.
    expect(toHit.defense).toBe(5);
    expect(toHit.evasionCap).toBe(5);
    expect(toHit.result).toBe("hit");
  });
});
