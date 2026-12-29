import { describe, expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";
import {
  Compendium,
  LcpArchiveError,
  PackValidationError,
  lcpZipToRawPack,
  loadPackFromZip,
  loadCorePack,
  packLoadCommand,
  v3ZipToRawPack,
  zipToRawPack,
} from "./index";

const EVEREST = "mf_standard_pattern_i_everest";

/** Minimal valid frame stats for synthetic fixtures. */
function stats(hp: number) {
  return {
    size: 1, armor: 0, hp, evasion: 1, edef: 1, heatcap: 1, repcap: 1,
    sensor_range: 1, tech_attack: 0, save: 1, speed: 1, sp: 1, structure: 1, stress: 1,
  };
}

/**
 * Build a synthetic `.lcp` ZIP in-memory. `files` maps archive filenames to
 * already-JSON-stringified contents (so a test can also inject garbage).
 */
function makeLcp(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content);
  return zipSync(entries);
}

function manifest(name: string, version = "1.0.0") {
  return JSON.stringify({ name, author: "tester", version });
}

describe("lcpZipToRawPack — ZIP -> RawPack adapter", () => {
  test("reads manifest + frames.json into a RawPack", () => {
    const zip = makeLcp({
      "lcp_manifest.json": manifest("Synthetic Pack"),
      "frames.json": JSON.stringify([{ id: "mf_test", name: "Test Frame", stats: stats(5) }]),
    });
    const raw = lcpZipToRawPack(zip);
    expect((raw.manifest as { name: string }).name).toBe("Synthetic Pack");
    expect(Array.isArray(raw.items.frame)).toBe(true);
    expect((raw.items.frame as unknown[]).length).toBe(1);
    // A type with no member file is simply absent (parsePack treats as empty).
    expect(raw.items.weapon).toBeUndefined();
  });

  test("reads backgrounds.json as a first-class pack item", () => {
    const zip = makeLcp({
      "lcp_manifest.json": manifest("Origins"),
      "backgrounds.json": JSON.stringify([{ id: "bg_station_archivist", name: "Station Archivist", description: "Records every departure.", skills: ["sk_read_a_situation"] }]),
    });
    const pack = loadPackFromZip(zip);
    expect(pack.items.background).toEqual([expect.objectContaining({ id: "bg_station_archivist", name: "Station Archivist" })]);
    expect(new Compendium([pack]).getOwned("background", "bg_station_archivist")?.packId).toBe("Origins@1.0.0");
  });

  test("ignores unrecognized files and tolerates a directory prefix", () => {
    const zip = makeLcp({
      "content/lcp_manifest.json": manifest("Nested"),
      "content/frames.json": JSON.stringify([{ id: "mf_n", name: "N", stats: stats(1) }]),
      "README.md": "not an item file",
    });
    const raw = lcpZipToRawPack(zip);
    expect((raw.manifest as { name: string }).name).toBe("Nested");
    expect((raw.items.frame as unknown[]).length).toBe(1);
  });

  test("missing member files do not crash the raw adapter (empty RawPack)", () => {
    const zip = makeLcp({ "lcp_manifest.json": manifest("Bare") });
    const raw = lcpZipToRawPack(zip);
    // The raw v2 adapter is silent: a member-less archive yields an empty RawPack.
    expect(raw.items.frame).toBeUndefined();
    // The loud-empty guard lives one level up, at the dispatcher (loadPackFromZip).
    expect(() => loadPackFromZip(zip)).toThrow(/no recognizable items/);
  });
});

describe("lcpZipToRawPack — error surfacing", () => {
  test("non-ZIP bytes throw LcpArchiveError", () => {
    expect(() => lcpZipToRawPack(strToU8("this is not a zip"))).toThrow(LcpArchiveError);
  });

  test("missing manifest throws LcpArchiveError", () => {
    const zip = makeLcp({
      "frames.json": JSON.stringify([{ id: "mf_x", name: "X", stats: stats(1) }]),
    });
    expect(() => lcpZipToRawPack(zip)).toThrow(/missing lcp_manifest\.json/);
  });

  test("non-JSON manifest throws LcpArchiveError with a useful message", () => {
    const zip = makeLcp({ "lcp_manifest.json": "{ not json" });
    expect(() => lcpZipToRawPack(zip)).toThrow(/lcp_manifest\.json is not valid JSON/);
  });

  test("non-JSON member file throws LcpArchiveError naming the file", () => {
    const zip = makeLcp({
      "lcp_manifest.json": manifest("Bad Member"),
      "frames.json": "[ {garbage",
    });
    expect(() => lcpZipToRawPack(zip)).toThrow(/frames\.json is not valid JSON/);
  });

  test("schema-invalid item still rejects via parsePack (PackValidationError)", () => {
    const zip = makeLcp({
      "lcp_manifest.json": manifest("Schema Bad"),
      "frames.json": JSON.stringify([{ id: "mf_x", name: "X" /* no stats */ }]),
    });
    // The archive is structurally fine; the schema failure is parsePack's domain.
    expect(() => lcpZipToRawPack(zip)).not.toThrow();
    expect(() => loadPackFromZip(zip)).toThrow(PackValidationError);
  });
});

