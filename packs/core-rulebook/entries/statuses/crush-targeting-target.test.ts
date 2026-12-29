/**
 * Entry test — `Crush Targeting Target` (the marker the Goliath's CRUSH TARGETING Quick Tech action
 * plants), Core p.300.
 *
 * RAW, from the marked character's own side (the v3 fixture's structured text — see
 * the feature entry module's doc comment for the PDF-vs-fixture Difficulty/Bonus disambiguation): "[rules text omitted]
 *
 * ."
 *
 * Three arms:
 *   1. attacking a character OTHER than the marking Goliath takes the -3 attacker accuracy.
 *   2. attacking the marking Goliath itself takes NO penalty.
 *   3. control: without the entry in the overlay, the same "attack someone else" case takes no
 *      penalty (the mark's own presence does nothing on its own).
 *
 * Everything is real: the marked character is a REAL Goliath's own Drum Shotgun target stand-in
 * (a plain fixture mech, since the penalty applies to WHOEVER carries the mark, not specifically
 * to a Goliath), the SHIPPED sidecar entry (`loadShipped` over the compiled artifact — the id has
 * spaces, so this file carries the local slugifying reader per the tracker's Gotchas), and a real
 * `resolve()`. The predicate/modifier wiring itself was proven engine-side before this entry
 * existed, by `packages/rules/src/encounter/resolve.hasStatusFromActor.test.ts`'s "Crush
 * Targeting" describe block, against the identical clause shape and the identical `-3`/`0` values
 * — this test re-proves it against the SHIPPED entry.
 */
import { describe, expect, test } from "bun:test";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { combatant, arena, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "Crush Targeting Target";

describe("Crush Targeting Target — -3 attacker accuracy against anyone but the mark's own source", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as not(has_status(attacker, mark, source: { actor: target })) -> attackerAccuracy -3", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "not", pred: { op: "has_status", who: "attacker", status: ENTITY_ID, source: { actor: "target" } } },
          mod: { attackerAccuracy: -3 },
        },
      ],
    });
  });

  test("the marked character attacking someone OTHER than its own Goliath takes -3 attacker accuracy", () => {
    const marked = combatant("marked", { statuses: [{ name: ENTITY_ID, source: "goliath", expiry: { kind: "turn", edge: "start", who: "source" } }] });
    const bystander = combatant("bystander");
    const state = arena(marked, bystander);
    const intent: RequestAttack = { type: "request_attack", attacker: "marked", target: { kind: "unit", id: "bystander" }, accuracy: 0 };
    // d20=10, three Difficulty d6 [3,5,2] (the pool keeps the HIGHEST regardless of sign, then
    // negates it — so the ROLLED total takes -5), then the fallback 1d6 damage die (4). The
    // ASSERTED field, `statusAccuracy.attacker`, is the flat pre-dice facet value (-3) — the same
    // shape `resolve.hasStatusFromActor.test.ts`'s identical dice budget already proves.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 5, 2, 4])), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(toHitStepOf(r).statusAccuracy?.attacker).toBe(-3);
  });

  test("the marked character attacking the marking Goliath itself takes NO penalty", () => {
    const marked = combatant("marked", { statuses: [{ name: ENTITY_ID, source: "goliath", expiry: { kind: "turn", edge: "start", who: "source" } }] });
    const goliath = combatant("goliath");
    const state = arena(marked, goliath);
    const intent: RequestAttack = { type: "request_attack", attacker: "marked", target: { kind: "unit", id: "goliath" }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(toHitStepOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
  });

  test("control: without the entry in the overlay, the same 'attack someone else' case takes no penalty", () => {
    const marked = combatant("marked", { statuses: [{ name: ENTITY_ID, source: "goliath", expiry: { kind: "turn", edge: "start", who: "source" } }] });
    const bystander = combatant("bystander");
    const state = arena(marked, bystander);
    const intent: RequestAttack = { type: "request_attack", attacker: "marked", target: { kind: "unit", id: "bystander" }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }));
    expect(toHitStepOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
  });
});
