/**
 * The crevasse rim's shape (`verdigris-cliffside.map.ts`): the lift head stands over the drop,
 * and from its deck a walker reaches the landing and the prow.
 */
import { describe, expect, test } from "bun:test";
import { MAP_ASSETS } from "@lancer-vtt/domain";
import { assetCells } from "./mapPlan";
import { LANDING, LIFT, PROW, verdigrisCliffside } from "./verdigris-cliffside.map";

const plan = verdigrisCliffside();
const tile = (x: number, y: number) => plan.terrain[`${x},${y}`]?.tile;
const blocked = new Set<string>();
for (const a of plan.assets) if ("blocksMovement" in MAP_ASSETS[a.assetId].objectProfile) for (const [x, y] of assetCells(a)) blocked.add(`${x},${y}`);
const walkable = (x: number, y: number) =>
  x >= 0 && y >= 0 && x < plan.width && y < plan.height && !blocked.has(`${x},${y}`) && !["chasm", "rock-outcrop", "rock-wall", "bulkhead"].includes(tile(x, y) ?? "");

/** Every cell a walker reaches from the middle of the lift deck. */
function reachFromLift(): Set<string> {
  const seen = new Set<string>();
  const queue: [number, number][] = [[LIFT[0] + 2, LIFT[1] + 2]];
  while (queue.length) {
    const [x, y] = queue.pop()!;
    const k = `${x},${y}`;
    if (seen.has(k) || !walkable(x, y)) continue;
    seen.add(k);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) queue.push([x + dx!, y + dy!]);
  }
  return seen;
}

describe("verdigris-cliffside: the crevasse rim", () => {
  test("the lift deck is clear and stands over the drop on its north side", () => {
    for (let x = LIFT[0]; x < LIFT[0] + LIFT[2]; x++) {
      for (let y = LIFT[1]; y < LIFT[1] + LIFT[3]; y++) expect({ x, y, tile: tile(x, y) ?? null }).toEqual({ x, y, tile: null });
      expect({ x, drop: tile(x, LIFT[1] - 1) }).toEqual({ x, drop: "chasm" });
    }
  });

  test("from the lift a walker reaches the landing and the prow", () => {
    const reach = reachFromLift();
    expect(reach.has(`${LANDING[0] + 5},${LANDING[1] + 3}`)).toBe(true);
    expect(reach.has(`${PROW.head[0] + 3},${PROW.head[1] + 1}`)).toBe(true);
  });
});
