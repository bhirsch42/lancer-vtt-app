/**
 * The asset looks (`projects/map-assets.md` 3.3): the damage band at its threshold, which placed
 * combatants draw as assets, and each fallen-trunk section's place in its log.
 */
import { describe, expect, test } from "bun:test";
import { type AssetLook, assetLookKey, damageBand, isDrawnAsAsset, placedAssets, tokenLabelText } from "./assetLook";
import { assetCombatants, plainObject } from "./fixtures/assets";

describe("damageBand", () => {
  test("damaged at exactly half HP, intact one above", () => {
    expect(damageBand(16, 30)).toBe("intact");
    expect(damageBand(15, 30)).toBe("damaged");
    expect(damageBand(0, 30)).toBe("damaged");
    expect(damageBand(30, 30)).toBe("intact");
  });

  test("an odd max rounds the threshold down: 12 of 25 is damaged, 13 is not", () => {
    expect(damageBand(13, 25)).toBe("intact");
    expect(damageBand(12, 25)).toBe("damaged");
  });
});

describe("placedAssets", () => {
  test("a scale tree at 5,1 covers the 3×3 box centred on it, intact at full HP and damaged at half", () => {
    const [intact] = placedAssets(assetCombatants({ assetId: "scale-tree", id: "t", at: [5, 1] }));
    expect(intact).toMatchObject({ id: "t", minX: 4, minY: 0, look: { assetId: "scale-tree", cells: 3, band: "intact" } });
    const [hurt] = placedAssets(assetCombatants({ assetId: "scale-tree", id: "t", at: [5, 1], hp: 15 }));
    expect(hurt!.look.band).toBe("damaged");
  });

  test("an unknown assetId and an unplaced asset draw nothing", () => {
    const [tree] = assetCombatants({ assetId: "seal-tree", id: "s", at: [0, 0] });
    expect(placedAssets([{ ...tree!, assetId: "giant-mushroom" }])).toEqual([]);
    expect(placedAssets([{ ...tree!, pos: null }])).toEqual([]);
    expect(placedAssets([tree!])).toHaveLength(1);
  });

  test("sorted north to south, then west to east", () => {
    const all = [
      ...assetCombatants({ assetId: "seal-tree", id: "c", at: [6, 4] }),
      ...assetCombatants({ assetId: "seal-tree", id: "b", at: [6, 0] }),
      ...assetCombatants({ assetId: "seal-tree", id: "a", at: [2, 0] }),
    ];
    expect(placedAssets(all).map((a) => a.id)).toEqual(["a", "b", "c"]);
  });

  test("an asset destroyed but still placed draws in the destroyed band", () => {
    const [tree] = assetCombatants({ assetId: "scale-tree", id: "t", at: [1, 1] });
    const destroyed = { ...tree!, statuses: [{ name: "Destroyed", expiry: { kind: "scene" as const } }] };
    expect(placedAssets([destroyed])[0]!.look.band).toBe("destroyed");
  });
});

describe("the landing zone's plain Hauler Wreck objects", () => {
  // As prod holds them: no assetId, recognised by name (`drawnAssetId`), no world rewrite.
  const wrecks = [
    plainObject({ id: "wreck-2", name: "Hauler Wreck", at: [24, 14], hp: 5 }),
    plainObject({ id: "wreck-1", name: "Hauler Wreck", at: [12, 10], destroyed: true }),
    plainObject({ id: "crate", name: "Crate", at: [3, 3] }),
  ];

  test("draw as the hauler wreck: half HP damaged, the destroyed one still placed in the destroyed band", () => {
    expect(placedAssets(wrecks).map((a) => [a.id, a.look.assetId, a.look.band, a.minX, a.minY])).toEqual([
      ["wreck-1", "hauler-wreck", "destroyed", 12, 10],
      ["wreck-2", "hauler-wreck", "damaged", 24, 14],
    ]);
  });

  test("lose the object token and carry their HP in the label, as a catalogue asset does", () => {
    expect(wrecks.map(isDrawnAsAsset)).toEqual([true, true, false]);
    expect(tokenLabelText(wrecks[0]!)).toBe("Hauler Wreck · 5/10 HP");
    expect(tokenLabelText(wrecks[1]!)).toBe("Hauler Wreck · 0/10 HP");
  });

  test("a spawned hauler-wreck asset draws the same way", () => {
    const [spawned] = assetCombatants({ assetId: "hauler-wreck", id: "h", at: [2, 2] });
    expect(placedAssets([spawned!])[0]!.look).toMatchObject({ assetId: "hauler-wreck", cells: 1, band: "intact" });
    expect(tokenLabelText(spawned!)).toBe("Wreck · 10/10 HP");
  });
});

