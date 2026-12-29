/**
 * The placement-independent core of carrier ownership:
 * {@link carriedGrantedActionIds}/{@link legalActivateActionIds}/{@link isActivateActionCarried}
 * (`economy.ts`), extracted so `enumerateActions` and the `request_activate` wall consume ONE
 * derivation, never two restatements. This file proves the derivation itself, over REAL spawns
 * only (`spawnMech`/`spawnPilot` + `loadCoreCompendium()` + the shipped sidecar overlay, mirroring
 * `pilotGearVectorMove.test.ts`/`actionRegistryOverlayMint.test.ts` — never a hand-built `base`,
 * because a fixture-injected affordance table proves function, not reach).
 *
 * Six things this file proves, each negative paired with a real positive so a broken mechanism
 * can't pass silently:
 *   1. **Pilot gear (frozen `base.affordances`, composite-only)** — a pilot genuinely carrying `pg_patch`
 *      has it in the set, in BOTH bare and composite membership form; a mech whose pilot carries no
 *      gear does not, in either form.
 *   2. **The enumerate-time overlay mint (Custom Paint Job) — the landmine, pinned green.** A
 *      mech equipping Custom Paint Job never freezes `ms_custom_paint_job:0` into `base.affordances`
 *      (the whole reason the union exists) — proving the derivation reads the SAME live
 *      overlay-mint `enumerateActions` does, not the frozen table alone, which would wrongly reject
 *      this real carrier. A frame without the system excludes it.
 *   3. **A destroyed system's actions drop out of the carried set** — inside the shared derivation,
 *      not left as a display-only filter (`carriedGrantedActionIds`'s own doc explains why).
 *   4. **The canonical-duplicate suppression stays bar-only.** `ms_comp_con_class_assistant_unit`'s
 *      granted row is hidden from `enumerateActions` (a display dedup against the live core row),
 *      but the combatant genuinely carries the system and its composite id is genuinely frozen —
 *      the carried set (the wall's source) still contains it, on purpose.
 *   5. **One-source cross-check** — for two independent real spawns, the carried set (minus the one
 *      documented canonical-duplicate exception) is EXACTLY the granted row id set `enumerateActions`
 *      renders — proving the extraction didn't leave two restatements that can drift apart.
 *   6. **`legalActivateActionIds`'s `(state, actorId)` wrapper** — reads the same answer via a real
 *      `EncounterState` lookup, and an unknown actor id degrades to the empty set rather than
 *      throwing.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, findAffordance, applyEncounter, destroyedItemResourceKey, emptyEncounter, hexCell, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { enumerateActions } from "./actionRegistry";
import { refereeIntent, type GenericResolutionIntent, type RefereeIntentCtx } from "./referee/refereeIntent";
import {
  carriedBuiltinActivateIds,
  carriedCoreActionIds,
  carriedGrantedActionIds,
  carriedPilotFrameActionIds,
  checkActivateSiteRange,
  checkGrantedActionLegality,
  isActivateActionCarried,
  isActivateActionLegal,
  legalActivateActionIds,
} from "./economy";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { spawnMech, spawnNpc, spawnPilot, type NpcClassBlock } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.) Reuses the same
// fixture bytes the file's own `npcCompendium` (below) loads separately for real NPC spawns —
// merging it here too is harmless for the mech-spawning tests, which never read NPC content.
const V3_LCP = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const BLACKBEARD = "mf_blackbeard";
const PATCH = "pg_patch";
const PAINT_JOB = "ms_custom_paint_job";
const TYPE_I_FLIGHT = "ms_type_i_flight_system";
const COMPCON = "ms_comp_con_class_assistant_unit";
const T_LEADER_1 = "t_leader:1";
const CB_OVERPOWER = "cb_overpower_caliber";
const EVEREST_INITIATIVE = "everest_initiative";
const EVEREST_FUEL_INJECTOR = "everest_hyperspec_fuel_injector";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors pilotGearVectorMove.test.ts / actionRegistryOverlayMint.test.ts) ──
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

/** A real level-2 GMS Everest pilot carrying exactly `gear` — mirrors `pilotGearVectorMove.test.ts`'s `gearPilot`. */
function gearPilot(id: string, gear: string[]): PilotData {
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
    gear,
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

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

/** A real level-2 GMS Everest pilot carrying exactly `talents`/`coreBonuses`. */
function talentedPilot(id: string, talents: Record<string, number>, coreBonuses: string[]): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents,
    licenses: [],
    coreBonuses,
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

/** A real level-2 GMS pilot on `frameId`, no gear/systems/talents — for the frame-trait/core-system pair. */
function framePilot(id: string, frameId: string): PilotData {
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
        frameId,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

/**
 * A single real level-2 GMS Everest pilot carrying ONE of every class this derivation touches at
 * once — the shared fixture for the bar/wall drift pin below, built to make that pin non-vacuous
 * across every source `enumerateActions`/`isActivateActionLegal` compose, not just one axis at a
 * time like the per-class helpers above: `ms_comp_con_class_assistant_unit` (the
 * canonical-duplicate item — carried, bar-suppressed), `ms_custom_paint_job` (the landmine —
 * carried, overlay-mint only, no frozen affordance record and no `actionRanges` entry),
 * `t_leader` rank 1 (a pilot-effect action), `cb_overpower_caliber` (a core-bonus action) — plus
 * the Everest frame's own `everest_initiative`/`everest_hyperspec_fuel_injector*` traits
 * (automatic, any Everest mech) and every core action a mech carries (automatic, any mech).
 */
function comprehensivePilot(id: string): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: { t_leader: 1 },
    licenses: [],
    coreBonuses: [CB_OVERPOWER],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [COMPCON, PAINT_JOB] }],
      },
    ],
    owner: "actor-1",
  };
}

