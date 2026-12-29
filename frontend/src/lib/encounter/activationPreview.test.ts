/**
 * Unit proof for the browser's **pre-activation movement affordances** — {@link previewIfControlled}
 * itself, and the three untouched movement rules composed against it
 * (`projects/pre-activation-affordances.md` 2.4, D4/D7, D8 rows 2 and 4).
 *
 * **What is under test is the COMPOSITION, not the rules.** D4 forbids loosening `mayPlayMove`,
 * `moveBudgetFor` or `reachableForCombatant` — they are the wall the `move_token` reducer and the
 * bot's generator read. So every assertion below calls the *stock, unedited* domain function and
 * varies only the state it is handed. `packages/domain`'s own `movement.test.ts` owns the rules;
 * this file owns "the board asks about the right state."
 *
 * **This is the component tier the tracker asks for.** The repo has no jsdom/headless React
 * renderer (see `./combatWindowsChoosers.test.ts`'s header for the convention), so a render-site
 * claim is proven by calling the exact expression the render site calls:
 * `CombatApp`'s `canPlayMove` prop is `mayPlayMove(previewIfControlled(...), c)`, written out
 * below exactly as the component writes it. `useTargetingWashes`' `reachable` memo and
 * `pathPreview` now compose against `planningStateFor` (`projects/off-turn-planning.md` 2.2),
 * whose first step is this preview: the `wash`/`trail` helpers below pin that pre-activation half.
 * Off-turn, the hook's wash also paints a planning turn for several units this file's "STILL EMPTY"
 * cases leave empty (an already-acted or off-side unit the viewer controls, any unit for the GM);
 * `./planningStateFor.test.ts` owns those cases.
 *
 * **Non-circularity is load-bearing and is the shape of every block.** Each "now paints / now
 * draggable" assertion is paired with a "still refused" from the SAME fixture — a viewer who does
 * not control the unit, an off-side unit, an already-acted unit, a destroyed unit, a non-actor. A
 * test asserting only the first passes against a preview hardcoded to always fire.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  IMMOBILIZED_STATUS,
  mayPlayMove,
  movePathCells,
  perUnitState,
  reachableCells,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { previewIfControlled, withLeadingActivation } from "./activationPreview";

const ALICE = "alice";
const BOB = "bob";
const GM = "gm";

function mech(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

/**
 * The shared arena, built through the REAL reducer so `activation` is whatever `add_combatant` /
 * `place_token` actually produce — never a hand-rolled `activation` literal. A `"2d-square"` world
 * so the reachable keys are the `"x,y"` form the overlay paints.
 *
 *  - `ready`     — un-acted PC mech on alice's slot, placed. `perUnitState` `"ready"`.
 *  - `foreign`   — identical but owned by bob's slot: the `controls` half of the fold's first arm.
 *  - `destroyed` — carries the `"Destroyed"` marker, so `isAble` excludes it from `"ready"`.
 *  - `hostile`   — NPC-side, so it is `"on_deck"` while the PC side holds the activation.
 *  - `crate`     — an `object`: not an {@link isActor}, so `perUnitState` gives it no entry at all.
 */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Arena", "2d-square");
  const add = (c: Combatant, x: number, y: number) => {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: c.id, to: squareCell(x, y) })).state;
  };
  add(mech("ready", { controllerSlotId: ALICE }), 8, 8);
  add(mech("foreign", { controllerSlotId: BOB }), 2, 2);
  add(mech("destroyed", { controllerSlotId: ALICE, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] }), 2, 8);
  add(mech("hostile", { controllerSlotId: ALICE, base: { ...mech("x").base, allegiance: "npc" } }), 14, 14);
  add(
    {
      id: "crate",
      kind: "object",
      name: "crate",
      base: { allegiance: "npc", maxHp: 5, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, objectProfile: { blocksMovement: false } },
      current: { hp: 5, heat: 0 },
      statuses: [],
      pos: null,
      controllerSlotId: ALICE,
    },
    14, 2,
  );
  return s;
}

const at = (s: EncounterState, id: string) => s.combatants[id]!;

/** The pre-activation half of `useTargetingWashes`' `reachable` memo (see the header). */
const wash = (s: EncounterState, id: string, actorId: string | null) =>
  reachableCells(previewIfControlled(s, at(s, id), { actorId, isGm: false }), at(s, id));

/** The pre-activation half of `useTargetingWashes`' `pathPreview` callback (see the header). */
const trail = (s: EncounterState, id: string, args: { actorId: string | null; to: [number, number] }) =>
  movePathCells(previewIfControlled(s, at(s, id), { actorId: args.actorId, isGm: false }), at(s, id), squareCell(args.to[0], args.to[1]));

