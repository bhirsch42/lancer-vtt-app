/**
 * Flow — the **player combat surface**: a player joins the live fight on the shared board,
 * PLAY-locked and owner-scoped. Boots a seeded world with one player-owned pilot (so the picker
 * lands the player on the shell), a one-unit encounter, and the GM's **table scene** set
 * server-side (the real `set_table_scene` game command — the same path the ENCOUNTERS page's
 * *Put on table* drives), then drives the genuine browser surfaces:
 *
 *   - **the GM shows the fight** — the player's stage mounts COMBAT.app the moment an encounter
 *     becomes the table scene, without a reload or a click (`decisions/0203` point 2: players
 *     never navigate into a fight; there is no `/combat` route or JOIN COMBAT link).
 *   - **PLAY-only lockdown** — on the player's surface the EDIT/PLAY switch is ABSENT (EDIT is
 *     unreachable, not merely disabled), and the GM turn-flow controls (Advance Turn / End Round)
 *     and the GM END COMBAT control are ABSENT. (Screenshot `PLAYER_SURFACE_SHOT`.)
 *   - **the scene moves on** — when the GM puts the table back on the narrative scene, the
 *     player's stage changes in place: no stand-down card, no spinner, no route change.
 *
 * No on-canvas pointer/drag is needed here — every assertion is DOM-level.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { END_TURN_BUTTON, boardCellPoint, closeUnitSheet, endTurn, joinLiveCombat, loginAsGm, loginAsPlayer, openCombat, openUnitSheet, reducesMotion, setBoardMode } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "live-fight";
/** A two-sided fight for the lit wing: `live-fight`'s units all stand on the pc side. */
const WING_ENCOUNTER_ID = "wing-fight";
const SHOT_DIR = shotDir();
const PLAYER_SURFACE_SHOT = process.env.PLAYER_SURFACE_SHOT ?? `${SHOT_DIR}/player-combat-surface.png`;

