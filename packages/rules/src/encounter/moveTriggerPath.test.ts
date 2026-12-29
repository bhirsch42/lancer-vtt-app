/**
 * **The move-family `TriggerEvent` carries `path`, and its `distance` is the spaces that path walks.**
 *
 * Covering Fire's auto-clear ("if they move >1 space they clear Impaired") is the ONLY shipped
 * `on_move` consumer in the game, and it gates on the move event's `distance`. A sibling `path`
 * field on that same event is threaded end-to-end through `refereeMove`. `distance` was the
 * straight from-to line until `landing-zone-full-automation` Q6 (orchestrator ruling 2026-09-26,
 * `decisions/0195` point 4) re-grounded it on the route every mover walks: "A mover that detours
 * 3 spaces to reach a cell 1 space away still triggers Covering Fire."
 *
 * **Why the existing coverage would NOT catch that.** `packs/core-rulebook/entries/statuses/
 * statuses/covering-fire-mark.test.ts` calls `resolveMoveTrigger` directly with a hand-built
 * `declaredMove: {from, to}` and no path at all — so under a `distance = path.length - 1`
 * regression it would still read `distance` off the endpoints and stay green. The discriminating
 * fixture is one where the two measures genuinely DISAGREE: a mover walled into a pocket, whose
 * straight-line `distance` to the destination is 1 but whose only legal route is a multi-step
 * detour. Driven through the real `refereeMove`, so the path is genuinely threaded, not assumed.
 *
 * **Measured, not asserted**: before Q6, re-grounding `distance` on `path.length - 1` was applied
 * as a deliberate mutation and the discriminator went red while every other test in this file (and
 * the entry's own shipped entry test) stayed green. Q6 flipped its expectation; it went red again
 * against the straight-line measure.
 *
 * The second `describe` is narrower and says so in its own comment: `path` has no reader yet, so
 * what is provable there is the derivation, not the event field.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyEncounter,
  edgeMapKey,
  emptyEncounter,
  movePathAnchors,
  squareCell,
  worldFor,
  type Cell,
  type Combatant,
  type EncounterState,
  type StatusRemoveStep,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { scriptedDiceSource } from "../dice";
import { refereeMove } from "./referee/refereeMove";
import type { RefereeMoveCtx } from "./referee/refereeMove";

const MARK = "Covering Fire Mark";
const at = (x: number, y: number): Cell => squareCell(x, y);

/** The REAL shipped Covering Fire Mark entry, read off the pack — never a hand-written stand-in. */
function shippedMark(): OverlayEntry {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay/covering-fire-mark.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped entry ${MARK} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const MARKED: Combatant["statuses"] = [
  { name: "Impaired", expiry: { kind: "until_removed" }, source: "A" },
  { name: MARK, expiry: { kind: "until_removed" }, source: "A" },
];

function marked(pos: Cell): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "B",
    pos,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: MARKED,
  };
}

function arena(mover: Combatant, edges?: EncounterState["edges"]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = { ...s, mapRadius: 20, ...(edges !== undefined ? { edges } : {}) };
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: mover.id })).state;
}

function ctx(overlay: OverlayEntry): RefereeMoveCtx {
  return {
    dice: scriptedDiceSource([]),
    overlay: { ...SEED_OVERLAY, [MARK]: overlay },
    checkpointConsumers: [],
    actorId: "gm",
  };
}

/** Did the auto-clear fire? (`Impaired` + the mark both removed off the mover.) */
function cleared(state: EncounterState): boolean {
  return !state.combatants["B"]!.statuses.some((s) => s.name === "Impaired" || s.name === MARK);
}

/**
 * Walls sealing the direct (0,0)→(1,0) step and boxing (1,0) in on two more sides, so a mover at
 * (0,0) can still REACH (1,0) but only the long way round. Straight-line distance is 1; the
 * committed path is several steps — which is precisely the disagreement the discriminator needs.
 */
function pocketEdges(): EncounterState["edges"] {
  const world = worldFor(emptyEncounter("e", "e", "2d-square"));
  const wall = { blocksMovement: true };
  return {
    [edgeMapKey(world, at(0, 0), at(1, 0))]: wall,
    [edgeMapKey(world, at(1, 0), at(2, 0))]: wall,
    [edgeMapKey(world, at(1, 0), at(1, -1))]: wall,
  };
}

