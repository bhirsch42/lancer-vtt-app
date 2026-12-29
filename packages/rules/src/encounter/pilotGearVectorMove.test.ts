/**
 * The pilot-gear effect-gather vector lives on the pilot-shaped carriers, not the mech, AND the
 * pilot-gear ACTION vector (composite-keyed `base.affordances` records) reaches every pilot-shaped
 * carrier the same way. All real `spawnMech`/`spawnPilot`/`spawnDismountedPilot` over the real core
 * compendium AND the real shipped `packs/core-rulebook/sidecar` (merged the way `WorldRooms.boot`
 * merges it) — never a hand-built `base`, because a fixture that bypasses the freeze proves
 * nothing about reach.
 *
 * Five things this file proves, in order:
 *
 *   1. **The primary seam** — `enumerateActions` over a real spawn: a mech's bar carries NO
 *      pilot-gear row; a `spawnPilot` pilot's bar carries all three (Frag Grenades, Patch,
 *      Corrective), each as the correct composite `${itemId}:0` id.
 *   2. **The duplicate-row defect.** `pilotGearEffectIds` (bare ids) and `spawnPilot`'s
 *      `freezePilotGearActionIds` (composite ids) sit on the SAME carrier, and
 *      `actionRegistry.ts`'s `pilotEffects` union will mint a row from EITHER shape — so a pilot
 *      with all three gear items shows SIX rows, not three: the correct capped composite one plus
 *      a second bare, uncapped, mislabeled duplicate for each item. `pilotGearEffectIds` is
 *      therefore excluded from that one mint (`actionRegistry.ts`) — gear actions reach the bar
 *      ONLY through the composite `actionIds` vector, which was always correct and always capped.
 *      Every other `combatantEffectIds` call site (the effect/modifier gather path) is untouched
 *      and still pools all three lists. Proof: exactly 3 rows, the composite id SET asserted
 *      exactly (not a count), zero bare ids, each carrying its real frozen cap.
 *   3. **The dismounted-pilot reach gap.** `spawnDismountedPilot` carries `pilotGearEffectIds`
 *      (for the effect vector); without ALSO freezing the affordance records onto
 *      `FrozenPilotBlock` (reusing the SAME `freezePilotGearActionIds`/
 *      `freezePilotGearActionCaps` helpers `spawnPilot` calls), a Dismount/Eject-minted
 *      pilot's gear would reach ZERO bar rows once the duplicate above is deduped — a real
 *      regression on the ejected pilot. A dismounted pilot's row SET is asserted EQUAL to a direct
 *      `spawnPilot` deploy's: reach must not depend on how the pilot reached the map.
 *   4. **The uncapped-grenade discriminating test.** Two real uses of the composite Frag
 *      Grenades id are legal, the third is refused — driven through the real
 *      `checkGrantedActionLegality` gate, not asserted as a static cap value.
 *   5. **The Mobility Hardsuit fire site.** A real mech Boost grants no Flying; a real pilot Boost
 *      (direct AND dismounted) does — proving the effect vector still gathers correctly alongside
 *      the action-mint fix.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordance, grantedAffordanceKeys, findAffordance, applyEncounter, emptyEncounter, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { enumerateActions } from "./actionRegistry";
import { checkGrantedActionLegality, isActivateActionLegal } from "./economy";
import { SEED_OVERLAY } from "./effects";
import { loadOverlay, mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { dismountedPilotIdFor, spawnDismountedPilot } from "./pilotBridge";
import { refereeIntent, type GenericResolutionIntent, type RefereeIntentCtx } from "./referee/refereeIntent";
import { diceInputSource, resolveActionTakenTrigger, resolveActivate } from "./resolve";
import { spawnMech, spawnPilot } from "./spawn";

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
const FRAG_GRENADES = "pg_frag_grenades";
const PATCH = "pg_patch";
const CORRECTIVE = "pg_corrective";
const MOBILITY_HARDSUIT = "pg_mobility_hardsuit";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors tgAccurateRealSpawn.test.ts) ──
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
/** {@link MERGED} with Mobility Hardsuit's bar action stripped: an action-less gear item again. */
const HARDSUIT_NO_ACTION = mergeOverlays(MERGED, loadOverlay([{ ...MERGED[MOBILITY_HARDSUIT]!, effects: MERGED[MOBILITY_HARDSUIT]!.effects.filter((e) => e.kind !== "action") }]));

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

