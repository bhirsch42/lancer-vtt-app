/**
 * `move_token`'s chosen `path` (`landing-zone-full-automation` Q1): the reducer walks it step by
 * step, charges its own cost, and refuses a path that skips a cell, stops on an occupant, or
 * overspends the move. A Trampler's pathless move takes a route that crosses nobody (Q2).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { TRAMPLING_STATUS, movePathAnchors, movePathThrough, trampleTrailTo } from "./movement";
import { squareCell, type Cell, type Combatant, type EncounterState, type SquareCell } from "./types";

const ACTOR = "gm";

function unit(id: string, at: [number, number], over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(at[0], at[1]),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...over,
  };
}

function board(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "enc", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: cs[0]!.id })).state;
}

const row = (...xs: number[]) => xs.map((x) => squareCell(x, 0));
/** A path as `"x,y"` keys (the pathfinder's cells carry no grid tag). */
const keys = (path: readonly Cell[] | null) => path?.map((c) => `${(c as SquareCell).x},${(c as SquareCell).y}`);
const moveLeft = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.move : -1);
const move = (s: EncounterState, to: ReturnType<typeof squareCell>, path?: ReturnType<typeof squareCell>[]) =>
  applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m", to, ...(path !== undefined ? { path } : {}) });

describe("move_token with a chosen path", () => {
  test("a detour is charged at the path's own cost, not the cheapest route's", () => {
    const s = board(unit("m", [0, 0]));
    const detour = [squareCell(0, 0), squareCell(0, 1), squareCell(1, 1), squareCell(2, 1), squareCell(2, 0)];
    const after = unwrap(move(s, squareCell(2, 0), detour)).state;
    expect(after.combatants.m!.pos).toEqual(squareCell(2, 0));
    expect(moveLeft(after)).toBe(0);
    // Control: the engine's route there costs 2.
    expect(moveLeft(unwrap(move(s, squareCell(2, 0))).state)).toBe(2);
  });

  test("a step to a cell that is not next to the one before it is refused", () => {
    const r = move(board(unit("m", [0, 0])), squareCell(3, 0), row(0, 1, 3));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toContain("the path steps to 3,0, which is not next to the cell before it");
  });

  test("a path that ends on another character is refused", () => {
    const r = move(board(unit("m", [0, 0]), unit("ally", [2, 0])), squareCell(2, 0), row(0, 1, 2));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toContain("the path ends at 2,0, where m cannot stop");
  });

  test("a path that passes through an ally is accepted and charged the full distance", () => {
    const after = unwrap(move(board(unit("m", [0, 0]), unit("ally", [2, 0])), squareCell(3, 0), row(0, 1, 2, 3))).state;
    expect(after.combatants.m!.pos).toEqual(squareCell(3, 0));
    expect(moveLeft(after)).toBe(1);
  });

  test("a path over the move left is refused", () => {
    const r = move(board(unit("m", [0, 0])), squareCell(5, 0), row(0, 1, 2, 3, 4, 5));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toContain("m's path costs 5, over its move budget 4");
  });

  test("a path must start on the mover and end at the destination", () => {
    expect(move(board(unit("m", [0, 0])), squareCell(2, 0), row(1, 2)).ok).toBe(false);
    expect(move(board(unit("m", [0, 0])), squareCell(3, 0), row(0, 1, 2)).ok).toBe(false);
  });

  test("undo restores the cell and the move a path spent", () => {
    const s = board(unit("m", [0, 0]));
    const r = unwrap(move(s, squareCell(3, 0), row(0, 1, 2, 3)));
    const undone = unwrap(applyEncounter(r.state, r.inverse)).state;
    expect(undone.combatants.m!.pos).toEqual(squareCell(0, 0));
    expect(moveLeft(undone)).toBe(4);
  });
});

describe("a Trampler's pathless route crosses nobody", () => {
  const trampler = (x: number, y: number) => unit("m", [x, y], { statuses: [{ name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } }] });

  test("the route bends around a character on the straight line, at the same cost", () => {
    const s = board(trampler(0, 0), unit("pc", [2, 0]));
    const route = movePathAnchors(s, s.combatants.m!, squareCell(4, 0))!;
    expect(keys(route)).not.toContain("2,0");
    expect(route.length - 1).toBe(4);
  });

  test("a non-Trampler's route is the unchanged straight line through its ally", () => {
    const s = board(unit("m", [0, 0]), unit("ally", [2, 0]));
    expect(keys(movePathAnchors(s, s.combatants.m!, squareCell(4, 0)))).toEqual(keys(row(0, 1, 2, 3, 4)));
  });

  test("--via: the path through a waypoint on a character's cell", () => {
    const s = board(trampler(0, 0), unit("pc", [2, 0]));
    expect(keys(movePathThrough(s, s.combatants.m!, { via: [squareCell(2, 0)], to: squareCell(4, 0) }))).toEqual(keys(row(0, 1, 2, 3, 4)));
  });
});

describe("a dragged Trampler's trail (Q3)", () => {
  const trampler = (x: number, y: number) => unit("m", [x, y], { statuses: [{ name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } }] });

  test("each cell the pointer enters joins the trail, a character's cell included", () => {
    const s = board(trampler(0, 0), unit("pc", [2, 0]));
    const m = s.combatants.m!;
    let trail: Cell[] = [m.pos!];
    for (const x of [1, 2, 3]) trail = trampleTrailTo(s, m, { trail, dest: squareCell(x, 0) })!;
    expect(keys(trail)).toEqual(keys(row(0, 1, 2, 3)));
  });

  test("moving back onto the trail cuts it at that cell", () => {
    const s = board(trampler(0, 0));
    const m = s.combatants.m!;
    expect(keys(trampleTrailTo(s, m, { trail: row(0, 1, 2, 3), dest: squareCell(1, 0) }))).toEqual(keys(row(0, 1)));
  });

  test("a gap left by a fast pointer is filled around the character it skipped", () => {
    const s = board(trampler(0, 0), unit("pc", [2, 0]));
    const m = s.combatants.m!;
    const trail = trampleTrailTo(s, m, { trail: row(0, 1), dest: squareCell(3, 0) })!;
    expect(keys(trail)).not.toContain("2,0");
    expect(keys(trail)!.at(-1)).toBe("3,0");
  });

  test("a gap whose only way round overspends the move fills through the character", () => {
    const wall = (x: number, y: number) =>
      unit(`w${x}_${y}`, [x, y], { kind: "object", base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: { blocksMovement: true }, allegiance: "npc" } });
    const s = board(trampler(0, 0), unit("pc", [2, 0]), ...[1, 2, 3].flatMap((x) => [wall(x, 1), wall(x, -1)]));
    const m = s.combatants.m!;
    expect(keys(trampleTrailTo(s, m, { trail: row(0, 1), dest: squareCell(3, 0) }))).toEqual(keys(row(0, 1, 2, 3)));
  });
});
