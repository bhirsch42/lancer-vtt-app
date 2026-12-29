/**
 * Flow — **the GM drives NPC turns from the docked command menu** (`projects/npc-command-menu.md`
 * 2.5). Real classes off the purchased v3 NPC pack, the shipped core-rulebook sidecar (Charge's and
 * Impale's engine bodies), and two browsers: the GM, and a player who controls a PC-side unit.
 *
 * The Cataphract encounter (an Elite Cataphract fielding Charge, and the player's unit):
 *   1. **No menu without a grant.** The player's click on its own unit opens that unit's menu; its
 *      click on the hostile Cataphract then opens none.
 *   2. **Opening.** The GM clicks the Cataphract: its menu opens READY, with Features and System.
 *   3. **Charge.** Features → Charge raises the direction prompt; a board click resolves it, the
 *      Cataphract walks its Speed and stops beside the player's unit, and the Charge row reads
 *      "Discharged · recharges on a 5+".
 *   4. **Ram Cannon.** Attack → Skirmish → the Ram Cannon's mount arms its shot, and a click on the
 *      adjacent unit resolves it: its HP drops in server state and the player's board spawns the
 *      damage float (the second client).
 *   5. **END TURN, WAITING, READY.** The menu's END TURN ends the first activation; the Cataphract's
 *      menu reads WAITING "Enemy side's pick". Once the PC side's pick is done it reads READY.
 *   6. **Impale** on its second turn: Features → Impale raises its direction prompt, and the walk
 *      halts for the player's Unarmed Overwatch, which the player declines.
 *
 * The Sniper encounter (a Sniper and a target, clear of engagement):
 *   7. **Barrage, the rifle alone.** Attack → Barrage → the Superheavy rifle → confirm arms the shot;
 *      a click on the target opens the Barrage on the server with the rifle's one mount.
 *   8. **Stabilize reloads it.** On a new round, System → Stabilize fires on the click (no chooser
 *      card) and the rifle is loaded again in server state.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, freshActivation, isWeaponLoaded, squareCell, weaponInstanceKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commandMenu, endTurn, loginAsGm, loginAsPlayer, menuAction, menuCard, menuRow, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();
const CELL = 40;
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC = "npc-menu";
const CAT = { id: "cat", at: { x: 0, y: 4 } };
/** The player's unit: the Cataphract's Charge (Speed 8, clamped) ends beside it at (8,4). */
const PC = { id: "pc", name: "Vanguard", at: { x: 9, y: 4 }, hp: 30 };
/** Past the Charge's endpoint on the same row; the engine clamps the walk to 8. */
const CHARGE_TOWARD = { x: 15, y: 4 };
const CHARGE_END = { x: 8, y: 4 };
/**
 * Impale's heading on the second turn: down the column, clear of the player's unit, and its walk
 * leaves the unit's threat at (8,6), so the Unarmed Overwatch is still offered. Not up the column:
 * at rest the direction prompt's card (440 px into the free lane, 380 wide, at y 240) covers
 * columns 1-9 of rows 0-5 at 2400 × 900, and its `.gms-rz-n` strip sat on (8,0), the old heading.
 * That cell read as canvas only while the card was still scaling in under full motion.
 */
const IMPALE_TOWARD = { x: 8, y: 9 };

const ENC2 = "npc-menu-sniper";
const SN = { id: "sn", at: { x: 1, y: 5 } };
const FAR = { id: "far", name: "Longshot", at: { x: 9, y: 5 }, hp: 30 };

/** d20 15 hits Evasion 8; every d6 (accuracy, damage) a 3. Enough for one resolution each. */
const DICE = [15, 3, 3, 3, 3, 3, 3, 3, 3, 3];

/** A unit's square-grid cell (both boards are square). */
function squareAt(pos: Combatant["pos"]): { x: number; y: number } {
  if (!pos || pos.grid !== "square") throw new Error("expected a placed unit on the square grid");
  return { x: pos.x, y: pos.y };
}

function npcCompendium() {
  return loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
}

/** A PC-side unit the player controls: npc-kind, so a hit halts on no Brace offer. */
function pcUnit(args: { id: string; name: string; at: { x: number; y: number }; hp: number }): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.name,
    base: { allegiance: "pc", maxHp: args.hp, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: args.hp, heat: 0 },
    statuses: [],
    pos: squareCell(args.at.x, args.at.y),
    controllerSlotId: PLAYER_SLOT,
  };
}

function withNpc(s: EncounterState, args: { id: string; name: string; at: { x: number; y: number }; elite?: boolean; optional?: string[] }): EncounterState {
  const compendium = npcCompendium();
  const option = npcDeployOptions(compendium).find((o) => o.name === args.name);
  if (!option) throw new Error(`fixture drift: no NPC class "${args.name}" in the v3 fixture`);
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: args.id, ...(args.elite ? { templateIds: ["npct_elite"] } : {}), optionalFeatureIds: args.optional ?? [] });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: args.id, to: { grid: "square", ...args.at } })).state;
}

