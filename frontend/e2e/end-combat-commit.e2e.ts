/**
 * Flow — **END COMBAT commits the fight's wear and marks the fight over** (`between-encounter-flow`
 * 1.4, `end-combat`). The tool rail's END COMBAT (GM section) opens the commit panel
 * (`EndCombatPanel.tsx`). Ending dispatches `end_combat`: the server encounter carries
 * `combatEndedAt`, the round header reads COMBAT OVER on every stage and the GM's NEXT ROUND and
 * END COMBAT are gone. Ending also switches the table to Narrative, so every stage leaves the board
 * (`GameRoom.followCombatOver`, `decisions/0203` point 2, amended 2026-10-05); the GM reaches the
 * ended fight again by previewing it (*Peek* on ENCOUNTERS).
 *
 *   1. A seeded, damaged mech (Structure 2 of 4, Repair Cap 3 of the roster's 4) in a live fight:
 *      the panel shows its before → after row, and **Commit and end** makes the server roster's
 *      `printedMechs` match the fight, records the commit and ends the fight. Both stages land on
 *      Narrative; the GM's preview of the fight reads COMBAT OVER and offers "Undo commit".
 *      A keyed allied NPC in the same fight (`persistentNpcKey: "rocket"`, 3.4) gets its own row,
 *      and the same commit writes its HP to the roster's `npcWear` ledger.
 *   2. A second fixture takes **End without committing**: the fight ends, the table goes to
 *      Narrative and the roster is unchanged. The GM's preview of the fight offers COMMIT WEAR in
 *      END COMBAT's place; it opens the same rows as a commit-only panel, and committing records
 *      the commit and hands the rail to Undo commit.
 *   3. A third fixture is ended without a commit, then wrapped up from the Director alone: ENCOUNTERS
 *      marks its row "wear not committed", the Director's ENDED FIGHTS row commits the wear through
 *      the same commit-only panel, and REOPEN resumes the fight and puts it back on the table in one
 *      click, so the player's stage never shows the COMBAT OVER board.
 *
 * The fight is made live through the real `set_table_scene` game command (the same seam
 * `player-combat-surface.e2e.ts` uses); ending it goes through the panel. SKIPs cleanly on a
 * browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { spawnNpc } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, serverRoster, waitFor } from "./harness";
import { shotDir } from "./artifacts";
import { deployMech } from "../src/lib/encounter/deploy";
import { closeRailPage, joinLiveCombat, loginAsGm, loginAsPlayer, openApp, openCombat } from "./steps";

const chrome = resolveChrome();
const OVER = "COMBATOVERAFTERROUND1";
const COMMIT_ID = "hangar";
const SCRATCH_ID = "scratch";
const WRAPUP_ID = "wrapup";
const CALLSIGN = "GUVNA";
const MECH_NAME = "Everest One";

function pilot(): PilotData {
  return {
    id: "p1",
    callsign: CALLSIGN,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: { m1: { repairsRemaining: 4 } },
    mechs: [{ id: "m1", name: MECH_NAME, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: PLAYER_SLOT,
  };
}

function seedRoster(): RosterState {
  return { schemaVersion: 10, pilots: { p1: pilot() }, npcWear: { rocket: { hp: 27 } } };
}

/** A fight the mech left at Structure 2 with 3 Repairs remaining, and ROCKET (keyed `rocket`) at 18 HP. */
function damagedFight(id: string, name: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, name, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  const d = deployMech({ actorId: "gm", pilot: pilot(), mechIdx: 0, compendium, combatantId: "mech1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mech1", to: { grid: "square", x: 3, y: 3 } })).state;
  const rig = { id: "npcc_rig", name: "ROCKET", stats: { hp: [40, 40, 40], structure: [2, 2, 2], stress: [2, 2, 2], size: 2 } };
  const rocket = unwrap(spawnNpc({ combatantId: "rocket1", npcClass: rig, tier: 1, compendium, allegiance: "pc", persistent: { key: "rocket", wear: { hp: 27 } } }));
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...rocket, current: { ...rocket.current, hp: 18 } } })).state;
  const c = s.combatants.mech1!;
  return {
    ...s,
    combatants: { ...s.combatants, mech1: { ...c, current: { ...c.current, structure: 2, resources: { ...c.current.resources, repair_cap: 3 } } } },
  };
}

