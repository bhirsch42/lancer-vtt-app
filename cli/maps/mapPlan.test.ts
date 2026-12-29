/**
 * The session-4 map plans (`projects/session-4-maps.md`): each builds, stays deterministic, names
 * only catalogue tiles and assets, and keeps every asset inside the board, off impassable ground and
 * off every other asset. The staging run (`apply-map.ts`) would be refused on any of these.
 */
import { describe, expect, test } from "bun:test";
import { isMapAssetId, isTileTypeId } from "@lancer-vtt/domain";
import { assetCells } from "./mapPlan";
import { princeFoundry } from "./prince-foundry.map";
import { verdigrisCliffside } from "./verdigris-cliffside.map";

const IMPASSABLE = new Set(["rock-wall", "rock-outcrop", "giant-trunk", "bulkhead", "chasm"]);

describe.each([
  ["prince-foundry", princeFoundry],
  ["verdigris-cliffside", verdigrisCliffside],
] as const)("%s", (id, build) => {
  const plan = build();

  test("builds the same map every time, at a legal extent", () => {
    expect(plan.id).toBe(id);
    expect(JSON.stringify(build())).toBe(JSON.stringify(plan));
    expect(plan.width).toBeLessThanOrEqual(64);
    expect(plan.height).toBeLessThanOrEqual(64);
  });

  test("every painted cell is on the board and names a catalogue tile", () => {
    for (const [key, cell] of Object.entries(plan.terrain)) {
      const [x, y] = key.split(",").map(Number) as [number, number];
      expect({ key, inside: x >= 0 && y >= 0 && x < plan.width && y < plan.height, known: isTileTypeId(cell.tile) }).toEqual({ key, inside: true, known: true });
    }
  });

  test("every asset is a catalogue asset, on the board, on passable ground, and alone in its cells", () => {
    const taken = new Map<string, string>();
    for (const a of plan.assets) {
      expect(isMapAssetId(a.assetId)).toBe(true);
      for (const [x, y] of assetCells(a)) {
        const key = `${x},${y}`;
        expect({ asset: a.id, key, inside: x >= 0 && y >= 0 && x < plan.width && y < plan.height }).toEqual({ asset: a.id, key, inside: true });
        expect({ asset: a.id, key, onImpassable: IMPASSABLE.has(plan.terrain[key]?.tile ?? "") }).toEqual({ asset: a.id, key, onImpassable: false });
        expect({ key, by: taken.get(key) ?? null }).toEqual({ key, by: null });
        taken.set(key, a.id);
      }
    }
  });
});
