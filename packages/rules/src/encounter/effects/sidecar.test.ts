/**
 * Sidecar format + deterministic exporter + overlay-layer missing-content gate + the per-entry
 * SCHEMA gate on the boot rail.
 *
 * Proves: (1) export → parse round-trips the corpus; (2) re-export of unchanged input is
 * BYTE-IDENTICAL (the determinism invariant); (3) file-per-entity (one `overlay/<slug>.json`
 * per entity); (4) the missing-content gate resolves items/statuses/actions/talent-ranks
 * and fails LOUDLY on an unknown id; (5) the manifest declares the LCP it enriches + deps;
 * (6) `parseSidecar` runs every entry through the FULL `OverlayEntrySchema` (not just the
 * two-field shape check) and collects failures per-entry into `rejected` rather than throwing —
 * proven against both a synthetic mutation and a real drifted artifact; (7) an export/parse
 * round-trip of the SHIPPED pack is lossless (no entry added, dropped or altered).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadBasePacks, loadCoreCompendium, loadPackFromZip, parsePack, type Pack } from "@lancer-vtt/compendium";
import type { OverlayEntry } from "./atoms";
import { parseOverlayEntry } from "./schema";
import {
  exportSidecar,
  parseSidecar,
  loadSidecarOverlay,
  validateSidecarContent,
  partitionSidecarContent,
  requireSidecarContent,
  MissingOverlayContentError,
  slugifyEntityId,
  canonicalJson,
  SIDECAR_FORMAT_VERSION,
  OVERLAY_SCHEMA_VERSION,
  ATOM_VOCAB_VERSION,
  MANIFEST_FILE,
  OVERLAY_DIR,
  type SidecarFiles,
} from "./sidecar";
import { SEED_ENTRIES } from "./seedEntries";
import { loadOverlay } from "./loader";

const META = { id: "test-sidecar", enriches: "@test/lcp" };

/** Read an on-disk sidecar dir (real files, not the exporter) into a {@link SidecarFiles} map — mirrors `deployablesSurfacing.test.ts`'s `realSidecarFiles`. Test code only; `sidecar.ts` itself stays fs-free. */
function readSidecarFilesFromDisk(root: string): SidecarFiles {
  const files: SidecarFiles = { [MANIFEST_FILE]: readFileSync(join(root, MANIFEST_FILE), "utf8") };
  for (const name of readdirSync(join(root, OVERLAY_DIR))) {
    if (name.endsWith(".json")) files[`${OVERLAY_DIR}/${name}`] = readFileSync(join(root, OVERLAY_DIR, name), "utf8");
  }
  return files;
}

/** The tracked fixture distilled from the real preserved drifted artifact (`world.sidecar-bak-20260727` — untracked, never read by a test). Ships `ms_pattern_a_smoke_charges` in its real two-generations-old drifted form (`for_each` + `add_status "Soft Cover"`, a flat-string `until`) plus three siblings that pass the schema cleanly. */
function driftedFixtureFiles(): SidecarFiles {
  return readSidecarFilesFromDisk(join(import.meta.dir, "../../../../../backend/src/world/fixtures/drifted-sidecar"));
}