/**
 * The real Massif NPC fixture (`spawn.test.ts`'s own pattern — `loadCoreCompendium()` ships zero
 * NPC classes, "the official NPC `.lcp` is paywalled with the Core Rulebook" — so a REAL npc-kind
 * spawn for this project comes from this fixture zip, not a hand-built `NpcClassBlock`).
 */
const NPC_FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
const npcPack = loadPackFromZip(new Uint8Array(readFileSync(join(NPC_FIXTURES, "lancer-npc-data-v3.lcp"))));
const npcCompendium = new Compendium([npcPack]);
const aceClass = (npcPack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;

/**
 * `enumerateActions`' `granted` array (the `carried` set this file tests) is NOT the only
 * contributor to `source: "granted"` rows on the bar — a SEPARATE, untouched union
 * (`pilotEffects`, `actionRegistry.ts`) also tags `pilotEffectIds`/`frameEffectIds`-derived rows
 * (talent ranks, core bonuses, frame traits/core-systems like `everest_initiative`) as `"granted"`.
 * A mech always carries frame-trait/core-system ids regardless of loadout, so a naive
 * `source === "granted"` comparison against the `carried` set would spuriously "fail" on every real
 * mech — not a defect in the extraction, but the genuine boundary between the two vectors.
 * Subtract that vector before comparing.
 */
function phase2GrantedIds(combatant: Combatant): Set<string> {
  return new Set([...(combatant.base.pilotEffectIds ?? []), ...(combatant.base.frameEffectIds ?? [])]);
}

function arena(...cs: Combatant[]) {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("1. pilot gear — frozen base.affordances, composite-only", () => {
  test("a real spawnPilot carrying pg_patch: the set contains pg_patch:0, membership passes BOTH bare and composite queries", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedGrantedActionIds(r.value, MERGED);
    expect(carried.has(`${PATCH}:0`)).toBe(true);
    expect(isActivateActionCarried(carried, PATCH)).toBe(true); // bare query
    expect(isActivateActionCarried(carried, `${PATCH}:0`)).toBe(true); // composite query
  });

  test("PAIRED NEGATIVE: a real spawnMech whose pilot carries no gear: the set excludes pg_patch, membership rejects BOTH forms", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedGrantedActionIds(r.value, MERGED);
    expect(carried.has(`${PATCH}:0`)).toBe(false);
    expect(isActivateActionCarried(carried, PATCH)).toBe(false);
    expect(isActivateActionCarried(carried, `${PATCH}:0`)).toBe(false);
  });
});

describe("2. the enumerate-time overlay mint (Custom Paint Job) — the P1 landmine, pinned green", () => {
  test("a real mech equipping Custom Paint Job: NOT frozen into base.affordances, but IS in the carried set (bare and composite membership both pass)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // Confirms the landmine is real: a wall built from base.affordances alone would miss this id.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain(`${PAINT_JOB}:0`);
    const carried = carriedGrantedActionIds(r.value, MERGED);
    expect(carried.has(`${PAINT_JOB}:0`)).toBe(true);
    expect(isActivateActionCarried(carried, PAINT_JOB)).toBe(true);
    expect(isActivateActionCarried(carried, `${PAINT_JOB}:0`)).toBe(true);
  });

  test("PAIRED NEGATIVE: the same frame WITHOUT Custom Paint Job excludes it entirely", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedGrantedActionIds(r.value, MERGED);
    expect(carried.has(`${PAINT_JOB}:0`)).toBe(false);
    expect(isActivateActionCarried(carried, PAINT_JOB)).toBe(false);
  });
});

