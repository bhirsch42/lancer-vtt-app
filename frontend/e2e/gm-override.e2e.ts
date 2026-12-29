/**
 * Flow — **GM override mode** (`decisions/0209`, `gm-override-mode` 1.5): the NPC Sniper fires its
 * spent Loading rifle "as if I'd remembered to reload".
 *
 * The board: the player's Everest (`c1`) is mid-turn, so the Sniper (`s1`, a real tier-1
 * `npcc_sniper` off the v3 fixture) is off its turn, and its Anti-Materiel Rifle (Loading,
 * Superheavy) is spent.
 *
 *   1. Mode off: the Sniper's menu reads WAITING and its rifle's Skirmish mount is greyed, and the
 *      same shot sent as a gameplay `request_attack` is refused (no resolution, the rifle still spent).
 *   2. The GM turns OVERRIDE on in the tool rail: the banner holds the board (screenshot).
 *   3. The GM fires the spent rifle from the menu at the Everest, off the Sniper's turn. The hit
 *      raises the Everest's Brace (a reaction to the forced shot still fires); the GM answers it from
 *      the decision card. The resolution is logged `forced`, the Everest's turn budget is untouched,
 *      the rifle is still spent, and the COMMS card wears GM OVERRIDE.
 *   4. The GM's RELOAD on the Sniper's sheet loads the rifle; a second forced shot spends it again.
 *
 * Phase 2 (2.1–2.3): the GM forces Hide, Sniper's Mark and Stabilize off the Sniper's turn. Phase 2.4:
 * the GM drags the Sniper, off its turn, further than its Speed; the drop is a forced walk.
 *
 * Dice, in draw order: shot 1 d20 15 + the rifle's Accuracy +2 (two d6, 1 and 1) → hit (flat 10,
 * halved to 5 by Brace); shot 2 d20 1 → miss.
 *
 * Writes `gm-override-banner.png` (the rail switch on, the banner) to `$E2E_SHOT_DIR`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, loadedResourceKey, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, loginAsGm, menuAction, menuCard, openCombat, openUnitSheet, closeUnitSheet, targetingBanner, tokenPoint, toolRailButton } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "gm-override";
const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
const SNIPER = npcDeployOptions(compendium).find((o) => o.npcClass.id === "npcc_sniper")?.npcClass;
if (!SNIPER) throw new Error("the v3 NPC fixture has no npcc_sniper");
const RIFLE = "Anti-Materiel Rifle";
const RIFLE_KEY = "npc:0";
const FAMILIES = "gm-override-families";
const MOVE = "gm-override-move";
const SNIPERS_MARK = "npcf_snipers_mark_sniper:0";

function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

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
    gear: [],
    printedMechs: {},
    mechs: [{ id: "seed-mech-1", name: "Recon One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: PLAYER_SLOT,
  };
}

/** The player's Everest at (4,4), mid-turn; the Sniper at (11,4) with its rifle spent. */
function seededEncounter(id: string = ENC): EncounterState {
  let s = emptyEncounter(id, "Override Drill", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  const mech = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!mech.ok) throw new Error(mech.error);
  s = unwrap(applyEncounter(s, mech.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  const npc = deployNpc({ actorId: "gm", npcClass: SNIPER!, tier: 1, compendium, combatantId: "s1" });
  if (!npc.ok) throw new Error(npc.error);
  s = unwrap(applyEncounter(s, npc.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "s1", to: { grid: "square", x: 11, y: 4 } })).state;
  s = { ...s, activation: freshActivation() };
  s = unwrap(applyEncounter(s, { type: "set_weapon_loaded", actorId: "gm", combatantId: "s1", weapon: RIFLE_KEY, loaded: false })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: PLAYER_SLOT, combatantId: "c1" })).state;
}

