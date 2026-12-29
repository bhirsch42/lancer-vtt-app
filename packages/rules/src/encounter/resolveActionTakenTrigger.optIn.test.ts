/**
 * The engine-threading seam: proves `resolveActionTakenTrigger`'s `choices` arg actually reaches
 * `fireTrigger`'s `ctx.choices`, so a `requiresOptIn` clause on an `on:"action"` carrier is
 * answerable.
 *
 * Mirrors `resolve.optIn.test.ts`'s shape (a synthetic overlay entry, never a pack entry) but at
 * the narrower boundary: `resolveActionTakenTrigger` itself, called directly, the same pure
 * chokepoint both `refereeCommand.ts`'s `fireActionTakenInto` (Boost) and `refereeIntent.ts`'s
 * `fireActionTaken` (the mirror) delegate to. `effects/optIn.test.ts` already proves the
 * `fireTrigger`-level gate; this file proves the plumbing wires a caller's recorded answer into
 * that gate for the `on:"action"` family — without it, `resolveActionTakenTrigger` passes no
 * `choices` at all and such a clause declines unconditionally forever.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { diceInputSource, resolveActionTakenTrigger } from "./resolve";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";

const RIDER_NAME = "test_action_optin_rider";
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  test_action_optin: {
    id: "test_action_optin",
    effects: [
      {
        kind: "triggered",
        on: "action",
        match: { family: "action", actionId: "boost" },
        requiresOptIn: true,
        name: RIDER_NAME,
        optInDefault: false,
        effect: [{ op: "add_status", status: "Prone", target: "self" }],
      },
    ],
  },
};

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      allegiance: "pc", pilotEffectIds: ["test_action_optin"],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(c: Combatant): EncounterState {
  let s = emptyEncounter("enc-action-optin", "Arena");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("resolveActionTakenTrigger — requiresOptIn threading (optional-effect-prompts Phase 4 Slice 1)", () => {
  test("declined: no recorded choices at all (the pre-Phase-4 default) — the clause does NOT fire", () => {
    const state = arena(mech("A"));
    const resolved = resolveActionTakenTrigger({
      state,
      carrierId: "A",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: OVERLAY,
      // no `choices` — the un-threaded call shape.
    });
    expect(resolved).toBeNull();
  });

  test("declined: choices recorded but not affirmative for this key — still no fire", () => {
    const state = arena(mech("A"));
    const resolved = resolveActionTakenTrigger({
      state,
      carrierId: "A",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: OVERLAY,
      choices: { [`optIn:${RIDER_NAME}`]: "false" },
    });
    expect(resolved).toBeNull();
  });

  test('accepted: choices carries "optIn:<name>" = "true" — the clause fires', () => {
    const state = arena(mech("A"));
    const resolved = resolveActionTakenTrigger({
      state,
      carrierId: "A",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: OVERLAY,
      choices: { [`optIn:${RIDER_NAME}`]: "true" },
    });
    expect(resolved).not.toBeNull();
    expect(resolved!.steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Prone")).toBe(true);
  });

  test("a non-boost actionId never matches this carrier's boost-scoped clause (the match's own actionId gate, a control)", () => {
    const state = arena(mech("A"));
    const resolved = resolveActionTakenTrigger({
      state,
      carrierId: "A",
      actionId: "overcharge",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: OVERLAY,
      choices: { [`optIn:${RIDER_NAME}`]: "true" },
    });
    expect(resolved).toBeNull();
  });
});