/** The SHIPPED `packs/core-rulebook/sidecar` — the pack the app actually loads at boot. */
function shippedCoreSidecarFiles(): SidecarFiles {
  return readSidecarFilesFromDisk(join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar"));
}

// A couple of hand entries spanning keyspaces (an item id + a status name).
const ENTRIES: OverlayEntry[] = [
  { id: "mw_concussion_missiles", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Impaired" }] }] },
  { id: "Lock On", effects: [{ kind: "modifier", mod: { targetAccuracy: 1, consumeOnHit: true } }] },
];

describe("exporter — deterministic + file-per-entity", () => {
  test("export → parse round-trips the entries (sorted by id)", () => {
    const files = exportSidecar(ENTRIES, META);
    const parsed = parseSidecar(files);
    expect(parsed.entries.map((e) => e.id)).toEqual(["Lock On", "mw_concussion_missiles"]);
    expect(parsed.manifest.enriches).toBe("@test/lcp");
    expect(parsed.manifest.formatVersion).toBe(SIDECAR_FORMAT_VERSION);
    expect(parsed.manifest.schemaVersion).toBe(OVERLAY_SCHEMA_VERSION);
    expect(parsed.manifest.atomVocabVersion).toBe(ATOM_VOCAB_VERSION);
    expect(parsed.manifest.dependsOn).toEqual([]);
  });

  test("one overlay/<slug>.json per entity (DH4 file-per-entity)", () => {
    const files = exportSidecar(ENTRIES, META);
    const paths = Object.keys(files).sort();
    expect(paths).toEqual([MANIFEST_FILE, "overlay/lock-on.json", "overlay/mw_concussion_missiles.json"]);
  });

  test("re-export of unchanged input is BYTE-IDENTICAL (the determinism invariant)", () => {
    const a = exportSidecar(ENTRIES, META);
    // Shuffle the input order — determinism must not depend on input ordering.
    const b = exportSidecar([...ENTRIES].reverse(), META);
    expect(b).toEqual(a);
    for (const path of Object.keys(a)) expect(b[path]).toBe(a[path]!);
  });

  test("canonical JSON sorts keys + ends with a newline (stable bytes regardless of key order)", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(canonicalJson({ a: 1 }).endsWith("\n")).toBe(true);
  });

  test("the whole 47-entry SEED corpus round-trips + re-exports byte-identically", () => {
    const files = exportSidecar(SEED_ENTRIES, { id: "seed", enriches: "core" });
    const parsed = parseSidecar(files);
    expect(parsed.entries.length).toBe(SEED_ENTRIES.length);
    // The loaded overlay equals loading the entries directly (same keying).
    const fromSidecar = loadSidecarOverlay({ files }).overlay;
    expect(Object.keys(fromSidecar).sort()).toEqual(Object.keys(loadOverlay(SEED_ENTRIES)).sort());
    // Idempotent re-export.
    expect(exportSidecar(SEED_ENTRIES, { id: "seed", enriches: "core" })).toEqual(files);
  });

  test("slug collisions / duplicate ids throw (never a silent overwrite)", () => {
    const dup: OverlayEntry[] = [
      { id: "mw_x", effects: [] },
      { id: "mw_x", effects: [] },
    ];
    expect(() => exportSidecar(dup, META)).toThrow(/duplicate overlay entry id/);
    expect(slugifyEntityId("Lock On")).toBe("lock-on");
    expect(slugifyEntityId("t_combat_reflexes:1")).toBe("t_combat_reflexes-1");
  });
});

describe("parse — integrity gate", () => {
  test("a manifest/overlay mismatch throws loudly", () => {
    const files = exportSidecar(ENTRIES, META);
    delete files["overlay/lock-on.json"]; // a declared entry with no file
    expect(() => parseSidecar(files)).toThrow(/no overlay\/ file provides it/);
  });

  test("an undeclared stray overlay file throws", () => {
    const files = exportSidecar(ENTRIES, META);
    files["overlay/stray.json"] = canonicalJson({ id: "stray", effects: [] });
    expect(() => parseSidecar(files)).toThrow(/not declared in the manifest/);
  });

  test("a missing manifest.json still throws (structural, not per-entry)", () => {
    const files = exportSidecar(ENTRIES, META);
    delete files[MANIFEST_FILE];
    expect(() => parseSidecar(files)).toThrow(/missing manifest\.json/);
  });

  test("a format-version mismatch still throws (structural, not per-entry)", () => {
    const files = exportSidecar(ENTRIES, META);
    const manifest = JSON.parse(files[MANIFEST_FILE]!) as Record<string, unknown>;
    manifest.formatVersion = 999;
    files[MANIFEST_FILE] = canonicalJson(manifest);
    expect(() => parseSidecar(files)).toThrow(/format version/);
  });

  test("a malformed entry (no string id / no effects array) still throws — it's what makes a REJECTED entry's id recoverable at all", () => {
    const files = exportSidecar(ENTRIES, META);
    files["overlay/lock-on.json"] = canonicalJson({ notAnId: 123 });
    expect(() => parseSidecar(files)).toThrow(/malformed overlay entry/);
  });
});

// ── the per-entry SCHEMA gate on the boot rail ──────────────────────────────────────

describe("parse — per-entry schema gate (world-sidecar-auto-sync Phase 1, decisions/0135)", () => {
  /**
   * One good entry + one entry whose `add_status.until` is a flat string (the exact drifted
   * shape `expiry-matcher-collapse` deleted the transitional bridge for) — hand-injected as a
   * raw file (not via `exportSidecar`, whose `OverlayEntry[]` parameter type wouldn't even let a
   * flat-string `until` compile), then manually declared in the manifest so the INTEGRITY
   * cross-check sees it (mirroring how a real authored pack would already declare a
   * since-invalidated entry).
   */
  function filesWithOneBadEntry(): SidecarFiles {
    const good: OverlayEntry = { id: "mw_good_one", effects: [{ kind: "modifier", mod: { targetAccuracy: 1 } }] };
    const files = exportSidecar([good], META);
    files["overlay/mw_bad_one.json"] = canonicalJson({
      id: "mw_bad_one",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "add_status", status: "Impaired", until: "scene" }], // flat-string `until` — the drift
        },
      ],
    });
    const manifest = JSON.parse(files[MANIFEST_FILE]!) as { entries: string[] };
    manifest.entries = [...manifest.entries, "mw_bad_one"].sort((a, b) => a.localeCompare(b));
    files[MANIFEST_FILE] = canonicalJson(manifest);
    return files;
  }

  test("a schema-bad entry lands in `rejected` with its id + a reason naming the offending field; its good sibling still loads", () => {
    const parsed = parseSidecar(filesWithOneBadEntry());
    expect(parsed.entries.map((e) => e.id)).toEqual(["mw_good_one"]);
    expect(parsed.rejected).toHaveLength(1);
    expect(parsed.rejected[0]!.id).toBe("mw_bad_one");
    expect(parsed.rejected[0]!.reason).toContain("until");
  });

  test("REGRESSION PIN — the manifest cross-check does NOT throw just because a declared entry was schema-rejected (the D3 trap: deriving the integrity check from `entries` alone would re-create a whole-pack throw)", () => {
    expect(() => parseSidecar(filesWithOneBadEntry())).not.toThrow();
  });

  test("the gate is REAL against the tracked drifted fixture (not just a synthetic mutation): `ms_pattern_a_smoke_charges` is rejected citing `until`, its 3 clean siblings still load", () => {
    const parsed = parseSidecar(driftedFixtureFiles());
    const rejectedIds = parsed.rejected.map((r) => r.id);
    expect(rejectedIds).toEqual(["ms_pattern_a_smoke_charges"]);
    const smokeRejection = parsed.rejected.find((r) => r.id === "ms_pattern_a_smoke_charges");
    expect(smokeRejection!.reason).toContain("until");
    // The 3 clean siblings (Argonaut Shield / Power Up / Stasis) still load.
    expect(parsed.entries.map((e) => e.id).sort()).toEqual(["Argonaut Shield", "Power Up", "Stasis"]);
  });

  test("the SHIPPED packs/core-rulebook/sidecar still parses with ZERO rejections — any rejection here is a regression in the gate, not a content problem (the grill measured 123/123 PASS)", () => {
    const parsed = parseSidecar(shippedCoreSidecarFiles());
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries.length).toBeGreaterThan(0);
  });
});