describe("3. a destroyed system's actions drop out of the carried set", () => {
  test("a destroyed Custom Paint Job is excluded from the carried set", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const instanceId = r.value.base.equippedSystems?.find((s) => s.id === PAINT_JOB)?.instanceId;
    expect(instanceId).toBeDefined();
    const destroyed: Combatant = {
      ...r.value,
      current: { ...r.value.current, resources: { [destroyedItemResourceKey(instanceId!)]: 1 } },
    };
    const carried = carriedGrantedActionIds(destroyed, MERGED);
    expect(carried.has(`${PAINT_JOB}:0`)).toBe(false);
    expect(isActivateActionCarried(carried, PAINT_JOB)).toBe(false);
  });

  test("PAIRED POSITIVE: the SAME mech, undamaged, carries it — proves the filter, not some other property of the fixture, is what excludes it", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedGrantedActionIds(r.value, MERGED);
    expect(carried.has(`${PAINT_JOB}:0`)).toBe(true);
  });
});

describe("4. the canonical-duplicate suppression stays bar-only — the wall still honors real possession", () => {
  test("a real COMP/CON-class carrier: enumerateActions hides the granted duplicate row, but the carried set (the wall's future source) still contains it", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [COMPCON]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // The freeze DOES mint it — the actor genuinely, frozenly carries this composite id.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).toContain(`${COMPCON}:0`);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    expect(rows.some((row) => row.id === `${COMPCON}:0`)).toBe(false); // bar-side suppression, unchanged behavior
    const carried = carriedGrantedActionIds(r.value, MERGED);
    // The derivation does NOT apply the display-only suppression — denying this would be false:
    // the actor really does carry the system.
    expect(carried.has(`${COMPCON}:0`)).toBe(true);
    expect(isActivateActionCarried(carried, COMPCON)).toBe(true);
  });
});

describe("5. one-source cross-check — the carried set and enumerateActions' granted rows can't drift apart", () => {
  test("a pilot-gear carrier: carried set (bare ids stripped of instance suffix aren't compared — composite-for-composite) equals enumerateActions' granted row id set exactly", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = [...carriedGrantedActionIds(r.value, MERGED)].sort();
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const grantedRowIds = rows.filter((row) => row.source === "granted").map((row) => row.id).sort();
    expect(carried).toEqual(grantedRowIds);
  });

  test("an overlay-minted system carrier (Custom Paint Job, no canonical-duplicate item in the mix): carried set equals enumerateActions' Phase-1 granted row id set exactly", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = [...carriedGrantedActionIds(r.value, MERGED)].sort();
    const phase2 = phase2GrantedIds(r.value);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const grantedRowIds = rows.filter((row) => row.source === "granted" && !phase2.has(row.id)).map((row) => row.id).sort();
    expect(carried).toEqual(grantedRowIds);
    // Sanity: this mech DOES carry real frame/core-system rows (proves the subtraction is
    // real, not vacuous because nothing was ever there to subtract).
    expect(rows.some((row) => row.source === "granted" && phase2.has(row.id))).toBe(true);
  });

  test("the ONE documented exception: a canonical-duplicate carrier's Phase-1 sets differ by exactly that one id (carried has it, the bar doesn't)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [COMPCON, PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = [...carriedGrantedActionIds(r.value, MERGED)].sort();
    const phase2 = phase2GrantedIds(r.value);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const grantedRowIds = rows.filter((row) => row.source === "granted" && !phase2.has(row.id)).map((row) => row.id).sort();
    const onlyInCarried = carried.filter((id) => !grantedRowIds.includes(id));
    expect(onlyInCarried).toEqual([`${COMPCON}:0`]);
    const onlyInBar = grantedRowIds.filter((id) => !carried.includes(id));
    expect(onlyInBar).toEqual([]);
  });
});

describe("6. legalActivateActionIds — the (state, actorId) wrapper, now the FULL Phase-1+Phase-2+core+builtin union (session 3)", () => {
  test("is a SUPERSET of carriedGrantedActionIds (Phase 1 stays a subset, not replaced), and now also carries core + builtin ids", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const viaState = legalActivateActionIds(state, "p1", MERGED);
    const direct = carriedGrantedActionIds(r.value, MERGED);
    for (const id of direct) expect(viaState.has(id)).toBe(true); // Phase 1 still fully present
    // The core/builtin widening is real, not vacuous: this pilot-on-foot carries core verbs
    // (`fight`, `hide`, …) and the universal Quick Tech builtins, none of which
    // carriedGrantedActionIds ever produced.
    expect(viaState.has("act_bolster")).toBe(true);
    expect(viaState.has("act_scan")).toBe(true);
    expect(viaState.has("act_lock_on")).toBe(true);
    expect(viaState.size).toBeGreaterThan(direct.size);
    expect(isActivateActionCarried(direct, PATCH)).toBe(true); // Phase 1's own helper, called correctly (scoped to the Phase 1 set)
  });

  test("an actor id absent from state degrades to the empty set, not a throw", () => {
    const state = arena();
    const result = legalActivateActionIds(state, "nobody-here", MERGED);
    expect([...result]).toEqual([]);
  });
});

