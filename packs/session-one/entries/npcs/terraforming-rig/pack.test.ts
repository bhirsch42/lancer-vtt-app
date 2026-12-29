/**
 * The `session-one` pack's standing regression — the half of the spawn proof that runs in
 * `bun run test`.
 *
 * `cli/proofs/session-one-spawn.test.ts` is the full end-to-end acceptance (build → world →
 * boot → `lvtt encounter add --npc` → a Size 4 rig on the authoritative board, with a
 * control). This file is the fast unit half: it drives the SAME two production readers the server's boot path uses
 * — `parsePack` for the GM content and `parseSidecar` for the engine-logic overlay —
 * straight against the tracked source in `content/` and `sidecar/`.
 *
 * It deliberately does NOT read the built `session-one.lcp`. That archive is a gitignored
 * build artifact, so a test that depended on it would either be order-dependent on the
 * build or silently skip when it's absent. `content/` is the source of truth; the build's
 * own round-trip check (`scripts/build-lcp.ts`) covers the zip layer.
 *
 * Imports are by PACKAGE NAME only — never a relative path reaching out of this pack —
 * so the dir stays extractable to a standalone pack repo (the discipline rule in
 * `packs/core-rulebook/README.md`).
 */
import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parsePack, type RawPack } from "@lancer-vtt/compendium";
import { parseSidecar, type SidecarFiles } from "@lancer-vtt/rules";

const PACK_DIR = join(import.meta.dir, "..", "..", "..");
const CONTENT_DIR = join(PACK_DIR, "content");
const SIDECAR_DIR = join(PACK_DIR, "sidecar");

const CLASS_ID = "npcc_terraforming_rig";
const TREADS_ID = "npcf_terraforming_treads";
const UNARMED_ID = "npcf_unarmed_plant";

/**
 * The status name the engine keys the rig's pass-through + bulldoze behaviour on
 * (`classifyOccupant`'s Terraforming arm). It is a plain string on both sides — this pack
 * grants it, the engine reads it — so pinning the literal here is what stops a rename
 * on the content side from silently detaching the engine's marker.
 */
const MARKER_STATUS = "Terraforming";

async function loadRawPack(): Promise<RawPack> {
  const read = async (file: string): Promise<unknown> =>
    JSON.parse(await Bun.file(join(CONTENT_DIR, file)).text());
  return {
    manifest: await read("lcp_manifest.json"),
    items: {
      npc_class: await read("npc_classes.json"),
      npc_feature: await read("npc_features.json"),
    },
  };
}

async function loadSidecarFiles(): Promise<SidecarFiles> {
  const files: SidecarFiles = {
    "manifest.json": await Bun.file(join(SIDECAR_DIR, "manifest.json")).text(),
  };
  for (const name of await readdir(join(SIDECAR_DIR, "overlay"))) {
    if (!name.endsWith(".json")) continue;
    files[`overlay/${name}`] = await Bun.file(join(SIDECAR_DIR, "overlay", name)).text();
  }
  return files;
}

describe("packs/session-one — the GM content pack", () => {
  test("content/ parses through the production parsePack", async () => {
    const pack = parsePack(await loadRawPack());
    expect(pack.id).toBe("Session One@0.1.0");
    expect(pack.items.npc_class).toHaveLength(1);
    expect(pack.items.npc_feature).toHaveLength(3);
  });

  test("the terraforming rig is Size 4 at every tier", async () => {
    const pack = parsePack(await loadRawPack());
    const rig = pack.items.npc_class?.find((c) => c.id === CLASS_ID);
    expect(rig).toBeDefined();
    // Size is the load-bearing stat for this whole encounter — the swept footprint the
    // bulldoze clears is derived from it. A scalar (not a per-tier array) means it can
    // never vary by tier, which is what "always Size 4" has to mean.
    expect((rig as { stats?: { size?: unknown } }).stats?.size).toBe(4);
  });

  test("the rig is weaponless and heatless by construction", async () => {
    const pack = parsePack(await loadRawPack());
    const rig = pack.items.npc_class?.find((c) => c.id === CLASS_ID) as {
      stats?: Record<string, unknown>;
      base_features?: string[];
      role?: string;
    };
    // heatcap 0 is what makes `spawnNpc` omit `base.maxHeat` entirely (a machine with no
    // heat track), rather than give it a zero-capacity one.
    expect(rig.stats?.heatcap).toBe(0);
    // `role` must NOT be "biological" — that string is a live spawn-time switch that
    // attaches the Biological tech-immunity status and converts destruction to a corpse.
    expect(rig.role?.toLowerCase()).not.toBe("biological");
    // Every declared base feature must actually exist in the same pack, or `spawnNpc`
    // silently SKIPS the unresolved id rather than failing.
    const featureIds = new Set((pack.items.npc_feature ?? []).map((f) => f.id));
    for (const id of rig.base_features ?? []) expect(featureIds).toContain(id);
    expect(rig.base_features).toContain(TREADS_ID);
  });

  test("the treads feature is System-typed — this is REACHABILITY, not cosmetics", async () => {
    const pack = parsePack(await loadRawPack());
    const treads = pack.items.npc_feature?.find((f) => f.id === TREADS_ID) as {
      type?: string;
      tags?: { id: string }[];
    };

    // The single most fragile fact in this pack, and it looks like a cosmetic label.
    //
    // `base.npcFeatures` is DISPLAY-ONLY — no overlay gather reads it. The only id-source a
    // spawned NPC populates that the handler gather ever walks is `base.equippedSystems[].id`
    // (`loader.ts`'s SYSTEM_VECTOR), and `spawnNpc` freezes a feature in there ONLY when
    // `f.type === "System"` — an exact, case-sensitive match.
    //
    // So typing this "Trait" (the intuitive choice for a passive ability, and what it was
    // originally) makes the sidecar entry UNREACHABLE: it loads, it validates, and it never
    // fires. That failure is completely silent — `overlay validate` exits 0 either way,
    // because its reachability lint has no arm for `npcf_*` ids at all.
    //
    // Measured, not assumed: with "Trait" the rig started its turn with `statuses: []`; with
    // "System" it carries the marker. Do not "tidy" this back to Trait.
    expect(treads?.type).toBe("System");

    // Indestructible so System Trauma can never destroy the treads and take the marker dark
    // while the rig is still alive — SYSTEM_VECTOR skips a destroyed system, so without this
    // a lucky structure roll silently switches the bulldoze off with no feedback at the
    // table. The rig's loss condition is meant to be binary: working, or destroyed.
    expect(treads?.tags?.some((t) => t.id === "tg_indestructible")).toBe(true);
  });
});

