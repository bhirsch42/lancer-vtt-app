/**
 * Flow — **the targeting-mode hover forecast** (`projects/target-hover-forecast.md` 4.1).
 *
 * Two real browsers on one fight: the player who controls an Everest with an Accurate
 * anti-materiel rifle, and the GM. The hostile is a class-disclosure NPC under Lock On, standing
 * behind a soft-cover cell. What each part proves:
 *
 *   1. **The player's masked view.** Armed with Skirmish from the docked menu, hovering the hostile
 *      shows the card beside the pointer (never taking it: `pointer-events: none`) with every source
 *      by name (`Accurate +1 · Lock On +1 · soft cover −1`), the net `+1 ACC`, `vs EVASION ??`, and
 *      hit and crit chance as `??` (`data-hit="??"`).
 *   2. **The GM's view of the same shot.** The GM arms the same Skirmish on the same mech from its own
 *      menu and hovers the same hostile: the same sources and net, the real Evasion, and a hit chance.
 *   3. **Disclosure reaches the open card.** The GM sets the hostile's disclosure to full (a live-room
 *      fixture transition; the GM's DISCLOSURE control itself is `combatant-disclosure.e2e.ts`'s), and
 *      the player's still-open card shows the Evasion and the hit chance with no re-hover.
 *   4. **The forecast is the shot.** The player clicks through the card and answers the pre-roll
 *      Lock On prompt with Consume, the answer the forecast assumes; the committed Skirmish's result
 *      card in COMMS.app carries the forecast's net and its itemization, word for word (scripted d20
 *      2 + one accuracy d6 1 misses Evasion 8, so no damage draw). The consumed Lock On clears on
 *      the miss (RAW p.70, "after that attack resolves").
 *   5. **Invade.** With Lock On re-applied as a fixture step, and armed with Quick Tech → Invade, the
 *      hover shows `vs E-DEF` with its value, Lock On as the only source, and no cover row (tech
 *      ignores cover).
 *
 * A second test, on its own encounter with three hostiles, covers the mini forecasts
 * (`projects/target-mini-forecasts.md` 2.2, `decisions/0186` item 4):
 *
 *   6. **A badge on every legal target.** Armed with Skirmish, every ringed hostile carries a badge;
 *      the player's read `+1 ACC · ??`, the GM's `+1 ACC · <n>%`. No drawn badge overlaps a token
 *      or a drawn name label.
 *   7. **Hover expands.** Hovering a hostile opens its full card and hides that one badge; the
 *      others stay.
 *   8. **A click commits.** One click on a hostile sends the Skirmish (scripted to hit); nothing else
 *      is asked, and the badges go with the spent aim.
 *   9. **UNDO recovers a misclick.** The player's tool-rail Undo returns the hostile's HP and the
 *      mech's action.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, resolveChrome, waitFor, waitForAppBoot, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, loginAsPlayer, openResultCard, roundReadout } from "./steps";

const chrome = resolveChrome();
const CELL = 40;
const ENC = "target-forecast";
const MECH = { id: "hawk", name: "Hawk", at: { x: 3, y: 4 } };
/** A weaponless NPC (no Brace offer), never `set_disclosure`d, so a player sees it at the class tier. */
const HOSTILE = { id: "drone", name: "Drone", at: { x: 6, y: 4 }, evasion: 8, edef: 9 };
/** The soft-cover cell on the line from the mech to the hostile, beside the hostile. */
const COVER = { x: 5, y: 4 };
/** d20 2 + one accuracy d6 1 (+ the pilot's grit) stays under Evasion 8: a miss, so no damage dice and no on-hit prompt. The tail is slack. */
const DICE = [2, 1, 1, 1, 1, 1];

/** The mini-forecast encounter: the same mech, three undisclosed hostiles in the open, no Lock On and no cover. */
const ENC_MINI = "target-mini-forecasts";
const MINI_HOSTILES = [
  { id: "h1", name: "Drone A", at: { x: 8, y: 2 } },
  { id: "h2", name: "Drone B", at: { x: 8, y: 6 } },
  { id: "h3", name: "Drone C", at: { x: 11, y: 4 } },
];
/** d20 15 + the Accurate d6 3 hits Evasion 8; the rifle's 2d6 rolls 3 + 3 (AP, so 6 damage). The tail is slack. */
const MINI_DICE = [15, 3, 3, 3, 3, 3, 3, 3];