describe("7. talent ranks (t_leader:1) — RANK-suffixed ids, EXACT membership only, never composite→bare normalized", () => {
  // `spawnPilot` (on-foot) NEVER freezes `pilotEffectIds` at all — its own doc comment is
  // explicit ("No pilotEffectIds — RAW: no talents fire on foot (the passive stat bonuses from
  // gear/talents/core-bonuses already fold into `combat` via `compute`; there is no
  // active/triggered on-foot consumer to freeze for)", `spawn.ts`). Talent ranks/core bonuses are
  // a MECH-only vector — `spawnMech` is the real carrier for this class, not `spawnPilot`.
  test("a real mech pilot with the Leader talent at rank 1: carries t_leader:1 exactly", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: talentedPilot("p1", { t_leader: 1 }, []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.pilotEffectIds ?? []).toContain(T_LEADER_1);
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(T_LEADER_1)).toBe(true);
  });

  test("PAIRED NEGATIVE: a real mech pilot with NO talents carries neither the rank id nor the bare talent id", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: talentedPilot("p1", {}, []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(T_LEADER_1)).toBe(false);
    expect(carried.has("t_leader")).toBe(false);
  });

  test("the normalization decision, proven not assumed: the BARE query \"t_leader\" is REJECTED for a carrier holding only t_leader:1 — carriedPilotFrameActionIds does no composite→bare fallback (that fallback is scoped to isActivateActionCarried/carriedGrantedActionIds only, per that helper's own doc)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: talentedPilot("p1", { t_leader: 1 }, []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has("t_leader")).toBe(false); // exact set membership: no fallback exists to normalize this
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: T_LEADER_1, overlay: MERGED })).toBe(true); // the REAL emit shape (cli/proofs/inspiring-presence.test.ts fires the full rank id)
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: "t_leader", overlay: MERGED })).toBe(false); // no real emitter ever fires this bare form — correctly rejected, not accidentally accepted
  });
});

describe("8. core bonuses (cb_overpower_caliber) — bare ids, exact membership", () => {
  test("a real mech pilot with the Overpower Caliber core bonus carries it", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: talentedPilot("p1", {}, [CB_OVERPOWER]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.pilotEffectIds ?? []).toContain(CB_OVERPOWER);
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(CB_OVERPOWER)).toBe(true);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: CB_OVERPOWER, overlay: MERGED })).toBe(true);
  });

  test("PAIRED NEGATIVE: a real mech pilot with no core bonuses does not carry it", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: talentedPilot("p1", {}, []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(CB_OVERPOWER)).toBe(false);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: CB_OVERPOWER, overlay: MERGED })).toBe(false);
  });
});

describe("9. frame traits / core systems (everest_initiative, everest_hyperspec_fuel_injector) — frame-frozen regardless of loadout", () => {
  test("a real Everest mech carries both, with NO systems/gear equipped at all", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: framePilot("p1", EVEREST), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.frameEffectIds ?? []).toContain(EVEREST_INITIATIVE);
    expect(r.value.base.frameEffectIds ?? []).toContain(EVEREST_FUEL_INJECTOR);
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(EVEREST_INITIATIVE)).toBe(true);
    expect(carried.has(EVEREST_FUEL_INJECTOR)).toBe(true);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: EVEREST_INITIATIVE, overlay: MERGED })).toBe(true);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: EVEREST_FUEL_INJECTOR, overlay: MERGED })).toBe(true);
  });

  test("PAIRED NEGATIVE: a real mech on a DIFFERENT frame (Blackbeard) carries neither Everest id — the exact regression the tracker's Phase 2 demo names", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: framePilot("p1", BLACKBEARD), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.frameEffectIds ?? []).not.toContain(EVEREST_INITIATIVE);
    expect(r.value.base.frameEffectIds ?? []).not.toContain(EVEREST_FUEL_INJECTOR);
    const carried = carriedPilotFrameActionIds(r.value, MERGED);
    expect(carried.has(EVEREST_INITIATIVE)).toBe(false);
    expect(carried.has(EVEREST_FUEL_INJECTOR)).toBe(false);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: EVEREST_INITIATIVE, overlay: MERGED })).toBe(false);
  });
});

