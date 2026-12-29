/**
 * Flow — the browser witness for **allow-and-flag on an invalid loadout**. `set_core_bonus`/
 * `un_retrofit_mount` stay non-mutating and non-rejecting: untaking a core bonus a mount's legality
 * depended on is NEVER rejected, and the resulting persisted-invalid loadout is flagged, never
 * blocked, on every roster surface. Every other surface (sheet band, forge badge, CLI line) has its
 * own unit/CLI-tier pin; this flow's job is the two surfaces that can only be proven in a real
 * renderer, plus the deploy-still-succeeds claim:
 *
 *   1. **Build the invalid state through real roster commands** — the same repro
 *      `packages/domain/src/reducer.test.ts`'s "Balor + cb_improved_armament" pin and
 *      `cli/proofs/core-bonus-untake-invalid-loadout.test.ts` drive: a Balor (native Main/Heavy), take
 *      Improved Armament (composes a bonus Flex mount as the brace), fill Main, equip the Cyclone
 *      Pulse Rifle (Superheavy) in Heavy — legal, braced by the bonus Flex mount — then UNTAKE
 *      Improved Armament. Every command is `unwrap`ped (asserted `ok`), so a rejection anywhere in
 *      the sequence fails the seed loudly rather than producing a silently-different fixture. Real
 *      `RosterHistory.applyCommand` over the actual `applyRoster` reducer — never a hand-built
 *      `PilotData`/`MechData` literal with the illegal mount baked in.
 *   2. **The MECH sheet's hazard band renders, in VIEW and in EDIT** — `MechBuildSheet`'s
 *      `.unit-sheet-hazard`, opened via the GM's ROSTER.app (GM ⇒ anything, `GmRoster.tsx`),
 *      carrying the exact "Superheavy weapon needs another mount left empty for bracing" message
 *      the headless tier proves — this is the real-Chrome witness that the band mounts in a live
 *      browser, and stays up alongside EDIT's controls (`decisions/0206` point 4).
 *   3. **The DEPLOY picker's hazard row renders, AND deploys anyway** — COMBAT.app's EDIT UNITS
 *      window, ＋ Add mech (`DeployPickerBody`): the invalid mech's row carries `.cw-pick-invalid`
 *      ("· ⚠ invalid loadout") and its `title` names the violation, while the deploy button stays
 *      enabled (unlike the genuinely-disabled "no frame" row) — clicking it still calls `onPickMech`
 *      unchanged. The combatant landing on server-authoritative encounter state IS the
 *      spawn-stays-legal proof (flag, never block). `deploy.test.ts` pins this at the row-model
 *      tier; this is the DOM + real-click witness, for which no happy-dom harness exists.
 *
 * Deliberately a standalone flow, not an extension of `combat-windows.e2e.ts` — that file carries an
 * unrelated known red (`commitField`'s missing ws round-trip wait).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyEncounter, emptyRoster, type EncounterState, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, openApp, openUnitsPage, roundReadout, setBoardMode } from "./steps";
import type { Locator, Page } from "playwright-core";

/**
 * One rail page by its header title. Scoped to the page frame, not the persistent `.shell-panel`:
 * during a page swap the outgoing page lingers in the same panel for its exit frame, so a
 * panel-scoped locator can resolve inside both pages.
 */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}


const chrome = resolveChrome();

const ENCOUNTER_ID = "deploy-check";
const ENCOUNTER_TITLE = "Deploy Check";
const PILOT = "invalid-loadout-pilot";
const MECH = "invalid-loadout-mech";
const LOADOUT = "invalid-loadout-loadout";
const MECH_NAME = "Workhorse";

// Mirrors `reducer.test.ts`'s "Balor + cb_improved_armament" pin and the CLI's
// `cli/proofs/core-bonus-untake-invalid-loadout.test.ts` (GMS ids, license 3 covers it).
const BALOR = "mf_balor"; // HORUS, license "balor" — native mounts [Main(0), Heavy(1)]
const CB_IMPROVED_ARMAMENT = "cb_improved_armament"; // GMS, add_mount Flex, <3-native-mount cap
const W_MAIN = "mw_assault_rifle"; // GMS, size Main — fills the Main mount (0)
const W_SUPER = "mw_cyclone_pulse_rifle"; // GMS, size Superheavy — fits the Heavy mount (1) only
const HAZARD_MESSAGE = "Superheavy weapon needs another mount left empty for bracing";

