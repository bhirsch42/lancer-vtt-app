/**
 * **The action bar's status-wall affordance mirror.**
 *
 * The bar must not offer what the authority will refuse: a Shut Down (⇒ Stunned) mech that still
 * renders SKIRMISH as a live button produces a table hiccup — a GM clicks, nothing happens, and
 * nobody can tell whether it's the rules or the app. These tests pin the mirror's two load-bearing
 * halves:
 *
 *   1. **Which rows survive.** BOOT UP stays offered on a shut-down mech; every other row greys.
 *   2. **The id namespace.** The wall's exception set is written `act_boot_up`, so the mirror must
 *      prefix the row id — the string is PINNED here rather than assumed, since a silent namespace
 *      drift (e.g. reaching for `actionIdForIntent`'s largely-unprefixed ledger ids) would unpin the
 *      exception and grey the one row a shut-down mech can actually take, stranding it forever.
 *
 * These are affordance tests, not rules tests — the rules half (`checkActorStatusLegality` +
 * `STUNNED_ACTION_EXCEPTIONS`) is shipped and pinned in `packages/rules/src/encounter/economy.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  SHUT_DOWN_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { actionStatusBlockReason, heldLockoutBlockReason } from "./actionStatusMirror";

const GM = "gm";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(0, 0),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/**
 * Two mechs on an empty board with `m1` mid-turn and holding a prepared **Ram**, `m2` idle and
 * holding nothing — built through the real reducers, never by hand-splicing `heldActions`.
 *
 * The hold is a Ram, not a Skirmish, because {@link mech} freezes no `base.weapons` and
 * `checkPreparableHold` requires a real loadout weapon for a Skirmish hold; a Skirmish here would
 * be refused for a reason that has nothing to do with the lockout.
 */
function heldArena(): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("m1") })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("m2") })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: "m2", to: squareCell(3, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "m1" })).state;
  s = unwrap(applyEncounter(s, { type: "prepare", actorId: GM, combatantId: "m1", held: { readiedActionId: "ram", triggerText: "when they close, ram them" } })).state;
  return s;
}

/** One mech on an empty board, optionally carrying `status` (applied through the real reducer). */
function arena(status?: string): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("m") })).state;
  if (status) {
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: GM, combatantId: "m", status })).state;
  }
  return s;
}

describe("actionStatusBlockReason — the bar's mirror of the server's status wall", () => {
  test("an unafflicted mech: nothing is greyed", () => {
    const s = arena();
    for (const row of ["skirmish", "boot_up", "shut_down", "stabilize", "boost", "overcharge"]) {
      expect(actionStatusBlockReason(s, "m", row)).toBeNull();
    }
  });

  test("a Shut Down mech: BOOT UP stays offered, SKIRMISH does not (the headline pin)", () => {
    const s = arena(SHUT_DOWN_STATUS);
    expect(actionStatusBlockReason(s, "m", "boot_up")).toBeNull();
    const skirmish = actionStatusBlockReason(s, "m", "skirmish");
    expect(skirmish).not.toBeNull();
    // The greyed row carries the AUTHORITY's own words, so the bar can explain itself in a title
    // rather than just going dead.
    expect(skirmish).toContain("Stunned");
  });

  test("a Shut Down mech: every other core row greys, including the one that got it here", () => {
    const s = arena(SHUT_DOWN_STATUS);
    for (const row of ["skirmish", "boost", "barrage", "ram", "grapple", "improvised_attack", "stabilize", "quick_tech", "full_tech", "hide", "search", "disengage", "engage_compcon", "overcharge", "shut_down", "self_destruct"]) {
      expect(actionStatusBlockReason(s, "m", row)).not.toBeNull();
    }
  });

  test("the wall's OTHER pinned exceptions ride along un-hand-listed (dismount/eject)", () => {
    const s = arena(SHUT_DOWN_STATUS);
    expect(actionStatusBlockReason(s, "m", "dismount")).toBeNull();
    expect(actionStatusBlockReason(s, "m", "eject")).toBeNull();
  });

  test("plain Stunned reaches the same verdict as Shut Down (the composite contract's whole point)", () => {
    const s = arena("Stunned");
    expect(actionStatusBlockReason(s, "m", "boot_up")).toBeNull();
    expect(actionStatusBlockReason(s, "m", "skirmish")).not.toBeNull();
  });

  test("the `act_` namespace is applied HERE, not by the caller (the string pin)", () => {
    const s = arena(SHUT_DOWN_STATUS);
    // A caller that pre-prefixed would produce `act_act_boot_up`, which the wall does NOT except —
    // so this greying is the proof that `actionStatusBlockReason` owns exactly one prefixing.
    expect(actionStatusBlockReason(s, "m", "act_boot_up")).not.toBeNull();
    // And the bare (ledger-namespace) form is likewise not the wall's key.
    expect(actionStatusBlockReason(s, "m", "bootup")).not.toBeNull();
  });

  test("an unknown actor is never greyed (the wall's own unblocked default)", () => {
    expect(actionStatusBlockReason(arena(SHUT_DOWN_STATUS), "ghost", "skirmish")).toBeNull();
  });
});