describe("ZIP round-trip: drop a frame and override core via the real ZIP path", () => {
  test("a frame dropped via .lcp resolves by id after merge", () => {
    const zip = makeLcp({
      "lcp_manifest.json": manifest("Dropped"),
      "frames.json": JSON.stringify([
        { id: "mf_dropped_in", name: "Dropped-In Frame", stats: stats(7) },
      ]),
    });
    const pack = loadPackFromZip(zip);
    const c = new Compendium([loadCorePack(), pack]);
    const f = c.getById("frame", "mf_dropped_in");
    expect(f).toBeDefined();
    expect(f!.name).toBe("Dropped-In Frame");
    expect(f!.stats.hp).toBe(7);
  });

  test("a later .lcp overrides a core item — later-pack-wins through ZIP", () => {
    // Sanity: core Everest exists and is not our patched version.
    const core = loadCorePack();
    expect(core.items.frame.some((fr) => fr.id === EVEREST)).toBe(true);

    const overrideZip = makeLcp({
      "lcp_manifest.json": manifest("Errata Pack"),
      "frames.json": JSON.stringify([
        { id: EVEREST, name: "Patched Everest", stats: stats(99) },
      ]),
    });
    const overridePack = loadPackFromZip(overrideZip);

    // Core first, override second -> override wins.
    const c = new Compendium([core, overridePack]);
    expect(c.getById("frame", EVEREST)!.name).toBe("Patched Everest");
    expect(c.getById("frame", EVEREST)!.stats.hp).toBe(99);
    expect(c.getOwned("frame", EVEREST)!.packId).toBe("Errata Pack@1.0.0");
  });
});

describe("packLoadCommand — named/serializable operation", () => {
  test("produces a serializable pack.load command carrying the bytes + source", () => {
    // A pack with at least one item, so the loud-empty guard doesn't reject it.
    const bytes = makeLcp({
      "lcp_manifest.json": manifest("Cmd Pack"),
      "frames.json": JSON.stringify([{ id: "mf_cmd", name: "Cmd Frame", stats: stats(1) }]),
    });
    const cmd = packLoadCommand(bytes, "cmd-pack.lcp");
    expect(cmd.type).toBe("pack.load");
    expect(cmd.source).toBe("cmd-pack.lcp");
    expect(cmd.bytes).toBe(bytes);
    // Round-trippable through the adapter.
    const pack = loadPackFromZip(cmd.bytes);
    expect(pack.manifest.name).toBe("Cmd Pack");
  });
});

/**
 * v3 class→feature linkage (`linkV3Features`, exercised through `v3ZipToRawPack`).
 *
 * The real-pack assertions live in `npc-lcp-fixtures.test.ts`; these are the
 * synthetic cases that pack can't express — a pack that already supplies the
 * owner-side arrays, and the three ways a feature fails to link.
 */
