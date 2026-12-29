import { describe, expect, test } from "bun:test";
import { DEFAULT_PLANET_PLACEMENT, planetFrame } from "./backdropLayout";
import { CLOUD_BAKE_FRAGMENT, PLANET_FRAGMENT, SURFACE_BAKE_FRAGMENT } from "./planetShaders";
import { AUBADE, VERDIGRIS, planetProfile, seedFromId } from "./planetProfiles";

describe("planetProfile", () => {
  test("Verdigris keeps today's planet: its own shaders, seed, light and placement, a shell and no wind", () => {
    const p = planetProfile("verdigris");
    expect(p).toBe(VERDIGRIS);
    expect(p.shaders).toEqual({ surface: SURFACE_BAKE_FRAGMENT, clouds: CLOUD_BAKE_FRAGMENT, planet: PLANET_FRAGMENT });
    expect(p.seed).toEqual([3.1, -7.4, 11.2]);
    expect(p.light).toEqual([-0.85, 0.32, 0.36]);
    expect(p.placement).toEqual(DEFAULT_PLANET_PLACEMENT);
    expect(p.shell).toBe(1.075);
    expect(p.wind).toBeUndefined();
  });

  test("Aubade fades, loses its air to the wind, and sits smaller and further left", () => {
    const p = planetProfile("aubade");
    expect(p).toBe(AUBADE);
    expect(p.bleach).toBe(1);
    expect(p.nightLights).toBe(true);
    expect(p.shell).toBeUndefined();
    expect(p.wind).toBeDefined();
    expect(p.placement.scale).toBeLessThan(1);
    expect(p.placement.x).toBeLessThan(DEFAULT_PLANET_PLACEMENT.x);
  });

  test("any other place gets the generic world, unbleached and windless, seeded from its id", () => {
    const helens = planetProfile("st-helens");
    expect(helens.key).toBe("generic");
    expect(helens.shaders).toEqual(AUBADE.shaders);
    expect(helens.bleach).toBe(0);
    expect(helens.wind).toBeUndefined();
    expect(helens.seed).toEqual(seedFromId("st-helens"));
    expect(planetProfile("st-helens").seed).toEqual(helens.seed);
    expect(planetProfile("cradle").seed).not.toEqual(helens.seed);
  });

  test("an id's seed is stable and in range", () => {
    for (const id of ["a", "st-helens", "cradle", "a-much-longer-codex-id-than-usual"]) {
      const seed = seedFromId(id);
      expect(seedFromId(id)).toEqual(seed);
      for (const c of seed) {
        expect(c).toBeGreaterThanOrEqual(-10);
        expect(c).toBeLessThan(10);
      }
    }
  });
});

describe("planetFrame placement", () => {
  const viewport = { width: 1600, height: 900 };

  test("the default placement is the frame Verdigris always had", () => {
    expect(planetFrame(viewport)).toEqual({ cx: 452 + 828 * 0.46, cy: 576, r: 450 });
    expect(planetFrame(viewport, DEFAULT_PLANET_PLACEMENT)).toEqual(planetFrame(viewport));
  });

  test("a placement scales the radius and slides the centre across the open stage", () => {
    const f = planetFrame(viewport, { scale: 0.6, x: 0.28 });
    expect(f.r).toBeCloseTo(270);
    expect(f.cx).toBeCloseTo(452 + 828 * 0.28);
    expect(f.cy).toBe(576);
  });
});