describe("10. the universal Quick Tech builtins (act_bolster/act_scan/act_lock_on) — never frozen onto any base.*Ids list, per-kind derived", () => {
  test("a real mech (PC-side) carries all three — the P1-measured act_bolster CLI vector (cli/proofs/bolster.test.ts) is admitted", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // Confirms these never freeze onto any base list — the wall's coverage of them cannot come
    // from carriedGrantedActionIds/carriedCoreActionIds/carriedPilotFrameActionIds.
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain("act_bolster");
    expect(r.value.base.coreActionIds ?? []).not.toContain("act_bolster");
    expect(r.value.base.pilotEffectIds ?? []).not.toContain("act_bolster");
    const builtins = carriedBuiltinActivateIds(r.value);
    expect(builtins.has("act_bolster")).toBe(true);
    expect(builtins.has("act_scan")).toBe(true);
    expect(builtins.has("act_lock_on")).toBe(true);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: "act_bolster", overlay: MERGED })).toBe(true);
  });

  test("a real pilot-on-foot (PC-side, no mech) ALSO carries all three — the builtin isn't mech-specific", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: talentedPilot("p1", {}, []), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const builtins = carriedBuiltinActivateIds(r.value);
    expect(builtins.has("act_bolster")).toBe(true);
    expect(builtins.has("act_scan")).toBe(true);
    expect(builtins.has("act_lock_on")).toBe(true);
  });

  test("PAIRED NEGATIVE: a real NPC narrows to lock_on ONLY (RAW Core p.280 — Bolster/Scan aren't a base statblock option) — the per-combatant-not-global-constant requirement, over a real spawnNpc + the real Massif NPC fixture", () => {
    const r = spawnNpc({ combatantId: "n1", npcClass: aceClass, tier: 1, compendium: npcCompendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.kind).toBe("npc");
    const builtins = carriedBuiltinActivateIds(r.value);
    expect(builtins.has("act_lock_on")).toBe(true);
    expect(builtins.has("act_bolster")).toBe(false);
    expect(builtins.has("act_scan")).toBe(false);
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "n1", queriedId: "act_lock_on", overlay: MERGED })).toBe(true);
    expect(isActivateActionLegal({ state, actorId: "n1", queriedId: "act_bolster", overlay: MERGED })).toBe(false);
  });
});

describe("11. core action ids (source: \"core\") — resolvedCoreActions/carriedCoreActionIds, extracted from enumerateActions' own core loop", () => {
  test("a real mech's carriedCoreActionIds is EXACTLY enumerateActions' core row id set (one-source cross-check, mirroring §5's pattern for the granted union)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carried = [...carriedCoreActionIds(r.value)].sort();
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const coreRowIds = rows.filter((row) => row.source === "core").map((row) => row.id).sort();
    expect(carried).toEqual(coreRowIds);
    expect(carried.length).toBeGreaterThan(0); // sanity: mechs really do carry core ids
    const state = arena(r.value);
    for (const id of carried) expect(isActivateActionLegal({ state, actorId: "m1", queriedId: id, overlay: MERGED })).toBe(true);
  });

  test("a real pilot-on-foot's core set differs from a mech's (per-kind, not a global constant) — e.g. carries \"search\" (PILOT_ACTIONS) which a mech's own core set need not name the same way", () => {
    const mech = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    const pilot = spawnPilot({ combatantId: "p2", pilotData: talentedPilot("p2", {}, []), compendium });
    if (!mech.ok || !pilot.ok) throw new Error("spawn failed");
    const mechCore = carriedCoreActionIds(mech.value);
    const pilotCore = carriedCoreActionIds(pilot.value);
    expect([...mechCore].sort()).not.toEqual([...pilotCore].sort());
  });
});

describe("12. isActivateActionLegal — the correctly-scoped full-universe predicate, the one a future ring site should call", () => {
  test("rejects an id from NONE of the four sources for a real, fully-loaded-out carrier", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: "totally_bogus_id_nobody_carries", overlay: MERGED })).toBe(false);
  });

  test("still honors Phase 1's bare-query normalization for a genuinely composite-only class (pilot gear)", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "p1", queriedId: PATCH, overlay: MERGED })).toBe(true); // bare — normalized
    expect(isActivateActionLegal({ state, actorId: "p1", queriedId: `${PATCH}:0`, overlay: MERGED })).toBe(true); // composite — exact
  });

  test("an unknown actor id degrades to false, not a throw", () => {
    const state = arena();
    expect(isActivateActionLegal({ state, actorId: "nobody-here", queriedId: "act_bolster", overlay: MERGED })).toBe(false);
  });
});