/** A level-2 Everest (player-owned) with the GMS anti-materiel rifle (Accurate, AP, Loading, Ordnance) in a Heavy mount. */
function hawkPilot(): PilotData {
  return {
    id: "p-hawk",
    callsign: "HAWK",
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
        id: "m-hawk",
        name: MECH.name,
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Fielded", mounts: [{ type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] }] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

function hostile(over: { id: string; name: string; at: { x: number; y: number }; statuses?: Combatant["statuses"] } = { ...HOSTILE, statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] }): Combatant {
  return {
    id: over.id,
    kind: "npc",
    name: over.name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 1, evasion: HOSTILE.evasion, edef: HOSTILE.edef, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 1, maxStress: 1,
      weapons: [],
      allegiance: "npc",
    },
    current: { hp: 20, heat: 0, structure: 1, stress: 1 },
    statuses: over.statuses ?? [],
    pos: squareCell(over.at.x, over.at.y),
    controllerSlotId: null,
  };
}

/** The mech placed and already acting (so both the player's and the GM's menus are enabled on it), the hostile, the soft-cover cell. */
function encounter(): EncounterState {
  let s = emptyEncounter(ENC, "Target Forecast", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: hawkPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MECH.id, to: { grid: "square", ...MECH.at } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile() })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(COVER.x, COVER.y), terrain: customTerrainCell({ cover: "soft" }) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH.id })).state;
}

/**
 * `ll1-readiness` 3.2: the same mech and hostile behind the soft-cover cell, the hostile carrying
 * Skirmisher 1's marker ("you gain soft cover"). Cover doesn't stack, so the forecast shows one
 * soft cover −1, not the marker's own −1 beside the cell's.
 */
const ENC_SKIRM = "target-forecast-skirmisher";
function skirmisherEncounter(): EncounterState {
  let s = emptyEncounter(ENC_SKIRM, "Target Forecast Skirmisher", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: hawkPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MECH.id, to: { grid: "square", ...MECH.at } })).state;
  const h = hostile({ ...HOSTILE, statuses: [{ name: "Skirmisher's Cover", expiry: { kind: "until_removed" } }] });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...h, base: { ...h.base, pilotEffectIds: ["t_skirmisher:1"] } } })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(COVER.x, COVER.y), terrain: customTerrainCell({ cover: "soft" }) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH.id })).state;
}

/** The mech acting, three hostiles in the open. */
function miniEncounter(): EncounterState {
  let s = emptyEncounter(ENC_MINI, "Target Mini Forecasts", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: hawkPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MECH.id, to: { grid: "square", ...MECH.at } })).state;
  for (const h of MINI_HOSTILES) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile(h) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH.id })).state;
}