/** The NPC side's pick, nobody acting. */
function npcPick(s: EncounterState): EncounterState {
  return unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
}

function cataphractEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "NPC Menu", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = withNpc(s, { id: CAT.id, name: "Cataphract", at: CAT.at, elite: true, optional: ["npcf_charge_cataphract"] });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: pcUnit(PC) })).state;
  return npcPick(s);
}

function sniperEncounter(): EncounterState {
  let s = emptyEncounter(ENC2, "NPC Menu Sniper", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = withNpc(s, { id: SN.id, name: "Sniper", at: SN.at });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: pcUnit(FAR) })).state;
  return npcPick(s);
}

describe.skipIf(chrome === null)("COMBAT.app — the GM drives NPC turns from the command menu (npc-command-menu 2.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENC]: { snapshot: { state: cataphractEncounter() } },
        [ENC2]: { snapshot: { state: sniperEncounter() } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([...DICE]),
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (enc: string): EncounterState => stack.world.resolveEncounter(enc).state;
  const gmCommand = (enc: string, command: Parameters<typeof applyEncounter>[1]) =>
    stack.world.resolveEncounter(enc).handle("gm", { type: "encounter_command", seq: 1, command });

  /** Click a token as a player does: a stationary click, then past the 300ms double-click window. */
  async function clickToken(page: Page, id: string, enc: string): Promise<void> {
    const p = await boardCellPoint(page, squareAt(serverState(enc).combatants[id]!.pos));
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(400);
  }

  /**
   * Click a bare board cell, failing by name when a card (THE ACTION ASKS, docked at the map's bottom
   * centre) covers it.
   */
  async function clickCell(page: Page, cell: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, cell);
    const hit = await page.evaluate(({ x, y }) => {
      const e = document.elementFromPoint(x, y);
      return e ? { tag: e.tagName, what: `${e.getAttribute("data-testid") ?? ""} .${e.className} "${(e.textContent ?? "").trim().slice(0, 40)}"` } : { tag: "none", what: "" };
    }, p);
    if (hit.tag !== "CANVAS") throw new Error(`cell ${cell.x},${cell.y} at (${p.x},${p.y}) is covered by <${hit.tag}> ${hit.what}, not the board canvas`);
    await page.mouse.click(p.x, p.y);
  }

  const promptModal = (page: Page): Locator => page.locator('[role="dialog"][aria-label="resolution prompt"]');
  const headline = (menu: Locator): Promise<string> => menu.locator(".tcm-turn-line").innerText();
  const notice = async (menu: Locator): Promise<string> => (await menu.textContent()) ?? "";

  test("an Elite Cataphract's two turns from the menu: Charge, a Ram Cannon Skirmish, END TURN, then Impale", async () => {
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 900 });
    // Wide, so the centred board's cells clear the docked prompt card and the command menu.
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    // ── (1) the player without a grant gets no menu on the hostile Cataphract ────────────────
    // The window: a click on the player's own unit opens its menu (the clicks reach the board and
    // the menu opens for what the player controls); the click on the Cataphract then switches the
    // selection, the own unit's menu leaves, and none opens for the hostile.
    await clickToken(player, PC.id, ENC);
    await commandMenu(player, PC.id).waitFor({ timeout: 15000 });
    await clickToken(player, CAT.id, ENC);
    await commandMenu(player, PC.id).waitFor({ state: "detached", timeout: 8000 });
    expect(await commandMenu(player, CAT.id).count()).toBe(0);

    // ── (2) the GM's click opens the Cataphract's menu, READY, with the NPC's groups ─────────
    await clickToken(gm, CAT.id, ENC);
    const menu = commandMenu(gm, CAT.id);
    await menu.waitFor({ timeout: 15000 });
    expect(await headline(menu)).toBe("READY");
    const groups = await menuCard(menu, "root").locator(".tcm-row .tcm-label").allTextContents();
    expect(groups.map((g) => g.trim())).toEqual(["Attack", "Hack", "Maneuver", "Features", "System"]);

    // ── (3) Features → Charge: the direction prompt, a board click, the walk, the discharge ──
    await menuAction(gm, CAT.id, ["Features", "Charge"]);
    const modal = promptModal(gm);
    await modal.waitFor({ timeout: 15000 });
    await modal.locator(".pm-direction-hint").waitFor({ timeout: 5000 });
    await clickCell(gm, CHARGE_TOWARD);
    await waitFor(() => {
      const pos = squareAt(serverState(ENC).combatants[CAT.id]!.pos);
      return pos.x === CHARGE_END.x && pos.y === CHARGE_END.y;
    }, "the Charge walks the Cataphract to (8,4)", { timeoutMs: 15000 });
    expect(serverState(ENC).combatants[CAT.id]!.current.affordanceState?.["npcf_charge_cataphract:0"]?.discharged).toBe(true);
    const chargeRow = await menuAction(gm, CAT.id, ["Features"]).then((m) => menuRow(m, "equipment", "npcf_charge_cataphract:0"));
    // This turn the row is spent (the once-per-turn check reads first, ruling Q2); its discharged
    // line shows on the second turn, below.
    await waitFor(async () => (await chargeRow.getAttribute("aria-disabled")) === "true", "the Charge row greys once fired", { timeoutMs: 8000 });

    // ── (4) Attack → Skirmish → the Ram Cannon at the adjacent unit; the second client sees it
    const playerFloats = await player.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0);
    const ramMount = serverState(ENC).combatants[CAT.id]!.base.mounts![0]!;
    expect(ramMount).toBeDefined();
    await menuAction(gm, CAT.id, ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    await clickToken(gm, PC.id, ENC);
    await waitFor(() => serverState(ENC).combatants[PC.id]!.current.hp < PC.hp, "the Ram Cannon's damage lands on the player's unit", { timeoutMs: 15000 });
    await waitFor(
      async () => (await player.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0)) > playerFloats,
      "the player's board spawns the damage float",
      { timeoutMs: 15000 },
    );

    // ── (5) END TURN; WAITING on the enemy side's pick; READY again on the NPC side's next pick
    const menuNow = commandMenu(gm, CAT.id);
    await menuAction(gm, CAT.id, []);
    await endTurn(menuNow);
    await waitFor(() => serverState(ENC).activation.turn.phase === "idle", "the Cataphract's first turn ends", { timeoutMs: 15000 });
    await waitFor(async () => (await headline(menuNow)) === "WAITING", "the Cataphract's menu reads WAITING", { timeoutMs: 8000 });
    expect(await notice(menuNow)).toContain("Enemy side's pick");
    // The PC side's pick, taken server-side: the player's unit activates and ends its turn.
    gmCommand(ENC, { type: "activate_unit", actorId: "gm", combatantId: PC.id });
    gmCommand(ENC, { type: "end_turn", actorId: "gm", combatantId: PC.id });
    await waitFor(async () => (await headline(commandMenu(gm, CAT.id))) === "READY", "the Cataphract's menu reads READY on its second pick", { timeoutMs: 15000 });

    // ── (6) its second turn: Charge reads discharged (the scripted recharge roll is a 3, under its
    //     5+), and Features → Impale raises its direction prompt ─────────────────────────────
    const second = await menuAction(gm, CAT.id, ["Features"]);
    await waitFor(
      async () => ((await menuRow(second, "equipment", "npcf_charge_cataphract:0").textContent()) ?? "").includes("Discharged · recharges on a 5+"),
      "the second turn's Charge row reads discharged",
      { timeoutMs: 8000 },
    );
    await menuAction(gm, CAT.id, ["Features", "Impale"]);
    await promptModal(gm).locator(".pm-direction-hint").waitFor({ timeout: 15000 });
    await clickCell(gm, IMPALE_TOWARD);
    // Impale provokes reactions: the player's unit, beside the Cataphract's start cell, is offered
    // its Unarmed Overwatch first. It declines, and Impale resolves.
    await promptModal(player).getByRole("button", { name: "Decline", exact: true }).click({ timeout: 15000 });
    await waitFor(
      () => serverState(ENC).combatants[CAT.id]!.current.affordanceState?.["npcf_impale_cataphract:0"]?.discharged === true,
      "Impale resolves and discharges",
      { timeoutMs: 15000 },
    );
  }, 90000);

  test("a Sniper's Superheavy Barrage from the menu, then Stabilize reloads it", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC2 } }, "gm");
    const gm = await stack.newPage();
    // Wide, so the centred board's cells clear the docked prompt card and the command menu.
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC2, boardDebug: true });
    const rifle = weaponInstanceKey(serverState(ENC2).combatants[SN.id]!.base.weapons![0]!);

    // ── (7) Attack → Barrage → the rifle alone → confirm → the target ───────────────────────
    await clickToken(gm, SN.id, ENC2);
    await commandMenu(gm, SN.id).waitFor({ timeout: 15000 });
    await menuAction(gm, SN.id, ["Attack", "Barrage", "mount:0", "confirm"]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    await clickToken(gm, FAR.id, ENC2);
    await waitFor(() => !isWeaponLoaded(serverState(ENC2).combatants[SN.id]!.current.resources, rifle), "the rifle fires and is unloaded", { timeoutMs: 15000 });
    expect(activeAttack(serverState(ENC2).activation)).toBe(null);

    // ── (8) a new round: System → Stabilize fires on the click and reloads the rifle ─────────
    gmCommand(ENC2, { type: "end_turn", actorId: "gm", combatantId: SN.id });
    gmCommand(ENC2, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") });
    await menuAction(gm, SN.id, ["System", "Stabilize"]);
    await waitFor(() => isWeaponLoaded(serverState(ENC2).combatants[SN.id]!.current.resources, rifle), "Stabilize reloads the rifle", { timeoutMs: 15000 });
    expect(await menuCard(commandMenu(gm, SN.id), "stabilize").count()).toBe(0);
  }, 60000);
});
