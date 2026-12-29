/**
 * `ms_comp_con_class_assistant_unit`'s real compendium `actions[0]` ("Engage COMP/CON") must not
 * mint a GRANTED duplicate of the already-live, always-co-gated core `engage_compcon` row
 * (`mechActions.ts`'s `MECH_ACTIONS`, wired end to end to `request_engage_compcon`). Unsuppressed,
 * `enumerateActions` shows BOTH for a real spawned carrier: the live core row AND a permanently
 * inert `ms_comp_con_class_assistant_unit:0` granted row — its overlay ships `effects: []` (see its
 * retired entry file, `git show 4a83ea50:packs/core-rulebook/entries/systems/ms_comp_con_class_assistant_unit/candidate.json`), so `resolvable` is always false and pressing it could never do anything. Two
 * rows in one QUICK column, one dead. `actionRegistry.ts`'s `CANONICAL_DUPLICATE_GRANTED_ITEM_IDS`
 * suppresses the granted copy by item id.
 *
 * ALL real `spawnMech` over the real core compendium AND the real shipped `packs/core-rulebook`
 * sidecar (mirrors `actionRegistryOverlayMint.test.ts`'s discipline) — never a hand-built
 * `Combatant`, never a synthetic `equippedSystems`.
 *
 * Two things proved:
 *   1. **The suppression** — a real mech equipping the COMP/CON-class system shows the live core
 *      `engage_compcon` row but NO `ms_comp_con_class_assistant_unit:0` granted row (and the
 *      freeze IS confirmed to have minted the composite id in the first place, so this is a real
 *      suppression, not an accident of nothing being frozen).
 *   2. **Scoped, not a blanket granted-row wipe** — the SAME mech, equipped alongside a real,
 *      genuinely different granted-row system (`ms_custom_paint_job`), still shows THAT system's
 *      row untouched — proving the suppression targets the one canonical-duplicate item id, not
 *      "no granted rows for a comp/con carrier."
 */
import { describe, expect, test } from "bun:test";
import { grantedAffordanceKeys } from "@lancer-vtt/domain";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { PilotData } from "@lancer-vtt/domain";
import { enumerateActions } from "./actionRegistry";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { spawnMech } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const COMPCON = "ms_comp_con_class_assistant_unit";
const PAINT_JOB = "ms_custom_paint_job";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors actionRegistryOverlayMint.test.ts) ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A real level-2 GMS Everest pilot equipping exactly `systems` — mirrors `actionRegistryOverlayMint.test.ts`'s `mechPilot`. */
function mechPilot(id: string, systems: string[]): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

describe("Phase 6.3 — the canonical granted duplicate is suppressed, the live core row survives", () => {
  test("a real COMP/CON-class carrier shows the live core row and NO granted duplicate", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [COMPCON]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // The freeze DOES mint the composite id (compendium actions.length === 1) — confirming the
    // duplicate really exists at the frozen layer and the suppression is an enumerate-time one,
    // not an accident of nothing being frozen in the first place.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).toContain(`${COMPCON}:0`);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const coreEngage = rows.find((row) => row.source === "core" && row.id === "engage_compcon");
    expect(coreEngage).toBeDefined();
    expect(coreEngage?.route).toBe("reducer");
    const grantedDuplicate = rows.filter((row) => row.id === `${COMPCON}:0` || row.id.startsWith(`${COMPCON}:`));
    expect(grantedDuplicate).toEqual([]);
  });

  test("scoped: a DIFFERENT granted-row system fielded alongside it is untouched", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [COMPCON, PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const paintJobRow = rows.find((row) => row.id === `${PAINT_JOB}:0`);
    expect(paintJobRow).toBeDefined();
    expect(paintJobRow?.name).toBe("Custom Paint Job");
    const grantedDuplicate = rows.filter((row) => row.id === `${COMPCON}:0`);
    expect(grantedDuplicate).toEqual([]);
  });
});