/**
 * **The held-action lockout's affordance mirror (Phase 2.1 / D8).**
 *
 * While a unit holds a prepared action it may not move, take an action, or take a reaction — the
 * RAW price of holding, refused at every landing site (the room's gate-ladder arm 1, `boost` and
 * `move_token` reducer-side, Overwatch, the reaction registry). Before this helper the bar showed
 * a fully live action grid on a holding unit and every click died in a toast.
 *
 * The pin that matters is **"every row, not some subset"**: the lockout is not per-action, so a
 * caller that filtered by row id would be inventing a rule the engine does not have.
 */
describe("heldLockoutBlockReason — the bar's mirror of the held-action lockout", () => {
  test("a holding unit: EVERY row carries the engine's own sentence", () => {
    const s = heldArena();
    const reason = heldLockoutBlockReason(s, "m1");
    expect(reason).toBe("m1 is holding a prepared ram — drop it (drop_prepare) or wait for it to trigger/lapse before acting");
    // Not a subset: the answer does not vary by row, so the helper takes no row id at all. Sweeping
    // the core table here is what would fail if someone added a per-row carve-out.
    for (const row of ["skirmish", "boost", "barrage", "ram", "grapple", "improvised_attack", "stabilize", "quick_tech", "full_tech", "hide", "search", "disengage", "engage_compcon", "overcharge", "shut_down", "self_destruct", "boot_up", "prepare", "overwatch"]) {
      expect(heldLockoutBlockReason(s, "m1")).toBe(reason);
      // and the status wall — the OTHER arm the bodies chain — has nothing to say about this mech,
      // so the lockout is the only thing greying these rows.
      expect(actionStatusBlockReason(s, "m1", row)).toBeNull();
    }
  });

  test("an un-held sibling in the SAME state is not greyed", () => {
    const s = heldArena();
    expect(heldLockoutBlockReason(s, "m2")).toBeNull();
  });

  test("nobody holding: null, and an unknown id is null too", () => {
    const s = arena();
    expect(heldLockoutBlockReason(s, "m")).toBeNull();
    expect(heldLockoutBlockReason(s, "ghost")).toBeNull();
  });

  test("the sentence names the VERB being held, so two holds do not read alike", () => {
    let s = heldArena();
    s = unwrap(applyEncounter(s, { type: "drop_prepare", actorId: GM, combatantId: "m1" })).state;
    s = unwrap(applyEncounter(s, { type: "prepare", actorId: GM, combatantId: "m1", held: { readiedActionId: "grapple", triggerText: "t" } })).state;
    expect(heldLockoutBlockReason(s, "m1")).toContain("holding a prepared grapple");
  });
});