describe("v3ZipToRawPack — class/template -> feature linkage", () => {
  /** Build a synthetic v3 NPC `.lcp`: one file per owner, features inlined after it. */
  function makeV3(owners: Record<string, unknown[]>): Uint8Array {
    const files: Record<string, string> = {
      "lcp_manifest.json": JSON.stringify({ name: "Synthetic v3", author: "tester", version: "1.0.0", v3: true }),
    };
    for (const [id, items] of Object.entries(owners)) files[`${id}.json`] = JSON.stringify(items);
    return makeLcp(files);
  }

  const CLASS = { id: "npcc_probe", name: "Probe", role: "striker", stats: { hp: [1, 2, 3] } };

  test("synthesizes base_features/optional_features from the features' origin + base", () => {
    const { pack, unlinked } = v3ZipToRawPack(
      makeV3({
        npcc_probe: [
          CLASS,
          { id: "npcf_alpha", name: "Alpha", type: "Trait", origin: "npcc_probe", base: true },
          { id: "npcf_beta", name: "Beta", type: "Trait", origin: "npcc_probe" },
          { id: "npcf_gamma", name: "Gamma", type: "Trait", origin: "npcc_probe", base: true },
        ],
      }),
    );
    const owner = (pack.items.npc_class as Record<string, unknown>[])[0];
    // `base: true` -> base group; absent -> optional. Declaration order preserved.
    expect(owner?.base_features).toEqual(["npcf_alpha", "npcf_gamma"]);
    expect(owner?.optional_features).toEqual(["npcf_beta"]);
    // Linking only ADDS owner arrays — the features themselves are untouched.
    expect((pack.items.npc_feature as unknown[]).length).toBe(3);
    expect(unlinked).toEqual([]);
  });

  test("links features to a TEMPLATE owner the same way", () => {
    const { pack } = v3ZipToRawPack(
      makeV3({
        npct_probe: [
          { id: "npct_probe", name: "Probe Template" },
          { id: "npcf_t_base", name: "TBase", type: "Trait", origin: "npct_probe", base: true },
          { id: "npcf_t_opt", name: "TOpt", type: "Trait", origin: "npct_probe" },
        ],
      }),
    );
    const owner = (pack.items.npc_template as Record<string, unknown>[])[0];
    expect(owner?.base_features).toEqual(["npcf_t_base"]);
    expect(owner?.optional_features).toEqual(["npcf_t_opt"]);
  });

  test("an owner that already supplies the arrays is left untouched — no derived second listing", () => {
    // A v2-shaped owner routed through the v3 shredder: it declares base_features
    // and NO optional_features. Deriving the missing half would list npcf_alpha
    // (base: true) a second time under OPTIONAL, so the whole owner is skipped.
    const { pack } = v3ZipToRawPack(
      makeV3({
        npcc_probe: [
          { ...CLASS, base_features: ["npcf_alpha"] },
          { id: "npcf_alpha", name: "Alpha", type: "Trait", origin: "npcc_probe" },
          { id: "npcf_beta", name: "Beta", type: "Trait", origin: "npcc_probe" },
        ],
      }),
    );
    const owner = (pack.items.npc_class as Record<string, unknown>[])[0];
    expect(owner?.base_features).toEqual(["npcf_alpha"]);
    expect(owner?.optional_features).toBeUndefined();
  });

  test("an owner nothing points at keeps no arrays at all (not two empty ones)", () => {
    const { pack } = v3ZipToRawPack(makeV3({ npcc_probe: [CLASS] }));
    const owner = (pack.items.npc_class as Record<string, unknown>[])[0];
    expect(owner?.base_features).toBeUndefined();
    expect(owner?.optional_features).toBeUndefined();
  });

  test("features that can't be linked are REPORTED, not dropped", () => {
    const { pack, unlinked } = v3ZipToRawPack(
      makeV3({
        npcc_probe: [
          CLASS,
          { id: "npcf_orphan", name: "Orphan", type: "Trait" },
          { id: "npcf_dangling", name: "Dangling", type: "Trait", origin: "npcc_nonexistent" },
          { id: "npcf_objorigin", name: "ObjOrigin", type: "Trait", origin: { type: "Class", name: "PROBE" } },
        ],
      }),
    );
    // All three still made it into the pack — unlinked means ungrouped, not gone.
    expect((pack.items.npc_feature as { id: string }[]).map((f) => f.id)).toEqual([
      "npcf_orphan", "npcf_dangling", "npcf_objorigin",
    ]);
    expect((pack.items.npc_class as Record<string, unknown>[])[0]?.base_features).toBeUndefined();
    expect(unlinked).toEqual([
      { id: "npcf_orphan", reason: "declares no origin" },
      { id: "npcf_dangling", reason: 'origin "npcc_nonexistent" names no class or template in this pack' },
      { id: "npcf_objorigin", reason: "origin is a object, not a class/template id" },
    ]);
  });

  test("zipToRawPack surfaces the unlinked features through onNotice", () => {
    const notices: string[] = [];
    zipToRawPack(
      makeV3({
        npcc_probe: [CLASS, { id: "npcf_orphan", name: "Orphan", type: "Trait" }],
      }),
      (m) => notices.push(m),
    );
    expect(notices.some((m) => m.includes("npcf_orphan") && m.includes("not linked"))).toBe(true);
  });
});