describe.skipIf(chrome === null)("GM override mode: the Sniper fires its spent Loading rifle (decisions/0209)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } }, [FAMILIES]: { snapshot: { state: seededEncounter(FAMILIES) } }, [MOVE]: { snapshot: { state: seededEncounter(MOVE) } } },
      packs: [npcPack()],
      // Sniper's Mark resolves off its shipped overlay entry.
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([15, 1, 1, 1, 1, 1]),
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("refused with the mode off; forced off-turn with it on, Brace still fires, Loading spent, COMMS marked; RELOAD then force spends it again", async () => {
    const room = stack.world.resolveEncounter(ENC);
    const live = () => room.state as EncounterState;
    const loaded = () => live().combatants.s1!.current.resources?.[loadedResourceKey(RIFLE_KEY)];
    const resolutions = () => room.retainedLog().filter((e) => e.tier === "resolution");
    const turnBefore = live().activation.turn;
    expect(turnBefore.phase === "acting" ? turnBefore.actor : null).toBe("c1");
    expect(loaded()).toBe(0);

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2200, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    // 1. Mode off: the menu is WAITING and the rifle's mount is greyed; the gameplay shot is refused.
    const menu = await menuAction(gm, "s1", ["Attack", "Skirmish"]);
    expect(await menu.locator(".tcm-turn-line").textContent()).toBe("WAITING");
    const mountOff = menuCard(menu, "skirmish").locator(".tcm-row", { hasText: RIFLE });
    await mountOff.waitFor({ timeout: 8000 });
    expect(await mountOff.getAttribute("aria-disabled")).toBe("true");
    await Promise.resolve(room.handle("gm", { type: "encounter_intent", intent: { type: "request_attack", attacker: "s1", target: { kind: "unit", id: "c1" }, weapon: RIFLE_KEY, accuracy: 0 } }));
    expect(resolutions()).toHaveLength(0);
    expect(loaded()).toBe(0);

    // 2. OVERRIDE on: the rail switch reads pressed and the banner holds the board.
    const toggle = toolRailButton(gm, "GM override");
    await toggle.click();
    await waitFor(async () => (await toggle.getAttribute("aria-pressed")) === "true", "the override switch is on");
    const banner = gm.locator(".combat-override-banner");
    await banner.waitFor({ timeout: 8000 });
    expect(await banner.textContent()).toContain("GM OVERRIDE");
    await gm.screenshot({ path: `${shotDir()}/gm-override-banner.png` });

    // 3. Fire the spent rifle off-turn: the menu opens under OVERRIDE with the mount live.
    const feed = gm.locator(".comms-feed");
    const priorCards = await feed.locator(".comms-line-resolution").count();
    const forcedMenu = await menuAction(gm, "s1", ["Attack", "Skirmish", RIFLE]);
    expect(await forcedMenu.locator(".tcm-turn-line").textContent()).toBe("OVERRIDE");
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const at = await tokenPoint(gm, "c1");
    await gm.mouse.click(at.x, at.y);
    // The hit raises the Everest's Brace: a reaction to the forced shot. The GM answers from its card.
    const card = gm.locator('[role="dialog"][aria-label="live decision"]');
    await card.waitFor({ timeout: 15000 });
    await card.getByRole("button", { name: "Brace" }).click();
    await waitFor(() => resolutions().length === 1, "the forced shot resolves");
    expect(resolutions()[0]!.forced).toBe(true);
    expect(live().combatants.c1!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(live().combatants.c1!.current.hp).toBe(live().combatants.c1!.base.maxHp - 5);
    expect(live().activation.turn).toEqual(turnBefore);
    expect(loaded()).toBe(0);
    const resultCard = feed.locator(".comms-line-resolution").nth(priorCards);
    await resultCard.waitFor({ timeout: 15000 });
    expect(await resultCard.locator(".ac-override").textContent()).toBe("GM OVERRIDE");

    // 4. RELOAD from the Sniper's sheet, then a second forced shot (a miss) spends the rifle again.
    await gm.keyboard.press("Escape");
    await gm.keyboard.press("Escape");
    const sheet = await openUnitSheet(gm, "s1");
    await sheet.getByRole("button", { name: `reload ${RIFLE}` }).click();
    await waitFor(() => loaded() === 1, "RELOAD marks the rifle loaded");
    await closeUnitSheet(gm);
    await menuAction(gm, "s1", ["Attack", "Skirmish", RIFLE]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const again = await tokenPoint(gm, "c1");
    await gm.mouse.click(again.x, again.y);
    await waitFor(() => resolutions().length === 2, "the second forced shot resolves");
    expect(resolutions()[1]!.forced).toBe(true);
    expect(loaded()).toBe(0);
  });

  test("Phase 2: off the Sniper's turn, the GM forces Hide in the open, Sniper's Mark and Stabilize from the menu; each is marked forced and spends nothing", async () => {
    const room = stack.world.resolveEncounter(FAMILIES);
    const live = () => room.state as EncounterState;
    const resolutions = () => room.retainedLog().filter((e) => e.tier === "resolution");
    const turnBefore = live().activation.turn;
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: FAMILIES } }, "gm");

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2200, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: FAMILIES, boardDebug: true });
    const toggle = toolRailButton(gm, "GM override");
    await toggle.click();
    await waitFor(async () => (await toggle.getAttribute("aria-pressed")) === "true", "the override switch is on");

    // 2.3 — Hide, though the Everest has a clear line to the Sniper.
    await menuAction(gm, "s1", ["maneuver", "hide"]);
    await waitFor(() => live().combatants.s1!.statuses.some((st) => st.name === "Hidden"), "the forced Hide lands");

    // 2.2 — Sniper's Mark, the Sniper's granted Full action, on the Everest.
    await menuAction(gm, "s1", ["equipment", SNIPERS_MARK]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const at = await tokenPoint(gm, "c1");
    await gm.mouse.click(at.x, at.y);
    await waitFor(() => live().combatants.c1!.statuses.some((st) => st.name === "Sniper's Mark"), "the forced Sniper's Mark lands");

    // 2.1 — the NPC Stabilize: it reloads the spent rifle.
    await menuAction(gm, "s1", ["system", "stabilize"]);
    await waitFor(() => live().combatants.s1!.current.resources?.[loadedResourceKey(RIFLE_KEY)] === 1, "the forced Stabilize reloads the rifle");

    expect(resolutions().map((e) => [e.kind, e.forced])).toEqual([
      ["hide", true],
      ["action", true],
      ["stabilize", true],
    ]);
    expect(live().activation.turn).toEqual(turnBefore);
  });

  test("Phase 2.4: off the Sniper's turn the GM drags it past its Speed; the drop is a forced walk and the Everest's turn is untouched", async () => {
    const room = stack.world.resolveEncounter(MOVE);
    const live = () => room.state as EncounterState;
    const turnBefore = live().activation.turn;
    const speed = live().combatants.s1!.base.speed;
    const dest = { x: 14, y: 9 };
    expect(Math.max(Math.abs(dest.x - 11), Math.abs(dest.y - 4))).toBeGreaterThan(speed);
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: MOVE } }, "gm");

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2200, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: MOVE, boardDebug: true });
    const toggle = toolRailButton(gm, "GM override");
    await toggle.click();
    await waitFor(async () => (await toggle.getAttribute("aria-pressed")) === "true", "the override switch is on");

    // Grab the token's centre and carry it by the board's own cell-to-cell offset.
    const from = await tokenPoint(gm, "s1");
    const origin = await boardCellPoint(gm, { x: 11, y: 4 });
    const target = await boardCellPoint(gm, dest);
    const to = { x: from.x + target.x - origin.x, y: from.y + target.y - origin.y };
    await gm.mouse.move(from.x, from.y);
    await gm.mouse.down();
    await gm.mouse.move(to.x, to.y, { steps: 8 });
    await gm.mouse.up();
    await waitFor(() => JSON.stringify(live().combatants.s1!.pos) === JSON.stringify({ grid: "square", ...dest }), "the forced walk lands the Sniper");
    expect(room.retainedLog().some((e) => e.kind === "walk_token")).toBe(true);
    expect(live().activation.turn).toEqual(turnBefore);
  });
});
