/**
 * Flow — the browser witness for **"unmechanized content says so"** (`unmechanized-content-diagnostic`
 * Phase 3). A talent rank or equipped system whose RAW rules text reaches nothing in this client
 * carries a `fiction-only` chip on the sheets that hold it, and the GM's DEPLOY picker row for a
 * mech carrying one shows a `⚠ fiction-only content` sub-tag — while the deploy stays enabled.
 * Every surface reads the one shared predicate (`frontend/src/lib/fictionOnly.ts`, and
 * `mechDeployRows`' opt-in overlay argument for the picker); the pure and render tiers pin it
 * (`fictionOnlyChip.render.test.tsx`, `deploy.test.ts`). This flow owns what only a real browser
 * against a real server can show: the chips appear off the overlay the browser actually fetched
 * from the world's sidecars, not off an injected context.
 *
 * **The flow seeds its OWN world sidecar, and that sidecar pins every verdict** (the tracker's
 * D4 decoupling rule). The shipped `packs/core-rulebook` sidecar is deliberately NOT staged. Any
 * flow that named a real corpus gap ("X is unmechanized") would be falsified by the next lane that
 * authors X, and every real gap is a candidate for authoring. So the entities below are real
 * compendium ids (their RAW content comes from `lancer-data`, which no pack write can move), but
 * which of them reaches anything is decided by the four-entry fixture sidecar:
 *
 *   - the GAP talent rank and GAP system ship **empty** entries (`effects: []`), the shape that
 *     reaches nothing, so they classify `unmechanized`. That is also a browser-tier proof that an
 *     empty entry is not mistaken for authored content.
 *   - the REACHED talent rank and REACHED system ship a real modifier clause, so they classify
 *     `mechanized`.
 *
 * That several of these are really authored in the shipped pack does not matter here. This world
 * does not load that pack.
 *
 * **Every assertion is a pair, never a lone absence** (the hollow-negative class in the code repo's
 * `CLAUDE.md`). On each sheet the chip is present on the gap row and absent on the reached row of
 * the same mount; on the picker the flagged row and a control mech's row sit in the same list.
 *
 * Steps:
 *   0. **Headless precondition, before any browser work.** The fixture sidecar goes through the
 *      real `parseSidecar → requireSidecarContent → loadSidecarChain → mergeOverlays` chain and
 *      must produce exactly the four intended verdicts, with zero schema rejections. A clause that
 *      silently failed the schema gate would turn the "reached" control into a gap, and the flow
 *      would then fail as an opaque count mismatch.
 *   1. **D6: no chip while the overlay is loading.** The player's page holds the
 *      `/api/world/sidecars` response open. With both talent rows rendered, the pilot sheet shows
 *      zero chips. Release the response and the gap's chip appears in the SAME mount. That second
 *      half is the positive control that makes the zero meaningful.
 *   2. **Pilot sheet (the PILOT page → `PilotBuildSheet`)**: exactly one chip, on the gap
 *      talent's row, addressed by its composite `<id>:1` rank id.
 *   3. **Mech sheet (the MECH page → `MechBuildSheet`)**: exactly one chip, on the gap
 *      system's row.
 *   4. **DEPLOY picker (GM, COMBAT.app EDIT → UNITS → ＋ Add mech)**: the gap mech's row carries
 *      `.cw-pick-fiction` and the control mech's row (reached system only) does not. The flagged
 *      row stays enabled, and clicking it lands a combatant on the server-authoritative encounter.
 *
 * Fetch-failure is covered too, not just the happy path. A failed sidecar fetch degrades to the
 * bare `SEED_OVERLAY`, against which BOTH fixture systems read `unmechanized` (step 0 asserts
 * this). So a browser that never merged the fixture would show two chips on the mech sheet and
 * two flagged picker rows, and fail steps 3 and 4 loudly. It could not pass them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyEncounter, emptyRoster, type EncounterState, type RosterState } from "@lancer-vtt/domain";
import {
  SEED_OVERLAY,
  classifyMechanization,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { WORLD_SIDECARS_PATH, unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, loginAsPlayer, openApp, openUnitsPage, roundReadout, openHangar, hangarTile, setBoardMode } from "./steps";

/**
 * One rail page by its header title. Scoped to the page frame, not the persistent `.shell-panel`:
 * during a page swap the outgoing page lingers in the same panel for its exit frame, so a
 * panel-scoped locator can resolve inside both pages.
 */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}


