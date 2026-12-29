/**
 * Unit coverage for the terrain overlay palette: what is still drawn over the tile art (the armed
 * cover hatch, the area-effect cloud) and the edge-class enumeration the legend walks. The tile art
 * itself is `terrainArt/`'s, with its own tests.
 */
import { describe, expect, test } from "bun:test";
import { AREA_EFFECT_STYLE, ARMED_COVER_HATCH, areaEffectStyle, EDGE_VISUALS, SHIELD_DOME_STYLE, type EdgeVisual } from "./terrainPalette";

describe("class enumerations", () => {
  test("EDGE_VISUALS lists every EdgeVisual exactly once", () => {
    const all = { full: true, low: true, "low-soft": true, "low-hard": true } satisfies Record<EdgeVisual, true>;
    expect([...EDGE_VISUALS].map(String).sort()).toEqual(Object.keys(all).sort());
    expect(new Set(EDGE_VISUALS).size).toBe(EDGE_VISUALS.length);
  });
});

describe("overlay styles", () => {
  test("the armed cover hatch keeps the pitch pair: hard denser and stronger than soft, one ink", () => {
    expect(ARMED_COVER_HATCH.hard.gap).toBeLessThan(ARMED_COVER_HATCH.soft.gap);
    expect(ARMED_COVER_HATCH.hard.alpha).toBeGreaterThan(ARMED_COVER_HATCH.soft.alpha);
    expect(ARMED_COVER_HATCH.hard.hatch).toBe(ARMED_COVER_HATCH.soft.hatch);
  });

  test("the area-effect cloud is a neutral grey with a blurred edge", () => {
    expect(AREA_EFFECT_STYLE.fill).toContain("220, 224, 228");
    expect(AREA_EFFECT_STYLE.blur).toBeGreaterThan(0);
  });

  test("a shield dome draws apart from smoke: its own wash, a crisper edge; every other grant keeps the cloud", () => {
    expect(areaEffectStyle("outside_attack_difficulty")).toBe(SHIELD_DOME_STYLE);
    expect(SHIELD_DOME_STYLE.fill).not.toBe(AREA_EFFECT_STYLE.fill);
    expect(SHIELD_DOME_STYLE.blur).toBeLessThan(AREA_EFFECT_STYLE.blur);
    for (const grants of ["soft_cover", "blind_out", "no_reactions", "none"]) expect(areaEffectStyle(grants)).toBe(AREA_EFFECT_STYLE);
  });
});