describe("D1/D2 (`granted-movement-allowances`) — `upTo`/`as` on move_self_toward_target survive the REAL sidecar parse path, not just a hand-built TS object interpreted directly", () => {
  test("export → parse round-trips `upTo:true` + `as:\"flying\"` through canonical JSON + the zod gate", () => {
    const entry: OverlayEntry = {
      id: "synthetic_lunge_carrier",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" }],
        },
      ],
    };
    const files = exportSidecar([entry], META);
    // Prove it genuinely went through JSON.stringify/JSON.parse — read the raw file bytes back
    // ourselves (not just trusting `parseSidecar` handed the same in-memory object through).
    const rawFileText = files["overlay/synthetic_lunge_carrier.json"]!;
    expect(rawFileText).toContain('"upTo": true');
    expect(rawFileText).toContain('"as": "flying"');
    const raw = JSON.parse(rawFileText) as { effects: { effect: unknown[] }[] };
    expect(raw.effects[0]!.effect[0]).toEqual({ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" });

    const parsed = parseSidecar(files);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries).toEqual([entry]);
  });

  test("`parseOverlayEntry` accepts `upTo`/`as` off a hand-typed RAW JSON string — the real authoring-time surface, no TS object literal in the loop", () => {
    const raw: unknown = JSON.parse(
      '{"id":"synthetic_lunge_carrier_2","effects":[{"kind":"action","activation":"quick","effect":[{"op":"move_self_toward_target","dist":3,"upTo":true,"as":"flying"}]}]}',
    );
    const gate = parseOverlayEntry(raw);
    expect(gate.success).toBe(true);
    if (gate.success) {
      const action = gate.data.effects[0] as { effect: unknown[] };
      expect(action.effect[0]).toEqual({ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" });
    }
  });

  test("both fields are independently optional — a plain move_self_toward_target (neither field authored) still parses, unchanged", () => {
    const entry: OverlayEntry = {
      id: "plain_mover",
      effects: [{ kind: "action", activation: "protocol", effect: [{ op: "move_self_toward_target", dist: 4, toward: "chosen" }] }],
    };
    const gate = parseOverlayEntry(entry);
    expect(gate.success).toBe(true);
  });

  test("`upTo: false` is REJECTED — only `true` is ever authored (a fixed dist is the ABSENCE of the field, not `upTo:false`)", () => {
    const raw = { id: "bad_upto", effects: [{ kind: "action", activation: "quick", effect: [{ op: "move_self_toward_target", dist: 3, upTo: false }] }] };
    const gate = parseOverlayEntry(raw);
    expect(gate.success).toBe(false);
  });

  test("an unknown `as` value is REJECTED — only the literal \"flying\" is authored", () => {
    const raw = {
      id: "bad_as",
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "move_self_toward_target", dist: 3, as: "swimming" }] }],
    };
    const gate = parseOverlayEntry(raw);
    expect(gate.success).toBe(false);
  });
});