const chrome = resolveChrome();

const ENCOUNTER_ID = "unmechanized-deploy";
const ENCOUNTER_TITLE = "Unmechanized Deploy";
const PILOT = "unmech-pilot";
const CALLSIGN = "FICTION";
const GAP_MECH = "unmech-gap-mech";
const GAP_LOADOUT = "unmech-gap-loadout";
const GAP_MECH_NAME = "Gap Everest";
const CONTROL_MECH = "unmech-control-mech";
const CONTROL_LOADOUT = "unmech-control-loadout";
const CONTROL_MECH_NAME = "Control Everest";

// Real compendium ids, all license-free (GMS / core rank-1 talents) so the seed needs no
// `set_license_rank`. Names are the compendium `.name` values, read off `loadCoreCompendium()`.
const EVEREST = "mf_standard_pattern_i_everest";
const GAP_TALENT = "t_crack_shot";
const GAP_TALENT_NAME = "Crack Shot";
const REACHED_TALENT = "t_gunslinger";
const REACHED_TALENT_NAME = "Gunslinger";
const GAP_SYSTEM = "ms_expanded_compartment";
const GAP_SYSTEM_NAME = "Expanded Compartment";
const REACHED_SYSTEM = "ms_custom_paint_job";
const REACHED_SYSTEM_NAME = "Custom Paint Job";

/** The chip's selector, shared by both sheets: the loadout row's warn pill carrying `FICTION_ONLY_TITLE` (`unitBuildView.ts`). */
const CHIP = '.unit-sheet-pill[title^="Fiction-only"]';

/** A clause that passes the schema gate and reaches combat. Its content is irrelevant; it only has to exist. */
const REACHED_CLAUSE = [{ kind: "modifier", mod: { attackerAccuracy: 1 } }];

const FIXTURE_ENTRIES = [
  { id: `${GAP_TALENT}:1`, effects: [] },
  { id: GAP_SYSTEM, effects: [] },
  { id: `${REACHED_TALENT}:1`, effects: REACHED_CLAUSE },
  { id: REACHED_SYSTEM, effects: REACHED_CLAUSE },
];

/** The fixture world sidecar, in the on-disk `manifest.json` + `overlay/*.json` shape `parseSidecar` reads. */
function fixtureSidecar(): SidecarFiles {
  const files: SidecarFiles = {
    "manifest.json": JSON.stringify({
      formatVersion: 1,
      schemaVersion: 1,
      atomVocabVersion: 1,
      id: "unmechanized-fixture",
      enriches: "Lancer Core Book",
      dependsOn: [],
      entries: FIXTURE_ENTRIES.map((e) => e.id),
    }),
  };
  FIXTURE_ENTRIES.forEach((entry, i) => {
    files[`overlay/fixture-${i}.json`] = JSON.stringify(entry);
  });
  return files;
}

/**
 * One pilot owned by the player slot, holding the gap + reached talent ranks, with two mechs: the
 * GAP mech carries both systems (so its sheet shows a chip on one row and not the other), the
 * CONTROL mech carries the reached system only (so its picker row is the unflagged control). Built
 * through real `RosterHistory.applyCommand` calls, each `unwrap`ped so a rejected command fails the
 * seed loudly instead of producing a different fixture.
 */
