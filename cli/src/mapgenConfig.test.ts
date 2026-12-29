import { describe, expect, test } from "bun:test";
import { parseMapgenConfig } from "./encounter-terrain-verbs";

describe("parseMapgenConfig — tiles and ground (terrain-tile-art 6.2)", () => {
  test("accepts a class → tile map and a ground", () => {
    const r = parseMapgenConfig({ seed: "s", ground: "deck", tiles: { solid: "bulkhead", hard: "cargo-stacks" } });
    expect(r).toEqual({ ok: true, value: { seed: "s", ground: "deck", tiles: { solid: "bulkhead", hard: "cargo-stacks" } } });
  });

  test("rejects an unknown class, a tile without its class's mechanics, and an unknown ground", () => {
    const bad = [
      { tiles: { rubble: "scree" } },
      { tiles: { soft: "boulders" } },
      { tiles: { hard: 3 } },
      { tiles: ["bulkhead"] },
      { ground: "moon" },
    ];
    for (const raw of bad) expect(parseMapgenConfig(raw).ok).toBe(false);
  });
});