describe("parse — schema output equals raw input (STANDING CONSTRAINT pin, decisions/0135, world-sidecar-auto-sync Phase 2)", () => {
  test("every accepted entry from the SHIPPED pack is structurally IDENTICAL to its raw overlay JSON — zod does no coercion/defaulting/rewriting today", () => {
    // `parseSidecar` pushes zod's OUTPUT (`gate.data`) into `entries`, not the raw parsed JSON —
    // that's only safe because `OverlayEntrySchema` is all `.strict()` with zero `.default()`/
    // `.transform()`/`z.coerce`/`.catch()`/`.preprocess()` (see schema.ts's STANDING CONSTRAINT
    // doc). If one of those combinators is ever added, this test is the thing that catches a
    // schema-authored entry silently diverging from the bytes on disk — a doc constraint made
    // into a failing test rather than trusting nobody violates it.
    const files = shippedCoreSidecarFiles();
    const parsed = parseSidecar(files);
    expect(parsed.rejected).toEqual([]);

    const rawById = new Map<string, unknown>();
    for (const [path, content] of Object.entries(files)) {
      if (path === MANIFEST_FILE) continue;
      const raw = JSON.parse(content) as { id: string };
      rawById.set(raw.id, raw);
    }
    expect(rawById.size).toBe(parsed.entries.length);
    for (const entry of parsed.entries) {
      expect(entry).toEqual(rawById.get(entry.id) as OverlayEntry);
    }
  });
});

