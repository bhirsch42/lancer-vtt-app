/**
 * Flow — the GM+player browser proof for **RAW Hidden on an open board** (`decisions/0188`,
 * superseding `decisions/0092`'s born-Hidden omission). The predicate is covered by
 * `projection.test.ts` and the wire by `backend/src/hiddenEnemyWire.integration.test.ts`; this
 * proves the consumer surfaces, in two clients:
 *
 *   **A. Both clients see the born-Hidden ambusher.** The GM's board token and EDIT UNITS rail row
 *      show it, and so does the player's board token. The token renders
 *      the holo-ghost look on both boards at full opacity (`getTokenHolo` / `getTokenAlpha` on the
 *      `__combatBoardDebug` hook), against the never-Hidden Watcher as the control.
 *   **B. HIDDEN refuses a direct attack.** The player arms Skirmish (the weaponless mech's
 *      "Unarmed strike", whose reach-unknown carve-out ungates range and LoS, so only Hidden can
 *      refuse it) and clicks the ambusher's token: targeting stays armed and nothing is sent.
 *   **C. SEARCH from its token reveals it.** Maneuver → Search, then a click on the ambusher's
 *      token fires `request_search`; the scripted dice win the contest, the server clears Hidden,
 *      and the Hidden treatment leaves the token on both boards. A re-armed Skirmish now fires.
 *   **D. The masked-combatant crash guard.** The never-Hidden Watcher sits at the RAW default
 *      disclosure floor (`"class"`), so its `current` is absent on the player's wire; the player's
 *      board draws it with no HP (`getTokenChrome("watcher").hp === null`) and the round header
 *      (which reads the able-unacted pool) renders, with no uncaught exception.
 *
 * WIDE 2400px viewport: the command menu at the canvas's top-left must never occlude a canvas token
 * a later click targets. SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  gridExtent,
  HIDDEN_STATUS,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { closeScenePanel, gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, menuAction, menuCard, openUnitsPage, roundReadout, targetingBanner, setBoardMode } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "hidden-enemy-arena";
const CELL = 40;
/** WIDE viewport: a fixed top-left combat panel must never occlude a canvas token a later
 *  double-click targets — the board centers in the extra width instead. */
const VIEWPORT = { width: 2400, height: 1000 } as const;

const PLAYER_CELL = { x: 4, y: 4 } as const;
/** The masked-but-never-Hidden hostile (Part C) — present on the wire (redacted, not omitted). */
const WATCHER_CELL = { x: 7, y: 4 } as const;
/** The born-Hidden ambusher — inside the Everest's Sensors 10 with a clear line, so Search is legal. */
const AMBUSHER_CELL = { x: 10, y: 7 } as const;

/**
 * The weaponless player mech's menu Skirmish row: the engine's fallback strike, reach-unknown
 * (`useTargetingWashes`' carve-out, mirroring the server's `checkAttackRange` / `checkAttackLoS`),
 * so neither range nor line of sight gates it, and only Hidden can.
 */
const STRIKE_NAME = "Unarmed strike";

const WATCHER_NAME = "Watcher";
const AMBUSHER_NAME = "Ambusher";

/** A pilot OWNED BY THE PLAYER SLOT flying an Everest (so the spawned combatant is player-controlled
 *  and has real Sensors for the Search card). */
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

/** The born-Hidden ambusher — GM-owned (`controllerSlotId: null`), spawned already `Hidden`. */
function ambusher(): Combatant {
  return {
    id: "ambusher",
    kind: "npc",
    name: AMBUSHER_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc",
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }],
    pos: squareCell(AMBUSHER_CELL.x, AMBUSHER_CELL.y),
    controllerSlotId: null,
  };
}

/** The masked-but-visible hostile (Part C) — GM-owned, NEVER Hidden, NEVER explicitly
 *  `set_disclosure`d, so it starts at the RAW default floor (`disclosureOf` undefined ⇒ `"class"`)
 *  — genuinely masked (`current` absent) on a player's wire from the very first welcome frame, but
 *  never omitted (present, redacted). */
function watcher(): Combatant {
  return {
    id: "watcher",
    kind: "npc",
    name: WATCHER_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc",
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(WATCHER_CELL.x, WATCHER_CELL.y),
    controllerSlotId: null,
  };
}

