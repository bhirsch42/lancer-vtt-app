/**
 * Flow — **the docked command menu drives a real turn, with targeting mode**
 * (`projects/token-command-menu.md` 2.7; v18-v20 of the prototype).
 *
 * Two real browsers on one fight: the player who controls an Everest, and the GM. What each part
 * proves, and why it sits at this tier:
 *
 *   1. **Docked.** A click on the player's `ready` mech selects it, and the menu shows the
 *      selection at the canvas's top-left (16px in), not beside the token.
 *   2. **The movement readout (v20).** The header reads `N MOVE (+N ◆)`; after Boost the count has
 *      grown by the unit's Speed and the `(+N ◆)` is gone.
 *   3. **Boost from the menu activates a ready unit and spends one diamond.** The click folds a real
 *      `activate_unit` in front of the `boost` command (`dispatchGesture(withLeadingActivation(...))`),
 *      read off the server. The menu lands on Maneuver with Boost struck (v19), the protocol legend is
 *      gone, and the GM's board draws the mech ACTIVE.
 *   4. **A greyed row says why.** Boot Up on a running mech reads "Only while shut down", beside a
 *      live Shut Down.
 *   5. **Hover preview.** Hovering the rifle's mount paints the attack wash and rings the reachable
 *      enemy, before anything is armed.
 *   6. **Targeting mode.** Choosing the mount shows the edge glow and the banner; the menu stays out
 *      on the fire card, a menu screen carrying the shot's controls and its progress
 *      (`barrage-card-submenu`), and targeting mode's slot stays empty. Esc disarms (banner gone, the
 *      card's controls gone, nothing sent). 12 pins that the menu stays docked while targeting.
 *   7. **Resolution.** Re-armed from the fire card's weapon row (there is no FIRE button), a click on the enemy resolves the Skirmish on the server (scripted
 *      d20 15 beats Evasion 8, the d6 rolls 4). Targeting mode ends, the menu lands on Attack with
 *      Skirmish struck, and the GM's board spawns the damage float: the second client saw it.
 *   8. **A drag with the menu open still lands** (the docked menu never takes a board gesture).
 *   8b. **The menu is the selection** (dev feedback): an empty-board click deselects and the menu
 *      leaves; a click on the token selects it again and the menu returns.
 *
 * A second test on its own encounter covers Phase 2c (any controlled unit, always explorable, no
 * activate step): a player's mech and a GM-owned mech (`controllerSlotId: null`) on the PC side.
 *   9. **The GM plays its own ready mech from the menu.** It opens `READY` and enabled; Boost starts
 *      its turn (the GM is the pre-activation controller of a GM-owned unit).
 *  10. **Someone else is acting.** The player's menu on their own mech opens `WAITING` with the
 *      acting mech's name ("<name>'s turn") said once, its rows silent (`menu-advisory-diet`);
 *      Attack → Skirmish still drills to the mounts, which list their weapons, and a click on one
 *      arms nothing (no banner, nothing sent).
 *  11. **The other side's pick.** Once the GM ends its mech's turn the NPC side picks, and the
 *      player's menu reads "Enemy side's pick".
 * 11b. **The GM starts a player's mech's turn from its menu** (developer, 2026-09-28), on a fresh
 *      copy of that board: the GM's menu on the player's ready mech opens `READY` and enabled, and
 *      Boost starts its turn, exactly as the player's own Boost would.
 *
 * A fourth test covers 3.2's hosted choosers on its own encounter:
 *  12. **A cell pick says what to click.** Eject arms its landing-space pick from the menu: the
 *      targeting banner names it and its reach, the menu stays docked, and Esc cancels with nothing sent.
 *  13. **A chooser on its own card.** Stabilize opens its card (crumb `Mech System / Stabilize`)
 *      with the sheet chooser's form; STABILIZE folds the ready unit's activation and spends the
 *      Full action on the server, and the menu lands on Mech System with Stabilize struck. No
 *      sheet window opens at any point.
 *
 * Two more tests cover 3.3 and 3.4 (the live states), each on its own encounter:
 *  14. **One aim board-wide.** The player controls two ready mechs. Arming unit B's Skirmish, then
 *      disarming it (Esc; a token click would fire), selecting unit A by its token and arming A's,
 *      leaves one aim: the banner names A's weapon, the click on the enemy resolves A's shot, and B
 *      never starts its turn.
 *  (3.2's Barrage test also pins Esc, `decisions/0189`: Esc steps the menu back one screen and hides
 *      it at the root, a glossary popover takes one Esc first, and mid-Barrage Esc disarms and then
 *      hides the menu with the server's lock still open.)
 *  15. **A Barrage fires its second mount first** (R7: any order): pick both mounts, and the confirm
 *      goes straight into targeting mode on the rifle; select the Flex mount's pistol on the fire
 *      card, click the enemy, and the lock's one fired weapon sits on `mount:1`; the
 *      rifle is then auto-selected and targeting mode continues.
 *  16. **Mid-Barrage on a second client, and after a reload.** The GM selects the player's mech and
 *      its menu opens on the fire card (the synced lock, no local state): the pistol struck, the
 *      rifle selected, Back locked, no diamonds left. The player reloads and lands on the same card.
 *  17. **Stop Firing refunds one diamond, witnessed on the second client.** The player's STOP
 *      FIRING (from the reloaded, lock-built card) converts the Barrage, and the GM's menu on the
 *      same mech goes from 0 diamonds to 1 and lands on Attack with Skirmish struck.
 *
 * A last test covers `board-tool-rail` 2.3 (`decisions/0191`, the free lane):
 *  18. **The sheet opens clear of the menu.** At 1280×800 and 1600×900, a player with the menu on
 *      Attack double-clicks the mech: the mech sheet opens right of the menu, and `menuAction` drives
 *      Attack → Skirmish with no "covered by the window" refusal.
 *
 * (The Skirmish-with-a-mount end-to-end case is part 7 of the first test.)
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { mountKeyOf, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { endTurn, gotoStage, menuAction, openUnitSheet, reducesMotion, roundReadout, signInWithToken, tokenState, unitPanel } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const CELL = 40;
const ENC = "token-menu";
const ENC_NAME = "Token Command Menu";
const MECH = { id: "bus", name: "Little Red Bus", at: { x: 3, y: 4 } };
/** A weaponless NPC in the rifle's reach: no Brace offer, so the shot is one pass. */
const GRUNT = { id: "grunt", name: "Grunt", at: { x: 6, y: 4 }, hp: 20 };
/** d20 15 clears Evasion 8; the rifle's 1d6 Kinetic rolls 4. Exactly one shot resolves. */
const DICE = [15, 4];
const DAMAGE = 4;

/** A level-2 Everest with a rifle and the COMP/CON unit (a core Protocol, so the legend shows). */
function everestPilot(args: { id: string; mechName: string; owner: string | undefined } = { id: "p-bus", mechName: MECH.name, owner: PLAYER_SLOT }): PilotData {
  return {
    id: args.id,
    callsign: "FIRE HORSE",
    name: "Test Pilot",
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
        id: "m-bus",
        name: args.mechName,
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Fielded", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }], systems: ["ms_comp_con_class_assistant_unit"] }],
      },
    ],
    owner: args.owner ?? null,
  } as unknown as PilotData;
}