/**
 * **Losslessness pin over the SHIPPED pack** (`projects/sidecar-canonical-form-drift.md` D3,
 * `decisions/0165`): an export/parse round-trip of `packs/core-rulebook/sidecar` adds no entry,
 * drops none and alters none. This is the anti-content-loss property, the failure mode of the
 * July 2026 incident in the since-deleted pack-merge verb (fixed in `728d9ed1`), which dropped
 * manifest entries while reporting success.
 *
 * Deliberately NOT byte-identity: `cli/src/packBuild.pin.test.ts` pins the committed sidecar
 * byte-for-byte against a fresh `lvtt pack build`.
 *
 * **What this check does NOT do.** This pins form and structure only. It is weaker than an entry test
 * — an entry test at least pins what was authored; this pins that nothing was lost in transit. It says
 * nothing about RAW faithfulness and would **not** catch the `pg_stealth_hardsuit` class of
 * defect, where an entry shipped missing an entire RAW clause while its entry test stayed
 * green.
 */
function expectRoundTripLossless(files: SidecarFiles): void {
  const parsed = parseSidecar(files);
  expect(parsed.rejected).toEqual([]);
  const { manifest } = parsed;
  const reexport = exportSidecar(parsed.entries, {
    id: manifest.id,
    enriches: manifest.enriches,
    name: manifest.name,
    dependsOn: manifest.dependsOn,
    schemaVersion: manifest.schemaVersion,
    atomVocabVersion: manifest.atomVocabVersion,
  });
  // Same file paths: nothing added, nothing dropped, no entry landing under a different slug.
  expect(Object.keys(reexport).sort()).toEqual(Object.keys(files).sort());
  // Same declared entry list.
  const reManifest = JSON.parse(reexport[MANIFEST_FILE]!) as { entries: string[] };
  expect(reManifest.entries).toEqual(manifest.entries);
  // Every entry deep-equals its counterpart, file by file.
  for (const path of Object.keys(files)) {
    if (path === MANIFEST_FILE) continue;
    expect({ path, entry: JSON.parse(reexport[path]!) }).toEqual({ path, entry: JSON.parse(files[path]!) });
  }
}

describe("shipped pack — export/parse round-trip is LOSSLESS (sidecar-canonical-form-drift D3/D4, decisions/0165)", () => {
  test("re-exporting the SHIPPED packs/core-rulebook/sidecar yields the same files, the same manifest entries, and deep-equal entries", () => {
    expectRoundTripLossless(shippedCoreSidecarFiles());
  });

  test("the pin bites: a shipped overlay file dropped while the manifest still declares it fails, naming the entry", () => {
    const files = { ...shippedCoreSidecarFiles() };
    const dropped = Object.keys(files).find((p) => p !== MANIFEST_FILE)!;
    const droppedId = (JSON.parse(files[dropped]!) as { id: string }).id;
    delete files[dropped];
    expect(() => expectRoundTripLossless(files)).toThrow(droppedId);
  });
});

// ── the overlay-layer missing-content gate ───────────────────────────────────────────

/** A tiny fixture compendium providing one weapon + one talent the sidecar references. */
function fixtureCompendium(): Compendium {
  const pack: Pack = parsePack({
    manifest: { name: "fixture", author: "test", version: "1.0.0" },
    items: {
      weapon: [
        {
          id: "mw_concussion_missiles",
          name: "Concussion Missiles",
          mount: "Auxiliary",
          type: "Missile",
          damage: [{ type: "Explosive", val: "1d6" }],
          range: [{ type: "Range", val: 10 }],
        },
      ],
      talent: [{ id: "t_combat_reflexes", name: "Combat Reflexes", ranks: [{ name: "r1", description: "x" }] }],
    },
  });
  return new Compendium([pack]);
}