/** The exact expression `CombatApp`'s `canPlayMove` prop evaluates (`canDrag`'s second conjunct). */
const draggable = (s: EncounterState, id: string, actorId: string | null) =>
  mayPlayMove(previewIfControlled(s, at(s, id), { actorId, isGm: false }), at(s, id));

describe("previewIfControlled — the client-side mirror of the room's fold arm (2.4)", () => {
  test("a ready unit its viewer controls gets the previewed acting turn", () => {
    const s = arena();
    // Precondition, stated rather than assumed: nobody has activated.
    expect(s.activation.turn.phase).toBe("idle");
    expect(perUnitState(s).ready).toBe("ready");

    const p = previewIfControlled(s, at(s, "ready"), { actorId: ALICE, isGm: false });
    expect(p).not.toBe(s);
    expect(p.activation.turn).toEqual({
      phase: "acting",
      actor: "ready",
      // `spent` joined the shape with `action-ordering-audit`'s `TurnBudget.spent` (Phase 1.1);
      // `previewActivation` mints it exactly as `activate()` does. Restated in full, not relaxed to
      // a partial match — see `packages/domain`'s `activationPreview.test.ts`, whose deep-equal
      // against the real reducer is the non-drift guarantee this literal rides on.
      budget: { actions: 2, move: 4, actionUses: {}, protocolUses: {}, spent: { actions: 0, move: 0 } },
    });
    // The never-commit invariant, asserted rather than trusted.
    expect(s.activation.turn.phase).toBe("idle");
    expect(s.activation.activated).toEqual([]);
  });

  test("STILL UNCHANGED — every arm the room would NOT fold on returns the identical state object", () => {
    const s = arena();
    // A viewer who does not control it (the `controlsCombatant` half — strict slot identity).
    expect(previewIfControlled(s, at(s, "ready"), { actorId: BOB, isGm: false })).toBe(s);
    // No slot identity at all (pre-welcome).
    expect(previewIfControlled(s, at(s, "ready"), { actorId: null, isGm: false })).toBe(s);
    // The `perUnitState` half: wrong side, destroyed, and not an actor at all.
    expect(previewIfControlled(s, at(s, "hostile"), { actorId: ALICE, isGm: false })).toBe(s);
    expect(previewIfControlled(s, at(s, "destroyed"), { actorId: ALICE, isGm: false })).toBe(s);
    expect(previewIfControlled(s, at(s, "crate"), { actorId: ALICE, isGm: false })).toBe(s);
    // A combatant that isn't there.
    expect(previewIfControlled(s, undefined, { actorId: ALICE, isGm: false })).toBe(s);
  });

  test("2c: the GM previews a GM-owned ready unit (the GM is its pre-activation controller), and nobody else does", () => {
    const s0 = arena();
    const s: typeof s0 = { ...s0, combatants: { ...s0.combatants, ready: { ...at(s0, "ready"), controllerSlotId: null } } };
    expect(previewIfControlled(s, at(s, "ready"), { actorId: GM, isGm: true }).activation.turn).toMatchObject({ phase: "acting", actor: "ready" });
    // The same slot id without the GM role, and a player, fold nothing.
    expect(previewIfControlled(s, at(s, "ready"), { actorId: GM, isGm: false })).toBe(s);
    expect(previewIfControlled(s, at(s, "ready"), { actorId: ALICE, isGm: false })).toBe(s);
    // Still only a ready unit: a GM-owned hostile on the other side is not previewed.
    const hostile = { ...at(s, "hostile"), controllerSlotId: null };
    expect(previewIfControlled({ ...s, combatants: { ...s.combatants, hostile } }, hostile, { actorId: GM, isGm: true }).activation.turn.phase).toBe("idle");
  });

  test("2026-09-28: the GM previews a PC-owned ready unit's turn, so its menu action and its drag both start the turn", () => {
    const s = arena();
    expect(at(s, "ready").controllerSlotId).toBe(ALICE);
    const p = previewIfControlled(s, at(s, "ready"), { actorId: GM, isGm: true });
    expect(p.activation.turn).toMatchObject({ phase: "acting", actor: "ready" });
    // The drag gate (`CombatApp`'s `canPlayMove`) opens a commit drag, not a planning one.
    expect(mayPlayMove(p, at(s, "ready"))).toBe(true);
    // The menu's Boost leads with the activation the room accepts from the GM.
    const boost = { type: "boost" as const, actorId: GM, combatantId: "ready" };
    expect(withLeadingActivation({ state: s, combatant: at(s, "ready"), actorId: GM, isGm: true, command: boost }).map((c) => c.type)).toEqual(["activate_unit", "boost"]);
  });

  test("STILL UNCHANGED — a unit that already took its turn this round", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "ready" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: GM, combatantId: "ready" })).state;
    expect(perUnitState(s).ready).toBe("activated");
    expect(previewIfControlled(s, at(s, "ready"), { actorId: ALICE, isGm: false })).toBe(s);
  });
});