function arena(...cs: Combatant[]) {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

const ALL_GEAR = [FRAG_GRENADES, PATCH, CORRECTIVE, MOBILITY_HARDSUIT];

describe("Phase 3.1 primary seam — enumerateActions over a real spawnMech/spawnPilot", () => {
  test("a real spawnMech'd combatant, pilot carrying all four gear items, shows NO pilot-gear row on its bar", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", ALL_GEAR), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const gearRowIds = rows.filter((row) => row.source === "granted" && ALL_GEAR.some((g) => row.id === g || row.id.startsWith(`${g}:`))).map((row) => row.id);
    expect(gearRowIds).toEqual([]);
  });

  test("PAIRED POSITIVE: a real spawnPilot carrying the same gear shows a real (composite, capped) row for each of the three action-bearing items", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", ALL_GEAR), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const compositeIds = rows.filter((row) => row.source === "granted").map((row) => row.id);
    expect(compositeIds).toContain(`${FRAG_GRENADES}:0`);
    expect(compositeIds).toContain(`${PATCH}:0`);
    expect(compositeIds).toContain(`${CORRECTIVE}:0`);
    // Each composite row is genuinely resolvable and correctly capped — `freezePilotGearActionCaps`
    // keys the Limited pool to the SAME composite id `freezePilotGearActionIds` freezes.
    const frag = rows.find((row) => row.id === `${FRAG_GRENADES}:0`);
    expect(frag?.resolvable).toBe(true);
    expect(findAffordance(r.value.base.affordances, `${FRAG_GRENADES}:0`)?.limited).toEqual({ max: 2 });
  });
});