describe("fallen-trunk sections", () => {
  const places = (looks: { id: string; look: AssetLook }[]) => Object.fromEntries(looks.map((l) => [l.id, l.look.trunk]));

  test("a five-section log along x: root, middles, crown, running east with no broken ends", () => {
    const p = places(placedAssets(assetCombatants({ assetId: "fallen-trunk", id: "log", at: [2, 3], sections: 5 })));
    expect(p["log:0"]).toEqual({ role: "root", dir: "e", brokenBefore: false, brokenAfter: false });
    expect(p["log:2"]).toEqual({ role: "middle", dir: "e", brokenBefore: false, brokenAfter: false });
    expect(p["log:4"]).toEqual({ role: "crown", dir: "e", brokenBefore: false, brokenAfter: false });
  });

  test("a destroyed middle section splinters the ends either side of it and leaves the sprite", () => {
    const looks = placedAssets(assetCombatants({ assetId: "fallen-trunk", id: "log", at: [2, 3], sections: 5, destroyed: [2] }));
    expect(looks.map((l) => l.id)).toEqual(["log:0", "log:1", "log:3", "log:4"]);
    const p = places(looks);
    expect(p["log:1"]).toMatchObject({ role: "middle", brokenBefore: false, brokenAfter: true });
    expect(p["log:3"]).toMatchObject({ role: "middle", brokenBefore: true, brokenAfter: false });
    expect(p["log:0"]).toMatchObject({ brokenAfter: false });
  });

  test("a log laid along y runs south", () => {
    const p = places(placedAssets(assetCombatants({ assetId: "fallen-trunk", id: "log", at: [2, 3], sections: 3, axis: "v" })));
    expect(Object.values(p).map((t) => t!.dir)).toEqual(["s", "s", "s"]);
  });

  test("a section with no live neighbour left defaults to east", () => {
    const p = places(placedAssets(assetCombatants({ assetId: "fallen-trunk", id: "log", at: [2, 3], sections: 3, axis: "v", destroyed: [1, 2] })));
    expect(p["log:0"]).toEqual({ role: "root", dir: "e", brokenBefore: false, brokenAfter: true });
  });
});

describe("assetLookKey", () => {
  const base: AssetLook = { assetId: "fallen-trunk", cells: 1, band: "intact", seed: 1, trunk: { role: "middle", dir: "e", brokenBefore: false, brokenAfter: false } };

  test("every look field is in the key", () => {
    const variants: AssetLook[] = [
      { ...base, assetId: "seal-tree" },
      { ...base, cells: 2 },
      { ...base, band: "damaged" },
      { ...base, seed: 2 },
      { ...base, trunk: { ...base.trunk!, role: "crown" } },
      { ...base, trunk: { ...base.trunk!, dir: "s" } },
      { ...base, trunk: { ...base.trunk!, brokenBefore: true } },
      { ...base, trunk: { ...base.trunk!, brokenAfter: true } },
      { ...base, trunk: undefined },
    ];
    const keys = new Set([base, ...variants].map(assetLookKey));
    expect(keys.size).toBe(variants.length + 1);
  });

  test("equal looks share a key", () => {
    expect(assetLookKey({ ...base, trunk: { ...base.trunk! } })).toBe(assetLookKey(base));
  });
});

describe("tokenLabelText", () => {
  test("an asset's label carries its plain catalogue label and HP in full, past the unit-name cap", () => {
    const [tree] = assetCombatants({ assetId: "scale-tree", id: "t", at: [5, 1], hp: 28 });
    expect(tokenLabelText(tree!)).toBe("Tree · 28/30 HP");
  });

  test("a log section reads as the log, without its (i/N) section suffix", () => {
    const sections = assetCombatants({ assetId: "fallen-trunk", id: "log", at: [2, 3], sections: 4 });
    expect(sections.map((c) => c.name)).toContain("Log (2/4)");
    expect(new Set(sections.map(tokenLabelText))).toEqual(new Set(["Log · 10/10 HP"]));
  });

  test("a unit's long name is still truncated", () => {
    const [tree] = assetCombatants({ assetId: "scale-tree", id: "t", at: [5, 1] });
    const unit = { ...tree!, assetId: undefined, name: "Everest Mk II Lancer" };
    expect(tokenLabelText(unit)).toBe("Everest Mk II…");
  });
});