describe("Q6 — the move event's `distance` is the spaces the route walks, even to a cell 1 space away", () => {
  const mark = shippedMark();

  test("the shipped clause is still the `distance > 1` gate this file reasons about", () => {
    // Pinned so a future re-author of the entry can't silently invalidate the reasoning above.
    expect(mark.effects[0]).toMatchObject({ on: "move", match: { family: "move", distance: { ">": 1 } } });
  });

  test("THE DISCRIMINATOR — a move to a cell 1 space away that takes a multi-step detour clears (the route's spaces, not the straight line)", () => {
    const state = arena(marked(at(0, 0)), pocketEdges());

    // Establish the premise rather than assuming it: the destination really is 1 space away in a
    // straight line, and really is NOT reachable in one step (the wall forces the detour). Without
    // this the test could be green merely because the mover teleported or the wall was misplaced.
    expect(worldFor(state).distance(at(0, 0), at(1, 0))).toBe(1);

    const plan = refereeMove(state, { type: "request_move", combatantId: "B", to: at(1, 0) }, ctx(mark));
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["B"]!.pos).toEqual(at(1, 0));

    // The route really was the long way round — established directly off the shared derivation, so
    // the straight-line measure genuinely would NOT have crossed the >1 gate here.
    const walked = movePathAnchors(state, state.combatants["B"]!, at(1, 0));
    expect(walked?.length ?? 0).toBeGreaterThan(2);

    // The gate read the route's spaces: both statuses cleared.
    expect(cleared(plan.finalState)).toBe(true);
  });

  test("the happy path is unchanged — a genuinely >1-space declared move still clears both statuses", () => {
    const state = arena(marked(at(0, 0)));
    const plan = refereeMove(state, { type: "request_move", combatantId: "B", to: at(3, 0) }, ctx(mark));
    expect(plan.rejection).toBeUndefined();
    expect(cleared(plan.finalState)).toBe(true);

    // The removals are attributed to the mover, exactly as the entry's own entry test asserts.
    const removals = plan.entries
      .flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []))
      .filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removals.map((s) => s.status).sort()).toEqual([MARK, "Impaired"]);
    expect(removals.every((s) => s.target === "B")).toBe(true);
  });

  test("a 1-space move with NO wall in the way also does not clear — the plain control for the discriminator", () => {
    const state = arena(marked(at(0, 0)));
    const plan = refereeMove(state, { type: "request_move", combatantId: "B", to: at(1, 0) }, ctx(mark));
    expect(plan.rejection).toBeUndefined();
    expect(cleared(plan.finalState)).toBe(false);
  });
});

describe("Phase 2.2 — the derivation `path` is threaded FROM", () => {
  /**
   * **What this can and cannot prove, stated plainly.** `path` has no reader yet — no predicate op
   * matches on it, and `Resolved` doesn't echo the event back — so there is no seam through which a
   * test can observe it *on the event*. Claiming otherwise would be a hollow assertion. What is
   * genuinely provable here is the derivation `refereeMove` threads: it computes `declaredPath`
   * ONCE and hands the same value to both the trigger event and the sweep, so `bulldoze.test.ts`'s
   * swept-band assertions are the live proof that this value is correct and non-empty — that
   * whole file goes red if the derivation breaks. This block covers the half those tests don't:
   * that the derivation is the SHARED one, and that it really is a path rather than the endpoints.
   */
  test("`movePathAnchors` is the shared derivation, and returns the real multi-step detour, from-first and to-last", () => {
    const state = arena(marked(at(0, 0)), pocketEdges());
    const path = movePathAnchors(state, state.combatants["B"]!, at(1, 0));
    if (path === null) throw new Error("expected a legal detour path around the pocket");

    // A real detour, not the endpoints: >2 anchors for a destination 1 space away in a straight line.
    expect(path.length).toBeGreaterThan(2);
    expect(path[0]).toEqual(at(0, 0));
    expect(path[path.length - 1]).toEqual(at(1, 0));

    // Deterministic — the same call yields the same route. This is the property that lets
    // `MoveTokenCommand` carry no `path` field of its own: the path is DERIVED at every
    // consumer off one function, rather than carried (and therefore forgeable, and therefore
    // needing its own re-validation) on the command itself.
    expect(movePathAnchors(state, state.combatants["B"]!, at(1, 0))).toEqual(path);
  });
});