describe("Phase 3.1+3.2 dedupe proof — the SIX-row duplicate defect is closed, not merely reduced", () => {
  const THREE_GEAR = [FRAG_GRENADES, PATCH, CORRECTIVE];
  /** The exact composite row-id SET a pilot carrying Frag Grenades/Patch/Corrective should show — asserted as a set, not a count, so a future second duplicate shape can't slip through unnoticed. */
  const EXPECTED_GEAR_ROW_IDS = [`${CORRECTIVE}:0`, `${FRAG_GRENADES}:0`, `${PATCH}:0`].sort();

  test("a real spawnPilot carrying Frag Grenades/Patch/Corrective shows EXACTLY 3 gear rows — no bare-id duplicate, every one composite and capped", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", THREE_GEAR), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const gearRowIds = rows.filter((row) => row.source === "granted" && THREE_GEAR.some((g) => row.id === g || row.id.startsWith(`${g}:`))).map((row) => row.id);
    // The row-id SET, exactly — proves both that the correct 3 are present AND that no bare
    // duplicate (`pg_frag_grenades` alongside `pg_frag_grenades:0`) survived.
    expect(gearRowIds.sort()).toEqual(EXPECTED_GEAR_ROW_IDS);
    // Every row carries its real frozen cap — the composite id IS the cap key.
    expect(findAffordance(r.value.base.affordances, `${FRAG_GRENADES}:0`)?.limited).toEqual({ max: 2 });
    expect(findAffordance(r.value.base.affordances, `${PATCH}:0`)?.limited).toEqual({ max: 1 });
    expect(findAffordance(r.value.base.affordances, `${CORRECTIVE}:0`)?.limited).toEqual({ max: 1 });
  });

  test("the mech negative still holds — Task 1's dedupe fix does not resurrect the pre-3.1 mech-carrier defect", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", THREE_GEAR), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const gearRowIds = rows.filter((row) => row.source === "granted" && THREE_GEAR.some((g) => row.id === g || row.id.startsWith(`${g}:`))).map((row) => row.id);
    expect(gearRowIds).toEqual([]);
  });

  test("3.2 positive: a real Dismount-minted pilot (spawnMech → spawnDismountedPilot, not a hand-built block) shows the SAME row set a direct spawnPilot deploy gets — reach must not depend on how the pilot reached the map", () => {
    const mechResult = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", THREE_GEAR), mechIdx: 0, compendium });
    if (!mechResult.ok) throw new Error("spawn failed");
    const dismounted = spawnDismountedPilot(mechResult.value, dismountedPilotIdFor(mechResult.value.id), { grid: "square", x: 1, y: 0 });

    const directResult = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", THREE_GEAR), compendium });
    if (!directResult.ok) throw new Error("spawn failed");

    const dismountedRows = enumerateActions({ combatant: dismounted, compendium, overlay: MERGED });
    const directRows = enumerateActions({ combatant: directResult.value, compendium, overlay: MERGED });
    const gearRowIds = (rows: typeof dismountedRows) => rows.filter((row) => row.source === "granted" && THREE_GEAR.some((g) => row.id === g || row.id.startsWith(`${g}:`))).map((row) => row.id).sort();

    const dismountedIds = gearRowIds(dismountedRows);
    const directIds = gearRowIds(directRows);
    // The stronger, more meaningful pin: the two SETS are equal, not each independently correct.
    expect(dismountedIds).toEqual(directIds);
    expect(dismountedIds).toEqual(EXPECTED_GEAR_ROW_IDS);
    // And the caps carried across the mech→pilot boundary too, keyed identically.
    expect(findAffordance(dismounted.base.affordances, `${FRAG_GRENADES}:0`)?.limited).toEqual({ max: 2 });
    expect(dismounted.base.affordances).toEqual(directResult.value.base.affordances);
  });

  test("the uncapped-grenade discriminating test: two real Frag-Grenade uses through the real legality gate are ok, the third is refused — driven for BOTH the direct pilot and the dismounted pilot", () => {
    for (const combatant of [
      unwrap(spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [FRAG_GRENADES]), compendium })),
      spawnDismountedPilot(
        unwrap(spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", [FRAG_GRENADES]), mechIdx: 0, compendium })),
        "p1",
        { grid: "square", x: 1, y: 0 },
      ),
    ]) {
      const id = combatant.id;
      expect(findAffordance(combatant.base.affordances, `${FRAG_GRENADES}:0`)?.limited).toEqual({ max: 2 });
      const zeroUsed = arena(combatant);
      expect(checkGrantedActionLegality({ state: zeroUsed, actor: id, action: `${FRAG_GRENADES}:0`, overlay: MERGED }).ok).toBe(true);
      const oneUsed: Combatant = { ...combatant, current: { ...combatant.current, affordanceState: { [`${FRAG_GRENADES}:0`]: { uses: 1 } } } };
      expect(checkGrantedActionLegality({ state: arena(oneUsed), actor: id, action: `${FRAG_GRENADES}:0`, overlay: MERGED }).ok).toBe(true);
      const twoUsed: Combatant = { ...combatant, current: { ...combatant.current, affordanceState: { [`${FRAG_GRENADES}:0`]: { uses: 2 } } } };
      const thirdVerdict = checkGrantedActionLegality({ state: arena(twoUsed), actor: id, action: `${FRAG_GRENADES}:0`, overlay: MERGED });
      expect(thirdVerdict.ok).toBe(false);
    }
  });
});