/** A pilot OWNED BY THE PLAYER SLOT flying an Everest (so the spawned combatant is player-controlled). */
function playerPilot(): PilotData {
  return {
    id: "seed-pilot-1",
    callsign: "Recon",
    name: "Ada Vasquez",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [
      {
        id: "seed-mech-1",
        name: "Recon One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

/** A GM-owned NPC enemy combatant (`controllerSlotId: null`) — the contrast unit a player does NOT control. */
function enemyCombatant(): Combatant {
  return {
    id: "enemy-1",
    kind: "mech",
    name: "Hostile Drone",
    base: {
      maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [], allegiance: "pc",
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(6, 6),
    controllerSlotId: null,
  };
}

/** A second player-owned unit, for the GM's START TURN: the GM acting through a player's unit does
 *  not start its turn (`controlsActivation`), so the inspector offers the GM an explicit START TURN. */
function wingman(): Combatant {
  return {
    id: "wing-1",
    kind: "mech",
    name: "Wingman",
    base: { maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 12, heat: 0 },
    statuses: [],
    pos: squareCell(8, 8),
    controllerSlotId: PLAYER_SLOT,
  };
}

/**
 * A square encounter with one deployed, player-owned Everest at (4, 4), a GM-owned enemy at (6, 6) and
 * the player-owned Wingman at (8, 8), with an **activation in progress** (`freshActivation()`) so every
 * unit is READY and the inspector headers offer their turn buttons.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Live Fight", "2d-square");
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: enemyCombatant() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: wingman() })).state;
  return { ...s, activation: freshActivation() };
}

/** The player's Everest and one hostile NPC, LANCERS picking. */
function wingEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(WING_ENCOUNTER_ID, "Wing Fight", "2d-square");
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  const hostile: Combatant = { ...enemyCombatant(), id: "npc-1", name: "Raider", base: { ...enemyCombatant().base, allegiance: "npc" } };
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile })).state;
  return { ...s, activation: freshActivation("pc") };
}

/** Set the table scene server-side (an encounter, or narrative for null) (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

describe.skipIf(chrome === null)("Player combat surface (Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: {
        [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } },
        [WING_ENCOUNTER_ID]: { snapshot: { state: wingEncounter() } },
      },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the player's stage mounts the fight when the GM puts it on the table, and the surface is PLAY-locked (no EDIT, no GM controls)", async () => {
    await setActive(stack, null); // start with no live fight
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(page, stack.frontendUrl);
      // Pick the owned pilot → land on the shell. No fight is live yet, so the stage shows the
      // narrative scene: the window that makes the board's absence a real read.
      await page.getByRole("button", { name: "Select pilot Recon" }).click();
      await page.getByRole("region", { name: "Narrative scene" }).waitFor({ timeout: 15000 });
      expect(await page.locator(".combat-stage-wrap").count()).toBe(0);
      const pathBefore = new URL(page.url()).pathname;

      // The GM puts this encounter on the table (the real `set_table_scene` game command) — it
      // broadcasts to the player's live session, and the stage mounts COMBAT without a click.
      await setActive(stack, ENCOUNTER_ID);
      await joinLiveCombat(page);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      // The URL never moved: the stage is server state, not a route (`decisions/0203` point 6).
      expect(new URL(page.url()).pathname).toBe(pathBefore);
      // One COMMS on screen: COMBAT's, portalled into the shell's column.
      expect(await page.locator(".comms").count()).toBe(1);
      expect(await page.locator(".combat-comms-sidebar").count()).toBe(0);

      await page.screenshot({ path: PLAYER_SURFACE_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[player-combat-surface] PLAY-locked player surface → ${PLAYER_SURFACE_SHOT}`);

      // EDIT is UNREACHABLE for a player: the Edit map toggle never renders,
      // so there's no path into the authoring desktop (UNITS-with-ADD / TERRAIN / DEPLOY / EDIT inspector).
      expect(await page.getByRole("button", { name: "Edit map", exact: true }).count()).toBe(0);
      // The GM turn-flow controls and END COMBAT are GM-only — absent here.
      expect(await page.getByRole("button", { name: "Advance Turn" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: "End Round" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /End combat/ }).count()).toBe(0);
    } finally {
      await page.close(); // release the player slot even on failure, so a later test isn't poisoned
    }
  }, 30000);

  test("when the GM moves the table to the narrative scene, a player's stage changes in place — no stand-down, no spinner", async () => {
    await setActive(stack, ENCOUNTER_ID);
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(page, stack.frontendUrl);
      await page.getByRole("button", { name: "Select pilot Recon" }).click();
      await joinLiveCombat(page);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      // The GM changes the scene — broadcasts to the player's live session.
      await setActive(stack, null);

      // The stage shows the narrative desk; the board is gone and no boot card or link spinner
      // stood in between. The narrative region is the window for the absences.
      await page.getByRole("region", { name: "Narrative scene" }).waitFor({ timeout: 15000 });
      expect(await page.locator(".combat-stage-wrap").count()).toBe(0);
      expect(await page.locator(".gms-boot-window").count()).toBe(0);
      expect(await page.getByText("LINKING TO ENCOUNTER").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30000);

  // The live surface shows the player its own units as CONTROLLABLE and the enemy as watch-only. The
  // board draws both tokens, and rings the player's own mech with the "mine" ring (G-D7) and not the
  // GM-owned enemy: the assertable half of "drive your own unit / not another's". (This read the TURN
  // rail's per-unit GO until the rail was retired, `decisions/0190`; the turn buttons themselves are
  // the inspector header's, covered by the next two tests.)
  //
  // The on-canvas pointer/drag legs are NOT driven here and are covered by a human pass —
  //   (a) dragging your own token to move it (Speed-budgeted `move_token`);
  //   (b) double-clicking your token to open its per-unit inspector, arming Skirmish, and clicking an
  //       enemy token to fire (`request_attack` → resolved attack writes the enemy's HP);
  //   (c) confirming the same gestures are inert on a token you don't own.
  // The server-side ownership gate beneath every one of these is proven over the ws path in
  // `backend/src/ownershipGate.integration.test.ts`.
  test("on the live surface a player sees its own unit as controllable (the mine ring) and the enemy as watch-only (no ring)", async () => {
    await setActive(stack, ENCOUNTER_ID);
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(page, stack.frontendUrl);
      await page.getByRole("button", { name: "Select pilot Recon" }).click();
      await joinLiveCombat(page);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });

      // Both tokens are on the player's board: the player can see the shared board's combatants.
      await waitFor(
        () => page.evaluate(() => ["c1", "enemy-1"].every((id) => window.__combatBoardDebug?.getTokenPos(id) !== undefined)),
        "both tokens are on the player's board",
      );
      // Control is OWNERSHIP-gated: the ring on the player's own unit, none on the enemy.
      const mine = await page.evaluate(() => window.__combatBoardDebug?.getMineTokenIds() ?? []);
      expect(mine).toContain("c1");
      expect(mine).not.toContain("enemy-1");
    } finally {
      await page.close();
    }
  }, 30000);

  // Passing moved off the TURN rail onto the inspector header (`turn-state-on-the-map` 3.3); it is
  // the header's END TURN on a READY unit since `turn-presence` Phase 3, confirming first. A player
  // gets it on a READY unit they control and on nothing else. The control comes first: the other
  // unit's inspector renders its READY state line (so the header is up and the unit is passable in
  // principle) with no END TURN. Then END TURN on the player's own mech asks once and ends its
  // turn, witnessed on the board's own record of the token's state.
  test("a player passes their own READY mech from its inspector's END TURN, and gets none on a unit they do not own", async () => {
    await setActive(stack, ENCOUNTER_ID);
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(page, stack.frontendUrl);
      await page.getByRole("button", { name: "Select pilot Recon" }).click();
      await joinLiveCombat(page);
      await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
      const tokenState = (id: string) => page.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i)?.state ?? null, id);
      await waitFor(async () => (await tokenState("c1")) === "ready", "the player's mech is drawn READY");

      const enemyAt = await boardCellPoint(page, { x: 6, y: 6 });
      const enemyPanel = await openUnitSheet(page, "enemy-1", { at: enemyAt });
      await enemyPanel.getByTestId("inspector-turn-state").waitFor({ timeout: 15000 });
      expect(await enemyPanel.getByTestId("inspector-turn-state").innerText()).toBe("READY");
      expect(await enemyPanel.getByRole("button", { name: END_TURN_BUTTON }).count()).toBe(0);
      await closeUnitSheet(page);

      const ownAt = await boardCellPoint(page, { x: 4, y: 4 });
      const ownPanel = await openUnitSheet(page, "c1", { at: ownAt });
      const end = ownPanel.getByRole("button", { name: END_TURN_BUTTON });
      await end.waitFor({ timeout: 15000 });
      // The confirm: a READY mech has its whole turn left, so the first press only asks.
      await end.click();
      expect(await end.innerText()).toBe("ARE YOU SURE? YOU HAVE ACTIONS LEFT");
      expect(await tokenState("c1")).toBe("ready");
      await endTurn(ownPanel);
      await waitFor(async () => (await tokenState("c1")) === "activated", "END TURN ends the player's turn: the token is drawn ACTIVATED");
      await waitFor(async () => (await ownPanel.getByTestId("inspector-turn-state").innerText()) === "DONE", "the sheet's state line reads DONE");
    } finally {
      await page.close();
    }
  }, 45000);

  // The rail's GO had one job the board cannot do: the GM starting a PLAYER-owned unit's turn, since
  // the GM acting through it is adjudication and folds no activation. It is now the inspector
  // header's GM-only START TURN (`turn-state-on-the-map` 3.3). The control is the GM-owned
  // Hostile Drone: acting starts its turn, so its header offers END TURN (a pass) and no START TURN.
  test("the GM starts a player-owned mech's turn from its inspector; a GM-owned unit offers no START TURN", async () => {
    await setActive(stack, ENCOUNTER_ID);
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true });
      const tokenState = (id: string) => page.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i)?.state ?? null, id);
      await waitFor(async () => (await tokenState("wing-1")) === "ready", "the Wingman is drawn READY");

      const droneAt = await boardCellPoint(page, { x: 6, y: 6 });
      const dronePanel = await openUnitSheet(page, "enemy-1", { at: droneAt });
      await dronePanel.getByRole("button", { name: "END TURN", exact: true }).waitFor({ timeout: 15000 });
      expect(await dronePanel.getByRole("button", { name: "START TURN", exact: true }).count()).toBe(0);
      await closeUnitSheet(page);

      const wingAt = await boardCellPoint(page, { x: 8, y: 8 });
      const wingPanel = await openUnitSheet(page, "wing-1", { at: wingAt });
      const start = wingPanel.getByRole("button", { name: "START TURN", exact: true });
      await start.waitFor({ timeout: 15000 });
      await start.click();
      await waitFor(async () => (await tokenState("wing-1")) === "active", "START TURN makes the Wingman ACTIVE on the board");
      await wingPanel.getByRole("button", { name: "END TURN", exact: true }).waitFor({ timeout: 8000 });
      expect(await start.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 45000);
  // `decisions/0203` point 9 (`website-shell` 4.3): COMBAT has no top bar. Its controls moved into the
  // tool rail's sections (TABLE: undo/redo for everyone; VIEW: G/O/K for everyone; GM: EDIT|PLAY and
  // END COMBAT for the GM only) and the strip's footer (LIVE and the clock); the Dice button went (DICE
  // is the strip's page). Checked for the GM in both modes and for a player; each rail is
  // screenshotted (`rail-*.png`).
  test("COMBAT has no top bar: its controls sit in the tool rail's sections and the strip footer, the GM's for the GM only", async () => {
    await setActive(stack, ENCOUNTER_ID);
    const sectionNames = async (page: import("playwright-core").Page, section: string) =>
      page.locator(`.combat-tool-rail [data-section="${section}"] button`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
    const expectChrome = async (page: import("playwright-core").Page, who: string) => {
      expect(await page.locator(".gms-menubar").count(), `${who}: no top bar`).toBe(0);
      expect(await page.getByRole("button", { name: "Dice", exact: true }).count(), `${who}: no COMBAT Dice button`).toBe(0);
      const table = await sectionNames(page, "table");
      expect(table.length, `${who}: TABLE has undo and redo [${table.join(", ")}]`).toBe(2);
      expect(table[0]).toMatch(/^Undo/);
      expect(table[1]).toMatch(/^Redo/);
      // LIVE and the clock in the collapsed strip's footer.
      await page.locator(".shell-strip .shell-live").waitFor({ timeout: 5000 });
      expect((await page.locator(".shell-strip .shell-clock").textContent())?.trim()).toMatch(/^\d{2}:\d{2}$/);
    };
    const shot = async (page: import("playwright-core").Page, name: string) => {
      const box = await page.locator(".combat-tool-rail").boundingBox();
      if (!box) return;
      const path = `${SHOT_DIR}/rail-${name}.png`;
      await page.screenshot({ path, clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 } });
      // eslint-disable-next-line no-console
      console.log(`[player-combat-surface] tool rail (${name}) → ${path}`);
    };

    const gm = await stack.browser.newPage();
    const player = await stack.browser.newPage();
    try {
      await gm.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(gm, stack.frontendUrl);
      await openCombat(gm, stack, ENCOUNTER_ID);
      for (const mode of ["play", "edit"] as const) {
        await setBoardMode(gm, mode);
        await expectChrome(gm, `GM ${mode}`);
        expect(await sectionNames(gm, "view")).toEqual(mode === "play" ? ["Grid", "Terrain mechanics", "Map key"] : ["Terrain mechanics", "Map key"]);
        // PLAY adds the GM OVERRIDE switch (`decisions/0209`) and the chain holds' two toggles
        // (`chained-resolution-sequence` 3.1); EDIT authors the map and runs no actions.
        expect(await sectionNames(gm, "gm")).toEqual(mode === "play" ? ["Edit map", "GM override", "Hold next", "Auto-hold", "End combat"] : ["Edit map", "End combat"]);
        await shot(gm, `gm-${mode}`);
      }
      // At 1280×800, in EDIT (the longest rail), every rail section and the strip's footer stay on screen.
      await gm.setViewportSize({ width: 1280, height: 800 });
      await waitFor(async () => {
        const rail = await gm.locator(".combat-tool-rail").boundingBox();
        const logOut = await gm.locator(".shell-strip").getByRole("button", { name: "Log Out" }).boundingBox();
        return rail !== null && logOut !== null && rail.y + rail.height <= 800 && logOut.y + logOut.height <= 800;
      }, "the GM's EDIT rail and the strip footer fit 1280×800");
      await shot(gm, "gm-edit-1280x800");

      await player.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(player, stack.frontendUrl);
      await player.getByRole("button", { name: "Select pilot Recon" }).click();
      await joinLiveCombat(player);
      await player.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await expectChrome(player, "player");
      expect(await sectionNames(player, "view")).toEqual(["Grid", "Terrain mechanics", "Map key"]);
      expect(await player.locator('.combat-tool-rail [data-section="gm"]').count()).toBe(0);
      for (const gmOnly of ["Edit map", "End combat", "Undo commit"]) expect(await player.getByRole("button", { name: gmOnly, exact: true }).count(), `player: no ${gmOnly}`).toBe(0);
      await shot(player, "player");
    } finally {
      await gm.close();
      await player.close();
    }
  }, 45000);

  // The lit wing (`turn-presence` Phase 1): the round header's picking half carries the side's
  // gradient. Both clients start with LANCERS lit. While the player's mech is mid-turn the wing names
  // it and the board's beacon rings it (Phase 2); when it ends its turn the pick passes to the
  // hostiles, both clients relight on the right, and the name and beacon go.
  test("the lit wing flips from LANCERS to HOSTILES on the GM's and the player's header when a PC ends its turn, naming and ringing the mech mid-turn", async () => {
    await setActive(stack, WING_ENCOUNTER_ID);
    const gm = await stack.browser.newPage();
    const player = await stack.browser.newPage();
    const lit = (page: import("playwright-core").Page) =>
      page.getByTestId("round-header-plate").evaluate((el) => [...el.classList].filter((c) => c.startsWith("is-lit-")).join(" "));
    const shot = async (page: import("playwright-core").Page, name: string) => {
      const box = await page.getByTestId("round-header").boundingBox();
      if (box) await page.screenshot({ path: `${SHOT_DIR}/lit-wing-${name}.png`, clip: { x: box.x - 20, y: box.y, width: box.width + 40, height: box.height + 10 } });
    };
    try {
      await gm.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(gm, stack.frontendUrl);
      await openCombat(gm, stack, WING_ENCOUNTER_ID);
      await player.setViewportSize({ width: 1440, height: 900 });
      await loginAsPlayer(player, stack.frontendUrl);
      await player.getByRole("button", { name: "Select pilot Recon" }).click();
      await joinLiveCombat(player);
      await player.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      for (const [page, who] of [[gm, "GM"], [player, "player"]] as const) {
        await waitFor(async () => (await lit(page)) === "is-lit-pc", `${who}: LANCERS lit while pc picks`);
        await shot(page, `pc-${who.toLowerCase()}`);
      }

      const room = stack.world.resolveEncounter(WING_ENCOUNTER_ID);
      room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: "c1" } });
      // Mid-turn (Decision 1 C): the lit wing names the mech and the board rings it with the beacon,
      // which pulses unless the page reduces motion (the harness default; not under `E2E_MOTION=1`).
      const beacon = (page: import("playwright-core").Page) => page.evaluate(() => window.__combatBoardDebug?.getActiveBeacon() ?? null);
      for (const [page, who] of [[gm, "GM"], [player, "player"]] as const) {
        await waitFor(async () => (await page.getByTestId("round-header-active").textContent()) === `▶ ${room.state.combatants["c1"]!.name}`, `${who}: the lit wing names the mech`);
        await waitFor(async () => (await beacon(page))?.id === "c1", `${who}: the beacon rings the mech`);
        expect(await beacon(page)).toEqual({ id: "c1", pulse: !(await reducesMotion(page)) });
        await shot(page, `acting-${who.toLowerCase()}`);
        await page.screenshot({ path: `${SHOT_DIR}/lit-wing-board-${who.toLowerCase()}.png` });
      }
      room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: "gm", combatantId: "c1" } });
      await waitFor(() => room.state.activation.activeSide === "npc", "the server passes the pick to the hostiles");

      for (const [page, who] of [[gm, "GM"], [player, "player"]] as const) {
        await waitFor(async () => (await lit(page)) === "is-lit-npc", `${who}: HOSTILES lit once the PC's turn ends`);
        expect(await beacon(page)).toBeNull();
        expect(await page.getByTestId("round-header-active").count()).toBe(0);
        await shot(page, `npc-${who.toLowerCase()}`);
      }
    } finally {
      await gm.close();
      await player.close();
    }
  }, 45000);
});