/**
 * 13. **The landmine pair, rung through the REAL wall.** §2 above already proved
 * `ms_custom_paint_job:0` lands in {@link carriedGrantedActionIds} via the enumerate-time union,
 * never the frozen `base.affordances` alone; this describe closes the gap that matters once a ring site actually
 * consumes the derivation — {@link isActivateActionLegal} (the exact predicate both ring sites
 * call) accepts both landmine ids for a real equipping carrier, AND a real {@link refereeIntent}
 * call (the actual ring site, not just the derivation) does not reject either one.
 * `ms_type_i_flight_system:0` additionally resolves to a genuine `Flying` status-add — proof the
 * wall doesn't just decline to reject, the activation actually still WORKS end to end.
 * `ms_custom_paint_job:0` resolves to zero steps (`entries: []`) rather than rejecting — the
 * DIFFERENCE between "the wall says no" (`plan.rejection` set) and "the clause itself produced
 * nothing" (`plan.rejection` absent, no entries) is exactly what this proof is checking; a wall
 * that wrongly rejected this real carrier would show up as the former, not the latter. **Why the
 * clause produces nothing here changed on 2026-08-27** (`track-damage-event-family` D1): it used to
 * be the entry's own `resource custom_paint_job >= 1` gate, unmet by a fresh spawn. That predicate
 * is gone — the charge is the engine's frozen affordance `cap` now — so the zero steps come
 * from the clause body instead: an unanswered `choose` takes its FIRST option (`use`), whose only
 * atom is a `roll` with an `on_hit`, and the empty `scriptedDiceSource([])` below never produces
 * the 6 that arm would need. Either way the assertion under test (wall silent, no entries) is the
 * same, and it is still the wall that is being measured.
 */
describe("13. the P1 landmine pair, rung through the wall (session 4 ring sites)", () => {
  function ctx(actorId: string): RefereeIntentCtx {
    return { actorId, dice: scriptedDiceSource([]), overlay: MERGED, checkpointConsumers: [] };
  }

  test("ms_custom_paint_job:0 — isActivateActionLegal accepts a real equipping carrier, over the enumerate-time union, not the frozen base.affordances", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain(`${PAINT_JOB}:0`); // the P1 landmine itself: never frozen onto base.affordances
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: `${PAINT_JOB}:0`, overlay: MERGED })).toBe(true);
  });

  test("ms_custom_paint_job:0 — refereeIntent's carrier-ownership wall does NOT reject a real carrier's activate (the clause body, not the wall, decides it fires no steps)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [PAINT_JOB]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: `${PAINT_JOB}:0` } as GenericResolutionIntent, ctx("m1"));
    expect(plan.rejection).toBeUndefined(); // NOT the wall rejecting
    expect(plan.entries).toEqual([]); // the clause body yields nothing here (see this describe's header) — not a wall rejection
  });

  test("ms_type_i_flight_system:0 — isActivateActionLegal accepts a real equipping carrier, over the enumerate-time union, not the frozen base.affordances", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I_FLIGHT]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain(`${TYPE_I_FLIGHT}:0`); // the same P1 landmine shape
    const state = arena(r.value);
    expect(isActivateActionLegal({ state, actorId: "m1", queriedId: `${TYPE_I_FLIGHT}:0`, overlay: MERGED })).toBe(true);
  });

  test("ms_type_i_flight_system:0 — refereeIntent's carrier-ownership wall does NOT reject a real carrier's activate; it resolves end to end, granting Flying", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I_FLIGHT]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: `${TYPE_I_FLIGHT}:0` } as GenericResolutionIntent, ctx("m1"));
    expect(plan.rejection).toBeUndefined();
    const primary = plan.entries[0];
    expect(primary).toBeDefined();
    const command = primary!.command;
    if (command.type !== "apply_resolved") throw new Error(`expected apply_resolved, got ${command.type}`);
    expect(command.steps.some((s) => s.op === "status_add" && s.status === "Flying" && s.target === "m1")).toBe(true);
  });

  test("non-regression control: a mech that never equipped EITHER landmine system is correctly rejected by the wall", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    for (const id of [`${PAINT_JOB}:0`, `${TYPE_I_FLIGHT}:0`]) {
      const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: id } as GenericResolutionIntent, ctx("m1"));
      expect(plan.rejection).toBeDefined();
      expect(plan.rejection?.category).toBe("illegal");
      expect(plan.rejection?.message).toContain(id);
    }
  });
});