function seededRoster(): RosterState {
  const compendium = loadCoreCompendium();
  const history = new RosterHistory(emptyRoster(), compendium);
  const apply = (cmd: Parameters<RosterHistory["applyCommand"]>[0]) => unwrap(history.applyCommand(cmd, PLAYER_SLOT));
  const actorId = PLAYER_SLOT;

  apply({ type: "create_pilot", actorId, pilotId: PILOT, callsign: CALLSIGN, name: "Nell Arkwright", owner: PLAYER_SLOT });
  apply({ type: "set_talent_rank", actorId, pilotId: PILOT, talentId: GAP_TALENT, rank: 1 });
  apply({ type: "set_talent_rank", actorId, pilotId: PILOT, talentId: REACHED_TALENT, rank: 1 });

  apply({ type: "create_mech", actorId, pilotId: PILOT, mechId: GAP_MECH, loadoutId: GAP_LOADOUT, name: GAP_MECH_NAME });
  apply({ type: "select_frame", actorId, pilotId: PILOT, mechId: GAP_MECH, frameId: EVEREST });
  apply({ type: "equip_system", actorId, pilotId: PILOT, mechId: GAP_MECH, loadoutId: GAP_LOADOUT, systemId: GAP_SYSTEM });
  apply({ type: "equip_system", actorId, pilotId: PILOT, mechId: GAP_MECH, loadoutId: GAP_LOADOUT, systemId: REACHED_SYSTEM });

  apply({ type: "create_mech", actorId, pilotId: PILOT, mechId: CONTROL_MECH, loadoutId: CONTROL_LOADOUT, name: CONTROL_MECH_NAME });
  apply({ type: "select_frame", actorId, pilotId: PILOT, mechId: CONTROL_MECH, frameId: EVEREST });
  apply({ type: "equip_system", actorId, pilotId: PILOT, mechId: CONTROL_MECH, loadoutId: CONTROL_LOADOUT, systemId: REACHED_SYSTEM });

  return history.state;
}

/** An empty encounter. The picker adds an UNPLACED combatant, so no canvas interaction is needed. */
function seededEncounter(): EncounterState {
  return emptyEncounter(ENCOUNTER_ID, ENCOUNTER_TITLE, "2d-square");
}

function combatantCount(stack: Stack): number {
  return Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).length;
}

function windowCard(page: Page, windowId: string): Locator {
  return page.locator(`[data-gms-window="${windowId}"]`);
}