async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Log the player in, pick the pilot, and wait for the live fight on the player's stage. */
async function playerAtLiveFight(page: Page, stack: Stack): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsPlayer(page, stack.frontendUrl);
  await page.getByRole("button", { name: `Select pilot ${CALLSIGN}` }).click();
  await joinLiveCombat(page);
}

/** The server encounter's end stamp (`undefined` while the fight is live). */
function endedAt(stack: Stack, encounterId: string): string | undefined {
  return stack.world.resolveEncounter(encounterId).state.combatEndedAt;
}

/** The round header's readout on `page`, whitespace-collapsed. */
async function roundReadout(page: Page): Promise<string> {
  return ((await page.getByTestId("round-header-round").textContent()) ?? "").replace(/\s+/g, "");
}

/** Wait for `page`'s stage to show the Narrative scene (the board is gone). */
async function onNarrative(page: Page): Promise<void> {
  await page.getByRole("region", { name: "Narrative scene" }).waitFor({ timeout: 15000 });
  expect(await page.locator(".shell-stage .combat-stage-wrap").count()).toBe(0);
}

/**
 * The GM previews an encounter from ENCOUNTERS (*Peek*), waits for its board, and closes the page so
 * the board's own modals are not under it (the preview stays on the stage).
 */
async function gmPreviews(page: Page, name: string): Promise<void> {
  await openApp(page, "ENCOUNTERS");
  await page.getByRole("button", { name: `Peek ${name}`, exact: true }).click();
  await page.locator(".shell-stage .combat-stage-wrap").waitFor({ timeout: 15000 });
  await closeRailPage(page);
  await page.getByRole("status", { name: "Preview" }).waitFor({ timeout: 5000 });
}

/** The GM on the live fight, with the END COMBAT panel open. */
async function gmOpensEndPanel(page: Page, stack: Stack, encounterId: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsGm(page, stack.frontendUrl);
  await openCombat(page, stack, encounterId);
  await page.locator(".combat-tool-rail").getByRole("button", { name: "End combat", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "End combat" });
  await panel.waitFor({ timeout: 15000 });
  return panel;
}

