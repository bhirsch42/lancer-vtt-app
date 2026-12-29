import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LcpArchiveError,
  loadPackFromZip,
  lcpZipToRawPack,
  v3ZipToRawPack,
  zipToRawPack,
} from "./index";

/**
 * End-to-end ingest of the two REAL official `.lcp`s against both pack layouts:
 * the legacy v2 flat-file pack and the current v3 per-item pack. These fixtures
 * are the bytes a human actually downloads; if either layout regresses, these
 * fail.
 */
const FIXTURES = join(import.meta.dir, "..", "test", "fixtures");
const V2_LCP = join(FIXTURES, "lancer-core-npcs-v2.lcp");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

function bytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

describe("NPC .lcp fixtures — v2 (legacy flat files)", () => {
  test("v2 pack loads through the dispatcher with the exact baseline counts", () => {
    const pack = loadPackFromZip(bytes(V2_LCP));
    expect(pack.items.npc_class.length).toBe(33);
    expect(pack.items.npc_template.length).toBe(12);
    expect(pack.items.npc_feature.length).toBe(414);
  });

  test("v2 still routes through the v2 adapter (not the v3 shredder)", () => {
    // The v2 raw adapter, called directly, sees the three flat files.
    const raw = lcpZipToRawPack(bytes(V2_LCP));
    expect((raw.items.npc_class as unknown[]).length).toBe(33);
    expect((raw.items.npc_template as unknown[]).length).toBe(12);
    expect((raw.items.npc_feature as unknown[]).length).toBe(414);
  });
});

describe("NPC .lcp fixtures — v3 (per-item npcc_/npct_ files)", () => {
  test("v3 pack loads through the dispatcher with non-zero NPC counts", () => {
    const pack = loadPackFromZip(bytes(V3_LCP));
    expect(pack.items.npc_class.length).toBeGreaterThan(0);
    expect(pack.items.npc_template.length).toBeGreaterThan(0);
    expect(pack.items.npc_feature.length).toBeGreaterThan(0);
    // The real pack ships 33 classes / 12 templates (mirroring v2); features
    // differ slightly between layouts by design. Assert the exact class/template
    // shape so a regression in the shredder's prefix routing is caught.
    expect(pack.items.npc_class.length).toBe(33);
    expect(pack.items.npc_template.length).toBe(12);
    expect(pack.items.npc_feature.length).toBe(401);
  });

  test("the v3 shredder routes inlined features and reads tables.json, parking nothing", () => {
    const { pack, parked, unrouted } = v3ZipToRawPack(bytes(V3_LCP));
    expect((pack.items.npc_class as unknown[]).length).toBe(33);
    expect((pack.items.npc_template as unknown[]).length).toBe(12);
    expect((pack.items.npc_feature as unknown[]).length).toBe(401);
    expect((pack.items.rollable_table as unknown[]).length).toBe(1);
    expect(parked).toEqual([]);
    // Every item carried a recognized id prefix — nothing fell on the floor.
    expect(unrouted.length).toBe(0);
  });

  test("the Monstrosity Structure Damage table survives import with every band", () => {
    const pack = loadPackFromZip(bytes(V3_LCP));
    const table = pack.items.rollable_table.find((t) => t.id === "core-monstrosities");
    expect(table?.title).toBe("Monstrosity Structure Damage");
    expect(table?.die).toBe(6);
    expect(table?.results.map((r) => [r.min, r.max, r.title])).toEqual([
      [5, 6, "Glancing Hit"],
      [3, 4, "Powerful Hit"],
      [2, 2, "Dismemberment"],
      [1, 1, "Dismemberment"],
      [-1, -1, "Fatal Hit"],
    ]);
    expect(table?.results[0]?.result).toContain("Impaired until the end of its next turn");
  });

  test("v3 detection works off member filenames even without the manifest flag", () => {
    // zipToRawPack should pick the shredder; a wrong (v2) route would yield 0 items
    // and trip the loud-empty guard instead.
    const notices: string[] = [];
    const raw = zipToRawPack(bytes(V3_LCP), (m) => notices.push(m));
    const count = Object.values(raw.items).reduce<number>(
      (n, arr) => n + (Array.isArray(arr) ? arr.length : 0),
      0,
    );
    expect(count).toBeGreaterThan(0);
    // tables.json is ingested now, so nothing is parked and no parked notice fires.
    expect(notices.some((m) => m.includes("parked"))).toBe(false);
  });
});

describe("NpcClassSchema.info — npc-inspector-player-view D5 typed widening", () => {
  test("npcc_assault (real v3 fixture data) parses with flavor/tactics/terse, not stripped as unknown", () => {
    const pack = loadPackFromZip(bytes(V3_LCP));
    const assault = pack.items.npc_class.find((c) => c.id === "npcc_assault");
    expect(assault).toBeDefined();
    expect(typeof assault?.info?.flavor).toBe("string");
    expect(typeof assault?.info?.tactics).toBe("string");
    expect(typeof assault?.info?.terse).toBe("string");
    expect(assault?.info?.terse).toBe("Straightforward striker that can deal consistent damage.");
  });
});