function grunt(): Combatant {
  return {
    id: GRUNT.id,
    kind: "npc",
    name: GRUNT.name,
    base: { maxHp: GRUNT.hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 1, maxStress: 1, weapons: [], allegiance: "npc" },
    current: { hp: GRUNT.hp, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos: squareCell(GRUNT.at.x, GRUNT.at.y),
    controllerSlotId: null,
  };
}

/** The board: the PC mech placed and `ready` (the PCs hold the pick, nobody is mid-turn), and the enemy. */
function encounter(): EncounterState {
  let s = emptyEncounter(ENC, ENC_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MECH.id, to: { grid: "square", ...MECH.at } })).state;
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC2 = "token-menu-states";
/** The same board, fresh, for the GM starting the player's mech's turn from its menu (11b). */
const ENC8 = "token-menu-gm-starts";
const OWN = { id: "own", name: "Own Bus", at: { x: 3, y: 4 } };
const GM_MECH = { id: "gmbus", name: "House Bus", at: { x: 3, y: 7 } };

/** Phase 2c's board: the player's mech and a GM-owned mech, both PC side and `ready`, and the enemy. */
function statesEncounter(id = ENC2): EncounterState {
  let s = emptyEncounter(id, "Token Menu States", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  for (const m of [
    { ...OWN, owner: PLAYER_SLOT as string | undefined },
    { ...GM_MECH, owner: undefined },
  ]) {
    const d = deployMech({ actorId: "gm", pilot: everestPilot({ id: `p-${m.id}`, mechName: m.name, owner: m.owner }), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: m.id });
    if (!d.ok) throw new Error(d.error);
    s = unwrap(applyEncounter(s, d.value)).state;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: m.id, to: { grid: "square", ...m.at } })).state;
  }
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC3 = "token-menu-barrage";
const DUO = { id: "duo", name: "Duo Bus", at: { x: 3, y: 4 } };

/** Phase 3.2's board: an active-able Everest with a rifle on its Main mount and a pistol on its Flex, and the enemy. */
function barrageEncounter(): EncounterState {
  let s = emptyEncounter(ENC3, "Token Menu Barrage", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const pilot = everestPilot({ id: "p-duo", mechName: DUO.name, owner: PLAYER_SLOT });
  const mech = pilot.mechs[0]! as unknown as { loadouts: { mounts: unknown[] }[] };
  mech.loadouts[0]!.mounts = [
    { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
    { type: "Flex", slots: [{ weaponId: "mw_pistol" }] },
  ];
  const d = deployMech({ actorId: "gm", pilot, mechIdx: 0, compendium: loadCoreCompendium(), combatantId: DUO.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: DUO.id, to: { grid: "square", ...DUO.at } })).state;
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC4 = "token-menu-choosers";
const SOLO = { id: "solo", name: "Solo Bus", at: { x: 3, y: 4 } };

/** Phase 3.2's chooser board: the player's ready Everest and the enemy. */
function choosersEncounter(): EncounterState {
  let s = emptyEncounter(ENC4, "Token Menu Choosers", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot({ id: "p-solo", mechName: SOLO.name, owner: PLAYER_SLOT }), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: SOLO.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: SOLO.id, to: { grid: "square", ...SOLO.at } })).state;
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC5 = "token-menu-one-aim";
const AIM_A = { id: "aima", name: "Rifle Bus", at: { x: 3, y: 4 } };
const AIM_B = { id: "aimb", name: "Pistol Bus", at: { x: 3, y: 6 } };

/** A player-owned Everest at `at` with `mounts`, deployed into `s`. */
function deployOwned(s: EncounterState, m: { id: string; name: string; at: { x: number; y: number } }, mounts: unknown[]): EncounterState {
  const pilot = everestPilot({ id: `p-${m.id}`, mechName: m.name, owner: PLAYER_SLOT });
  const mech = pilot.mechs[0]! as unknown as { loadouts: { mounts: unknown[] }[] };
  mech.loadouts[0]!.mounts = mounts;
  const d = deployMech({ actorId: "gm", pilot, mechIdx: 0, compendium: loadCoreCompendium(), combatantId: m.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: m.id, to: { grid: "square", ...m.at } })).state;
}

/** 3.4's one-aim board: two ready mechs the player controls (a rifle, a pistol), and the enemy. */
function oneAimEncounter(): EncounterState {
  let s = emptyEncounter(ENC5, "Token Menu One Aim", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  s = deployOwned(s, AIM_A, [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }]);
  s = deployOwned(s, AIM_B, [{ type: "Main", slots: [{ weaponId: "mw_pistol" }] }]);
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC6 = "token-menu-live-barrage";
const LIVE = { id: "live", name: "Live Bus", at: { x: 3, y: 4 } };
/** d20 15 hits; the pistol's 1d3 rolls 2. */
const PISTOL_DICE = [15, 2];

/** 3.4's mid-Barrage board: the rifle-and-pistol Everest (Main rifle, Flex pistol) and the enemy. */
function liveBarrageEncounter(): EncounterState {
  let s = emptyEncounter(ENC6, "Token Menu Live Barrage", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  s = deployOwned(s, LIVE, [
    { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
    { type: "Flex", slots: [{ weaponId: "mw_pistol" }] },
  ]);
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: grunt() })).state;
}

const ENC7 = "token-menu-sheet-lane";
/** Right of the docked menu's column at 1280, so a double-click reaches the token, not the menu. */
const LANE = { id: "lane", name: "Lane Bus", at: { x: 10, y: 6 } };