/**
 * 14. **The bar/wall drift pin, both directions** (shaped on
 * `checkDirectedDeployPlacement`/`legalDirectedDeployCells`'s "one derivation feeds both wall and
 * affordance" precedent, `deploy.test.ts`'s "gate/enumeration agreement" test, and on
 * `frontend/e2e/flowRegistry.pin.test.ts`'s both-directions posture — list ↔ source, proven each
 * way for a different reason). Drives BOTH public APIs ({@link enumerateActions}, the bar;
 * {@link isActivateActionLegal}/{@link legalActivateActionIds}, the wall) over ONE real spawn
 * carrying one of every class this derivation touches ({@link comprehensivePilot}) — never a
 * restated literal on either side.
 *
 * **(a) bar ⊆ wall** — every row `enumerateActions` renders passes `isActivateActionLegal` for the
 * SAME combatant. A row the bar shows but the wall would reject is the exact "affordance without
 * enforcement" shape this pin exists to close — if this direction ever reds, the bar is offering
 * something the wall doesn't actually grant.
 *
 * **(b) the wall-minus-bar remainder is enumerated EXACTLY, not merely asserted non-empty.**
 * Measured (not assumed — run against the real compendium + shipped sidecar before this assertion
 * was written) over {@link comprehensivePilot}: {@link legalActivateActionIds}'s flat cross-check
 * set contains exactly FOUR ids `enumerateActions` never renders a row for —
 *   - `ms_comp_con_class_assistant_unit:0` — the canonical-duplicate suppression
 *     (`CANONICAL_DUPLICATE_GRANTED_ITEM_IDS`, `actionRegistry.ts`): the combatant genuinely
 *     carries the system (§4 above), the bar hides only the display-duplicate ROW.
 *   - `act_scan`, `act_lock_on`, `act_bolster` — the universal Quick Tech builtins
 *     ({@link carriedBuiltinActivateIds}). These never freeze onto any `base.*Ids` list, and
 *     `enumerateActions` never mints a row for them at all — they reach a player only through the
 *     SEPARATE `QuickTechChooser`/`FullTechChooser` menu (`CombatWindows.tsx`), a different UI
 *     surface from the activate bar this file's `carried`/`granted`/`pilotEffects` rows live on.
 *     Legal per the wall, invisible on THIS bar, by design — not drift.
 *
 * A future widening of either side (a new bar-only display filter, or a wall class this fixture
 * doesn't yet cover) changes this remainder and reds this pin — the four-id set below is a CLAIM
 * about today's exact drift, not a vacuous "there is some difference" check.
 *
 * **No bare/composite alias is ever a MEMBER of the wall's flat set** — every id
 * {@link carriedGrantedActionIds} can produce is already composite ({@link isActivateActionCarried}'s
 * own doc), so no alias shows up in this set-difference. That normalization is a PREDICATE-time
 * acceptance of an alternate query spelling for an id already on both sides, not a distinct set
 * member — pinned separately as the third test below, so "what's in the wall but not the bar" and
 * "what alternate spellings the wall's predicate accepts for something already on the bar" don't
 * get conflated into one claim.
 */
describe("14. Phase 3 — bar/wall drift pin, both directions (enumerateActions rows vs. the carrier-ownership wall)", () => {
  test("(a) bar ⊆ wall: every enumerateActions row id passes isActivateActionLegal for its own combatant", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: comprehensivePilot("p1"), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    expect(rows.length).toBeGreaterThan(10); // non-vacuous: a rich real spawn, not an empty bar
    for (const row of rows) {
      expect(isActivateActionLegal({ state, actorId: "m1", queriedId: row.id, overlay: MERGED })).toBe(true);
    }
  });

  test("(b) the wall-minus-bar remainder is EXACTLY the characterized four ids — the canonical-duplicate suppression plus the three Quick Tech builtins", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: comprehensivePilot("p1"), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const rowIds = new Set(enumerateActions({ combatant: r.value, compendium, overlay: MERGED }).map((row) => row.id));
    const wallIds = legalActivateActionIds(state, "m1", MERGED);
    const remainder = [...wallIds].filter((id) => !rowIds.has(id)).sort();
    expect(remainder).toEqual([`${COMPCON}:0`, "act_bolster", "act_lock_on", "act_scan"].sort());
    // non-tautology anchor: the bar DOES contain other granted/pilot-effect/core rows this same
    // fixture carries (proves the remainder isn't "everything" — not a vacuous empty-bar diff)
    expect(rowIds.has(`${PAINT_JOB}:0`)).toBe(true);
    expect(rowIds.has(T_LEADER_1)).toBe(true);
    expect(rowIds.has(CB_OVERPOWER)).toBe(true);
    expect(rowIds.has("boost")).toBe(true);
  });

  test("bare/composite normalization is a PREDICATE-time alias, not a wall-set member: a bare granted query is accepted though no bare id is ever a bar row or a wall-set member", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const rowIds = new Set(enumerateActions({ combatant: r.value, compendium, overlay: MERGED }).map((row) => row.id));
    const wallIds = legalActivateActionIds(state, "p1", MERGED);
    expect(rowIds.has(`${PATCH}:0`)).toBe(true); // the row is composite
    expect(rowIds.has(PATCH)).toBe(false); // never bare
    expect(wallIds.has(`${PATCH}:0`)).toBe(true); // the wall's flat SET is composite too
    expect(wallIds.has(PATCH)).toBe(false); // never bare — no alias MEMBER
    // yet the bare query still passes the PREDICATE (isActivateActionLegal): isActivateActionCarried
    // normalizes composite→bare at QUERY time, not at set-construction time
    expect(isActivateActionLegal({ state, actorId: "p1", queriedId: PATCH, overlay: MERGED })).toBe(true);
  });
});

