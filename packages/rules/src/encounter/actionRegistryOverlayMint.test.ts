/**
 * The shared granted-action mint
 * gap is closed at ENUMERATE TIME (`enumerateActions`, `actionRegistry.ts`), not at the freeze:
 * `freezeActionIds` only ever mints a granted id when the compendium record itself carries an
 * `actions[]`/`deployables[]` entry, so a system whose overlay authors a `kind:"action"` clause but
 * whose compendium record has NEITHER array (`ms_custom_paint_job` — Custom Paint Job, GMS,
 * fielded by Fire Horse) freezes nothing and never reaches the bar. `enumerateActions` now unions
 * the frozen `base.affordances` with ids derived from the overlay's own authored clause count for
 * every system this combatant's `base.equippedSystems` actually carries.
 *
 * ALL real `spawnMech` over the real core compendium AND the real shipped `packs/core-rulebook`
 * sidecar, merged the way `WorldRooms.boot` merges it (mirrors `pilotGearVectorMove.test.ts` /
 * `tgAccurateRealSpawn.test.ts`) — never a hand-built `Combatant`, never a hand-built overlay entry,
 * never a synthetic `equippedSystems` (the freeze derives it from `loadout.systems`, same as any
 * other test in this suite that constructs a `PilotData` fixture).
 *
 * Four things this file proves, in order:
 *   1. **The positive** — a real mech equipping Custom Paint Job gets a real, named, resolvable row
 *      (`ms_custom_paint_job:0`, name "Custom Paint Job", cost "Reaction" off the authored clause's
 *      `activation`) instead of the raw-id `"ms_custom_paint_job:0"` / `"Granted"` dead-affordance
 *      fallback the un-fixed code produces.
 *   2. **Scoping** — a real mech that does NOT equip Custom Paint Job (equips a different system
 *      instead, Active Camouflage) gets no such row at all.
 *   3. **Dedupe** — Active Camouflage, which HAS a compendium `actions[]` entry AND an authored
 *      overlay clause at the same index, gets exactly ONE row for it — the union must not double-mint
 *      alongside the frozen mint (the exact duplicate-row shape this codebase has already
 *      shipped once).
 *   4. **The `:N` offset pin** — Pattern-A Smoke Charges (the both-arrays worked
 *      example) mints the identical two-id set `{:0, :1}` before and after this change; the union
 *      must not shift or duplicate a real multi-affordance carrier's ids.
 *   5. **The destroyed-system filter** — an equipped-but-destroyed Custom Paint Job gets no row,
 *      same as any other destroyed system's granted action.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, destroyedItemResourceKey, type PilotData } from "@lancer-vtt/domain";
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
const PAINT_JOB = "ms_custom_paint_job";
const CAMO = "ms_active_camouflage";
const SMOKE = "ms_pattern_a_smoke_charges";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors pilotGearVectorMove.test.ts / tgAccurateRealSpawn.test.ts) ──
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

/** A real level-2 GMS Everest pilot equipping exactly `systems` — mirrors `pilotGearVectorMove.test.ts`'s `gearPilot`. */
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

describe("Phase 4.1 positive — a real Custom-Paint-Job-carrying mech gets a real, named, resolvable row", () => {
  test("the row is NOT the raw-id dead-affordance fallback: real name, real cost off the authored clause's activation, resolvable", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // The freeze mints NOTHING for it (no compendium `actions[]`/`deployables[]` — the whole point
    // of the gap) — the row exists ONLY because of the enumerate-time union.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain(`${PAINT_JOB}:0`);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const row = rows.find((row) => row.id === `${PAINT_JOB}:0`);
    expect(row).toBeDefined();
    expect(row?.name).toBe("Custom Paint Job");
    expect(row?.cost).toBe("Reaction");
    expect(row?.route).toBe("reaction");
    expect(row?.resolvable).toBe(true);
    expect(row?.category).toBe("GRANTED");
  });
});

describe("Phase 4.1 scoping — a real mech that does NOT equip Custom Paint Job gets no such row", () => {
  test("a mech equipping a DIFFERENT system (Active Camouflage) shows no ms_custom_paint_job row at all", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [CAMO]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const paintJobRows = rows.filter((row) => row.id === `${PAINT_JOB}:0` || row.id.startsWith(`${PAINT_JOB}:`));
    expect(paintJobRows).toEqual([]);
  });
});

describe("Phase 4.1 dedupe — a compendium-actions[]-bearing system does not double-mint", () => {
  test("Active Camouflage (real compendium actions[0], real authored overlay clause at index 0) shows EXACTLY ONE row for :0, not two", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [CAMO]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // The freeze DOES mint it (compendium actions.length === 1) — the frozen list already covers it.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).toEqual([`${CAMO}:0`]);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const camoRows = rows.filter((row) => row.id === `${CAMO}:0`);
    expect(camoRows).toHaveLength(1);
    // And it resolves through the ORIGINAL `lookupGranted` compendium-name path, not the new
    // overlay-only fallback — the compendium's own action name, not the item's bare name.
    expect(camoRows[0]?.resolvable).toBe(true);
  });
});

describe("Phase 4.1 offset pin (`decisions/0123`) — a real both-arrays multi-affordance carrier's id set is unchanged", () => {
  test("Pattern-A Smoke Charges mints the identical {:0, :1} set, byte-identical to before this project", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [SMOKE]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // Frozen already covers both (1 actions[] entry offset-0, 1 deployables[] entry offset-1).
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).toEqual([`${SMOKE}:0`, `${SMOKE}:1`]);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const smokeRowIds = rows.filter((row) => row.id.startsWith(`${SMOKE}:`)).map((row) => row.id).sort();
    // Exactly the two pre-existing ids, no third id, no duplicate — the union must not touch a
    // carrier the frozen mint already fully covers.
    expect(smokeRowIds).toEqual([`${SMOKE}:0`, `${SMOKE}:1`]);
  });
});

describe("Phase 4.1 respects the destroyed-system filter", () => {
  test("a destroyed Custom Paint Job mints no row, same as any other destroyed system's granted action", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const instanceId = r.value.base.equippedSystems?.find((s) => s.id === PAINT_JOB)?.instanceId;
    expect(instanceId).toBeDefined();
    const destroyed = {
      ...r.value,
      current: { ...r.value.current, resources: { [destroyedItemResourceKey(instanceId!)]: 1 } },
    };
    const rows = enumerateActions({ combatant: destroyed, compendium, overlay: MERGED });
    const paintJobRows = rows.filter((row) => row.id.startsWith(`${PAINT_JOB}:`));
    expect(paintJobRows).toEqual([]);
    // Sanity: the SAME mech, undamaged, DOES show the row — proves the filter is what's excluding
    // it, not some other property of this fixture.
    const liveRows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    expect(liveRows.some((row) => row.id === `${PAINT_JOB}:0`)).toBe(true);
  });
});