describe.skipIf(chrome === null)("END COMBAT commits the fight's wear (between-encounter-flow 1.4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: {
        [COMMIT_ID]: { snapshot: { state: damagedFight(COMMIT_ID, "Hangar Bay") } },
        [SCRATCH_ID]: { snapshot: { state: damagedFight(SCRATCH_ID, "Scratch Fight") } },
        [WRAPUP_ID]: { snapshot: { state: damagedFight(WRAPUP_ID, "Wrapup Fight") } },
      },
    });
  }, 120000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the panel shows the before → after row; Commit and end writes the roster and every stage goes to Narrative", async () => {
    await setActive(stack, COMMIT_ID);
    const player = await stack.newPage();
    await playerAtLiveFight(player, stack);

    const gm = await stack.newPage();
    const panel = await gmOpensEndPanel(gm, stack, COMMIT_ID);
    const row = panel.locator('[data-combatant="mech1"]');
    await row.waitFor({ timeout: 15000 });
    expect(await row.locator(".ecp-changes").textContent()).toBe("Structure 4→2, Repairs 4→3");
    const npcRow = panel.locator('[data-combatant="rocket1"]');
    expect(await npcRow.locator(".ecp-name").textContent()).toBe("ROCKET (rocket)");
    expect(await npcRow.locator(".ecp-changes").textContent()).toBe("HP 27→18");
    expect(await panel.locator(".ecp-warn").count()).toBe(0);

    await panel.getByRole("button", { name: "Commit and end", exact: true }).click();
    await waitFor(
      () => Bun.deepEquals(serverRoster(stack.world).pilots.p1!.printedMechs.m1, { structure: 2, repairsRemaining: 3 }),
      "server roster to carry the committed wear",
    );
    expect(serverRoster(stack.world).encounterCommits?.[COMMIT_ID]).toBeDefined();
    expect(serverRoster(stack.world).npcWear).toEqual({ rocket: { hp: 18 } });
    // The fight is over on the server, and the table left it for Narrative on every stage.
    await waitFor(() => endedAt(stack, COMMIT_ID) !== undefined, "server encounter to carry combatEndedAt");
    await waitFor(() => stack.world.game.state.tableScene.kind === "narrative", "the table scene to switch to Narrative");
    await onNarrative(gm);
    await onNarrative(player);
    // The GM's preview of the ended fight reads COMBAT OVER, with the turn flow closed and the
    // commit walk-back on the rail.
    await gmPreviews(gm, "Hangar Bay");
    await waitFor(async () => (await roundReadout(gm)) === OVER, "GM round header to read COMBAT OVER");
    expect(await gm.getByTestId("round-header-next").count()).toBe(0);
    expect(await gm.locator(".combat-tool-rail").getByRole("button", { name: "End combat", exact: true }).count()).toBe(0);
    await gm.getByRole("button", { name: "Undo commit", exact: true }).waitFor({ timeout: 15000 });
    await gm.screenshot({ path: `${shotDir()}/end-combat-gm-over.png` });
  }, 90000);

  test("End without committing ends the fight and leaves the roster unchanged", async () => {
    await setActive(stack, SCRATCH_ID);
    const before = JSON.stringify(serverRoster(stack.world));
    const player = await stack.newPage();
    await playerAtLiveFight(player, stack);

    const gm = await stack.newPage();
    const panel = await gmOpensEndPanel(gm, stack, SCRATCH_ID);
    await panel.locator('[data-combatant="mech1"]').waitFor({ timeout: 15000 });
    await panel.getByRole("button", { name: "End without committing", exact: true }).click();

    // The window: the server marked the fight over (the GM's end landed), THEN the table is on
    // Narrative everywhere and the roster is unchanged.
    await waitFor(() => endedAt(stack, SCRATCH_ID) !== undefined, "server encounter to carry combatEndedAt");
    await waitFor(() => stack.world.game.state.tableScene.kind === "narrative", "the table scene to switch to Narrative");
    await onNarrative(gm);
    await onNarrative(player);
    expect(JSON.stringify(serverRoster(stack.world))).toBe(before);
    expect(serverRoster(stack.world).encounterCommits?.[SCRATCH_ID]).toBeUndefined();

    // The commit is not stranded: the GM's preview of the ended fight has COMMIT WEAR where END
    // COMBAT was, and it opens the same rows as a commit-only panel.
    await gmPreviews(gm, "Scratch Fight");
    const rail = gm.locator(".combat-tool-rail");
    await rail.getByRole("button", { name: "Commit wear", exact: true }).waitFor({ timeout: 15000 });
    expect(await rail.getByRole("button", { name: "End combat", exact: true }).count()).toBe(0);
    await gm.screenshot({ path: `${shotDir()}/end-combat-commit-wear-rail.png` });
    await rail.getByRole("button", { name: "Commit wear", exact: true }).click();
    const commitPanel = gm.getByRole("dialog", { name: "Commit wear" });
    await commitPanel.locator('[data-combatant="mech1"]').waitFor({ timeout: 15000 });
    expect(await commitPanel.getByRole("button", { name: "End without committing", exact: true }).count()).toBe(0);
    await commitPanel.getByRole("button", { name: "Commit wear", exact: true }).click();
    await waitFor(() => serverRoster(stack.world).encounterCommits?.[SCRATCH_ID] !== undefined, "server roster to record the post-end commit");
    await commitPanel.waitFor({ state: "detached", timeout: 15000 });
    // Committed: COMMIT WEAR leaves the rail, Undo commit takes over, and the fight stays over.
    await gm.getByRole("button", { name: "Undo commit", exact: true }).waitFor({ timeout: 15000 });
    await waitFor(async () => (await rail.getByRole("button", { name: "Commit wear", exact: true }).count()) === 0, "COMMIT WEAR to leave the rail");
    expect(endedAt(stack, SCRATCH_ID)).toBeDefined();
  }, 90000);

  test("the Director wraps up an ended fight: COMMIT WEAR from its row, then REOPEN straight back onto the table", async () => {
    await setActive(stack, WRAPUP_ID);
    const player = await stack.newPage();
    await playerAtLiveFight(player, stack);
    const gm = await stack.newPage();
    const panel = await gmOpensEndPanel(gm, stack, WRAPUP_ID);
    await panel.locator('[data-combatant="mech1"]').waitFor({ timeout: 15000 });
    await panel.getByRole("button", { name: "End without committing", exact: true }).click();
    await waitFor(() => stack.world.game.state.tableScene.kind === "narrative", "the table scene to switch to Narrative");
    await onNarrative(player);

    // From here on, any COMBAT OVER header on the player's screen is the glimpse REOPEN must avoid.
    await player.evaluate(() => {
      const w = window as unknown as { __sawOver: boolean };
      w.__sawOver = false;
      new MutationObserver(() => {
        const t = document.querySelector('[data-testid="round-header-round"]')?.textContent ?? "";
        if (t.includes("COMBAT OVER")) w.__sawOver = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });

    // ENCOUNTERS flags the owed wear on the fight's row.
    const encounters = await openApp(gm, "ENCOUNTERS");
    await encounters.locator(`[data-scene="${WRAPUP_ID}"]`).getByText("Over · wear not committed").waitFor({ timeout: 10000 });

    // The Director's ENDED FIGHTS row commits it through the commit-only panel.
    const director = await openApp(gm, "DIRECTOR");
    const row = director.locator(`.dir-ended-row[data-encounter="${WRAPUP_ID}"]`);
    await row.getByText("Over · wear not committed").waitFor({ timeout: 10000 });
    await row.scrollIntoViewIfNeeded();
    await gm.screenshot({ path: `${shotDir()}/end-combat-director-ended-row.png` });
    await row.getByRole("button", { name: "Commit wear from Wrapup Fight" }).click();
    const commitPanel = gm.getByRole("dialog", { name: "Commit wear" });
    await commitPanel.locator('[data-combatant="mech1"]').waitFor({ timeout: 15000 });
    await commitPanel.getByRole("button", { name: "Commit wear", exact: true }).click();
    await waitFor(() => serverRoster(stack.world).encounterCommits?.[WRAPUP_ID] !== undefined, "server roster to record the Director's commit");
    await commitPanel.waitFor({ state: "detached", timeout: 15000 });
    await row.getByText("Over · wear committed").waitFor({ timeout: 10000 });
    expect(await row.getByRole("button", { name: "Commit wear from Wrapup Fight" }).count()).toBe(0);

    // REOPEN: one click resumes the fight and the server puts it back on the table.
    await row.getByRole("button", { name: "Reopen Wrapup Fight" }).click();
    await waitFor(() => endedAt(stack, WRAPUP_ID) === undefined, "the fight to reopen");
    await waitFor(
      () => Bun.deepEquals(stack.world.game.state.tableScene, { kind: "encounter", encounterId: WRAPUP_ID }),
      "the reopened fight to go back on the table",
    );
    await joinLiveCombat(player);
    await waitFor(async () => (await roundReadout(player)).length > 0, "the player's round header to render");
    expect(await roundReadout(player)).not.toBe(OVER);
    expect(await player.evaluate(() => (window as unknown as { __sawOver: boolean }).__sawOver)).toBe(false);
  }, 90000);
});