describe("missing-content gate (DH1)", () => {
  test("resolves items, intrinsic statuses, actions, and talent-ranks", () => {
    const compendium = fixtureCompendium();
    const entries: OverlayEntry[] = [
      { id: "mw_concussion_missiles", effects: [] }, // compendium item
      { id: "Impaired", effects: [] }, // intrinsic status
      { id: "Lock On", effects: [] }, // intrinsic status (with a space)
      { id: "act_invade", effects: [] }, // intrinsic action
      { id: "t_combat_reflexes:1", effects: [] }, // talent-rank whose base resolves
    ];
    expect(validateSidecarContent(entries, compendium)).toEqual([]);
    expect(() => requireSidecarContent(entries, compendium)).not.toThrow();
  });

  test("fails LOUDLY on an unknown item id", () => {
    const compendium = fixtureCompendium();
    const entries: OverlayEntry[] = [{ id: "mw_does_not_exist", effects: [] }];
    const missing = validateSidecarContent(entries, compendium);
    expect(missing.map((m) => m.id)).toEqual(["mw_does_not_exist"]);
    expect(() => requireSidecarContent(entries, compendium)).toThrow(MissingOverlayContentError);
  });

  test("fails on a talent-rank whose base talent is absent", () => {
    const compendium = fixtureCompendium();
    const missing = validateSidecarContent([{ id: "t_unknown_talent:2", effects: [] }], compendium);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.reason).toContain("no loaded pack provides talent");
  });

  test("resolves a frame-trait id (ll0-dsl-primitives-2 Phase G.2, everest_initiative/everest_replaceable_parts) — the regression this session's world-boot failure caught", () => {
    // Real core compendium (the fixture above carries no `frame` items at all) — proves against
    // the ACTUAL Everest frame data, not a synthetic stand-in, mirroring spawn.ts's own
    // freezeFrameTraitEffectIds convention exactly (this is the id it produces).
    const compendium = loadCoreCompendium();
    const entries: OverlayEntry[] = [
      { id: "everest_initiative", effects: [] },
      { id: "everest_replaceable_parts", effects: [] },
    ];
    expect(validateSidecarContent(entries, compendium)).toEqual([]);
    expect(() => requireSidecarContent(entries, compendium)).not.toThrow();
  });

  test("fails on an item-shaped id that resolves to no frame trait either (a stale/typo'd frame-trait id)", () => {
    const compendium = loadCoreCompendium();
    const missing = validateSidecarContent([{ id: "everest_not_a_real_trait", effects: [] }], compendium);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.reason).toContain("no loaded pack provides this id");
  });

  test("resolves a CORE-SYSTEM id (ll0-dsl-primitives-2 Phase G.3, everest_hyperspec_fuel_injector/_boost) — mirrors G.2's frame-trait regression, this time off `core_system` rather than `traits[]`", () => {
    // Real core compendium, proving against the ACTUAL Everest `core_system` data — the same
    // "this is exactly the id spawn.ts's freeze produces" discipline the frame-trait test above
    // pins. Without `resolvesAsFrameTrait` reading the widened `frameEffectEntries` union (not
    // just `frameTraitEffectEntries`), these two ids would be classified unresolvable and
    // silently skipped at world-boot the same way the frame-trait gap once did. (That gap
    // originally dropped the WHOLE core-rulebook sidecar; since `decisions/0135`'s 2026-09-03
    // amendment the blast radius is the two entries themselves — narrower, but still silently
    // absent from play, so this check matters exactly as much as it did.)
    const compendium = loadCoreCompendium();
    const entries: OverlayEntry[] = [
      { id: "everest_hyperspec_fuel_injector", effects: [] },
      { id: "everest_hyperspec_fuel_injector_boost", effects: [] },
    ];
    expect(validateSidecarContent(entries, compendium)).toEqual([]);
    expect(() => requireSidecarContent(entries, compendium)).not.toThrow();
  });

  test("fails on an item-shaped id that resolves to no core-system entry either (a stale/typo'd core-system id)", () => {
    const compendium = loadCoreCompendium();
    const missing = validateSidecarContent([{ id: "everest_not_a_real_core_system", effects: [] }], compendium);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.reason).toContain("no loaded pack provides this id");
  });

  test("loadSidecarOverlay runs the gate when a compendium is passed", () => {
    const compendium = fixtureCompendium();
    const goodFiles = exportSidecar([{ id: "mw_concussion_missiles", effects: [] }], META);
    expect(() => loadSidecarOverlay({ files: goodFiles, compendium })).not.toThrow();
    const badFiles = exportSidecar([{ id: "mw_ghost", effects: [] }], META);
    expect(() => loadSidecarOverlay({ files: badFiles, compendium })).toThrow(MissingOverlayContentError);
  });
});