/**
 * The invalid-loadout fixture, built exclusively through real `RosterHistory.applyCommand`
 * calls over the actual `applyRoster` reducer — the untake path, not hand-injected state.
 * Every command is `unwrap`ped: a rejection anywhere (a typo'd id, a missing prerequisite)
 * fails the seed loudly instead of silently producing a different fixture than intended.
 * Owned by "gm" so the GM's own ROSTER.app and the DEPLOY picker's "pilots" source both see it
 * with no second login.
 */
function seededRoster(): RosterState {
  const compendium = loadCoreCompendium();
  const history = new RosterHistory(emptyRoster(), compendium);
  const apply = (cmd: Parameters<RosterHistory["applyCommand"]>[0]) => unwrap(history.applyCommand(cmd, "gm"));

  apply({ type: "create_pilot", actorId: "gm", pilotId: PILOT, callsign: "ROOK", name: "Ada Vex", owner: "gm" });
  apply({ type: "set_level", actorId: "gm", pilotId: PILOT, level: 3 }); // budget floor(3/3) = 1
  apply({ type: "set_license_rank", actorId: "gm", pilotId: PILOT, licenseId: "balor", rank: 2 });
  apply({ type: "set_core_bonus", actorId: "gm", pilotId: PILOT, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
  apply({ type: "create_mech", actorId: "gm", pilotId: PILOT, mechId: MECH, loadoutId: LOADOUT, name: MECH_NAME });
  apply({ type: "select_frame", actorId: "gm", pilotId: PILOT, mechId: MECH, frameId: BALOR });
  apply({ type: "equip_weapon", actorId: "gm", pilotId: PILOT, mechId: MECH, loadoutId: LOADOUT, mountIdx: 0, slotIdx: 0, weaponId: W_MAIN });
  apply({ type: "equip_weapon", actorId: "gm", pilotId: PILOT, mechId: MECH, loadoutId: LOADOUT, mountIdx: 1, slotIdx: 0, weaponId: W_SUPER });
  // Legal here — the empty Improved Armament Flex mount braces the Superheavy. The untake below
  // is the defect-class command: `set_core_bonus` never touches the mech, so it is accepted too.
  apply({ type: "set_core_bonus", actorId: "gm", pilotId: PILOT, bonusId: CB_IMPROVED_ARMAMENT, taken: false });

  return history.state;
}

/** An empty encounter — no combatants placed. The flow never needs canvas/token interaction:
 *  the deploy picker adds an UNPLACED combatant, and "lands" is proven off server state alone. */
function seededEncounter(): EncounterState {
  return emptyEncounter(ENCOUNTER_ID, ENCOUNTER_TITLE, "2d-square");
}

/** The server's authoritative combatant count for the seeded encounter. */
function combatantCount(stack: Stack): number {
  return Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).length;
}

describe.skipIf(chrome === null)("invalid-loadout-flag — allow-and-flag, deploy stays legal (core-bonus-untake-invalid-loadout)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seededRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("untaking Improved Armament flags the persisted-invalid mech in the editor AND the deploy picker; deploying it anyway still lands the combatant", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    // ---- 1. THE SHEET HAZARD BAND — GM's ROSTER page opens the seeded (already-invalid) mech on
    // the MECH page; its sheet flags the loadout, and EDIT keeps the flag on the same sheet.
    await openApp(page, "ROSTER");
    await page.getByTitle(`Configure ${MECH_NAME}`).click();
    const mechWin = railFrame(page, "MECH —");
    await mechWin.waitFor({ timeout: 15000 });
    const sheetHazard = mechWin.locator(".unit-sheet-hazard");
    await sheetHazard.waitFor({ timeout: 15000 });
    expect(await sheetHazard.innerText()).toContain(HAZARD_MESSAGE);
    await mechWin.locator(".unit-sheet-build.is-mech").getByRole("button", { name: "EDIT", exact: true }).click();

    await mechWin.locator(".unit-sheet-editbar").waitFor({ timeout: 15000 });
    expect(await sheetHazard.innerText()).toContain(HAZARD_MESSAGE);
    // The sheet stays fully editable alongside the flag: the weapon rows still carry their controls.
    expect(await mechWin.getByRole("button", { name: /^unequip /i }).count()).toBeGreaterThan(0);

    // ---- 2. THE DEPLOY PICKER'S HAZARD ROW — drive to the combat surface, flip to EDIT, open
    // UNITS, and open the transient DEPLOY picker (kind "mech"). Same selectors + wait shape as
    // `combat-windows.e2e.ts`'s ADD MECH driving.
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(page).waitFor({ timeout: 8000 });
    await setBoardMode(page, "edit");
    await openUnitsPage(page);

    const before = combatantCount(stack);
    await page.getByRole("button", { name: "Add mech" }).click();
    // Scope to the DEPLOY picker window itself (`data-gms-window="deploy-picker"`), not a bare
    // `getByText("ADD MECH")` — that text-match is case-insensitive and ALSO matches the
    // always-visible "＋ Add mech" button, so it would resolve immediately whether or not the
    // picker actually opened (and later never detach once the picker closes, since the add
    // button stays on screen).
    const deployPicker = page.locator('[data-gms-window="deploy-picker"]');
    await deployPicker.waitFor({ timeout: 10000 });

    const mechRow = deployPicker.locator(".cw-pick", { hasText: MECH_NAME });
    await mechRow.waitFor({ timeout: 10000 });
    // Settle the OVERLAY-PENDING HOLD before reading `isDisabled`/`title` below
    // (`track-damage-event-family` Phase 2 step 8). While `CompendiumState.loadingOverlay` is true
    // the Mechs section renders a `.cw-deploy-hold` banner and disables every row — a deploy in
    // that window would freeze no limited-use caps, permanently. Both reads below are IMMEDIATE
    // (not auto-waited the way `.click()` is), so without this they race the sidecar fetch. A run
    // where the banner never appeared at all detaches instantly, so this costs nothing.
    await deployPicker.locator(".cw-deploy-hold").waitFor({ state: "detached", timeout: 10000 });
    // The hazard sub-tag is present — a positive witness the row is genuinely flagged, not just
    // present.
    expect(await mechRow.locator(".cw-pick-invalid").count()).toBe(1);
    expect(await mechRow.locator(".cw-pick-invalid").innerText()).toContain("invalid loadout");
    const title = await mechRow.getAttribute("title");
    expect(title).toContain("invalid loadout");
    expect(title).toContain(HAZARD_MESSAGE);
    // The row stays enabled — an invalid loadout is a presentation-only flag, never a block,
    // unlike the genuinely-disabled "no frame" row.
    expect(await mechRow.isDisabled()).toBe(false);

    // ---- 3. DEPLOY IT ANYWAY — clicking the flagged row still deploys (`onPickMech`,
    // unchanged by the flag). The picker self-closes once the deploy lands.
    await mechRow.click();
    await deployPicker.waitFor({ state: "detached", timeout: 10000 });

    // ---- 4. THE COMBATANT ACTUALLY LANDS — server-authoritative, spawn-stays-legal witnessed
    // in real Chrome: the encounter's combatant count grew by one off a flagged mech, and the new
    // combatant is visible (unplaced) in the Players section.
    await waitFor(async () => combatantCount(stack) === before + 1, "the flagged mech's deploy to land on the server-authoritative encounter");
    await page.locator(".cw-units").getByText("Players").first().waitFor({ timeout: 10000 });
    expect(await page.getByRole("button", { name: new RegExp(MECH_NAME) }).count()).toBeGreaterThan(0);
    await page.getByText("not on board").first().waitFor({ timeout: 10000 });

    await page.close();
  }, 60000);
});
