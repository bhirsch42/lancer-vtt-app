/**
 * The "thread both mirrors" insurance test.
 *
 * `refereeIntent.ts`'s `fireActionTaken` and `refereeCommand.ts`'s `fireActionTakenInto` are
 * two independent implementations of the SAME `on_action_taken` fire. Boost can only ever reach
 * `refereeCommand.ts` (`actionIdForIntent` has no boost case; `PREPARABLE_ACTION_IDS` excludes
 * boost), so for Boost alone threading only that one path would be complete. Both are threaded
 * anyway, as cheap insurance for a non-boost `on:"action"` opt-in carrier: threading one and not
 * the other would make the checkbox silently no-op on half the actions, with nothing red to show
 * it.
 *
 * ONE synthetic `requiresOptIn` clause (`match: {family:"action"}`, no `actionId` filter, so it
 * fires for whatever action identity either path derives — Boost's bare `"boost"` and a plain
 * Skirmish's derived `"skirmish"`), driven through BOTH real entry points:
 *   - `refereeCommand`'s `boost` command (the path Boost actually takes)
 *   - `refereeIntent`'s `request_attack` (`actionTakenId = "skirmish"` when `spend` is true) —
 *     the mirror's own path, standing in for a non-boost `on:"action"` carrier
 *
 * Each path is proven both ways — declines with no recorded answer, fires with the recorded
 * `"true"` answer — so a regression that threads only one path shows up as a red half of THIS
 * one test, not as a silent gap.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { refereeCommand, type RefereeCommandCtx } from "./refereeCommand";
import { refereeIntent, type GenericResolutionIntent, type RefereeIntentCtx } from "./refereeIntent";

const RIDER_NAME = "test_mirror_optin_rider";
const OPTIN_KEY = `optIn:${RIDER_NAME}`;
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  test_action_optin_mirror: {
    id: "test_action_optin_mirror",
    effects: [
      {
        kind: "triggered",
        on: "action",
        match: { family: "action" }, // no actionId filter — fires for "boost" AND "skirmish" alike
        requiresOptIn: true,
        name: RIDER_NAME,
        optInDefault: false,
        effect: [{ op: "add_status", status: "Prone" }],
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
      allegiance: "pc", pilotEffectIds: ["test_action_optin_mirror"],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function target(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** `A` (carrying the synthetic rider) placed and activated, so it's the live turn actor both paths need. */
function activatedArena(...extra: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-mirror", "Arena");
  for (const c of [mech("A"), ...extra]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return s;
}

const hasProne = (s: EncounterState) => s.combatants["A"]!.statuses.some((st) => st.name === "Prone");

const commandCtx: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY };
const intentCtx: RefereeIntentCtx = { actorId: "gm", dice: scriptedDiceSource([15, 4, 4]), overlay: OVERLAY, checkpointConsumers: [] };
const SKIRMISH: GenericResolutionIntent = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

describe("on_action_taken requiresOptIn threading — BOTH mirrored fire paths (optional-effect-prompts Phase 4 Slice 1)", () => {
  // Two `test()` cases, ONE per mirrored path, deliberately kept in the same describe/file as the
  // single pin for both — NOT collapsed into one test body with sequential asserts, because a bun
  // `expect` throws on the first failure: if path 1 broke and path 2 didn't, a single combined test
  // would abort at path 1's assertion and never run path 2's, silently failing to prove path 2 still
  // works (the exact "multi-site red confounded by an earlier site" trap). Independent `test()`s
  // mean EITHER path breaking alone produces its OWN red, and both breaking produces two reds.

  test("Path 1 — refereeCommand.ts's Boost command (driveBoost → fireActionTakenInto): declines with no answer, fires with the recorded optIn answer", () => {
    const declined = refereeCommand(activatedArena(), { type: "boost", actorId: "gm", combatantId: "A" }, commandCtx);
    expect(declined.rejection).toBeUndefined();
    expect(hasProne(declined.finalState)).toBe(false);

    const accepted = refereeCommand(
      activatedArena(),
      { type: "boost", actorId: "gm", combatantId: "A", choices: { [OPTIN_KEY]: "true" } },
      commandCtx,
    );
    expect(accepted.rejection).toBeUndefined();
    expect(hasProne(accepted.finalState)).toBe(true);
  });

  test('Path 2 — refereeIntent.ts\'s mirror (fireActionTaken, via a plain Skirmish deriving actionId "skirmish"): declines with no answer, fires with the recorded optIn answer', () => {
    const declined = refereeIntent(activatedArena(target("B")), SKIRMISH, intentCtx);
    expect(declined.rejection).toBeUndefined();
    expect(hasProne(declined.finalState)).toBe(false);

    const accepted = refereeIntent(
      activatedArena(target("B")),
      { ...SKIRMISH, choices: { [OPTIN_KEY]: "true" } } as GenericResolutionIntent,
      intentCtx,
    );
    expect(accepted.rejection).toBeUndefined();
    expect(hasProne(accepted.finalState)).toBe(true);
  });
});