describe.skipIf(chrome === null)("unmechanized-content — the fiction-only chip and deploy sub-tag, pinned by a self-seeded sidecar", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seededRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "unmechanized-fixture", files: fixtureSidecar() }],
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("precondition: the fixture sidecar parses clean and pins exactly the intended verdicts", () => {
    const compendium = loadCoreCompendium();
    const parsed = parseSidecar(fixtureSidecar());
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries.map((e) => e.id).sort()).toEqual(FIXTURE_ENTRIES.map((e) => e.id).sort());
    requireSidecarContent(parsed.entries, compendium);
    const overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));
    const verdict = (entryId: string, o = overlay) => classifyMechanization({ entryId, compendium, overlay: o });

    expect(verdict(`${GAP_TALENT}:1`)).toBe("unmechanized");
    expect(verdict(GAP_SYSTEM)).toBe("unmechanized");
    expect(verdict(`${REACHED_TALENT}:1`)).toBe("mechanized");
    expect(verdict(REACHED_SYSTEM)).toBe("mechanized");
    // What makes a never-merged overlay fail steps 3-4 rather than pass them: against the bare
    // SEED_OVERLAY a fetch failure degrades to, the reached controls are gaps too.
    expect(verdict(REACHED_SYSTEM, SEED_OVERLAY)).toBe("unmechanized");
    expect(verdict(`${REACHED_TALENT}:1`, SEED_OVERLAY)).toBe("unmechanized");
  });

  test("the chip marks only the gap on both sheets (suppressed while loading), and the picker flags only the gap mech while still deploying it", async () => {
    // ---- 1. D6 — hold the world-sidecars response so the overlay stays loading.
    const player = await stack.newPage();
    await player.setViewportSize({ width: 1440, height: 900 });
    let releaseSidecars!: () => void;
    const sidecarsHeld = new Promise<void>((resolve) => {
      releaseSidecars = resolve;
    });
    let sidecarRequests = 0;
    await player.route(`**${WORLD_SIDECARS_PATH}`, async (route) => {
      sidecarRequests += 1;
      await sidecarsHeld;
      await route.continue();
    });

    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: `Select pilot ${CALLSIGN}` }).click();
    const pilotWin = await openApp(player, "PILOT");
    await pilotWin.waitFor({ timeout: 15000 });
    const gapTalentRow = pilotWin.locator(".unit-sheet-lrow", { hasText: GAP_TALENT_NAME });
    const reachedTalentRow = pilotWin.locator(".unit-sheet-lrow", { hasText: REACHED_TALENT_NAME });
    await gapTalentRow.waitFor({ timeout: 15000 });
    await reachedTalentRow.waitFor({ timeout: 15000 });
    // The hold is really in force: the browser asked for the sidecars and has not been answered.
    expect(sidecarRequests).toBeGreaterThan(0);
    expect(await pilotWin.locator(CHIP).count()).toBe(0);

    releaseSidecars();

    // ---- 2. PILOT SHEET — the SAME mount gains exactly one chip once the overlay settles, and it
    // sits on the gap rank's row.
    await gapTalentRow.locator(CHIP).waitFor({ timeout: 15000 });
    expect(await pilotWin.locator(CHIP).count()).toBe(1);
    expect(await gapTalentRow.locator(CHIP).count()).toBe(1);
    expect(await reachedTalentRow.locator(CHIP).count()).toBe(0);
    expect((await gapTalentRow.locator(CHIP).innerText()).toLowerCase()).toContain("fiction-only");

    // ---- 3. MECH SHEET — the MECH page's sheet carries them (its EDIT mode, the editor, carries none).
    await openApp(player, "MECH");
    await openHangar(player);
    await hangarTile(player, GAP_MECH_NAME).click();
    const mechWin = railFrame(player, "MECH —");
    await mechWin.waitFor({ timeout: 15000 });
    const gapSystemRow = mechWin.locator(".unit-sheet-lrow", { hasText: GAP_SYSTEM_NAME });
    const reachedSystemRow = mechWin.locator(".unit-sheet-lrow", { hasText: REACHED_SYSTEM_NAME });
    await gapSystemRow.waitFor({ timeout: 15000 });
    await reachedSystemRow.waitFor({ timeout: 15000 });
    await gapSystemRow.locator(CHIP).waitFor({ timeout: 15000 });
    expect(await mechWin.locator(CHIP).count()).toBe(1);
    expect(await reachedSystemRow.locator(CHIP).count()).toBe(0);

    await player.close();

    // ---- 4. DEPLOY PICKER — the GM's backstop. Same driving as `invalid-loadout-flag.e2e.ts`.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(gm).waitFor({ timeout: 8000 });
    await setBoardMode(gm, "edit");
    await openUnitsPage(gm);

    const before = combatantCount(stack);
    await gm.getByRole("button", { name: "Add mech" }).click();
    const deployPicker = gm.locator('[data-gms-window="deploy-picker"]');
    await deployPicker.waitFor({ timeout: 10000 });
    const gapRow = deployPicker.locator(".cw-pick", { hasText: GAP_MECH_NAME });
    const controlRow = deployPicker.locator(".cw-pick", { hasText: CONTROL_MECH_NAME });
    await gapRow.waitFor({ timeout: 10000 });
    await controlRow.waitFor({ timeout: 10000 });
    // While the overlay loads, the Mechs section is held and no row is tagged. Both reads below are
    // immediate, so settle the hold first (a run where it never appeared detaches instantly).
    await deployPicker.locator(".cw-deploy-hold").waitFor({ state: "detached", timeout: 10000 });

    expect(await gapRow.locator(".cw-pick-fiction").count()).toBe(1);
    expect(await gapRow.locator(".cw-pick-fiction").innerText()).toContain("fiction-only content");
    expect(await controlRow.locator(".cw-pick-fiction").count()).toBe(0);
    // Advisory only: the flagged row stays enabled, like `cw-pick-invalid`.
    expect(await gapRow.isDisabled()).toBe(false);

    await gapRow.click();
    await deployPicker.waitFor({ state: "detached", timeout: 10000 });
    await waitFor(async () => combatantCount(stack) === before + 1, "the flagged mech's deploy to land on the server-authoritative encounter");
    expect(Object.values(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).some((c) => c.name === GAP_MECH_NAME)).toBe(true);

    await gm.close();
  }, 90000);
});
