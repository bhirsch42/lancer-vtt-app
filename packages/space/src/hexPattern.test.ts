/**
 * Directional hex template geometry — `hexRay`/`hexCone` and the direction snap. The
 * hex twin of `square.ts`'s `ray`/`cone`; proven here as pure geometry, then bound
 * onto the `World<P>` port by `makeWorld`.
 */
import { describe, expect, test } from "bun:test";
import { axial, hexKey } from "./coord";
import { hexCone, hexDirectionToward, hexRay } from "./hexPattern";
import { hexSpace } from "./hexSpace";
import { makeWorld } from "./world";

const keys = (hs: { q: number; r: number; s: number }[]) => new Set(hs.map(hexKey));

describe("hexDirectionToward — snap to one of six directions", () => {
  test("an exact axis snaps to that direction; the null aim returns null", () => {
    expect(hexDirectionToward(axial(0, 0), axial(3, 0))).toEqual({ q: 1, r: 0, s: -1 });
    expect(hexDirectionToward(axial(0, 0), axial(0, 3))).toEqual({ q: 0, r: 1, s: -1 });
    expect(hexDirectionToward(axial(2, -2), axial(2, -2))).toBeNull(); // toward === apex
  });
});

describe("hexRay — a 1-wide LINE, apex excluded", () => {
  test("walks n cells in the snapped direction, excluding the apex", () => {
    expect(hexRay(axial(0, 0), axial(3, -3), 3)).toEqual([axial(1, -1), axial(2, -2), axial(3, -3)]);
    expect(hexRay(axial(0, 0), axial(5, 0), 2)).toEqual([axial(1, 0), axial(2, 0)]);
    expect(hexRay(axial(0, 0), axial(0, 0), 3)).toEqual([]); // no aim
    expect(hexRay(axial(0, 0), axial(3, 0), 0)).toEqual([]); // zero length
  });
});

describe("hexCone — a 90° wedge, apex excluded, within length", () => {
  test("includes on-axis + near-axis cells, excludes the apex and behind", () => {
    const cone = keys(hexCone(axial(0, 0), axial(2, 0), 2));
    expect(cone.has(hexKey(axial(1, 0)))).toBe(true); // on axis
    expect(cone.has(hexKey(axial(2, 0)))).toBe(true); // on axis, far
    expect(cone.has(hexKey(axial(0, 0)))).toBe(false); // apex excluded
    expect(cone.has(hexKey(axial(-1, 0)))).toBe(false); // directly behind
    // every cell is within length n of the apex
    for (const c of hexCone(axial(0, 0), axial(2, 0), 2)) expect(hexSpace.distance(axial(0, 0), c)).toBeLessThanOrEqual(2);
  });

  test("empty for a null aim or non-positive length", () => {
    expect(hexCone(axial(0, 0), axial(0, 0), 3)).toEqual([]);
    expect(hexCone(axial(0, 0), axial(3, 0), 0)).toEqual([]);
  });
});

describe("the hex World port binds the patterns", () => {
  test("makeWorld exposes linePattern/conePattern as Regions matching the raw geometry", () => {
    const world = makeWorld(hexSpace, () => true, {
      linePattern: (o, t, n) => ({ contains: (p) => hexRay(o, t, n).some((c) => hexKey(c) === hexKey(p)), cells: () => hexRay(o, t, n) }),
      conePattern: (o, t, n) => ({ contains: (p) => hexCone(o, t, n).some((c) => hexKey(c) === hexKey(p)), cells: () => hexCone(o, t, n) }),
    });
    expect(keys(world.linePattern(axial(0, 0), axial(3, -3), 3).cells())).toEqual(keys(hexRay(axial(0, 0), axial(3, -3), 3)));
    expect(world.conePattern(axial(0, 0), axial(2, 0), 2).contains(axial(1, 0))).toBe(true);
    expect(world.conePattern(axial(0, 0), axial(2, 0), 2).contains(axial(-1, 0))).toBe(false);
  });
});