describe("packs/session-one — the engine-logic sidecar", () => {
  test("sidecar/ parses cleanly with no rejected entries", async () => {
    const { entries, rejected } = parseSidecar(await loadSidecarFiles());
    // A per-entry schema rejection does NOT fail the pack — it is logged and the entry is
    // dropped, so the overlay would ship silently short. Assert zero, not "some loaded".
    expect(rejected).toEqual([]);
    expect(entries.map((e) => e.id).sort()).toEqual([TREADS_ID, UNARMED_ID]);
  });

  test("the treads entry grants the engine's marker status at turn start, once", async () => {
    const { entries } = parseSidecar(await loadSidecarFiles());
    const treads = entries.find((e) => e.id === TREADS_ID);
    expect(treads).toBeDefined();
    expect(treads!.effects).toHaveLength(1);

    const clause = treads!.effects[0] as {
      kind: string;
      on: string;
      match?: { family?: string; edge?: string };
      condition?: unknown;
      effect: { op: string; status?: string; target?: string; until?: { kind?: string } }[];
    };
    expect(clause.kind).toBe("triggered");
    expect(clause.on).toBe("start_turn");
    expect(clause.match).toBeUndefined();

    // The re-application guard. Without it the clause re-adds an already-present status
    // every single turn; with it the grant is a one-shot that also self-heals if a GM
    // clears the status by hand.
    expect(clause.condition).toEqual({
      op: "not",
      pred: { op: "has_status", who: "self", status: MARKER_STATUS },
    });

    expect(clause.effect).toEqual([
      { op: "add_status", status: MARKER_STATUS, target: "self", until: { kind: "until_removed" } },
    ]);
  });

  test("the Unarmed entry is one carrier-self `cannotAttack` modifier on a Trait", async () => {
    const pack = parsePack(await loadRawPack());
    const unarmed = pack.items.npc_feature?.find((f) => f.id === UNARMED_ID) as { type?: string };
    // A Trait rides `npcFeatureEffectIds` → the pilot-effect vector, which the wide fold behind
    // `cannotMakeAttacks` walks. Unlike the treads, System would ALSO reach it (SYSTEM_VECTOR is
    // in the same fold) — but System Trauma could then destroy it and re-arm the rig.
    expect(unarmed?.type).toBe("Trait");
    const { entries } = parseSidecar(await loadSidecarFiles());
    const entry = entries.find((e) => e.id === UNARMED_ID);
    expect(entry?.effects).toEqual([{ kind: "modifier", mod: { cannotAttack: true } }]);
  });

  test("the manifest's declared entries match the overlay/ dir exactly", async () => {
    const files = await loadSidecarFiles();
    const manifest = JSON.parse(files["manifest.json"]!) as { entries: string[]; formatVersion: number };
    const overlayIds = Object.keys(files)
      .filter((p) => p.startsWith("overlay/"))
      .map((p) => JSON.parse(files[p]!).id as string)
      .sort();
    // parseSidecar throws a PACK-LEVEL error on either direction of mismatch, which drops
    // the ENTIRE sidecar rather than one entry — the failure mode worth a dedicated test.
    expect([...manifest.entries].sort()).toEqual(overlayIds);
    expect(manifest.formatVersion).toBe(1);
  });
});
