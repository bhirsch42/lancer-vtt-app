/**
 * Flow — **switching rooms from the stage**: a GM previews another encounter room from the ENCOUNTERS
 * rail page's *Peek* (`decisions/0203` point 7; COMBAT's top-bar room switcher retired with the bar,
 * `website-shell` 4.3), and each room's state is independently synced. The stage shows the other
 * room under the PEEKING bar, and the table's scene is untouched; RETURN brings the table's room
 * back.
 *
 * It boots ONE stack seeding TWO named rooms: `arena` ("Arena Room") with a real, placed Everest
 * mech (deployed the production `deployMech` → `spawnMech` way), and `solo` ("Solo Room") with no
 * combatants at all. It logs in as the GM, opens `arena`, confirms the mech is listed (the UNITS
 * rail page, which COMBAT fills, so it also proves the page follows the stage's room), views `solo`,
 * confirms the stage followed AND the mech is absent (room B is genuinely independent, not a
 * re-skinned room A), then RETURNs to `arena` and confirms its mech is still there (round-trip, no
 * data loss). SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, openApp, openUnitsPage, roundReadout } from "./steps";

const chrome = resolveChrome();
const ARENA_ID = "arena";
const SOLO_ID = "solo";
const ARENA_NAME = "Arena Room";
const SOLO_NAME = "Solo Room";
const EVEREST = "mf_standard_pattern_i_everest";
const MECH_NAME = "Everest One";

/** A level-2 Everest pilot with an unarmed mech — the loadout doesn't matter for this flow, only
 *  that the combatant is real and placed on the board. */
function pilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: MECH_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "gm",
  };
}

/** Room A ("Arena Room"): a 12×12 board with ONE real, placed mech at (4, 4). */
function seededArena(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ARENA_ID, ARENA_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: pilot(), mechIdx: 0, compendium, combatantId: "mech1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mech1", to: { grid: "square", x: 4, y: 4 } })).state;
  return s;
}

/** Room B ("Solo Room"): an empty 12×12 board — no combatants, proving the two rooms are genuinely independent. */
function seededSolo(): EncounterState {
  let s = emptyEncounter(SOLO_ID, SOLO_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  return s;
}

describe.skipIf(chrome === null)("in-combat room switcher (combat-room-switching)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ARENA_ID]: { snapshot: { state: seededArena() } },
        [SOLO_ID]: { snapshot: { state: seededSolo() } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Put an encounter on the table and wait for its board in PLAY (the default). */
  async function openCombatRoom(page: Page, encounterId: string): Promise<void> {
    await gotoStage(page, stack, encounterId);
    await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default
  }

  /** The UNITS rail page's `.cw-unit-name` texts — the DOM-based combatant presence/absence check. */
  async function unitNames(page: Page): Promise<string[]> {
    const units = await openUnitsPage(page);
    return units.locator(".cw-unit-name").allTextContents();
  }

  /** *Peek* a room from the ENCOUNTERS page: this GM's stage previews it. */
  async function peek(page: Page, name: string, encounterId: string): Promise<void> {
    const encounters = await openApp(page, "ENCOUNTERS");
    await encounters.getByRole("button", { name: `Peek ${name}`, exact: true }).click();
    await page.locator(`.shell-stage-combat[data-encounter="${encounterId}"]`).waitFor({ timeout: 8000 });
  }

  test("ENCOUNTERS' Peek previews another room; each room stays independently synced, and UNITS follows the stage", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    // Room A is on the table; its mech is listed.
    await openCombatRoom(page, ARENA_ID);
    expect(await unitNames(page)).toContain(MECH_NAME);

    // Preview room B.
    await peek(page, SOLO_NAME, SOLO_ID);
    // A preview, not a table change: the bar names both, and the server's table scene is still A.
    const bar = page.getByRole("status", { name: "Preview" });
    // The bar names rooms once its encounter list lands (until then it shows the ids).
    await waitFor(async () => ((await bar.textContent()) ?? "").includes(`PEEKING ${SOLO_NAME.toUpperCase()}`), "the preview bar names the peeked room");
    expect(await bar.textContent()).toContain(`ON TABLE: ${ARENA_NAME.toUpperCase()}`);
    expect(stack.world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: ARENA_ID });
    // Room B is genuinely independent: room A's mech is absent here.
    expect(await unitNames(page)).not.toContain(MECH_NAME);

    // RETURN to room A — its state (the placed mech) is intact, untouched by the visit to B.
    await bar.getByRole("button", { name: "RETURN", exact: true }).click();
    await page.locator(`.shell-stage-combat[data-encounter="${ARENA_ID}"]`).waitFor({ timeout: 8000 });
    expect(await page.getByRole("status", { name: "Preview" }).count()).toBe(0);
    expect(await unitNames(page)).toContain(MECH_NAME);

    await page.close();
  }, 60000);
});
