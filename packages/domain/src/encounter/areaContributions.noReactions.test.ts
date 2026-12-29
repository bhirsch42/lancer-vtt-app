import { describe, expect, test } from "bun:test";
import { noReactionsAreaHolding } from "./areaContributions";
import type { AreaEffect } from "./model/areaEffects";
import { squareCell } from "./model/cell";
import { worldFor } from "./world";

const zone = (over: Partial<AreaEffect> = {}): AreaEffect => ({
  id: "z",
  origin: squareCell(5, 0),
  shape: "disk",
  size: 2,
  grants: "no_reactions",
  source: "caster",
  expiry: { kind: "scene" },
  appliedTurn: 0,
  ...over,
});

describe("noReactionsAreaHolding", () => {
  const space = worldFor({ gridMode: "2d-square", gridWidth: 20, gridHeight: 20, mapRadius: 10 });
  test("holds a character inside that didn't make it; not its source, not one outside, not another grant", () => {
    expect(noReactionsAreaHolding(space, { z: zone() }, { id: "ally", cells: [squareCell(6, 1)] })?.id).toBe("z");
    expect(noReactionsAreaHolding(space, { z: zone() }, { id: "caster", cells: [squareCell(5, 0)] })).toBeUndefined();
    expect(noReactionsAreaHolding(space, { z: zone() }, { id: "ally", cells: [squareCell(9, 0)] })).toBeUndefined();
    expect(noReactionsAreaHolding(space, { z: zone({ grants: "soft_cover" }) }, { id: "ally", cells: [squareCell(6, 1)] })).toBeUndefined();
  });
});