type Box = { x: number; y: number; w: number; h: number };
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe.skipIf(chrome === null)("COMBAT.app — the targeting-mode hover forecast (target-hover-forecast 4.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (id: string) => scriptedDiceSource(id === ENC ? [...DICE] : id === ENC_MINI ? [...MINI_DICE] : []),
      encounters: { [ENC]: { snapshot: { state: encounter() } }, [ENC_MINI]: { snapshot: { state: miniEncounter() } }, [ENC_SKIRM]: { snapshot: { state: skirmisherEncounter() } } },
      // Production worlds carry both (harness.ts's `npcPack` doc).
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (enc: string = ENC): EncounterState => stack.world.resolveEncounter(enc).state;

  async function openBoard(page: Page, label: string, at: { enc: string; tokenId: string } = { enc: ENC, tokenId: HOSTILE.id }): Promise<void> {
    const { enc, tokenId } = at;
    await gotoStage(page, stack, enc);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `${label} reaching the board`);
    await roundReadout(page).waitFor({ timeout: 15000 });
    await page.waitForFunction((id) => window.__combatBoardDebug?.getTokenScreenPos(id) !== undefined, tokenId, { timeout: 15000 });
  }

  /** A token's live centre in viewport CSS px, off the renderer's own debug read. */
  async function tokenCentre(page: Page, id: string): Promise<{ x: number; y: number }> {
    const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!canvas) throw new Error("combat canvas not found");
    const g = await page.evaluate((i) => window.__combatBoardDebug?.getTokenScreenPos(i) ?? null, id);
    if (!g) throw new Error(`token ${id} has no rendered screen position`);
    return { x: canvas.x + g.x + CELL / 2, y: canvas.y + g.y + CELL / 2 };
  }

  const menuOf = (page: Page): Locator => page.locator(".tcm[role='dialog']");
  const card = (menu: Locator, screen: string): Locator => menu.locator(`.tcm-card.is-active[data-screen='${screen}']`);
  const row = (menu: Locator, screen: string, id: string): Locator => card(menu, screen).locator(`.tcm-row[data-row-id='${id}']`);
  const banner = (page: Page): Locator => page.locator(".tcm-tgt-banner");
  const forecast = (page: Page): Locator => page.locator("[data-testid='target-forecast']");
  const badgesOn = async (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getTargetBadges() ?? {});

  async function drill(menu: Locator, from: string, to: string): Promise<void> {
    await row(menu, from, to).click();
    await card(menu, to).waitFor({ timeout: 8000 });
  }

  /** Arm the rifle's Skirmish from the menu (docked open on the acting mech). */
  async function armSkirmish(page: Page): Promise<void> {
    const menu = menuOf(page);
    await menu.waitFor({ timeout: 15000 });
    await drill(menu, "root", "attack");
    await drill(menu, "attack", "skirmish");
    await row(menu, "skirmish", "mount:0").click();
    await banner(page).waitFor({ timeout: 8000 });
  }

  /** Move onto the hostile (from off it, so the stage sees an enter) and wait for the card. Returns the pointer. */
  async function hoverHostile(page: Page): Promise<{ x: number; y: number }> {
    const at = await tokenCentre(page, HOSTILE.id);
    await page.mouse.move(at.x + CELL * 4, at.y + CELL * 4);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await waitFor(async () => (await banner(page).getAttribute("data-hover-target")) === HOSTILE.id, "the armed hover names the hostile", { timeoutMs: 8000 });
    await forecast(page).waitFor({ timeout: 8000 });
    return at;
  }

  /** Each contribution as the receipt words it: `<name> <±n>`, in order. */
  async function contributionBits(panel: Locator): Promise<string[]> {
    const rows = panel.locator(".tfp-contrib");
    const out: string[] = [];
    for (let i = 0; i < (await rows.count()); i++) {
      const r = rows.nth(i);
      out.push(`${((await r.locator(".tfp-contrib-name").textContent()) ?? "").trim()} ${((await r.locator(".tfp-contrib-val").textContent()) ?? "").trim()}`);
    }
    return out;
  }

  test("player sees a masked forecast, the GM the numbers; full disclosure reaches the open card; the result card matches; Invade reads vs E-DEF", async () => {
    const player = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openBoard(player, "the player");

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openBoard(gm, "the GM");

    const turn = serverState().activation.turn;
    expect(turn.phase === "acting" ? turn.actor : null).toBe(MECH.id);
    expect(serverState().combatants[HOSTILE.id]!.disclosure).toBeUndefined();

    // ── (1) the player's masked view ──────────────────────────────────────────────────────
    await armSkirmish(player);
    expect(await forecast(player).count()).toBe(0); // nothing hovered yet
    const pointer = await hoverHostile(player);
    const pPanel = forecast(player);
    expect(await pPanel.getAttribute("data-target")).toBe(HOSTILE.id);
    expect(await contributionBits(pPanel)).toEqual(["Accurate +1", "Lock On +1", "soft cover −1"]);
    expect(await pPanel.getAttribute("data-net")).toBe("1");
    expect(((await pPanel.locator(".tfp-net").textContent()) ?? "").trim()).toBe("+1 ACC");
    expect(await pPanel.getAttribute("data-defence-vs")).toBe("evasion");
    expect(await pPanel.getAttribute("data-defence-value")).toBe("??");
    expect(((await pPanel.locator(".tfp-vs").textContent()) ?? "").trim()).toBe("vs EVASION ??");
    expect(await pPanel.getAttribute("data-hit")).toBe("??");
    // No hit chance for the masked viewer, so the net is the headline and the odds read ??.
    expect(((await pPanel.locator(".tfp-headline").textContent()) ?? "").trim()).toBe("+1 ACC");
    expect(((await pPanel.locator("[data-testid='target-forecast-hit']").textContent()) ?? "").trim()).toBe("HIT ?? · CRIT ??");
    expect(((await pPanel.locator(".tfp-roll").textContent()) ?? "").trim()).toMatch(/^1d20 \+\d+ \+1d6 vs EVASION \?\?/);
    await pPanel.screenshot({ path: `${shotDir()}/target-forecast-card-player-masked.png` });
    // It sits below-right of the pointer and never takes it.
    const box = await pPanel.boundingBox();
    if (!box) throw new Error("forecast card has no box");
    expect(box.x).toBeGreaterThan(pointer.x);
    expect(box.y).toBeGreaterThan(pointer.y);
    expect(box.x - pointer.x).toBeLessThan(CELL);
    expect(box.y - pointer.y).toBeLessThan(CELL);
    expect(await pPanel.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");

    // ── (2) the GM hovers the same shot ──────────────────────────────────────────────────
    await armSkirmish(gm);
    await hoverHostile(gm);
    const gPanel = forecast(gm);
    expect(await contributionBits(gPanel)).toEqual(["Accurate +1", "Lock On +1", "soft cover −1"]);
    expect(await gPanel.getAttribute("data-net")).toBe("1");
    expect(await gPanel.getAttribute("data-defence-vs")).toBe("evasion");
    expect(await gPanel.getAttribute("data-defence-value")).toBe(String(HOSTILE.evasion));
    expect(await gPanel.getAttribute("data-hit")).toMatch(/^\d+%$/);
    // The GM knows the Evasion: the hit chance is the headline, the net its tag, the crit chance on the roll line.
    expect(((await gPanel.locator("[data-testid='target-forecast-hit']").textContent()) ?? "").trim()).toMatch(/^\d+% HIT$/);
    expect(((await gPanel.locator(".tfp-net").textContent()) ?? "").trim()).toBe("+1 ACC");
    expect(((await gPanel.locator(".tfp-roll").textContent()) ?? "").trim()).toMatch(new RegExp(`^1d20 \\+\\d+ \\+1d6 vs EVASION ${HOSTILE.evasion}CRIT \\d+%$`));
    await gPanel.screenshot({ path: `${shotDir()}/target-forecast-card-gm.png` });
    await gm.keyboard.press("Escape");
    await banner(gm).waitFor({ state: "detached", timeout: 8000 });

    // ── (3) full disclosure reaches the player's open card ───────────────────────────────
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "set_disclosure", actorId: "gm", combatantId: HOSTILE.id, disclosure: "full" } });
    await waitFor(() => serverState().combatants[HOSTILE.id]!.disclosure === "full", "the hostile's disclosure is full on the server", { timeoutMs: 8000 });
    await waitFor(async () => (await pPanel.getAttribute("data-defence-value")) === String(HOSTILE.evasion), "the player's open card shows the real Evasion", { timeoutMs: 8000 });
    expect(await pPanel.getAttribute("data-hit")).toMatch(/^\d+%$/);
    expect(((await pPanel.locator("[data-testid='target-forecast-hit']").textContent()) ?? "").trim()).toMatch(/^\d+% HIT$/);
    const bits = await contributionBits(pPanel);
    const net = Number(await pPanel.getAttribute("data-net"));

    // ── (4) the click goes through the card; the result card matches the forecast ────────
    const feed = player.locator(".comms-feed");
    const before = await feed.locator(".comms-line-resolution").count();
    await player.mouse.click(pointer.x, pointer.y);
    // The pre-roll Lock On consume/keep prompt halts the shot until answered. Consume is the answer
    // the forecast assumes (its `Lock On +1` chip and net), so the shot matches the card.
    await player.locator('[role="dialog"][aria-label="resolution prompt"]').getByRole("button", { name: "Consume Lock On" }).click();
    // The collapsed glance: the MISS stamp and the defense it was rolled against.
    const result = feed.locator(".comms-line-resolution").nth(before);
    await result.locator(".ac-toggle").waitFor({ timeout: 15000 });
    expect(await result.locator(".ac-toggle .ac-stamp").innerText()).toBe("MISS");
    expect(await result.locator(".ac-toggle .ac-sub").innerText()).toContain(`short of EVA ${HOSTILE.evasion}`);
    // The breakdown: the accuracy row's label is the forecast's net, its chips the forecast's
    // sources in the same order, and the TO HIT row names the same Evasion.
    await openResultCard(result);
    expect(await result.locator(".ac-row-acc .ac-cell-label").innerText()).toBe(net >= 0 ? `ACC +${net}` : `DIFF ${-net}`);
    expect((await result.locator(".ac-row-acc .ac-source").allInnerTexts()).join(" · ")).toContain(bits.join(" · "));
    expect(await result.locator(".ac-breakdown").innerText()).toContain(`short of Evasion ${HOSTILE.evasion}`);
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    // A consumed Lock On clears after the attack even on a miss. Re-apply it (a live-room fixture
    // transition, like the disclosure above) so the Invade below still has a non-cover source to show.
    expect(serverState().combatants[HOSTILE.id]!.statuses.some((s) => s.name === "Lock On")).toBe(false);
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 2, command: { type: "apply_status", actorId: "gm", combatantId: HOSTILE.id, status: "Lock On" } });
    await waitFor(() => serverState().combatants[HOSTILE.id]!.statuses.some((s) => s.name === "Lock On"), "Lock On is back on the hostile", { timeoutMs: 8000 });

    // ── (5) Invade reads vs E-DEF and carries no cover ────────────────────────────────────
    const menu = menuOf(player);
    await card(menu, "attack").waitFor({ timeout: 8000 });
    await card(menu, "attack").locator(".tcm-back").click();
    await card(menu, "root").waitFor({ timeout: 8000 });
    await drill(menu, "root", "hack");
    await drill(menu, "hack", "quick_tech");
    await row(menu, "quick_tech", "invade").click();
    await banner(player).waitFor({ timeout: 8000 });
    await hoverHostile(player);
    expect(await pPanel.getAttribute("data-defence-vs")).toBe("edef");
    expect(await pPanel.getAttribute("data-defence-value")).toBe(String(HOSTILE.edef));
    expect(((await pPanel.locator(".tfp-vs").textContent()) ?? "").trim()).toBe(`vs E-DEF ${HOSTILE.edef}`);
    expect(await contributionBits(pPanel)).toEqual(["Lock On +1"]);
    expect(await pPanel.locator(".tfp-contrib[data-kind='cover']").count()).toBe(0);
    const hpBefore = serverState().combatants[HOSTILE.id]!.current.hp;
    await player.keyboard.press("Escape");
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    expect(await forecast(player).count()).toBe(0);
    expect(serverState().combatants[HOSTILE.id]!.current.hp).toBe(hpBefore);
  }, 150000);

  test("mini forecasts: a badge on every legal target, ?? for the player and numbers for the GM; hover expands, a click commits, UNDO recovers", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC_MINI } }, "gm");
    const ids = MINI_HOSTILES.map((h) => h.id).sort();

    const player = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openBoard(player, "the player", { enc: ENC_MINI, tokenId: "h1" });

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openBoard(gm, "the GM", { enc: ENC_MINI, tokenId: "h1" });

    const acting = () => {
      const turn = serverState(ENC_MINI).activation.turn;
      return turn.phase === "acting" && turn.actor === MECH.id ? turn : null;
    };
    expect(acting()).not.toBeNull();
    const actionsBefore = acting()!.budget.actions;
    const hpBefore = serverState(ENC_MINI).combatants.h1!.current.hp;
    // Nothing armed, nothing drawn: the window the badges' appearance is measured against.
    expect(await badgesOn(player)).toEqual({});

    // ── (6) a badge on every legal target: the player's are masked ────────────────────────
    await armSkirmish(player);
    await waitFor(async () => Object.keys(await badgesOn(player)).length === ids.length, "a badge on each of the three hostiles", { timeoutMs: 8000 });
    const rings = await player.evaluate(() => window.__combatBoardDebug?.getTargetRingIds() ?? []);
    expect([...rings].sort()).toEqual(ids);
    const pBadges = await badgesOn(player);
    expect(Object.keys(pBadges).sort()).toEqual(ids);
    for (const id of ids) {
      expect(pBadges[id]!.text).toBe("+1 ACC · ??");
      expect(pBadges[id]!.visible).toBe(true);
    }
    // Placed around the board, never on it: no badge overlaps a token or a drawn name label.
    const tokens = await player.evaluate(() => window.__combatBoardDebug?.getTokenBounds() ?? {});
    const labels = await player.evaluate(() => window.__combatBoardDebug?.getLabelBounds() ?? {});
    for (const id of ids) {
      for (const t of Object.values(tokens)) expect(overlaps(pBadges[id]!, t)).toBe(false);
      for (const l of Object.values(labels)) expect(overlaps(pBadges[id]!, l)).toBe(false);
      for (const other of ids) if (other !== id) expect(overlaps(pBadges[id]!, pBadges[other]!)).toBe(false);
    }
    await player.screenshot({ path: `${shotDir()}/target-mini-forecasts-player.png`, fullPage: false });

    // ── (6) the GM's read of the same shot carries the numbers ───────────────────────────
    await armSkirmish(gm);
    await waitFor(async () => Object.keys(await badgesOn(gm)).length === ids.length, "the GM's badges on the three hostiles", { timeoutMs: 8000 });
    const gBadges = await badgesOn(gm);
    for (const id of ids) expect(gBadges[id]!.text).toMatch(/^\+1 ACC · \d+%$/);
    await gm.screenshot({ path: `${shotDir()}/target-mini-forecasts-gm.png`, fullPage: false });
    await gm.keyboard.press("Escape");
    await banner(gm).waitFor({ state: "detached", timeout: 8000 });
    await waitFor(async () => Object.keys(await badgesOn(gm)).length === 0, "the GM's badges leave with the aim", { timeoutMs: 8000 });

    // ── (7) hovering a hostile expands its card and hides only its own badge ──────────────
    const at = await tokenCentre(player, "h1");
    await player.mouse.move(at.x - CELL * 3, at.y + CELL * 3);
    await player.mouse.move(at.x, at.y, { steps: 4 });
    await forecast(player).waitFor({ timeout: 8000 });
    expect(await forecast(player).getAttribute("data-target")).toBe("h1");
    expect(await forecast(player).getAttribute("data-hit")).toBe("??");
    await waitFor(async () => (await badgesOn(player)).h1?.visible === false, "the hovered hostile's badge hides under its card", { timeoutMs: 8000 });
    const hovered = await badgesOn(player);
    expect(hovered.h2!.visible).toBe(true);
    expect(hovered.h3!.visible).toBe(true);
    await player.screenshot({ path: `${shotDir()}/target-mini-forecasts-hover.png`, fullPage: false });

    // ── (8) one click commits: the hit lands with no further step ─────────────────────────
    await player.mouse.click(at.x, at.y);
    await waitFor(() => serverState(ENC_MINI).combatants.h1!.current.hp === hpBefore - 6, "the click's Skirmish hits h1 for 6", { timeoutMs: 15000 });
    expect(acting()!.budget.actions).toBe(actionsBefore - 1);
    await banner(player).waitFor({ state: "detached", timeout: 8000 });
    await waitFor(async () => Object.keys(await badgesOn(player)).length === 0, "the badges leave with the spent aim", { timeoutMs: 8000 });

    // ── (9) the tool rail's Undo (TABLE) recovers the misclick ───────────────────────────
    const undo = player.locator('.combat-tool-rail [data-section="table"] button').first();
    await waitFor(async () => !(await undo.isDisabled()), "the player's Undo is enabled after the shot", { timeoutMs: 8000 });
    await undo.click();
    await waitFor(() => serverState(ENC_MINI).combatants.h1!.current.hp === hpBefore, "Undo returns h1's HP", { timeoutMs: 15000 });
    expect(acting()!.budget.actions).toBe(actionsBefore);
  }, 150000);

  test("Skirmisher's soft cover doesn't stack with the cell's: the forecast shows one soft cover −1", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC_SKIRM } }, "gm");
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openBoard(gm, "the GM", { enc: ENC_SKIRM, tokenId: HOSTILE.id });
    await armSkirmish(gm);
    await hoverHostile(gm);
    expect(await contributionBits(forecast(gm))).toEqual(["Accurate +1", "soft cover −1"]);
    expect(await forecast(gm).getAttribute("data-net")).toBe("0");
  }, 60000);
});