/**
 * A 16×10 square encounter: the player's Everest at (4,4), the masked-but-visible Watcher at (7,4),
 * and the born-Hidden Ambusher at (10,7), with an activation in progress (`freshActivation()`) so
 * every side has able un-acted units, Watcher included (the crash-guard seed).
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Hidden Enemy Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: PLAYER_CELL.x, y: PLAYER_CELL.y } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: ambusher() })).state;
  return { ...s, activation: freshActivation() };
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Drive a logged-in player onto the live combat surface (picker → desktop → menubar COMBAT tab). */
async function joinAsPlayer(page: Page, frontendUrl: string): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await loginAsPlayer(page, frontendUrl);
  await page.getByRole("button", { name: "Select pilot Recon" }).click();
  await joinLiveCombat(page);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
}

/** Poll a predicate (server-state / DOM settling) — bun:test's `expect` has no auto-retrying `.poll`. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * The board's internal centring OFFSET (within `.combat-stage-wrap`), captured ONCE right after the
 * stage first mounts and reused for the rest of the page's life. `CombatStage.tsx`'s board-centering
 * effect is gated by a `centered.current` ref that only ever fires on the FIRST viewport measurement
 * — later `ResizeObserver` firings never recompute it, so this offset is genuinely frozen for as long
 * as the page lives.
 *
 * What is NOT frozen is `.combat-stage-wrap`'s own screen POSITION: it is an ordinary flex child of
 * `CombatApp.tsx`'s `.combat-body`, so any layout change beside or ABOVE the wrap shifts its top-left
 * in normal DOM flow even though the canvas's own internal camera never re-centres. So a cell→pixel
 * mapper must combine the FROZEN offset (measured once) with the wrap's CURRENT position (re-measured
 * fresh at every click) — using a stale wrap `boundingBox()` for both (as a simple recompute-each-time
 * formula does) silently drifts the moment anything above the wrap resizes between load and a later
 * click.
 */
type BoardOffset = { x: number; y: number };

