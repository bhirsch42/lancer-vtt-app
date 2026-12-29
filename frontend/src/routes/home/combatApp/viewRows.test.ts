import { describe, expect, test } from "bun:test";
import { railKeys } from "./BoardToolRail";
import { VIEW_ROWS, viewRowForKey, viewRowsFor } from "./viewRows";

describe("the VIEW toggles", () => {
  test("Grid (G) shows in PLAY only; Map key (K) and Terrain mechanics (O) in both modes", () => {
    expect(viewRowsFor("play").map((r) => `${r.id}:${r.key}`)).toEqual(["grid:g", "terrain-mechanics:o", "map-key:k"]);
    expect(viewRowsFor("edit").map((r) => `${r.id}:${r.key}`)).toEqual(["terrain-mechanics:o", "map-key:k"]);
  });

  test("keys are case-insensitive and mode-scoped", () => {
    expect(viewRowForKey("K", "edit")?.id).toBe("map-key");
    expect(viewRowForKey("g", "edit")).toBeUndefined();
    expect(viewRowForKey("g", "play")?.id).toBe("grid");
    expect(viewRowForKey("O", "edit")?.id).toBe("terrain-mechanics");
    expect(viewRowForKey("o", "play")?.id).toBe("terrain-mechanics");
  });

  // One root-listener dispatcher tries the rail first, then these rows, so a shared key would make a
  // row unreachable.
  test("no VIEW key collides with a rail tool's key or another row's", () => {
    const keys = [...railKeys(), ...VIEW_ROWS.map((r) => r.key)];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