describe("Phase 3.1 fire site — Mobility Hardsuit's Boost-gated Flying, mech negative / pilot positive", () => {
  test("a real spawnMech'd mech Boosts and gains NO Flying (the pilot-gear vector no longer reaches it)", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    // The accepted opt-in answer is supplied so this negative still proves ITS OWN subject —
    // that the pilot-gear vector does not reach a mech. Without it, `null` would be satisfied
    // for free by the `requiresOptIn` gate declining, and this control would pass no matter how
    // badly the gather vector broke.
    const fired = resolveActionTakenTrigger({ state, carrierId: "m1", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: MERGED, choices: { "optIn:mobility_hardsuit_fly": "true" } });
    expect(fired).toBeNull();
  });

  test("PAIRED POSITIVE: a real spawnPilot'd pilot Boosts and DOES gain Flying, for this turn", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = arena(r.value);
    const fired = resolveActionTakenTrigger({ state, carrierId: "p1", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: MERGED, choices: { "optIn:mobility_hardsuit_fly": "true" } });
    if (fired === null) throw new Error("expected a fired resolution, got null");
    expect(fired.steps).toEqual([{ op: "status_add", target: "p1", status: "Flying", expiry: { kind: "this_turn" }, appliedTurn: 0, source: "p1" }]);
  });

  test("PAIRED POSITIVE, dismounted: a real Dismount/Eject-minted pilot ALSO Boosts into Flying", () => {
    const mechResult = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), mechIdx: 0, compendium });
    if (!mechResult.ok) throw new Error("spawn failed");
    const dismounted = spawnDismountedPilot(mechResult.value, dismountedPilotIdFor(mechResult.value.id), { grid: "square", x: 1, y: 0 });
    const state = arena(dismounted);
    const fired = resolveActionTakenTrigger({ state, carrierId: dismounted.id, actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: MERGED, choices: { "optIn:mobility_hardsuit_fly": "true" } });
    if (fired === null) throw new Error("expected a fired resolution, got null");
    expect(fired.steps).toEqual([{ op: "status_add", target: dismounted.id, status: "Flying", expiry: { kind: "this_turn" }, appliedTurn: 0, source: dismounted.id }]);
  });
});

/**
 * The carrier-ownership wall, at the `request_activate` seam. Ungated, `request_activate` has no
 * carrier-ownership check anywhere — a mech whose pilot never carried Patch can fire it and heal
 * for real (8 HP, off the FORGER's own larger maxHp, MORE than the genuine carrier's 4).
 * `isActivateActionLegal`, rung in `refereeIntent.ts` ahead of the `resolve()`-family pass, closes
 * exactly that hole: both tests below drive the FULL referee pre-dice ladder (`refereeIntent`), not
 * `checkGrantedActionLegality`/`resolveActivate` directly, because the wall lives one level up from
 * those two — a rules-tier call bypassing `refereeIntent` would prove nothing about whether the
 * wall is actually rung (`packages/rules` green ⇏ the room rings it).
 */
