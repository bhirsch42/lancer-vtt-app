/**
 * Unit tests for the pure NPC feature stat-block grouping. The model is a pure value, so the
 * section ordering + within-group order are provable here with no React/DOM (mirroring
 * `windows.test.ts` / `attackIntent.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { destroyedItemResourceKey, type FrozenNpcFeature } from "@lancer-vtt/domain";
import { SEED_OVERLAY, loadSidecarChain, mergeOverlays, parseSidecar, spawnNpc, type NpcClassBlock, type SidecarFiles } from "@lancer-vtt/rules";
import { groupNpcFeatures, isNpcFeatureDestroyed, isNpcFeatureGmRuled, npcFeatureKindTag, orderedNpcFeatures } from "./npcFeatures";

const f = (name: string, type: string, extra: Partial<FrozenNpcFeature> = {}): FrozenNpcFeature => ({
  name,
  type,
  ...extra,
});

describe("groupNpcFeatures", () => {
  test("absent / empty list → no sections", () => {
    expect(groupNpcFeatures(undefined)).toEqual([]);
    expect(groupNpcFeatures([])).toEqual([]);
  });

  test("groups by type and orders sections canonically (Trait, System, Reaction, Tech)", () => {
    const groups = groupNpcFeatures([
      f("Scanner", "Tech"),
      f("Barrel Roll", "Reaction"),
      f("Flight System", "System"),
      f("Ace Trait", "Trait"),
    ]);
    expect(groups.map((g) => g.type)).toEqual(["Trait", "System", "Reaction", "Tech"]);
  });

  test("preserves spawn (input) order within a section", () => {
    const groups = groupNpcFeatures([
      f("Sys A", "System"),
      f("Sys B", "System"),
      f("Sys C", "System"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items.map((i) => i.name)).toEqual(["Sys A", "Sys B", "Sys C"]);
  });

  test("an unknown type sorts after the canonical ones, alphabetically", () => {
    const groups = groupNpcFeatures([
      f("Zulu thing", "Zulu"),
      f("Alpha thing", "Alpha"),
      f("A trait", "Trait"),
    ]);
    expect(groups.map((g) => g.type)).toEqual(["Trait", "Alpha", "Zulu"]);
  });

  test("carries each feature's display fields through unchanged", () => {
    const groups = groupNpcFeatures([
      f("Recharge Sys", "System", { effect: "Recharge 5+.", tags: [{ id: "tg_recharge", val: 5 }] }),
    ]);
    expect(groups[0]!.items[0]).toEqual({
      name: "Recharge Sys",
      type: "System",
      effect: "Recharge 5+.",
      tags: [{ id: "tg_recharge", val: 5 }],
    });
  });
});

describe("isNpcFeatureDestroyed (npc-gear-destruction Phase 2/3)", () => {
  test("a System feature with no twin instanceId (pre-Phase-2 base) is never destroyed", () => {
    const feat = f("Flight System", "System");
    expect(isNpcFeatureDestroyed(feat, { [destroyedItemResourceKey("system:0")]: 1 })).toBe(false);
  });

  test("a Trait/Reaction/Tech feature never carries instanceId, so it's never destroyed regardless of resources", () => {
    const feat = f("Barrel Roll", "Reaction");
    expect(isNpcFeatureDestroyed(feat, { [destroyedItemResourceKey("system:0")]: 1 })).toBe(false);
  });

  test("a System feature whose twin key IS marked destroyed reads destroyed", () => {
    const feat = f("Flight System", "System", { instanceId: "system:0" });
    expect(isNpcFeatureDestroyed(feat, { [destroyedItemResourceKey("system:0")]: 1 })).toBe(true);
  });

  test("a System feature whose twin key is intact (absent from resources) reads not-destroyed", () => {
    const feat = f("Flight System", "System", { instanceId: "system:0" });
    expect(isNpcFeatureDestroyed(feat, {})).toBe(false);
    expect(isNpcFeatureDestroyed(feat, undefined)).toBe(false);
  });

  test("a twinned System feature is unaffected by a DIFFERENT system's destroyed marker (namespace disjointness)", () => {
    const feat = f("Flight System", "System", { instanceId: "system:0" });
    expect(isNpcFeatureDestroyed(feat, { [destroyedItemResourceKey("system:1")]: 1 })).toBe(false);
  });
});

describe("npcFeatureKindTag (the loadout row's kind tag)", () => {
  test("maps the canonical kinds to their short badge", () => {
    expect(npcFeatureKindTag("Trait")).toBe("TRT");
    expect(npcFeatureKindTag("System")).toBe("SYS");
    expect(npcFeatureKindTag("Reaction")).toBe("RCT");
    expect(npcFeatureKindTag("Tech")).toBe("TECH");
  });

  test("a novel (third-party) kind falls back to its own uppercased type, never blank", () => {
    expect(npcFeatureKindTag("Zulu")).toBe("ZULU");
  });
});

describe("orderedNpcFeatures (flat, canonical-order feature list — 2026-07-21 Session A finding)", () => {
  test("absent / empty list → empty list (no chip section)", () => {
    expect(orderedNpcFeatures(undefined)).toEqual([]);
    expect(orderedNpcFeatures([])).toEqual([]);
  });

  test("flattens to canonical stat-block order (Trait, System, Reaction, Tech), preserving spawn order within a kind", () => {
    const ordered = orderedNpcFeatures([
      f("Scanner", "Tech"),
      f("Sys A", "System"),
      f("Barrel Roll", "Reaction"),
      f("Sys B", "System"),
      f("Ace Trait", "Trait"),
    ]);
    // Trait first, then both Systems in spawn order, then Reaction, then Tech — the same ordering
    // as the grouped block, just header-free.
    expect(ordered.map((x) => x.name)).toEqual(["Ace Trait", "Sys A", "Sys B", "Barrel Roll", "Scanner"]);
  });

  test("an unknown kind sorts after the canonical ones, alphabetically (matching groupNpcFeatures)", () => {
    const ordered = orderedNpcFeatures([f("Zulu thing", "Zulu"), f("Alpha thing", "Alpha"), f("A trait", "Trait")]);
    expect(ordered.map((x) => x.name)).toEqual(["A trait", "Alpha thing", "Zulu thing"]);
  });

  test("carries each feature's display fields through unchanged (details render in the hover tip)", () => {
    const ordered = orderedNpcFeatures([f("Recharge Sys", "System", { effect: "Recharge 5+.", tags: [{ id: "tg_recharge", val: 5 }] })]);
    expect(ordered).toEqual([{ name: "Recharge Sys", type: "System", effect: "Recharge 5+.", tags: [{ id: "tg_recharge", val: 5 }] }]);
  });
});

describe("isNpcFeatureGmRuled — the 'not automated, GM rules this' marker", () => {
  const REPO = join(import.meta.dir, "..", "..", "..", "..");
  // The shipped core-rulebook sidecar, parsed and merged the way the browser's compendium hook does.
  const sidecarDir = join(REPO, "packs", "core-rulebook", "sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(sidecarDir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(sidecarDir, "overlay")).filter((n) => n.endsWith(".json")).sort()) {
    files[`overlay/${name}`] = readFileSync(join(sidecarDir, "overlay", name), "utf8");
  }
  const overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));
  const pack = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
  const compendium = new Compendium([pack]);
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper")!;
  const sniper = spawnNpc({ combatantId: "sniper", npcClass, tier: 1, compendium });
  if (!sniper.ok) throw new Error(sniper.error);
  const feature = (name: string) => sniper.value.base.npcFeatures!.find((x) => x.name.startsWith(name))!;

  test("a real Sniper's features freeze their compendium ids", () => {
    expect(feature("Climber").id).toBe("npcf_climber_sniper");
    expect(feature("Sniper").id).toBe("npcf_snipers_mark_sniper");
  });

  test("Climber (rules text, no engine carrier) is marked; Sniper's Mark (authored overlay) is not", () => {
    expect(isNpcFeatureGmRuled({ feature: feature("Climber"), compendium, overlay, loadingOverlay: false })).toBe(true);
    expect(isNpcFeatureGmRuled({ feature: feature("Sniper"), compendium, overlay, loadingOverlay: false })).toBe(false);
  });

  test("a real Ace's Chaff Launchers (carried by Barrel Roll, `npc-gaps` 1.7) is not marked, even with its own empty entry removed", () => {
    const aceClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
    const ace = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium, optionalFeatureIds: ["npcf_chaff_launchers_ace"] });
    if (!ace.ok) throw new Error(ace.error);
    const chaff = ace.value.base.npcFeatures!.find((x) => x.id === "npcf_chaff_launchers_ace")!;
    const { npcf_chaff_launchers_ace: _chaff, ...withoutEntry } = overlay;
    expect(isNpcFeatureGmRuled({ feature: chaff, compendium, overlay, loadingOverlay: false })).toBe(false);
    expect(isNpcFeatureGmRuled({ feature: chaff, compendium, overlay: withoutEntry, loadingOverlay: false })).toBe(false);
  });

  test("nothing is marked while the overlay is loading, or for a feature frozen without an id", () => {
    expect(isNpcFeatureGmRuled({ feature: feature("Climber"), compendium, overlay, loadingOverlay: true })).toBe(false);
    const { id: _id, ...noId } = feature("Climber");
    expect(isNpcFeatureGmRuled({ feature: noId, compendium, overlay, loadingOverlay: false })).toBe(false);
  });
});