/**
 * 15. **The two amplification stand-down pins.** `checkGrantedActionLegality`'s frequency-cap
 * stand-down (`!cap → ok(undefined)`, `economy.ts`) and `checkActivateSiteRange`'s reach stand-down
 * (`!frozen → ok(undefined)`) stand down on a missing key — which, with no carrier-ownership wall
 * in front of them, amplifies a forger's reach beyond a genuine carrier's (unlimited-per-scene
 * fire, unlimited-range throw). With the wall live, standing down is CORRECT — by the time either
 * gate runs, the actor is provably a carrier — but a wall that widens, or a ring site that's ever
 * removed, could silently re-open the amplification with neither gate's own code changing to show
 * it. Pinned here, by name, so that specific regression reds loudly.
 *
 * **The room's actual pipeline order** (`backend/src/encounterRoom.ts`) runs
 * `checkGrantedActionLegality`/`checkActivateSiteRange` BEFORE handing off to `refereeIntent` (the
 * carrier-ownership wall's ring site) — so in wall-clock terms the amplification gates run FIRST,
 * not after the wall. The safety property this pin proves is different, and stronger: because both
 * gates are keyed on the ACTOR'S OWN frozen affordance `cap`/`base.actionRanges` — which a
 * non-carrier can never have populated for an id it doesn't carry — **neither gate is EVER capable
 * of rejecting a non-carrier for this class of id; only the wall can.** So for a non-carrier, the
 * one and only rejection that ever reaches a caller for this id is the wall's — proven below by
 * asserting the amplification gates return `ok` for the SAME non-carrier the wall rejects, and that
 * the wall's rejection carries the wall's own reason text, not some other gate's.
 */
describe("15. Phase 3 — amplification stand-down is safe BECAUSE the wall runs first (frozen affordance cap + actionRanges on a wall-protected actor)", () => {
  function ctx(actorId: string): RefereeIntentCtx {
    return { actorId, dice: scriptedDiceSource([]), overlay: MERGED, checkpointConsumers: [] };
  }

  test("a genuinely carried action with no frozen cap/range: both amplification gates stand down (ok), and the activation actually succeeds end to end", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I_FLIGHT]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const carrier = r.value;
    const actionId = `${TYPE_I_FLIGHT}:0`;
    expect(findAffordance(carrier.base.affordances, actionId)?.cap).toBeUndefined(); // the P1 landmine: no freeze vector for this id at all
    expect(carrier.base.actionRanges?.[actionId]).toBeUndefined();
    const state = arena(carrier);

    const freqVerdict = checkGrantedActionLegality({ state, actor: "m1", action: actionId, overlay: MERGED });
    expect(freqVerdict.ok).toBe(true); // stands down: no frequency cap frozen for a genuine carrier

    const rangeVerdict = checkActivateSiteRange({ state, actor: "m1", action: actionId, site: hexCell(0, 0, 0) });
    expect(rangeVerdict.ok).toBe(true); // stands down: no reach frozen for a genuine carrier

    const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: actionId } as GenericResolutionIntent, ctx("m1"));
    expect(plan.rejection).toBeUndefined(); // the wall doesn't reject a real carrier either
    const primary = plan.entries[0];
    expect(primary).toBeDefined();
    const command = primary!.command;
    if (command.type !== "apply_resolved") throw new Error(`expected apply_resolved, got ${command.type}`);
    expect(command.steps.some((s) => s.op === "status_add" && s.status === "Flying" && s.target === "m1")).toBe(true); // genuinely activates, not just "not rejected"
  });

  test("the same action id from a NON-carrier: BOTH amplification gates independently stand down (ok) too — proving they cannot discriminate a forger — and the ONLY rejection is the wall's, by reason text", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", []), mechIdx: 0, compendium }); // never equipped Type-I Flight
    if (!r.ok) throw new Error("spawn failed");
    const forger = r.value;
    const actionId = `${TYPE_I_FLIGHT}:0`;
    expect(findAffordance(forger.base.affordances, actionId)?.cap).toBeUndefined();
    expect(forger.base.actionRanges?.[actionId]).toBeUndefined();
    const state = arena(forger);

    // Both amplification gates, run in isolation exactly as the room runs them, see nothing to
    // reject — "safe" only because the wall is what actually stops this, proven next:
    const freqVerdict = checkGrantedActionLegality({ state, actor: "m1", action: actionId, overlay: MERGED });
    expect(freqVerdict.ok).toBe(true);

    const rangeVerdict = checkActivateSiteRange({ state, actor: "m1", action: actionId, site: hexCell(0, 0, 0) });
    expect(rangeVerdict.ok).toBe(true);

    // The wall is the only thing that rejects this actor for this id — assert it's the WALL's
    // reason text specifically (`refereeIntent.ts`'s own message), not some other gate's:
    const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: actionId } as GenericResolutionIntent, ctx("m1"));
    expect(plan.rejection).toBeDefined();
    expect(plan.rejection?.category).toBe("illegal");
    expect(plan.rejection?.message).toBe(`activate: m1 does not carry "${actionId}"`);
  });
});
