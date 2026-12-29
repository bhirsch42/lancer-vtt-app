/**
 * The pure ENUMERATION proof for `previewOptInActionRiders` (`resolve.ts`), the action-family
 * SIBLING of `previewOptInRiders.test.ts` (mirroring its shape and its "never fires anything"
 * discipline — a projection that enumerates correctly while the engine gate ignores the key, or
 * vice versa, must not be able to pass as one green). This file only calls
 * `previewOptInActionRiders` — it never fires `resolveActionTakenTrigger` or applies a command;
 * `resolve.optIn.test.ts` and its mirror tests already cover the application side.
 *
 * **Every negative case here is paired with a positive control** proving the SAME fixture would
 * have produced a rider if the thing under test were different — otherwise a typo in the gather,
 * the family filter, or the overlay key would leave every negative test green forever (an
 * enumerator returning `[]` for the WRONG reason looks identical to one that correctly finds
 * nothing). The fixture is a synthetic overlay entry (a fabricated talent id) — nothing here
 * touches `packs/`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { previewOptInActionRiders } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const TALENT_ID = "t_test_optin_action_talent:1";
const RIDER_NAME = "test_optin_boost_rider";
const OTHER_RIDER_NAME = "test_optin_overcharge_rider";

/** A gated `on:"action"` clause keyed to `actionId` (default `"boost"`), mirroring the real Boost-Flying carriers' shape. */
function gatedActionEntry(actionId: string, name = RIDER_NAME, optInDefault?: boolean): OverlayEntry {
  return {
    id: TALENT_ID,
    effects: [
      {
        kind: "triggered",
        on: "action",
        match: { family: "action", actionId },
        requiresOptIn: true,
        name,
        ...(optInDefault !== undefined ? { optInDefault } : {}),
        effect: [{ op: "add_status", status: "Prone", target: "self" }],
      },
    ],
  };
}

function mech(id: string, pilotEffectIds: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
      weapons: [],
      pilotEffectIds,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("previewOptInActionRiders — pure enumeration (optional-effect-prompts Phase 4 Slice 2a)", () => {
  test("a gated on:action clause is enumerated under its own actionId key", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost") };
    const s = arena(mech("A", [TALENT_ID]));
    const riders = previewOptInActionRiders({ state: s, carrierId: "A", overlay });
    expect(riders).toEqual({ boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }] });
  });

  test("optInDefault: true round-trips into the preview (D9 — the UI pre-fill value, not an engine assumption)", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost", RIDER_NAME, true) };
    const s = arena(mech("A", [TALENT_ID]));
    const riders = previewOptInActionRiders({ state: s, carrierId: "A", overlay });
    expect(riders).toEqual({ boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: true }] });
  });

  test("a non-gated (requiresOptIn unset) action-family handler is never surfaced — POSITIVE CONTROL: the same clause WITH requiresOptIn:true on the SAME fixture is surfaced", () => {
    // Deliberately carries `name` WITHOUT `requiresOptIn` (legal per `atoms.ts` — `name` is also
    // read independently by the reaction-cap ledger for `optional:true` clauses) so this fixture
    // genuinely discriminates the `requiresOptIn` filter rather than accidentally relying on
    // `!h.effect.name` to do the excluding. Witnessed: with `name` omitted here too, dropping the
    // `requiresOptIn` check entirely still passed every test in this file, because
    // `!h.effect.name` alone kept excluding this fixture.
    const plainEntry: OverlayEntry = {
      id: TALENT_ID,
      effects: [{ kind: "triggered", on: "action", match: { family: "action", actionId: "boost" }, name: RIDER_NAME, effect: [{ op: "add_status", status: "Prone", target: "self" }] }],
    };
    const overlayPlain = { ...SEED_OVERLAY, [TALENT_ID]: plainEntry };
    const s = arena(mech("A", [TALENT_ID]));
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayPlain })).toEqual({});

    // Positive control — flip requiresOptIn:true on the identical fixture and it appears.
    const overlayGated = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost") };
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayGated })).toEqual({
      boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }],
    });
  });

  test("a clause on a DIFFERENT actionId does not leak into the wrong key — POSITIVE CONTROL: the same rider under its OWN key is present", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("overcharge", OTHER_RIDER_NAME) };
    const s = arena(mech("A", [TALENT_ID]));
    const riders = previewOptInActionRiders({ state: s, carrierId: "A", overlay });
    // NEGATIVE half: nothing landed under "boost".
    expect(riders.boost).toBeUndefined();
    // POSITIVE control half: the SAME fixture's rider DID land, under its own actionId ("overcharge") —
    // proves the absence above is the actionId filter working, not the whole gather returning nothing.
    expect(riders).toEqual({ overcharge: [{ key: `optIn:${OTHER_RIDER_NAME}`, name: OTHER_RIDER_NAME, optInDefault: false }] });
  });

  test("a rider with optional:true is excluded — POSITIVE CONTROL: the same fixture WITHOUT optional:true is surfaced", () => {
    const reactionEntry: OverlayEntry = {
      id: TALENT_ID,
      effects: [
        {
          kind: "triggered",
          on: "action",
          match: { family: "action", actionId: "boost" },
          requiresOptIn: true,
          optional: true,
          name: RIDER_NAME,
          effect: [{ op: "add_status", status: "Prone", target: "self" }],
        },
      ],
    };
    const overlayReaction = { ...SEED_OVERLAY, [TALENT_ID]: reactionEntry };
    const s = arena(mech("A", [TALENT_ID]));
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayReaction })).toEqual({});

    // Positive control — same fixture, `optional` dropped, is surfaced.
    const overlayNonReaction = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost") };
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayNonReaction })).toEqual({
      boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }],
    });
  });

  test("an action-wildcard match (actionId unset) is deliberately skipped, not attached to an arbitrary key — POSITIVE CONTROL: naming an actionId on the same fixture surfaces it", () => {
    const wildcardEntry: OverlayEntry = {
      id: TALENT_ID,
      effects: [
        {
          kind: "triggered",
          on: "action",
          match: { family: "action" },
          requiresOptIn: true,
          name: RIDER_NAME,
          effect: [{ op: "add_status", status: "Prone", target: "self" }],
        },
      ],
    };
    const overlayWildcard = { ...SEED_OVERLAY, [TALENT_ID]: wildcardEntry };
    const s = arena(mech("A", [TALENT_ID]));
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayWildcard })).toEqual({});

    // Positive control — same fixture, naming an actionId, is surfaced under that key.
    const overlayNamed = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost") };
    expect(previewOptInActionRiders({ state: s, carrierId: "A", overlay: overlayNamed })).toEqual({
      boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }],
    });
  });

  test("actionId as an any-of array files the SAME rider under EVERY named key", () => {
    const entry: OverlayEntry = {
      id: TALENT_ID,
      effects: [
        {
          kind: "triggered",
          on: "action",
          match: { family: "action", actionId: ["boost", "overcharge"] },
          requiresOptIn: true,
          name: RIDER_NAME,
          effect: [{ op: "add_status", status: "Prone", target: "self" }],
        },
      ],
    };
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: entry };
    const s = arena(mech("A", [TALENT_ID]));
    const riders = previewOptInActionRiders({ state: s, carrierId: "A", overlay });
    expect(riders).toEqual({
      boost: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }],
      overcharge: [{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }],
    });
  });

  test("an unknown carrier id returns an empty object rather than throwing", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: gatedActionEntry("boost") };
    const s = arena(mech("A", [TALENT_ID]));
    expect(previewOptInActionRiders({ state: s, carrierId: "GHOST", overlay })).toEqual({});
  });
});
