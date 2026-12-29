/**
 * Pins that `SHUT_DOWN`'s composite overlay entry spreads `STUNNED`'s `effects` array **by
 * object reference** (`...STUNNED.effects`, not a copy), so mechanizing Stunned's math
 * mechanizes Shut Down's for free — no separate authoring, no drift. Covers Stunned's
 * `evasionCap`/`autoFailChecks` facets. Checked two ways: (1) object IDENTITY at the
 * seed-entry level (not just deep-equality — a copy would pass a deep-equal check but
 * silently drift on a future edit), and (2) an end-to-end behavioral proof that a
 * Shut-Down combatant's Evasion is capped exactly like a Stunned one's.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ToHitStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { resolve, diceInputSource } from "../resolve";
import { STUNNED, SHUT_DOWN } from "./seedEntries";

describe("Shut Down's by-reference spread carries Stunned's P2.2 facets", () => {
  test("STUNNED's own modifier clause carries the new facets", () => {
    const [clause] = STUNNED.effects;
    if (!clause || clause.kind !== "modifier") throw new Error("expected STUNNED's first effect to be a modifier");
    expect(clause.mod.evasionCap).toBe(5);
    expect(clause.mod.autoFailChecks).toEqual(["hull", "agility"]);
  });

  test("SHUT_DOWN.effects[0] IS (===) STUNNED.effects[0] — object identity, not a copy", () => {
    expect(SHUT_DOWN.effects[0]).toBe(STUNNED.effects[0]);
  });

  test("end-to-end: a Shut-Down target's Evasion is capped exactly like a Stunned target's", () => {
    const a: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const shutDown: Combatant = {
      id: "B",
      kind: "mech",
      name: "B",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
      current: { hp: 10, heat: 0 },
      statuses: [{ name: "Shut Down", expiry: { kind: "until_removed" } }],
    };
    let state: EncounterState = emptyEncounter("enc", "Arena");
    for (const c of [a, shutDown]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;

    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([3, 4])), actorId: "authority", effects: {} });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const toHit = (r.steps.find((s): s is ToHitStep => s.op === "to_hit"));
    if (!toHit) throw new Error("no to_hit step");
    // Same d20=3(+2=5) that misses evasion 8 now hits the Shut-Down target's capped 5 —
    // the exact Stunned outcome-flip, inherited for free.
    expect(toHit.defense).toBe(5);
    expect(toHit.evasionCap).toBe(5);
    expect(toHit.result).toBe("hit");
  });
});