describe("carrier-ownership wall (`granted-action-carrier-ownership`) — a request_activate naming an action the actor doesn't carry is REJECTED before any dice", () => {
  function ctx(actorId: string): RefereeIntentCtx {
    return { actorId, dice: scriptedDiceSource([]), overlay: MERGED, checkpointConsumers: [] };
  }

  test("positive witness FIRST: a real spawnPilot carrying pg_patch still heals itself through refereeIntent's full pre-dice ladder → resolveActivate", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [PATCH]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const wounded: Combatant = { ...r.value, current: { ...r.value.current, hp: 1 } };
    const state = arena(wounded);
    const legality = checkGrantedActionLegality({ state, actor: "p1", action: PATCH, overlay: MERGED });
    expect(legality.ok).toBe(true);
    const plan = refereeIntent(state, { type: "request_activate", actor: "p1", action: PATCH } as GenericResolutionIntent, ctx("p1"));
    expect(plan.rejection).toBeUndefined();
    const primary = plan.entries[0];
    expect(primary).toBeDefined();
    const command = primary!.command;
    if (command.type !== "apply_resolved") throw new Error(`expected apply_resolved, got ${command.type}`);
    expect(command.steps).toEqual([{ op: "hp_delta", target: "p1", delta: 4 }]); // pg_patch heals 0.5 * an on-foot pilot's maxHp (8 for this build's grit).
  });

  test("REJECTED before any dice: a real spawnMech'd mech that NEVER carried pg_patch in its pilot's gear gets a clean carrier-ownership rejection, not a forged heal", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", []), mechIdx: 0, compendium }); // gear: [] — the mech's pilot never took Patch.
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
    const wounded: Combatant = { ...r.value, current: { ...r.value.current, hp: 1 } };
    const state = arena(wounded);
    // `checkGrantedActionLegality` alone still passes — unchanged, it only ever checks a
    // usage-frequency cap (the resolved affordance's own `cap`), never possession. The wall is a
    // separate, orthogonal gate that runs one level up, inside `refereeIntent`.
    const legality = checkGrantedActionLegality({ state, actor: "m1", action: PATCH, overlay: MERGED });
    expect(legality.ok).toBe(true);
    const plan = refereeIntent(state, { type: "request_activate", actor: "m1", action: PATCH } as GenericResolutionIntent, ctx("m1"));
    expect(plan.rejection).toBeDefined();
    expect(plan.rejection?.category).toBe("illegal");
    expect(plan.rejection?.message).toContain(PATCH);
    // No dice, no steps, no HP change — the forged use resolves to nothing, not the 8-HP
    // over-heal (off the forger's own larger maxHp) an ungated activate would produce.
    expect(plan.entries).toEqual([]);
    expect(state.combatants["m1"]?.current.hp).toBe(1);
  });
});

/**
 * `lookupGranted` (`actionRegistry.ts`) needs a `pilot_gear` arm: without one, a gear row's
 * composite id (e.g. `pg_frag_grenades:0`) falls through `lookupGranted`'s `system` → `weapon` →
 * `npc_feature` chain (none of which is a pilot-gear item) to the final honest-degrade fallback,
 * rendering the raw id as `name` and a bare `"Granted"` as `cost` instead of the compendium
 * action's real name/activation. Same real-spawn/real-compendium discipline as the rest of this
 * file: no hand-built `ActionDescriptor`, read the rows out of a real `enumerateActions` over a
 * real `spawnPilot`.
 */
describe("Phase 3.3 — lookupGranted's new pilot_gear arm names gear rows off the real compendium", () => {
  test("PAIRED POSITIVE: a real spawnPilot carrying Frag Grenades/Patch/Corrective shows each row's REAL compendium action name + activation cost, not the raw composite id / bare 'Granted'", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [FRAG_GRENADES, PATCH, CORRECTIVE]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const frag = rows.find((row) => row.id === `${FRAG_GRENADES}:0`);
    const patch = rows.find((row) => row.id === `${PATCH}:0`);
    const corrective = rows.find((row) => row.id === `${CORRECTIVE}:0`);
    // Names/costs read directly off `reference/lancer-data/lib/pilot_gear.json`'s real records —
    // Frag Grenades' one action is "Use Frag Grenade" (Quick), Patch's is "Use Patch" (Full),
    // Corrective's is "Use Corrective" (Full).
    expect(frag?.name).toBe("Use Frag Grenade");
    expect(frag?.cost).toBe("Quick");
    expect(frag?.sourceName).toBe("Frag Grenades");
    expect(patch?.name).toBe("Use Patch");
    expect(patch?.cost).toBe("Full");
    expect(patch?.sourceName).toBe("Patch");
    expect(corrective?.name).toBe("Use Corrective");
    expect(corrective?.cost).toBe("Full");
    expect(corrective?.sourceName).toBe("Corrective");
  });

  test("discriminating negative: an out-of-range action index on a real pilot_gear item still degrades honestly to the unchanged id/'Granted' fallback — the new arm is scoped, not a blanket resolve", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [FRAG_GRENADES]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    // pg_frag_grenades carries exactly one action (index 0) — index 99 is genuinely out of range,
    // never something a real freeze would mint. Injected onto a real spawnPilot's frozen base so
    // the row is still produced by the real enumerateActions/lookupGranted pipeline, not a
    // hand-built descriptor.
    const outOfRangeId = `${FRAG_GRENADES}:99`;
    const injected: Combatant = { ...r.value, base: { ...r.value.base, affordances: [...(r.value.base.affordances ?? []), grantedAffordance(FRAG_GRENADES, 99)] } };
    const rows = enumerateActions({ combatant: injected, compendium, overlay: MERGED });
    const row = rows.find((rowItem) => rowItem.id === outOfRangeId);
    expect(row?.name).toBe(outOfRangeId);
    expect(row?.cost).toBe("Granted");
  });

  test("discriminating negative: a real pilot_gear item with NO actions[] at all (Mobility Hardsuit) also degrades honestly, not a fabricated resolve", () => {
    const r = spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    // pg_mobility_hardsuit has no `actions[]` field at all (it's a stat-bonus-only gear item), so
    // the real freeze never mints an actionIds entry for it — injected here to prove lookupGranted
    // finds the item via the pilot_gear arm but still correctly refuses (no actions array to index into).
    const noActionsId = `${MOBILITY_HARDSUIT}:0`;
    const injected: Combatant = { ...r.value, base: { ...r.value.base, affordances: [...(r.value.base.affordances ?? []), grantedAffordance(MOBILITY_HARDSUIT, 0)] } };
    const rows = enumerateActions({ combatant: injected, compendium, overlay: HARDSUIT_NO_ACTION });
    const row = rows.find((rowItem) => rowItem.id === noActionsId);
    expect(row?.name).toBe(noActionsId);
    expect(row?.cost).toBe("Granted");
  });
});