describe("NPC .lcp fixtures — loud-empty guard", () => {
  test("an .lcp with no recognizable items throws instead of succeeding empty", () => {
    // Re-zip just the v3 manifest with no item files: recognized as v3 (flag) but
    // empty -> must be loud.
    const { zipSync, strToU8, unzipSync, strFromU8 } = require("fflate");
    const files = unzipSync(bytes(V3_LCP));
    const manifestOnly: Record<string, Uint8Array> = {
      "lcp_manifest.json": strToU8(strFromU8(files["lcp_manifest.json"])),
    };
    const empty = zipSync(manifestOnly);
    expect(() => zipToRawPack(empty)).toThrow(LcpArchiveError);
    expect(() => loadPackFromZip(empty)).toThrow(/no recognizable items/);
  });
});

/**
 * v3 class→feature linkage over the REAL v3 pack.
 *
 * v3 states the class→feature edge only on the feature side (`origin`/`base`),
 * so before `linkV3Features` every v3 class and template reached the compendium
 * view with no `base_features`/`optional_features` at all and rendered no
 * feature groups — none of an NPC's weapons were reachable from its record.
 *
 * These fixtures ARE the developer's live world packs (byte-identical to
 * `world/packs/`), and `fsStore.readPacks()` serves them filename-sorted into a
 * later-pack-wins `Compendium` — so `lancer-npc-data-v3.lcp` (v3) is what the
 * running app actually resolves `npcc_ace` / `npcf_strafe_ace` from, despite the
 * v2 pack sitting beside it defining the same ids. That's why the v3 side is the
 * one that has to be correct here, and why the v2 assertions below are guarding
 * a still-loadable legacy path rather than the live one.
 */
describe("NPC .lcp fixtures — v3 class/template -> feature linkage", () => {
  test("the Ace class comes back with its three base and five optional features", () => {
    const pack = loadPackFromZip(bytes(V3_LCP));
    const ace = pack.items.npc_class.find((c) => c.id === "npcc_ace");
    expect(ace?.base_features).toEqual([
      "npcf_ssc_flight_system_ace",
      "npcf_missile_launcher_ace",
      "npcf_barrel_roll_ace",
    ]);
    expect(ace?.optional_features).toEqual([
      "npcf_bombing_bay_ace",
      "npcf_strafe_ace",
      "npcf_missile_swarm_ace",
      "npcf_rapid_response_ace",
      "npcf_chaff_launchers_ace",
    ]);
  });

  test("the derived v3 groups match v2's HAND-AUTHORED ones for the same class", () => {
    // An independent cross-check on the linkage rule: the two pack layouts state
    // the same relationship from opposite ends (v2 on the owner, v3 on the
    // feature), so a correct reconstruction reproduces v2's list exactly — same
    // ids, same order, same base/optional split. Massif authored both.
    const v2Ace = loadPackFromZip(bytes(V2_LCP)).items.npc_class.find((c) => c.id === "npcc_ace");
    const v3Ace = loadPackFromZip(bytes(V3_LCP)).items.npc_class.find((c) => c.id === "npcc_ace");
    expect(v3Ace?.base_features).toEqual(v2Ace?.base_features);
    expect(v3Ace?.optional_features).toEqual(v2Ace?.optional_features);
  });

  test("every v3 class and template is linked, and every listed id resolves to a real feature", () => {
    const pack = loadPackFromZip(bytes(V3_LCP));
    const featureIds = new Set(pack.items.npc_feature.map((f) => f.id));
    const owners = [...pack.items.npc_class, ...pack.items.npc_template];
    expect(owners.length).toBe(45); // 33 classes + 12 templates
    let edges = 0;
    for (const owner of owners) {
      const listed = [...(owner.base_features ?? []), ...(owner.optional_features ?? [])];
      // Nothing in the real pack is featureless, so every owner must be linked.
      expect({ id: owner.id, linked: listed.length > 0 }).toEqual({ id: owner.id, linked: true });
      // No id is listed twice, and none points at a feature the pack lacks.
      expect({ id: owner.id, dupes: listed.length - new Set(listed).size }).toEqual({ id: owner.id, dupes: 0 });
      for (const id of listed) {
        expect({ owner: owner.id, id, resolves: featureIds.has(id) }).toEqual({ owner: owner.id, id, resolves: true });
      }
      edges += listed.length;
    }
    // 400 of the pack's 401 features are grouped; the one leftover is asserted below.
    expect(edges).toBe(400);
    expect(featureIds.size).toBe(401);
  });

  test("the one unlinkable feature is reported, not dropped — and it's a deprecated tombstone", () => {
    const { unlinked } = v3ZipToRawPack(bytes(V3_LCP));
    expect(unlinked).toEqual([
      { id: "npcf_got_your_back_archer", reason: "declares no origin" },
    ]);
    // Reported ≠ removed: it still parses into the pack and resolves by id.
    const pack = loadPackFromZip(bytes(V3_LCP));
    expect(pack.items.npc_feature.some((f) => f.id === "npcf_got_your_back_archer")).toBe(true);
  });

  test("the v2 pack's own owner-side arrays are untouched by the v3 work", () => {
    // v2 never reaches the shredder (flat files, no v3 flag), and its features'
    // `origin` is a display object (`{type, name: "ACE", base}`), not an id — so
    // its arrays must keep coming straight off the pack.
    const pack = loadPackFromZip(bytes(V2_LCP));
    const ace = pack.items.npc_class.find((c) => c.id === "npcc_ace");
    expect(ace?.base_features?.length).toBe(3);
    expect(ace?.optional_features?.length).toBe(5);
    expect(pack.items.npc_class.filter((c) => c.base_features !== undefined).length).toBe(33);
  });
});
