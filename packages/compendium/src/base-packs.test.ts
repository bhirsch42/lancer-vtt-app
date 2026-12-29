import { describe, expect, test } from "bun:test";
import {
  loadBasePacks,
  loadCoreCompendium,
  loadLongRimPack,
} from "./index";

const EVEREST = "mf_standard_pattern_i_everest"; // core
const ATLAS = "mf_atlas"; // Long Rim

describe("Long Rim base pack (@massif/long-rim-data)", () => {
  const longRim = loadLongRimPack();

  test("parses with the Long Rim manifest", () => {
    expect(longRim.manifest.name).toBe("Lancer Long Rim Data");
    expect(longRim.id).toStartWith("Lancer Long Rim Data@");
  });

  test("ships the six Long Rim mechs + their gear", () => {
    expect(longRim.items.frame.length).toBe(6);
    expect(longRim.items.frame.map((f) => f.id)).toContain(ATLAS);
    expect(longRim.items.weapon.length).toBeGreaterThan(0);
    expect(longRim.items.system.length).toBeGreaterThan(0);
    expect(longRim.items.talent.length).toBeGreaterThan(0);
  });
});

describe("multi-base-pack merge (core + Long Rim)", () => {
  test("loadBasePacks returns both packs, core first", () => {
    const packs = loadBasePacks();
    expect(packs.length).toBe(2);
    expect(packs[0]!.manifest.name).toBe("Lancer Core Book");
    expect(packs[1]!.manifest.name).toBe("Lancer Long Rim Data");
  });

  test("the core compendium resolves ids from BOTH base packs", () => {
    const c = loadCoreCompendium();

    const everest = c.getById("frame", EVEREST);
    expect(everest?.name).toBe("Everest");
    expect(c.getOwned("frame", EVEREST)?.packId).toStartWith("Lancer Core Book@");

    const atlas = c.getById("frame", ATLAS);
    expect(atlas?.name).toBe("Atlas");
    expect(c.getOwned("frame", ATLAS)?.packId).toStartWith("Lancer Long Rim Data@");
  });

  test("merged frame count is core + Long Rim (distinct ids, no collisions)", () => {
    const [core, longRim] = loadBasePacks();
    const c = loadCoreCompendium();
    // Long Rim frame ids are disjoint from core, so the merged count is additive.
    expect(c.count("frame")).toBe(core!.items.frame.length + longRim!.items.frame.length);
  });
});