/** 2.3's board: one ready Everest the player controls, clear of the menu's column. */
function laneEncounter(): EncounterState {
  const s = emptyEncounter(ENC7, "Token Menu Sheet Lane", "2d-square");
  return deployOwned(unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state, LANE, [
    { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
  ]);
}

describe.skipIf(chrome === null)("COMBAT.app — the docked token command menu (token-command-menu 2.7)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (id: string) => scriptedDiceSource(id === ENC || id === ENC3 || id === ENC5 ? [...DICE] : id === ENC6 ? [...PISTOL_DICE] : []),
      encounters: {
        [ENC]: { snapshot: { state: encounter() } },
        [ENC2]: { snapshot: { state: statesEncounter() } },
        [ENC3]: { snapshot: { state: barrageEncounter() } },
        [ENC4]: { snapshot: { state: choosersEncounter() } },
        [ENC5]: { snapshot: { state: oneAimEncounter() } },
        [ENC6]: { snapshot: { state: liveBarrageEncounter() } },
        [ENC7]: { snapshot: { state: laneEncounter() } },
        [ENC8]: { snapshot: { state: statesEncounter(ENC8) } },
      },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;

  async function openBoard(page: Page, label: string, on: { enc: string; tokenId: string } = { enc: ENC, tokenId: MECH.id }): Promise<void> {
    const { enc, tokenId } = on;
    await gotoStage(page, stack, enc);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `${label} reaching the board`);
    await roundReadout(page).waitFor({ timeout: 15000 });
    await page.waitForFunction((id) => window.__combatBoardDebug?.getTokenScreenPos(id) !== undefined, tokenId, { timeout: 15000 });
  }

  /**
   * A fresh page for `role` on the board of `on`. The player's and the GM's pages share nothing, so a
   * two-client case opens both at once.
   */
  async function boardPage(role: "gm" | "player", on: { enc: string; tokenId: string } = { enc: ENC, tokenId: MECH.id }, viewport = { width: 2000, height: 1000 }): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize(viewport);
    await signInWithToken(page, role);
    await openBoard(page, role === "gm" ? "the GM" : "the player", on);
    return page;
  }

  async function canvasBox(page: Page): Promise<{ x: number; y: number }> {
    const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!canvas) throw new Error("combat canvas not found");
    return canvas;
  }

  /** A token's live centre in viewport CSS px, off the renderer's own debug read. */
  async function tokenCentre(page: Page, id: string): Promise<{ x: number; y: number }> {
    const canvas = await canvasBox(page);
    const g = await page.evaluate((i) => window.__combatBoardDebug?.getTokenScreenPos(i) ?? null, id);
    if (!g) throw new Error(`token ${id} has no rendered screen position`);
    return { x: canvas.x + g.x + CELL / 2, y: canvas.y + g.y + CELL / 2 };
  }

  // The shown menu, never a leaving copy (a switch keeps the old menu for its 200ms exit).
  const menuOf = (page: Page): Locator => page.locator(".tcm-presence:not(.is-leaving) .tcm[role='dialog']");
  /** The menu has finished its enter motion (the presence wrapper settles to `is-shown`). */
  const settled = (page: Page): Promise<void> => page.locator(".tcm-presence.is-shown .tcm[role='dialog']").waitFor({ timeout: 8000 });
  const card = (menu: Locator, screen: string): Locator => menu.locator(`.tcm-card.is-active[data-screen='${screen}']`);
  const row = (menu: Locator, screen: string, id: string): Locator => card(menu, screen).locator(`.tcm-row[data-row-id='${id}']`);
  const fullDiamonds = (menu: Locator): Promise<number> => menu.locator(".tcm-dot.is-full").count();
  /** A row's sub-line as authored (`textContent`, not `innerText`, which applies the CSS upper-casing). */
  const subText = async (r: Locator): Promise<string> => ((await r.locator(".tcm-sub").textContent()) ?? "").trim();
  const banner = (page: Page): Locator => page.locator(".tcm-tgt-banner");
  const moveCount = async (menu: Locator): Promise<number> => Number.parseInt((await menu.locator(".tcm-move").innerText()).trim(), 10);

  async function drill(menu: Locator, from: string, to: string): Promise<void> {
    await row(menu, from, to).click();
    await card(menu, to).waitFor({ timeout: 8000 });
  }

  async function back(menu: Locator, from: string, to: string): Promise<void> {
    await card(menu, from).locator(".tcm-back").click();
    await card(menu, to).waitFor({ timeout: 8000 });
  }

  /** Park the pointer over empty board so the menu is not hovered. */
  async function pointerToEmptyBoard(page: Page): Promise<void> {
    const c = await tokenCentre(page, GRUNT.id);
    await page.mouse.move(c.x + CELL * 4, c.y + CELL * 4);
  }

  test("docked menu: movement readout, Boost folds an activation, hover preview, targeting mode, Esc, a resolved Skirmish seen by the GM", async () => {
    const [player, gm] = await Promise.all([boardPage("player"), boardPage("gm")]);

    expect(serverState().activation.turn.phase).toBe("idle");
    expect(await tokenState(gm, MECH.id)).toBe("ready");
    const speed = serverState().combatants[MECH.id]!.base.speed;

    // ── (1) a stationary click on the ready mech opens the DOCKED menu ───────────────────
    const at = await tokenCentre(player, MECH.id);
    await player.mouse.click(at.x, at.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    await settled(player);
    const canvas = await canvasBox(player);
    const box = await menu.boundingBox();
    if (!box) throw new Error("menu has no box");
    expect(Math.abs(box.x - (canvas.x + 16))).toBeLessThanOrEqual(2);
    // The unit column (`projects/unit-panel.md`): the menu docks above the selection's panel.
    const panel = await unitPanel(player).boundingBox();
    if (!panel) throw new Error("the unit panel has no box");
    expect(box.y + box.height).toBeLessThan(panel.y);
    // 2c.8: the menu is 280px wide (`--tcm-w`), the unit card's width.
    expect(Math.abs(box.width - 280)).toBeLessThanOrEqual(2);
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("READY");
    expect(await fullDiamonds(menu)).toBe(2);
    expect(await card(menu, "root").locator(".tcm-legend").innerText()).toMatch(/START OF TURN: \d+/);

    // ── (2, before) the movement readout ──────────────────────────────────────────────
    expect(await moveCount(menu)).toBe(speed);
    expect(await menu.locator(".tcm-boost").innerText()).toBe(`(+${speed} ◆)`);

    // ── (4) a greyed row says why, beside a live one ───────────────────────────────────
    await drill(menu, "root", "system");
    expect(await row(menu, "system", "boot_up").getAttribute("aria-disabled")).toBe("true");
    expect(await subText(row(menu, "system", "boot_up"))).toBe("Only while shut down");
    expect(await row(menu, "system", "shut_down").getAttribute("aria-disabled")).toBeNull();
    // decisions/0186 item 2: this Everest has no granted frame rows here, so Mech System opens on its
    // Free section (Overcharge), then a bare rule over the Quick and Full rows.
    const systemCard = card(menu, "system").locator(".tcm-rows > *");
    expect(await systemCard.evaluateAll((els) => els.slice(0, 4).map((e) => (e.classList.contains("tcm-row") ? e.getAttribute("data-row-id") : `${e.className}:${e.getAttribute("data-section")}`)))).toEqual([
      "tcm-section:free",
      "overcharge",
      "tcm-section-break:action",
      "stabilize",
    ]);
    // combat-glossary 3.1: the section heading is a glossary term; hovering it opens the free-action rule.
    await card(menu, "system").locator(".tcm-section-term").hover();
    await player.locator(".term-pop[role='tooltip']", { hasText: "Granted by systems, talents, gear or Overcharge" }).waitFor({ state: "visible", timeout: 5000 });
    await player.screenshot({ path: `${shotDir()}/combat-glossary-menu-section.png`, fullPage: false });
    await back(menu, "system", "root");

    // ── (3) Boost from the menu ─────────────────────────────────────────────────────────
    await drill(menu, "root", "maneuver");
    await row(menu, "maneuver", "boost").click();
    await waitFor(
      () => {
        const t = serverState().activation.turn;
        return t.phase === "acting" && t.actor === MECH.id && t.budget.actions === 1;
      },
      "the menu's Boost folds an activation and spends one action on the server",
      { timeoutMs: 15000 },
    );
    await waitFor(async () => (await fullDiamonds(menu)) === 1, "the player's menu shows one diamond left", { timeoutMs: 15000 });
    // v19: it lands on Maneuver with Boost struck; v20: the move grew by Speed, the (+N ◆) is gone.
    await card(menu, "maneuver").waitFor({ timeout: 8000 });
    await waitFor(async () => (await row(menu, "maneuver", "boost").getAttribute("class"))?.includes("is-used") ?? false, "Boost is struck on the Maneuver card", { timeoutMs: 15000 });
    await waitFor(async () => (await moveCount(menu)) === speed * 2, "the header's move count grows by Speed after Boost", { timeoutMs: 15000 });
    expect(await menu.locator(".tcm-boost").count()).toBe(0);
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("YOUR TURN");
    await waitFor(async () => (await tokenState(gm, MECH.id)) === "active", "the activation reaches the GM's board", { timeoutMs: 15000 });
    await back(menu, "maneuver", "root");
    expect(await card(menu, "root").locator(".tcm-legend").count()).toBe(0);
    // Having acted, Use Equipment's Start of turn section (Engage COMP/CON) is one muted line (command-menu-sections 2.1).
    await drill(menu, "root", "equipment");
    expect(await card(menu, "equipment").locator(".tcm-section.is-closed").textContent()).toBe("Start of turn: back next turn");
    expect(await card(menu, "equipment").locator(".tcm-row").count()).toBe(0);
    await back(menu, "equipment", "root");

    // ── (5) hover preview: the rifle's mount paints the wash and rings the enemy ─────────
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    const mount = row(menu, "skirmish", "mount:0");
    // The mount says how many hostiles it reaches (command-menu-sections 2.2): the Grunt.
    expect(await subText(mount)).toBe("1 in reach");
    // With motion on for this page, a newly-ringed target spins in once (combat-surface-polish 2.2).
    const ringSpin = () => player.evaluate(() => window.__combatBoardDebug?.getTargetRingSpin() ?? null);
    await player.emulateMedia({ reducedMotion: "no-preference" });
    await mount.hover();
    await waitFor(async () => (await player.evaluate(() => window.__combatBoardDebug?.getAttackOverlayCount() ?? 0)) > 0, "hovering the mount paints the attack wash", { timeoutMs: 8000 });
    await waitFor(
      async () => (await player.evaluate(() => window.__combatBoardDebug?.getTargetRingIds() ?? [])).includes(GRUNT.id),
      "hovering the mount rings the reachable enemy",
      { timeoutMs: 8000 },
    );
    expect(await banner(player).count()).toBe(0);
    const hovered = (await ringSpin())!;
    expect(hovered.phase).toBe("hover");
    const spunAt = hovered.bornAt[GRUNT.id];
    expect(typeof spunAt).toBe("number");

    // ── (6) targeting mode, then Esc ──────────────────────────────────────────────────────
    // 3.1: the mount arms its weapon at once and commits the fire card (Attack / Skirmish / Fire).
    await mount.click();
    await banner(player).waitFor({ timeout: 8000 });
    // The hover → armed switch re-rings the same enemy without a second spin.
    await waitFor(async () => (await ringSpin())?.phase === "armed", "arming re-rings the targets in the armed phase", { timeoutMs: 8000 });
    expect((await ringSpin())!.bornAt[GRUNT.id]).toBe(spunAt!);
    await player.emulateMedia({ reducedMotion: "reduce" });
    await card(menu, "fire").waitFor({ timeout: 8000 });
    expect(await player.locator(".tcm-tgt-title").innerText()).toContain("SELECT TARGET FOR ASSAULT RIFLE");
    expect(await player.locator(".tcm-tgt-sub").innerText()).toContain("1 IN RANGE");
    expect(await player.locator(".tcm-tgt-glow[data-kind='attack']").count()).toBe(1);
    // The fire card is a menu screen (barrage-card-submenu): the menu stays out on it, docked at the
    // canvas's top-left, and the card carries the armed shot's controls and its progress.
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    await pointerToEmptyBoard(player);
    const menuOut = async (): Promise<boolean> => Math.abs(((await menu.boundingBox())?.x ?? 0) - (canvas.x + 16)) <= 2;
    await player.waitForTimeout(800);
    expect(await menuOut()).toBe(true);
    expect(await card(menu, "fire").getAttribute("class")).toContain("is-active");
    expect(await card(menu, "fire").locator(".tcm-panel [aria-label='increase accuracy']").count()).toBe(1);
    expect((await card(menu, "fire").locator(".tcm-fire-progress").textContent())?.trim()).toBe("0 FIRED · 1 LEFT");
    expect(await player.locator(".tcm-tgt-slot .tcm-fseq").count()).toBe(0);
    // The fire card's own CANCEL is the exit, so the banner drops its CANCEL · ESC (polish-2026-09-25).
    await waitFor(async () => (await banner(player).locator(".tcm-tgt-cancel").count()) === 0, "the banner drops its CANCEL on the fire card", { timeoutMs: 8000 });
    await player.keyboard.press("Escape");
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    expect(await menuOut()).toBe(true);
    // Esc disarmed the shot (layer 3); the card's controls go with it.
    await waitFor(async () => (await card(menu, "fire").locator(".tcm-panel").count()) === 0, "disarming drops the shot's controls from the fire card", { timeoutMs: 8000 });
    expect(serverState().combatants[GRUNT.id]!.current.hp).toBe(GRUNT.hp);
    const afterEsc = serverState().activation.turn;
    expect(afterEsc.phase === "acting" ? afterEsc.budget.actions : null).toBe(1);

    // ── (7) re-arm from the fire card's weapon row and resolve on the enemy, seen by the GM ──
    const gmFloats = await gm.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0);
    // Esc disarmed the shot but kept the commitment: the fire card is still up, nothing fired, and
    // there is no FIRE button ("Barrage fires from targeting mode"): the weapon row arms the shot.
    expect((await card(menu, "fire").locator(".tcm-stop-btn").innerText()).trim()).toBe("CANCEL");
    expect(await card(menu, "fire").locator(".tcm-fire-btn").count()).toBe(0);
    await card(menu, "fire").locator(".tcm-row.is-weapon").first().click();
    await banner(player).waitFor({ timeout: 8000 });
    // The fire card carries the committed weapons, the rifle selected.
    expect(await card(menu, "fire").locator(".tcm-row.is-selected").count()).toBe(1);
    const target = await tokenCentre(player, GRUNT.id);
    // 2c.10: hovering the legal target while armed feeds the hover-target seam.
    await player.mouse.move(target.x, target.y);
    await waitFor(async () => (await banner(player).getAttribute("data-hover-target")) === GRUNT.id, "the armed hover names the legal target", { timeoutMs: 8000 });
    await player.mouse.click(target.x, target.y);
    await waitFor(() => serverState().combatants[GRUNT.id]!.current.hp === GRUNT.hp - DAMAGE, "the Skirmish's damage lands on the enemy", { timeoutMs: 15000 });
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    await card(menu, "attack").waitFor({ timeout: 8000 });
    await waitFor(async () => (await row(menu, "attack", "skirmish").getAttribute("class"))?.includes("is-used") ?? false, "Skirmish is struck on the Attack card", { timeoutMs: 15000 });
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    await waitFor(
      async () => (await gm.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0)) > gmFloats,
      "the GM's board spawns the resolution's damage float",
      { timeoutMs: 15000 },
    );

    // ── (8) a drag with the menu open still lands ─────────────────────────────────────────
    const from = await tokenCentre(player, MECH.id);
    await player.mouse.move(from.x, from.y);
    await player.mouse.down();
    await player.mouse.move(from.x - CELL / 2, from.y, { steps: 4 });
    await player.mouse.move(from.x - CELL, from.y, { steps: 4 });
    await player.mouse.up();
    await waitFor(
      () => {
        const pos = serverState().combatants[MECH.id]?.pos;
        return pos?.grid === "square" && pos.x === MECH.at.x - 1 && pos.y === MECH.at.y;
      },
      "the drag lands the token one cell left on the server",
      { timeoutMs: 15000 },
    );
    expect(await menu.count()).toBe(1);

    // ── (8b) the menu is the selection ────────────────────────────────────────────────────
    const empty = await tokenCentre(player, GRUNT.id);
    await player.mouse.click(empty.x + CELL * 4, empty.y + CELL * 4);
    await menu.waitFor({ state: "detached", timeout: 8000 });
    const own = await tokenCentre(player, MECH.id);
    await player.mouse.click(own.x, own.y);
    await menu.waitFor({ timeout: 8000 });
    expect(await menu.locator(".tcm-unit").innerText()).toBe(MECH.name.toUpperCase());
  }, 150000);

  test("2c: the GM plays its own ready mech from the menu; off-turn menus open explorable with their reason", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC2).state;
    // A player reaches only the active encounter's board.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC2 } }, "gm");
    const [player, gm] = await Promise.all([boardPage("player", { enc: ENC2, tokenId: OWN.id }), boardPage("gm", { enc: ENC2, tokenId: GM_MECH.id })]);
    expect(states().activation.turn.phase).toBe("idle");
    expect(states().combatants[GM_MECH.id]!.controllerSlotId ?? null).toBeNull();

    // ── (9) the GM's own ready mech: READY, enabled; Boost starts its turn ────────────────
    const g = await tokenCentre(gm, GM_MECH.id);
    await gm.mouse.click(g.x, g.y);
    const gmMenu = menuOf(gm);
    await gmMenu.waitFor({ timeout: 15000 });
    expect(await gmMenu.locator(".tcm-turn-line").innerText()).toBe("READY");
    expect(await gmMenu.locator(".tcm-notice").count()).toBe(0);
    await drill(gmMenu, "root", "maneuver");
    expect(await row(gmMenu, "maneuver", "boost").getAttribute("aria-disabled")).toBeNull();
    await row(gmMenu, "maneuver", "boost").click();
    await waitFor(
      () => {
        const t = states().activation.turn;
        return t.phase === "acting" && t.actor === GM_MECH.id && t.budget.actions === 1;
      },
      "the GM's Boost on its own ready mech starts that mech's turn",
      { timeoutMs: 15000 },
    );
    await waitFor(async () => (await gmMenu.locator(".tcm-turn-line").innerText()) === "YOUR TURN", "the GM's menu reads YOUR TURN", { timeoutMs: 15000 });

    // ── (10) someone else is acting: the player's menu is explorable and disabled ────────
    const o = await tokenCentre(player, OWN.id);
    await player.mouse.click(o.x, o.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("WAITING");
    expect(((await menu.locator(".tcm-notice").textContent()) ?? "").trim()).toBe(`${GM_MECH.name}'s turn`);
    // Said once: the greyed rows carry no line of their own.
    expect(await row(menu, "root", "attack").locator(".tcm-sub").count()).toBe(0);
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    const mount = row(menu, "skirmish", "mount:0");
    expect(await mount.getAttribute("aria-disabled")).toBe("true");
    expect(await mount.locator(".tcm-weapon").count()).toBeGreaterThan(0);
    const before = states();
    // The row is a disabled control; force the click to prove it stays inert.
    await mount.click({ force: true });
    // Establish the window: the click was received (the card is still the active one), then assert
    // nothing armed and nothing reached the server.
    await card(menu, "skirmish").waitFor({ timeout: 8000 });
    await player.waitForTimeout(300);
    expect(await banner(player).count()).toBe(0);
    expect(states().activation.turn).toEqual(before.activation.turn);
    expect(states().combatants[GRUNT.id]!.current.hp).toBe(GRUNT.hp);

    // ── (11) the other side's pick ────────────────────────────────────────────────────────
    // END TURN sits under the card stack, on any screen.
    await endTurn(gmMenu);
    await waitFor(() => states().activation.turn.phase !== "acting" && states().activation.activeSide === "npc", "ending the GM mech's turn hands the pick to the NPC side", { timeoutMs: 15000 });
    await waitFor(async () => ((await menu.locator(".tcm-notice").textContent()) ?? "").trim() === "Enemy side's pick", "the player's menu reads Enemy side's pick", { timeoutMs: 15000 });
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("WAITING");
  }, 150000);

  test("11b: the GM starts the player's ready mech's turn from its menu, as its player would", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC8).state;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC8 } }, "gm");
    const gm = await boardPage("gm", { enc: ENC8, tokenId: OWN.id });
    expect(states().combatants[OWN.id]!.controllerSlotId).toBe(PLAYER_SLOT);
    expect(states().activation.turn.phase).toBe("idle");

    const o = await tokenCentre(gm, OWN.id);
    await gm.mouse.click(o.x, o.y);
    const menu = menuOf(gm);
    await menu.waitFor({ timeout: 15000 });
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("READY");
    expect(await menu.locator(".tcm-notice").count()).toBe(0);
    await drill(menu, "root", "maneuver");
    expect(await row(menu, "maneuver", "boost").getAttribute("aria-disabled")).toBeNull();
    await row(menu, "maneuver", "boost").click();
    await waitFor(
      () => {
        const t = states().activation.turn;
        return t.phase === "acting" && t.actor === OWN.id && t.budget.actions === 1;
      },
      "the GM's Boost on the player's ready mech starts that mech's turn",
      { timeoutMs: 15000 },
    );
    await waitFor(async () => (await menu.locator(".tcm-turn-line").innerText()) === "YOUR TURN", "the GM's menu reads YOUR TURN", { timeoutMs: 15000 });
  }, 60000);

  test("3.2: Barrage picks two mounts, fires from the fire card, and Stop Firing converts to a Skirmish (seen by the GM)", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC3).state;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC3 } }, "gm");
    const [player, gm] = await Promise.all([boardPage("player", { enc: ENC3, tokenId: DUO.id }), boardPage("gm", { enc: ENC3, tokenId: DUO.id })]);

    const at = await tokenCentre(player, DUO.id);
    await player.mouse.click(at.x, at.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });

    // ── Esc steps the menu back (decisions/0189 point 3) ──
    // A glossary popover over a card takes one Esc; each next Esc goes back one screen, and at the
    // root the Esc falls to the selection floor, which hides the menu.
    const escBlurred = async () => {
      await player.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await player.keyboard.press("Escape");
    };
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    await card(menu, "skirmish").locator(".term").first().hover();
    await player.locator(".term-pop").waitFor({ timeout: 5000 });
    await escBlurred();
    await player.locator(".term-pop").waitFor({ state: "detached", timeout: 5000 });
    expect(await card(menu, "skirmish").count()).toBe(1);
    await pointerToEmptyBoard(player);
    await escBlurred();
    await card(menu, "attack").waitFor({ timeout: 5000 });
    await escBlurred();
    await card(menu, "root").waitFor({ timeout: 5000 });
    await escBlurred();
    await menu.waitFor({ state: "detached", timeout: 8000 });
    await player.mouse.click(at.x, at.y);
    await menu.waitFor({ timeout: 15000 });

    await drill(menu, "root", "attack");
    await drill(menu, "attack", "barrage");

    // The mount card: pick two, then confirm (nothing reaches the server yet).
    const confirmRow = card(menu, "barrage").locator(".tcm-confirm");
    await row(menu, "barrage", "mount:0").click();
    expect(await confirmRow.innerText()).toContain("PICK 1 MORE MOUNT");
    await row(menu, "barrage", "mount:1").click();
    await confirmRow.click();
    const fire = card(menu, "fire");
    await fire.waitFor({ timeout: 8000 });
    expect((await fire.locator(".tcm-crumbs").textContent())?.replace(/\s+/g, " ").trim()).toBe("Attack/ Barrage/ Fire");
    expect(await fire.locator(".tcm-fire-head").count()).toBe(2);
    expect(states().activation.turn.phase).toBe("idle");

    // "Barrage fires from targeting mode": the confirm goes straight into targeting mode on the
    // first fireable weapon. The fire card is the menu screen it targets from (barrage-card-submenu):
    // the menu stays out, the card lists both mounts' weapons, the first selected; its bottom button
    // is CANCEL; there is no FIRE button and no panel in targeting mode's slot.
    await banner(player).waitFor({ timeout: 8000 });
    const panel = fire;
    await waitFor(async () => ((await fire.getAttribute("class")) ?? "").includes("is-active"), "the fire card is the active screen", { timeoutMs: 8000 });
    expect(await panel.locator(".tcm-fire-head").count()).toBe(2);
    expect(await panel.locator(".tcm-fire-group").nth(0).locator(".tcm-row").first().getAttribute("class")).toContain("is-selected");
    expect((await panel.locator(".tcm-stop-btn").innerText()).trim()).toBe("CANCEL");
    expect(await player.locator(".tcm-fire-btn").count()).toBe(0);
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    expect(await player.locator(".tcm-tgt-slot .tcm-fseq").count()).toBe(0);
    expect(await fire.locator(".tcm-panel [aria-label='increase accuracy']").count()).toBe(1);
    const target = await tokenCentre(player, GRUNT.id);
    await player.mouse.click(target.x, target.y);
    await waitFor(() => states().combatants[GRUNT.id]!.current.hp === GRUNT.hp - DAMAGE, "the Barrage's first shot lands", { timeoutMs: 15000 });

    // One mount fired: targeting mode continues on the next unfired weapon (auto-selected), the
    // fired one struck; back is locked on the card; the card's STOP FIRING converts.
    const stop = panel.locator(".tcm-stop-btn");
    await waitFor(async () => (await stop.innerText().catch(() => "")).includes("STOP FIRING"), "one mount fired: STOP FIRING", { timeoutMs: 8000 });
    expect(await stop.innerText()).toContain("CONVERTS TO SKIRMISH");
    expect(await panel.locator(".tcm-fire-group").nth(0).locator(".tcm-row").first().getAttribute("class")).toContain("is-used");
    expect(await panel.locator(".tcm-fire-group").nth(1).locator(".tcm-row").first().getAttribute("class")).toContain("is-selected");
    expect(await banner(player).count()).toBe(1);
    expect(await fire.locator(".tcm-back").getAttribute("aria-disabled")).toBe("true");
    const lock = states().activation.turn;
    expect(lock.phase === "acting" ? lock.attack?.mounts : null).toEqual(["mount:0", "mount:1"]);

    // ── Esc is local mid-Barrage (decisions/0189 point 4): it disarms, then (the back-locked fire
    // card counts as the root) hides the menu, and the server's lock stays open throughout ──
    const lockOpen = () => {
      const t = states().activation.turn;
      return t.phase === "acting" && t.attack !== undefined;
    };
    await pointerToEmptyBoard(player);
    await escBlurred();
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    expect(await fire.count()).toBe(1);
    await escBlurred();
    await menu.waitFor({ state: "detached", timeout: 8000 });
    await player.waitForTimeout(300);
    expect(lockOpen()).toBe(true);
    // Reselecting reopens the live card; its unfired weapon re-arms the second shot.
    await player.mouse.click(at.x, at.y);
    await fire.waitFor({ timeout: 15000 });
    await fire.locator(".tcm-row.is-weapon:not(.is-used)").first().click();
    await banner(player).waitFor({ timeout: 8000 });
    await waitFor(async () => (await stop.innerText().catch(() => "")).includes("STOP FIRING"), "the re-armed shot's card offers STOP FIRING", { timeoutMs: 8000 });
    await stop.click();
    // Stopping ends targeting mode on its own.
    await banner(player).waitFor({ state: "detached", timeout: 8000 });

    // The room re-prices it: one action back, Skirmish used, Barrage not; the menu lands on Attack.
    await waitFor(() => {
      const t = states().activation.turn;
      return t.phase === "acting" && t.attack === undefined && t.budget.actions === 1;
    }, "Stop Firing converts the Barrage to a Skirmish (one action refunded, lock closed)", { timeoutMs: 15000 });
    const t = states().activation.turn;
    if (t.phase === "acting") {
      expect(t.budget.actionUses?.skirmish ?? 0).toBe(1);
      expect(t.budget.actionUses?.barrage ?? 0).toBe(0);
    }
    await card(menu, "attack").waitFor({ timeout: 8000 });
    await waitFor(async () => (await row(menu, "attack", "skirmish").getAttribute("class"))?.includes("is-used") ?? false, "Skirmish is struck on the Attack card", { timeoutMs: 15000 });
    // The second client sees one diamond left on its chip-side read of the same state.
    await waitFor(async () => (await gm.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0)) > 0, "the GM's board saw the shot", { timeoutMs: 15000 });
  }, 150000);

  test("3.2: Eject's cell pick names what to click; Stabilize runs from its own card and lands on Mech System", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC4).state;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC4 } }, "gm");
    const player = await boardPage("player", { enc: ENC4, tokenId: SOLO.id });

    const at = await tokenCentre(player, SOLO.id);
    await player.mouse.click(at.x, at.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    await settled(player);
    await drill(menu, "root", "system");

    // ── (12) Eject: the cell pick's banner, the menu stays docked, Esc ────────────────────────────────
    await row(menu, "system", "eject").click();
    await banner(player).waitFor({ timeout: 8000 });
    expect((await banner(player).locator(".tcm-tgt-title").textContent())?.trim()).toBe("Select a space to eject to");
    // Off the fire card, the banner keeps its CANCEL · ESC.
    expect(await banner(player).locator(".tcm-tgt-cancel").count()).toBe(1);
    expect(await banner(player).locator(".tcm-tgt-sub").textContent()).toContain("EJECT · FLY 6");
    // The menu never slides away while targeting: it stays docked 16px into the canvas.
    const canvas = await canvasBox(player);
    await player.mouse.move(canvas.x + 900, canvas.y + 500);
    await player.waitForTimeout(400);
    expect(await menu.getAttribute("class")).not.toContain("is-stowed");
    expect(Math.abs(((await menu.boundingBox())?.x ?? 0) - (canvas.x + 16))).toBeLessThanOrEqual(2);
    await player.keyboard.press("Escape");
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    expect(states().activation.turn.phase).toBe("idle");

    // ── (13) Stabilize on its own card ───────────────────────────────────────────────────
    await card(menu, "system").waitFor({ timeout: 8000 });
    await row(menu, "system", "stabilize").click();
    const stab = card(menu, "stabilize");
    await stab.waitFor({ timeout: 8000 });
    expect((await stab.locator(".tcm-crumbs").textContent())?.replace(/\s+/g, " ").trim()).toBe("Mech System/ Stabilize");
    expect(await player.locator(".unit-sheet").count()).toBe(0);
    await stab.locator(".tcm-panel [aria-label='fire stabilize']").click();
    await waitFor(
      () => {
        const t = states().activation.turn;
        return t.phase === "acting" && t.actor === SOLO.id && t.budget.actions === 0;
      },
      "STABILIZE from the menu starts the ready unit's turn and spends its Full action",
      { timeoutMs: 15000 },
    );
    await card(menu, "system").waitFor({ timeout: 8000 });
    await waitFor(async () => (await row(menu, "system", "stabilize").getAttribute("class"))?.includes("is-used") ?? false, "Stabilize is struck on the Mech System card", { timeoutMs: 15000 });
    // The sheet never opened.
    expect(await player.locator(".unit-sheet").count()).toBe(0);
  }, 150000);
  test("3.4: one aim board-wide: arming unit A's Skirmish replaces unit B's aim, and the shot is A's", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC5).state;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC5 } }, "gm");
    const player = await boardPage("player", { enc: ENC5, tokenId: AIM_B.id });
    expect(states().activation.turn.phase).toBe("idle");

    // ── (14a) arm unit B's Skirmish from its menu ────────────────────────────────────────
    const b = await tokenCentre(player, AIM_B.id);
    await player.mouse.click(b.x, b.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    await settled(player);
    expect(await menu.locator(".tcm-unit").innerText()).toBe(AIM_B.name.toUpperCase());
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    await row(menu, "skirmish", "mount:0").click();
    await banner(player).waitFor({ timeout: 8000 });
    expect(await player.locator(".tcm-tgt-title").innerText()).toContain("SELECT TARGET FOR PISTOL");

    // ── (14b) switch to unit A and arm its Skirmish ─────────────────────────────────────────
    // With an aim armed, a click on another unit's token FIRES at it (`aimResolvesToFire`); the TURN
    // rail's chip was the one selection path that never fired, and it is retired (`decisions/0190`).
    // So B's aim is disarmed first (Esc), which leaves B's menu showing, then A's token is clicked.
    await player.keyboard.press("Escape");
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    const aAt = await tokenCentre(player, AIM_A.id);
    await player.mouse.click(aAt.x, aAt.y);
    await waitFor(async () => (await menu.locator(".tcm-unit").innerText().catch(() => "")) === AIM_A.name.toUpperCase(), "the token click selects unit A and its menu shows", { timeoutMs: 15000 });
    await settled(player);
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    await row(menu, "skirmish", "mount:0").click();
    await waitFor(async () => (await player.locator(".tcm-tgt-title").innerText().catch(() => "")).includes("SELECT TARGET FOR ASSAULT RIFLE"), "arming unit A replaces the banner with A's weapon", { timeoutMs: 8000 });
    expect(await banner(player).count()).toBe(1);

    // ── (14c) the shot on the enemy is A's; B never started a turn ─────────────────────────
    const target = await tokenCentre(player, GRUNT.id);
    await player.mouse.click(target.x, target.y);
    await waitFor(() => states().combatants[GRUNT.id]!.current.hp === GRUNT.hp - DAMAGE, "the rifle's Skirmish lands on the enemy", { timeoutMs: 15000 });
    const t = states().activation.turn;
    expect(t.phase === "acting" ? t.actor : null).toBe(AIM_A.id);
    expect(t.phase === "acting" ? (t.budget.actionUses?.skirmish ?? 0) : null).toBe(1);
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
  }, 150000);

  test("range-hover: hovering a mount two levels deep on the Barrage card paints its attack band, and leaving clears it", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC6 } }, "gm");
    const player = await boardPage("player", { enc: ENC6, tokenId: LIVE.id });
    const at = await tokenCentre(player, LIVE.id);
    await player.mouse.click(at.x, at.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    await settled(player);
    const attackBand = () => player.evaluate(() => window.__combatBoardDebug?.getAttackOverlayCount() ?? 0);
    const rings = () => player.evaluate(() => window.__combatBoardDebug?.getTargetRingIds() ?? []);
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "barrage");
    // The drill click leaves the pointer over the Barrage card's first row; park it on the board so
    // nothing is hovered and no band shows (each positive below is then that hover's own).
    await pointerToEmptyBoard(player);
    await waitFor(async () => (await attackBand()) === 0, "with nothing hovered, no attack band", { timeoutMs: 8000 });
    for (const mountId of ["mount:0", "mount:1"]) {
      await row(menu, "barrage", mountId).locator(".tcm-weapon").first().hover();
      await waitFor(async () => (await attackBand()) > 0, `hovering the Barrage card's ${mountId} paints its attack band`, { timeoutMs: 8000 });
      await waitFor(async () => (await rings()).length > 0, `hovering ${mountId} rings the enemy it reaches`, { timeoutMs: 8000 });
      // Under the flows' default reduced motion a ring appears without a spin; under `E2E_MOTION=1`
      // each one spins in, so it carries a birth time.
      const spinAt = Object.values((await player.evaluate(() => window.__combatBoardDebug?.getTargetRingSpin().bornAt)) ?? {});
      if (await reducesMotion(player)) expect(spinAt).toEqual((await rings()).map(() => null));
      else expect(spinAt.length > 0 && spinAt.every((t) => typeof t === "number")).toBe(true);
      await pointerToEmptyBoard(player);
      await waitFor(async () => (await attackBand()) === 0, `leaving ${mountId} clears the band`, { timeoutMs: 8000 });
    }
    // A hover arms nothing and commits nothing.
    expect(await banner(player).count()).toBe(0);
    expect(stack.world.resolveEncounter(ENC6).state.activation.turn.phase).toBe("idle");
    await player.close();
  }, 90000);

  test("3.3 + 3.4: a Barrage fires its second mount first; the GM and a reload land on the fire card; Stop Firing refunds one diamond on the GM's menu", async () => {
    const states = (): EncounterState => stack.world.resolveEncounter(ENC6).state;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC6 } }, "gm");
    const [player, gm] = await Promise.all([boardPage("player", { enc: ENC6, tokenId: LIVE.id }), boardPage("gm", { enc: ENC6, tokenId: LIVE.id })]);

    // ── (15) pick both mounts, then fire the Flex mount's pistol first ──────────────────
    const at = await tokenCentre(player, LIVE.id);
    await player.mouse.click(at.x, at.y);
    const menu = menuOf(player);
    await menu.waitFor({ timeout: 15000 });
    await settled(player);
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "barrage");
    await row(menu, "barrage", "mount:0").click();
    await row(menu, "barrage", "mount:1").click();
    await card(menu, "barrage").locator(".tcm-confirm").click();
    const fire = card(menu, "fire");
    await fire.waitFor({ timeout: 8000 });
    // The confirm goes straight into targeting mode on the first fireable weapon (the rifle); a
    // click on the pistol's row on the fire card selects it instead. No FIRE button.
    await banner(player).waitFor({ timeout: 8000 });
    const panel = fire;
    const pistolRow = panel.locator(".tcm-fire-group").nth(1).locator(".tcm-row").first();
    const rifleRow = panel.locator(".tcm-fire-group").nth(0).locator(".tcm-row").first();
    expect(await rifleRow.getAttribute("class")).toContain("is-selected");
    expect(await player.locator(".tcm-tgt-title").innerText()).toContain("SELECT TARGET FOR ASSAULT RIFLE");
    await pistolRow.click();
    await waitFor(async () => (await pistolRow.getAttribute("class"))?.includes("is-selected") ?? false, "picking the pistol selects it", { timeoutMs: 8000 });
    await waitFor(async () => (await player.locator(".tcm-tgt-title").innerText().catch(() => "")).includes("SELECT TARGET FOR PISTOL"), "the pistol's shot is armed", { timeoutMs: 8000 });
    expect(await player.locator(".tcm-fire-btn").count()).toBe(0);
    const target = await tokenCentre(player, GRUNT.id);
    await player.mouse.click(target.x, target.y);
    await waitFor(() => states().combatants[GRUNT.id]!.current.hp < GRUNT.hp, "the pistol's shot lands first", { timeoutMs: 15000 });
    await waitFor(() => {
      const t = states().activation.turn;
      return t.phase === "acting" && t.attack?.weapons.length === 1;
    }, "the Barrage lock holds the one fired weapon", { timeoutMs: 15000 });
    const lockTurn = states().activation.turn;
    const fired = lockTurn.phase === "acting" ? (lockTurn.attack?.weapons[0] ?? "") : "";
    expect(mountKeyOf(states().combatants[LIVE.id]!.base.mounts, fired)).toBe("mount:1");
    expect(lockTurn.phase === "acting" ? lockTurn.attack?.mounts : null).toEqual(["mount:0", "mount:1"]);

    // ── (16a) the second client: the GM's menu on the same mech opens on the live fire card ─
    const g = await tokenCentre(gm, LIVE.id);
    await gm.mouse.click(g.x, g.y);
    const gmMenu = menuOf(gm);
    await gmMenu.waitFor({ timeout: 15000 });
    const gmFire = card(gmMenu, "fire");
    await gmFire.waitFor({ timeout: 8000 });
    expect((await gmFire.locator(".tcm-crumbs").textContent())?.replace(/\s+/g, " ").trim()).toBe("Attack/ Barrage/ Fire");
    expect(await gmFire.locator(".tcm-fire-group").nth(1).locator(".tcm-row").first().getAttribute("class")).toContain("is-used");
    expect(await gmFire.locator(".tcm-fire-group").nth(0).locator(".tcm-row").first().getAttribute("class")).toContain("is-selected");
    expect(await gmFire.locator(".tcm-back").getAttribute("aria-disabled")).toBe("true");
    expect(await fullDiamonds(gmMenu)).toBe(0);

    // After the pistol's shot, targeting mode continues on the next unfired weapon (the rifle).
    await waitFor(async () => (await rifleRow.getAttribute("class").catch(() => ""))?.includes("is-selected") ?? false, "the rifle is auto-selected after the pistol's shot", { timeoutMs: 8000 });
    expect(await pistolRow.getAttribute("class")).toContain("is-used");
    expect(await banner(player).count()).toBe(1);

    // ── (16b) a reload: the player's menu is rebuilt from the lock alone ────────────────────
    await player.reload({ waitUntil: "domcontentloaded" });
    await waitForAppBoot(player.locator(".combat-stage-wrap"), "the player's reload reaching the board");
    await player.waitForFunction((id) => window.__combatBoardDebug?.getTokenScreenPos(id) !== undefined, LIVE.id, { timeout: 15000 });
    const reloaded = menuOf(player);
    // The acting unit may already be selected on load (selectOnTurnStart); otherwise click it.
    const shown = await reloaded.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    );
    if (!shown) {
      const again = await tokenCentre(player, LIVE.id);
      await player.mouse.click(again.x, again.y);
      await reloaded.waitFor({ timeout: 15000 });
    }
    const liveFire = card(reloaded, "fire");
    await liveFire.waitFor({ timeout: 8000 });
    expect(await liveFire.locator(".tcm-fire-group").nth(1).locator(".tcm-row").first().getAttribute("class")).toContain("is-used");
    expect(await liveFire.locator(".tcm-back").getAttribute("aria-disabled")).toBe("true");

    // ── (17) Stop Firing refunds one diamond; the GM's menu sees it ─────────────────────────
    const stop = liveFire.locator(".tcm-stop-btn");
    expect(await stop.innerText()).toContain("STOP FIRING");
    await stop.click();
    await waitFor(() => {
      const t = states().activation.turn;
      return t.phase === "acting" && t.attack === undefined && t.budget.actions === 1;
    }, "Stop Firing converts the Barrage (one action back, lock closed)", { timeoutMs: 15000 });
    await waitFor(async () => (await fullDiamonds(gmMenu)) === 1, "the GM's menu on the same mech shows the refunded diamond", { timeoutMs: 15000 });
    await card(gmMenu, "attack").waitFor({ timeout: 8000 });
    await waitFor(async () => (await row(gmMenu, "attack", "skirmish").getAttribute("class"))?.includes("is-used") ?? false, "the GM's menu lands on Attack with Skirmish struck", { timeoutMs: 15000 });
  }, 150000);

  test("board-tool-rail 2.3 / unit-panel F1: A: the mech sheet opens under the menu's strip at 1280 and 1600, and the strip brings the menu back", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC7 } }, "gm");
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 1600, height: 900 },
    ]) {
      const player = await boardPage("player", { enc: ENC7, tokenId: LANE.id }, vp);

      // ── (18) the menu on Attack, then the sheet by double-click ────────────────────────────
      const at = await tokenCentre(player, LANE.id);
      await player.mouse.click(at.x, at.y);
      const menu = menuOf(player);
      await menu.waitFor({ timeout: 15000 });
      await settled(player);
      await drill(menu, "root", "attack");
      // The sheet is the unit panel, expanded; the menu folds to its strip above it (F1: A).
      // Off the menu first: the row left under the pointer floats its card's preview out to the
      // right, over the board, and a double-click there would open that card instead.
      await player.mouse.move(at.x, at.y + 200, { steps: 4 });
      const sheet = await openUnitSheet(player, LANE.id);
      const strip = menu.locator(".tcm-strip");
      await strip.waitFor({ timeout: 8000 });

      const stripBox = await strip.boundingBox();
      const sheetBox = await sheet.boundingBox();
      if (!stripBox || !sheetBox) throw new Error(`${vp.width}: the strip or the sheet has no box`);
      await player.screenshot({ path: `${shotDir()}/board-tool-rail-sheet-lane-${vp.width}.png`, fullPage: false });
      expect(stripBox.y + stripBox.height).toBeLessThan(sheetBox.y);

      // The strip brings the menu back on the screen it was on.
      await strip.click();
      await card(menu, "attack").waitFor({ timeout: 8000 });
      expect(await sheet.count()).toBe(0);

      // `menuAction` refuses a covered row, so reaching the Skirmish card proves nothing covers it.
      await menuAction(player, LANE.id, ["Attack", "Skirmish"]);
      await card(menu, "skirmish").waitFor({ timeout: 8000 });
      await player.close();
    }
  }, 150000);
});