describe("move-family-opt-in-surface Phase 2 — pilot gear mints a bar action from the overlay", () => {
  // The shipped hardsuit authors one free `kind:"action"` clause (Fly) after its Boost trigger
  // clause, which the mint does not count, so the row is `:0`.
  const ROW = `${MOBILITY_HARDSUIT}:0`;

  test("an on-foot pilot shows one GRANTED row named after the gear, and the wall accepts it", () => {
    const pilot = unwrap(spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), compendium }));
    const rows = enumerateActions({ combatant: pilot, compendium, overlay: MERGED }).filter((row) => row.id === MOBILITY_HARDSUIT || row.id.startsWith(`${MOBILITY_HARDSUIT}:`));
    expect(rows.map((row) => [row.id, row.name, row.category])).toEqual([[ROW, "Mobility Hardsuit", "GRANTED"]]);
    expect(isActivateActionLegal({ state: arena(pilot), actorId: "p1", queriedId: ROW, overlay: MERGED })).toBe(true);
    // Without the clause there is nothing to mint.
    expect(enumerateActions({ combatant: pilot, compendium, overlay: HARDSUIT_NO_ACTION }).some((row) => row.id === ROW)).toBe(false);
  });

  test("a mech whose pilot carries the same gear gets neither the row nor the wall", () => {
    const mech = unwrap(spawnMech({ combatantId: "m1", pilotData: gearPilot("p1", [MOBILITY_HARDSUIT]), mechIdx: 0, compendium }));
    expect(enumerateActions({ combatant: mech, compendium, overlay: MERGED }).some((row) => row.id.startsWith(MOBILITY_HARDSUIT))).toBe(false);
    expect(isActivateActionLegal({ state: arena(mech), actorId: "m1", queriedId: ROW, overlay: MERGED })).toBe(false);
  });

  test("control: gear with compendium actions (Frag Grenades) still has exactly one row", () => {
    const pilot = unwrap(spawnPilot({ combatantId: "p1", pilotData: gearPilot("p1", [FRAG_GRENADES, MOBILITY_HARDSUIT]), compendium }));
    const ids = enumerateActions({ combatant: pilot, compendium, overlay: MERGED }).filter((row) => row.id.startsWith(FRAG_GRENADES)).map((row) => row.id);
    expect(ids).toEqual([`${FRAG_GRENADES}:0`]);
  });
});