describe("the movement-range wash paints pre-activation (2.4 — useTargetingWashes' `reachable`)", () => {
  test("a ready unit its viewer controls paints its Speed-4 range with nobody activated", () => {
    const s = arena();
    const cells = wash(s, "ready", ALICE);
    expect(cells).not.toBeNull();
    expect(cells!.has("8,8")).toBe(true); // origin, cost 0
    expect(cells!.has("12,8")).toBe(true); // Chebyshev 4 == Speed
    expect(cells!.has("13,8")).toBe(false); // one past Speed — the wall is UNCHANGED
  });

  test("STILL EMPTY — the same unit read by a viewer that does not control it", () => {
    const s = arena();
    expect(wash(s, "ready", BOB)).toBeNull();
    // The GM specifically: `canControl` would say yes here and the room would wave the GM's
    // `request_move` through WITHOUT folding, so the `move_token` conversion reducer-rejects.
    // Painting a range for that caller would invite a move the server refuses.
    expect(wash(s, "ready", GM)).toBeNull();
  });

  test("STILL EMPTY — an off-side unit, a destroyed unit, and a non-actor, all controlled by the viewer", () => {
    const s = arena();
    expect(wash(s, "hostile", ALICE)).toBeNull();
    expect(wash(s, "destroyed", ALICE)).toBeNull();
    expect(wash(s, "crate", ALICE)).toBeNull();
  });

  test("STILL EMPTY — a unit that already took its turn", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "ready" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: GM, combatantId: "ready" })).state;
    expect(wash(s, "ready", ALICE)).toBeNull();
  });

  test("STILL EMPTY — an Immobilized ready unit (the status half of `mayPlayMove` is untouched)", () => {
    let s = arena();
    s = unwrap(
      applyEncounter(s, { type: "apply_status", actorId: GM, combatantId: "ready", status: IMMOBILIZED_STATUS }),
    ).state;
    expect(perUnitState(s).ready).toBe("ready"); // still activatable — the bar goes live
    expect(wash(s, "ready", ALICE)).toBeNull(); // …but `voluntaryMoveBar` still refuses the move
  });

  test("the painted set still equals exactly what `move_token` accepts after a real activation", () => {
    // The wall/affordance agreement D4 turns on: composing against the preview must produce the
    // SAME set the unit gets once the fold actually lands, or the board is lying about the fold.
    const s = arena();
    const previewed = wash(s, "ready", ALICE)!;
    const real = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "ready" })).state;
    expect(previewed).toEqual(reachableCells(real, at(real, "ready"))!);
  });
});

describe("the drag-path trail streams pre-activation (2.4 — useTargetingWashes' `pathPreview`)", () => {
  test("a ready unit its viewer controls gets a trail to an in-budget cell", () => {
    const s = arena();
    const path = trail(s, "ready", { actorId: ALICE, to: [11, 8] });
    expect(path).not.toBeNull();
    expect(path!.has("11,8")).toBe(true);
  });

  test("STILL NULL — a non-controlling viewer, and an out-of-budget destination for the controller", () => {
    const s = arena();
    expect(trail(s, "ready", { actorId: BOB, to: [11, 8] })).toBeNull();
    expect(trail(s, "ready", { actorId: ALICE, to: [13, 8] })).toBeNull(); // one past Speed — the wall is UNCHANGED
  });
});

describe("the token is draggable pre-activation (2.4 — CombatApp's `canPlayMove` prop)", () => {
  test("a ready unit its viewer controls", () => {
    const s = arena();
    expect(draggable(s, "ready", ALICE)).toBe(true);
  });

  test("STILL FROZEN — a non-controlling viewer, an off-side unit, a destroyed unit, a non-actor", () => {
    const s = arena();
    expect(draggable(s, "ready", BOB)).toBe(false);
    expect(draggable(s, "ready", GM)).toBe(false);
    expect(draggable(s, "hostile", ALICE)).toBe(false);
    expect(draggable(s, "destroyed", ALICE)).toBe(false);
    expect(draggable(s, "crate", ALICE)).toBe(false);
  });

  test("STILL FROZEN — while somebody ELSE is genuinely mid-turn", () => {
    // The one wall that was never in question and must not move: `mayPlayMove` is exclusive, so a
    // preview for `ready` cannot make `foreign` draggable and vice versa.
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "foreign" })).state;
    expect(draggable(s, "ready", ALICE)).toBe(false);
    expect(draggable(s, "foreign", BOB)).toBe(true);
  });
});