async function boardOffset(page: Page, stack: Stack): Promise<BoardOffset> {
  await page.waitForTimeout(150); // let the one-time board centring settle
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
  return { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
}

/** Map a board cell to its CURRENT screen-pixel center: the wrap's position is re-measured fresh
 *  (cheap, always accurate) and combined with the page's frozen {@link BoardOffset}. */
async function cellCenter(page: Page, offset: BoardOffset, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  return { x: wrap.x + offset.x + cell.x * CELL + CELL / 2, y: wrap.y + offset.y + cell.y * CELL + CELL / 2 };
}

describe.skipIf(chrome === null)("RAW Hidden on an open board: both clients see the ambusher, direct attacks refuse, Search from its token reveals it", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      // Search draws two d20s (searcher, then defender): 15 vs 1 wins outright. The padding covers
      // the closing Skirmish's to-hit and damage whether it hits or misses.
      diceFor: () => scriptedDiceSource([15, 1, 10, 6, 10, 6, 10, 6]),
    });
    await setActive(stack, ENCOUNTER_ID);
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("both clients see the born-Hidden ambusher; a direct attack refuses; Search from its token reveals it; the masked Watcher renders without crashing PLAY", async () => {
    const serverAmbusher = () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["ambusher"]!;
    const isHidden = () => serverAmbusher().statuses.some((st) => st.name === HIDDEN_STATUS);

    // ── Part A (GM): board tokens, EDIT UNITS rail ──────────────────────────────────────────────
    const gm = await stack.newPage();
    await gm.setViewportSize(VIEWPORT);
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(gm).waitFor({ timeout: 8000 }); // PLAY default

    // Nothing is armed (PLAY, no aim), so the un-targetable dim is stood down and only Hidden can
    // change the ambusher's look. The never-Hidden Watcher on the same board is the control. The
    // holo ghost keeps the token at full opacity, so Hidden never reads as a dim.
    const tokenAlpha = async (page: Page, id: string): Promise<number | undefined> =>
      page.evaluate((tid) => window.__combatBoardDebug?.getTokenAlpha(tid), id);
    const tokenHolo = async (page: Page, id: string): Promise<boolean | undefined> =>
      page.evaluate((tid) => window.__combatBoardDebug?.getTokenHolo(tid), id);
    await waitFor(async () => (await tokenHolo(gm, "watcher")) !== undefined, 15000);
    expect(await tokenHolo(gm, "watcher")).toBe(false);
    expect(await tokenHolo(gm, "ambusher")).toBe(true);
    expect(await tokenAlpha(gm, "ambusher")).toBe(1);
    const boardShot = `${shotDir()}/hidden-enemy-gm-board-hidden.png`;
    await gm.locator(".combat-stage-wrap").screenshot({ path: boardShot });
    // eslint-disable-next-line no-console
    console.log(`[hidden-enemy] GM board with the Hidden ambusher screenshot → ${boardShot}`);

    await setBoardMode(gm, "edit");
    const units = await openUnitsPage(gm);
    await units.locator(".cw-unit-row", { hasText: AMBUSHER_NAME }).locator(".status-holo", { hasText: "hidden" }).waitFor({ timeout: 15000 });
    expect(await units.locator(".cw-unit-row", { hasText: WATCHER_NAME }).locator(".status-holo").count()).toBe(0);
    await closeScenePanel(gm);
    await setBoardMode(gm, "play");

    // ── Part A (player): the SAME ambusher, on her board ────────────────────────────────────────
    const player = await stack.newPage();
    const pageErrors: string[] = [];
    player.on("pageerror", (err) => pageErrors.push(String(err)));
    await joinAsPlayer(player, stack.frontendUrl);
    const playerOffset = await boardOffset(player, stack);

    await waitFor(async () => (await tokenHolo(player, "ambusher")) !== undefined, 15000);
    expect(await tokenHolo(player, "watcher")).toBe(false);
    expect(await tokenHolo(player, "ambusher")).toBe(true);

    // ── Part D: the masked-but-visible Watcher is drawn on the player's board with no HP, and the
    //     round header (which reads the able-unacted pool over every combatant) renders ───────────
    await roundReadout(player).waitFor({ timeout: 15000 });
    const watcherChrome = await player.evaluate(() => window.__combatBoardDebug?.getTokenChrome("watcher") ?? null);
    expect(watcherChrome?.hp).toBeNull();
    expect(watcherChrome?.maxHp).toBeNull();

    // ── Part B: a direct attack on the Hidden ambusher refuses ──────────────────────────────────
    const ambusherCell = await cellCenter(player, playerOffset, AMBUSHER_CELL);
    await menuAction(player, "c1", ["Attack", "Skirmish", STRIKE_NAME]);
    await targetingBanner(player).waitFor({ timeout: 10000 });
    await player.mouse.click(ambusherCell.x, ambusherCell.y);
    await player.waitForTimeout(300); // let a (wrongly) fired attack have time to disarm, if it did
    expect(await targetingBanner(player).count()).toBe(1); // still armed — the click did NOT fire
    expect(serverAmbusher().current.hp).toBe(20);
    expect(isHidden()).toBe(true);

    // ── Part C: Search from its token reveals it ────────────────────────────────────────────────
    // Arming Search replaces the Skirmish aim (one aim board-wide).
    const playerMenu = await menuAction(player, "c1", ["Maneuver", "Search"]);
    await menuCard(playerMenu, "search").waitFor({ timeout: 10000 });
    await targetingBanner(player).waitFor({ state: "detached", timeout: 5000 });
    await player.mouse.click(ambusherCell.x, ambusherCell.y);
    await waitFor(() => !isHidden(), 10000);

    // The holo ghost leaves the token on both boards.
    await waitFor(async () => (await tokenHolo(player, "ambusher")) === false, 15000);
    await waitFor(async () => (await tokenHolo(gm, "ambusher")) === false, 15000);

    // Revealed ⇒ targetable: the same strike at the same token now FIRES (targeting mode ends).
    await menuAction(player, "c1", ["Attack", "Skirmish", STRIKE_NAME]);
    await targetingBanner(player).waitFor({ timeout: 10000 });
    await player.mouse.click(ambusherCell.x, ambusherCell.y);
    await targetingBanner(player).waitFor({ state: "detached", timeout: 10000 });

    expect(pageErrors).toEqual([]);
    await gm.close();
    await player.close();
  }, 90000);
});
