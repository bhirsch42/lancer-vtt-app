import { describe, expect, test } from "bun:test";
import {
  Compendium,
  PackValidationError,
  loadCorePack,
  loadCoreCompendium,
  parsePack,
  type Pack,
} from "./index";
import { ITEM_TYPES } from "./schemas";

const EVEREST = "mf_standard_pattern_i_everest";

describe("core pack (@massif/lancer-data)", () => {
  const core = loadCorePack();

  test("parses with a sane manifest id", () => {
    expect(core.manifest.name).toBe("Lancer Core Book");
    expect(core.id).toStartWith("Lancer Core Book@");
  });

  test("yields non-empty counts for the core item types present in v4.0.5", () => {
    expect(core.items.frame.length).toBeGreaterThan(0);
    expect(core.items.weapon.length).toBeGreaterThan(0);
    expect(core.items.system.length).toBeGreaterThan(0);
    expect(core.items.talent.length).toBeGreaterThan(0);
    expect(core.items.skill.length).toBeGreaterThan(0);
    expect(core.items.background.length).toBe(20);
    expect(core.items.tag.length).toBeGreaterThan(0);
    expect(core.items.pilot_gear.length).toBeGreaterThan(0);
    expect(core.items.mod.length).toBeGreaterThan(0);
    expect(core.items.core_bonus.length).toBeGreaterThan(0);
  });

  test("ships exactly the 30 core bonuses (6 per source) across the five manufacturers", () => {
    expect(core.items.core_bonus.length).toBe(30);
    const bySource = new Map<string, number>();
    for (const cb of core.items.core_bonus) {
      const src = (cb as { source?: string }).source ?? "?";
      bySource.set(src, (bySource.get(src) ?? 0) + 1);
    }
    expect([...bySource.keys()].sort()).toEqual(["GMS", "HA", "HORUS", "IPS-N", "SSC"]);
    for (const n of bySource.values()) expect(n).toBe(6);
  });

  test("NPC + license types are empty in core data (shipped elsewhere)", () => {
    expect(core.items.npc_class.length).toBe(0);
    expect(core.items.npc_template.length).toBe(0);
    expect(core.items.npc_feature.length).toBe(0);
    expect(core.items.license.length).toBe(0);
  });
});

describe("Compendium.getById / listing", () => {
  const compendium = loadCoreCompendium();

  test("resolves a known frame id", () => {
    const everest = compendium.getById("frame", EVEREST);
    expect(everest).toBeDefined();
    expect(everest!.name).toBe("Everest");
    expect(everest!.stats.hp).toBe(10);
  });

  test("returns undefined for an absent id (feeds missing-content detection)", () => {
    expect(compendium.getById("frame", "mf_nope")).toBeUndefined();
    expect(compendium.has("frame", "mf_nope")).toBe(false);
  });

  test("list() length matches count() for every type", () => {
    for (const type of ITEM_TYPES) {
      expect(compendium.list(type).length).toBe(compendium.count(type));
    }
  });

  test("tracks provenance via getOwned", () => {
    const owned = compendium.getOwned("frame", EVEREST);
    expect(owned?.packId).toStartWith("Lancer Core Book@");
  });

  test("resolves core backgrounds with their suggested trigger ids", () => {
    const colonist = compendium.list("background").find((b) => b.name === "Colonist");
    expect(colonist).toBeDefined();
    expect(colonist!.skills?.length).toBeGreaterThan(0);
    expect(compendium.getOwned("background", colonist!.id)?.packId).toStartWith("Lancer Core Book@");
  });
});

function makePack(name: string, frameName: string): Pack {
  return parsePack({
    manifest: { name, author: "test", version: "1.0.0" },
    items: {
      frame: [
        {
          id: EVEREST,
          name: frameName,
          stats: {
            size: 1, armor: 0, hp: 1, evasion: 1, edef: 1, heatcap: 1, repcap: 1,
            sensor_range: 1, tech_attack: 0, save: 1, speed: 1, sp: 1, structure: 1, stress: 1,
          },
        },
      ],
    },
  });
}

describe("conflict rule (later-pack-wins)", () => {
  test("a later pack overrides an earlier pack's same id", () => {
    const base = makePack("base", "Original Everest");
    const override = makePack("override", "Patched Everest");
    const c = new Compendium([base, override]);

    expect(c.getById("frame", EVEREST)!.name).toBe("Patched Everest");
    expect(c.getOwned("frame", EVEREST)!.packId).toBe("override@1.0.0");
    // Still one distinct frame, not two.
    expect(c.count("frame")).toBe(1);
  });

  test("ordering matters: reversing load order flips the winner", () => {
    const base = makePack("base", "Original Everest");
    const override = makePack("override", "Patched Everest");
    const c = new Compendium([override, base]);
    expect(c.getById("frame", EVEREST)!.name).toBe("Original Everest");
  });
});

describe("malformed pack rejection", () => {
  test("bad manifest throws PackValidationError with surfaced issues", () => {
    expect(() => parsePack({ manifest: { author: "x" }, items: {} })).toThrow(
      PackValidationError,
    );
    try {
      parsePack({ manifest: { author: "x" }, items: {} });
    } catch (e) {
      expect(e).toBeInstanceOf(PackValidationError);
      const err = e as PackValidationError;
      expect(err.issues.length).toBeGreaterThan(0);
      expect(err.message).toContain("name");
    }
  });

  test("an item missing required fields rejects, not silently drops", () => {
    expect(() =>
      parsePack({
        manifest: { name: "bad", author: "x", version: "1.0.0" },
        items: { frame: [{ id: "mf_x", name: "X" /* no stats */ }] },
      }),
    ).toThrow(PackValidationError);
  });

  test("a non-array item file rejects", () => {
    expect(() =>
      parsePack({
        manifest: { name: "bad", author: "x", version: "1.0.0" },
        items: { weapon: { not: "an array" } },
      }),
    ).toThrow(PackValidationError);
  });
});