// ── the per-entry unresolvable-skip partition (D2, decisions/0135 2026-09-03 amendment) ──

/** The real, on-disk NPC v3 fixture `.lcp` that pairs with the shipped `npcf_*` sidecar entries. */
const V3_LCP_PATH = join(import.meta.dir, "../../../../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

/**
 * The `npcf_*` ids the shipped `packs/core-rulebook/sidecar` declares, derived from its
 * `manifest.json` so a new NPC feature entry needs no edit here (roadmap
 * `npcf-id-list-single-source`). A display-name status an NPC entry plants, such as
 * `"Crush Targeting Target"` or `"Sniper's Mark"`, carries no `npcf_` prefix and resolves against the base packs, so it is not in this set.
 */
const SHIPPED_NPCF_IDS = (
  JSON.parse(readFileSync(join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar", MANIFEST_FILE), "utf8")) as {
    entries: string[];
  }
).entries
  .filter((id) => id.startsWith("npcf_"))
  .sort();

describe("partitionSidecarContent (D2, decisions/0135 2026-09-03 amendment) — per-entry unresolvable skip", () => {
  test("a hand-built set: two entries resolve, one npcf_ id lands in unresolvable naming the NPC pack family", () => {
    const compendium = loadCoreCompendium();
    const entries: OverlayEntry[] = [
      { id: "Impaired", effects: [] }, // intrinsic status — resolves
      { id: "everest_initiative", effects: [] }, // real frame-trait id — resolves
      { id: "npcf_prowl_specter", effects: [] }, // no loaded pack provides this — unresolvable
    ];
    const { resolved, unresolvable } = partitionSidecarContent(entries, compendium);
    expect(resolved.map((e) => e.id)).toEqual(["Impaired", "everest_initiative"]);
    expect(unresolvable).toHaveLength(1);
    expect(unresolvable[0]!.id).toBe("npcf_prowl_specter");
    expect(unresolvable[0]!.reason).toContain("an NPC content pack (.lcp)");
  });

  test("the SHIPPED pack partitions with zero unresolvable against base + the NPC v3 fixture, and with exactly the manifest's npcf_* ids against base alone", () => {
    const files = shippedCoreSidecarFiles();
    const parsed = parseSidecar(files);
    expect(parsed.rejected).toEqual([]);
    expect(SHIPPED_NPCF_IDS.length, "the derived npcf_* set is non-empty, so the equality below is not vacuous").toBeGreaterThan(0);

    const withNpcPack = new Compendium([...loadBasePacks(), loadPackFromZip(new Uint8Array(readFileSync(V3_LCP_PATH)))]);
    const { resolved: resolvedWithPack, unresolvable: unresolvableWithPack } = partitionSidecarContent(
      parsed.entries,
      withNpcPack,
    );
    expect(unresolvableWithPack).toEqual([]);
    expect(resolvedWithPack).toHaveLength(parsed.entries.length);

    const baseOnly = loadCoreCompendium();
    const { resolved: resolvedBaseOnly, unresolvable: unresolvableBaseOnly } = partitionSidecarContent(
      parsed.entries,
      baseOnly,
    );
    expect(unresolvableBaseOnly.map((m) => m.id).sort()).toEqual(SHIPPED_NPCF_IDS);
    expect(resolvedBaseOnly).toHaveLength(parsed.entries.length - SHIPPED_NPCF_IDS.length);
  });
});
