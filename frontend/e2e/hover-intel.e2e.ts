/**
 * Flow — **hover intel** (`projects/hover-intel.md` 3.1).
 *
 * Two real browsers on one fight: the player who controls an acting Everest with an anti-materiel
 * rifle, and the GM. The hostile is an NPC with two weapons (Range 5 and Threat 1), never
 * disclosed, so a player sees it at the class tier. The card is the unit panel's
 * (`projects/unit-panel.md`): pinned to the stage's bottom-left under the selection's command menu,
 * it shows the hovered unit as a preview, else the selection. What each part proves:
 *
 *   1. **The class tier shows nothing it hides.** The player rests the pointer on the hostile: the
 *      panel previews it in the mech's slot, pointer-transparent, reading `??` with the Scan
 *      hint, and the board draws no rings and no move band, not even the selection's (F1).
 *   2. **The GM sees everything.** The GM's hover on the same hostile draws both rings and its move
 *      band, and its card carries no hint.
 *   3. **Disclosure reaches the zones.** The GM sets `loadout`: the player's rings draw, the move band
 *      still doesn't. The GM sets `full`: the move band draws.
 *   4. **Own unit, and precedence.** The player's hover on their own mech draws its move band and its
 *      ring. Arming Skirmish takes the board: no rings, and the panel holds the attacker. Leaving the
 *      hostile clears its rings and the panel goes back to the mech, whose ring comes back
 *      (`intel-follows-selection` 1.1).
 *   5. **The zones follow the selection and the drag** (`projects/intel-follows-selection.md`). The GM
 *      selects the hostile and moves away: its rings and its card stay. Dragging it re-centres its rings on the
 *      drop cell as the pointer moves, while the move band stays put to show where a drop is legal;
 *      the release (a planning drag, since the mech is acting) puts the rings back where it stands.
 *
 *   6. **The unit column** (`projects/unit-panel.md` 1.8). At 1280×800 and 1440×900 the panel sits
 *      16px above the stage's bottom and the menu at the column's top; a hover preview, taller or shorter than
 *      the selection's card, leaves the menu where it was; a sub-screen grows the menu downward and leaves the
 *      panel where it was; the targeting banner clears the panel.
 *
 * With `E2E_MEASURE=1`, a last case records the column's real heights at both viewports (1.1) and
 * screenshots the left column for a player's mech (root, a masked hostile's preview, the fire card)
 * and a GM's NPC (root, the fire card). Screenshots land in `$E2E_SHOT_DIR`. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, emptyEncounter, squareCell, type Combatant, type DisclosureLevel, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commandMenu, menuAction, menuCard, openCombat, openCommandMenu, signInWithToken, targetingBanner, tokenPoint, unitPanel } from "./steps";

const chrome = resolveChrome();
const ENC = "hover-intel";
const MECH = { id: "hawk", name: "Hawk", at: { x: 3, y: 4 } };
const HOSTILE = { id: "brute", name: "Brute", at: { x: 10, y: 4 } };
/** A second hostile with four weapons, for the measured tallest card; clear of everything the other cases do. */
const OGRE = { id: "ogre", name: "Ogre", at: { x: 13, y: 9 } };
/** A weaponless ally: the one card shorter than the selected mech's, for a preview that must not drop the menu. */
const DRONE = { id: "drone", name: "Drone", at: { x: 10, y: 8 } };
/** A real elite Cataphract from the v3 NPC pack, for the measured GM menu: its Attack and Features screens have rows, which a hand-built NPC's don't. */
const CAT = { id: "cat", name: "Cataphract", at: { x: 14, y: 2 } };
/** A sight-blocking wall two rows above the Ogre, which shadows the cells behind it (`range-preview-cover`). */
const WALL = [{ x: 12, y: 7 }, { x: 13, y: 7 }, { x: 14, y: 7 }];
/** A cell straight behind {@link WALL} from the Ogre, inside its Range 15 ring by distance. */
const SHADOWED = { x: 13, y: 5 };
/** Soft cover inside the Ogre's rings, which its Range rings hatch. */
const SCRUB = { x: 11, y: 11 };
/** An empty cell, well away from both units: where the pointer goes to leave a token. */
const EMPTY = { x: 7, y: 9 };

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

const npcWeapon = (id: string, name: string, range: WeaponProfile["range"]): WeaponProfile => ({
  id,
  name,
  damage: { count: 1, sides: 6, bonus: 1, type: "kinetic" },
  range,
  ap: false,
  overkill: false,
  reliable: 0,
});

function hostile(unit: { id: string; name: string; at: { x: number; y: number } }, weapons: WeaponProfile[]): Combatant {
  return {
    id: unit.id,
    kind: "npc",
    name: unit.name,
    base: { maxHp: 15, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 3, size: 1, sensors: 8, attackBonus: 0, saveTarget: 11, maxStructure: 1, maxStress: 1, weapons, allegiance: "npc" },
    current: { hp: 15, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos: squareCell(unit.at.x, unit.at.y),
    controllerSlotId: null,
  };
}

const brute = () => hostile(HOSTILE, [npcWeapon("npcw_carbine", "Carbine", [{ kind: "range", val: 5 }]), npcWeapon("npcw_maul", "Maul", [{ kind: "threat", val: 1 }])]);
const ogre = () =>
  hostile(OGRE, [
    npcWeapon("npcw_cannon", "Siege Cannon", [{ kind: "range", val: 15 }]),
    npcWeapon("npcw_flamer", "Flamer", [{ kind: "cone", val: 3 }]),
    npcWeapon("npcw_rifle", "Assault Rifle", [{ kind: "range", val: 10 }]),
    npcWeapon("npcw_blade", "Chain Blade", [{ kind: "threat", val: 1 }]),
  ]);

function withCataphract(s: EncounterState): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(npcPack().bytes)]);
  const option = npcDeployOptions(compendium).find((o) => o.name === CAT.name);
  if (!option) throw new Error(`fixture drift: no NPC class "${CAT.name}" in the v3 fixture`);
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: CAT.id, templateIds: ["npct_elite"], optionalFeatureIds: ["npcf_charge_cataphract"] });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: CAT.id, to: { grid: "square", ...CAT.at } })).state;
}

const drone = (): Combatant => ({
  ...hostile(DRONE, []),
  base: { ...hostile(DRONE, []).base, allegiance: "pc", weapons: [] },
});

/** The mech placed and acting (its menu enabled), the hostile never disclosed. */
function encounter(): EncounterState {
  let s = emptyEncounter(ENC, "Hover Intel", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: hawkPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: MECH.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MECH.id, to: { grid: "square", ...MECH.at } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: brute() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: ogre() })).state;
  s = withCataphract(s);
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: drone() })).state;
  for (const cell of WALL) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(cell.x, cell.y), terrain: customTerrainCell({ blocksSight: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(SCRUB.x, SCRUB.y), terrain: { tile: "scrub" } })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH.id })).state;
}

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

describe.skipIf(chrome === null)("COMBAT.app — hover intel (hover-intel 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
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

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const card = (page: Page): Locator => unitPanel(page);
  const rings = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getThreatRingCount() ?? -1);
  const moveBand = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getMoveRangeCount() ?? -1);

  async function openBoard(page: Page, role: "gm" | "player", { width, height = 860 }: { width: number; height?: number }): Promise<void> {
    await page.setViewportSize({ width, height });
    await signInWithToken(page, role);
    await openCombat(page, stack, { encounterId: ENC, boardDebug: true });
    await tokenPoint(page, HOSTILE.id);
  }

  /** Rest the pointer on `unitId` (from off it, so the stage sees an enter) until the card names it. */
  async function rest(page: Page, unitId: string, name: string): Promise<void> {
    const away = await boardCellPoint(page, EMPTY);
    await page.mouse.move(away.x, away.y);
    const at = await tokenPoint(page, unitId);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await waitFor(async () => (await card(page).getAttribute("aria-label").catch(() => null)) === `${name} intel`, `the intel card names ${name}`, { timeoutMs: 8000 });
  }

  async function setDisclosure(disclosure: DisclosureLevel): Promise<void> {
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "set_disclosure", actorId: "gm", combatantId: HOSTILE.id, disclosure } });
    await waitFor(() => serverState().combatants[HOSTILE.id]!.disclosure === disclosure, `the hostile's disclosure is ${disclosure} on the server`, { timeoutMs: 8000 });
  }

  test("zones and card follow what each viewer knows; an armed aim takes the board; leaving clears it", async () => {
    const player = await stack.newPage();
    await openBoard(player, "player", { width: 1280 });
    const gm = await stack.newPage();
    await openBoard(gm, "gm", { width: 1600 });
    expect(serverState().combatants[HOSTILE.id]!.disclosure).toBeUndefined();

    // ── (1) the player's class-tier view, the menu docked ───────────────────────────────
    const menu = await openCommandMenu(player, MECH.id);
    // The window: the selected mech's own move band is on the board before the hover.
    await waitFor(async () => (await moveBand(player)) > 0, "the selected mech's move band draws", { timeoutMs: 8000 });
    await rest(player, HOSTILE.id, HOSTILE.name);
    const pCard = card(player);
    expect(await pCard.locator(".uic-hint").textContent()).toBe("?? — Scan (Quick Tech) to reveal");
    expect(await pCard.locator(".uic-section").textContent()).toBe("WEAPONS · 2 · ??");
    expect(await pCard.locator(".unit-sheet-stat-value").allTextContents()).toEqual(["??", "??", "??", "??", "1", "??", "??"]);
    expect(await rings(player)).toBe(0);
    expect(await moveBand(player)).toBe(0);
    // A marked preview in the panel's slot (taller than the mech's card, it overlays the menu's
    // bottom rather than moving it: case 6), clear of the round header, never taking the pointer.
    expect(await pCard.getAttribute("class")).toContain("is-preview");
    expect(await pCard.locator(".uic-tag").textContent()).toBe("HOVER");
    const cardBox = (await pCard.boundingBox())!;
    const headerBox = (await player.locator(".combat-roundheader").boundingBox())!;
    expect(await menu.isVisible()).toBe(true);
    expect(overlaps(cardBox, headerBox)).toBe(false);
    expect(await pCard.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    await player.screenshot({ path: `${shotDir()}/hover-intel-player-class.png` });

    // ── (2) the GM's view of the same hostile ───────────────────────────────────────────
    await rest(gm, HOSTILE.id, HOSTILE.name);
    await waitFor(async () => (await rings(gm)) === 2, "the GM sees both weapon rings", { timeoutMs: 8000 });
    expect(await moveBand(gm)).toBeGreaterThan(0);
    expect(await card(gm).locator(".uic-hint").count()).toBe(0);
    expect(await card(gm).locator(".uic-weapon").count()).toBe(2);
    await gm.screenshot({ path: `${shotDir()}/hover-intel-gm.png` });

    // ── (3) disclosure reaches the player's zones, with no re-hover ─────────────────────
    await setDisclosure("loadout");
    await waitFor(async () => (await rings(player)) === 2, "loadout: the player's rings draw", { timeoutMs: 8000 });
    expect(await moveBand(player)).toBe(0);
    expect(await pCard.locator(".uic-weapon").count()).toBe(2);
    await player.screenshot({ path: `${shotDir()}/hover-intel-player-loadout.png` });
    await setDisclosure("full");
    await waitFor(async () => (await moveBand(player)) > 0, "full: the player's move band draws", { timeoutMs: 8000 });
    expect(await pCard.locator(".uic-hint").count()).toBe(0);
    await player.screenshot({ path: `${shotDir()}/hover-intel-player-full.png` });

    // ── (4) own mech, an armed aim, leaving ─────────────────────────────────────────────
    await rest(player, MECH.id, MECH.name);
    await waitFor(async () => (await rings(player)) === 1, "the player's own mech shows its rifle's ring", { timeoutMs: 8000 });
    expect(await moveBand(player)).toBeGreaterThan(0);
    await menuAction(player, MECH.id, ["attack", "skirmish", "mount:0"]);
    await targetingBanner(player).waitFor({ timeout: 8000 });
    await waitFor(async () => (await rings(player)) === 0 && (await card(player).getAttribute("data-unit-id").catch(() => null)) === MECH.id, "an armed Skirmish takes the board from hover intel; the panel holds the attacker", { timeoutMs: 8000 });
    // Off the menu first: the fire card grows up under the pointer, and a glossary term it rests on
    // opens and would take the Esc (`Term.tsx`).
    const offMenu = await boardCellPoint(player, EMPTY);
    await player.mouse.move(offMenu.x, offMenu.y, { steps: 2 });
    await player.keyboard.press("Escape");
    await targetingBanner(player).waitFor({ state: "detached", timeout: 8000 });
    await rest(player, HOSTILE.id, HOSTILE.name);
    await waitFor(async () => (await rings(player)) === 2, "disarmed: the hostile's rings are back", { timeoutMs: 8000 });
    const away = await boardCellPoint(player, EMPTY);
    await player.mouse.move(away.x, away.y, { steps: 2 });
    await waitFor(
      async () => (await card(player).getAttribute("data-unit-id").catch(() => null)) === MECH.id && (await rings(player)) === 1,
      "leaving the hostile clears its rings and the panel goes back to the mech, whose ring comes back",
      { timeoutMs: 8000 },
    );
    expect(await card(player).getAttribute("class")).not.toContain("is-preview");
    expect(await commandMenu(player, MECH.id).count()).toBe(1);
  });

  const VIEWPORTS = [
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
  ] as const;
  const boxOf = async (l: Locator): Promise<Box> => {
    const b = await l.boundingBox();
    if (!b) throw new Error("no box");
    return b;
  };

  test("the unit column: the panel 16px above the stage's bottom, the menu at the column's top, a sub-screen growing downward", async () => {
    for (const vp of VIEWPORTS) {
      const player = await stack.newPage();
      await openBoard(player, "player", vp);
      const menu = await openCommandMenu(player, MECH.id);
      const panel = card(player);
      await waitFor(async () => (await panel.getAttribute("data-unit-id").catch(() => null)) === MECH.id, `${vp.width}: the panel shows the selected mech`, { timeoutMs: 8000 });
      const stage = await boxOf(player.locator(".combat-stage-wrap"));
      const box = await boxOf(panel);
      expect(Math.abs(stage.y + stage.height - (box.y + box.height) - 16)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.x - (stage.x + 16))).toBeLessThanOrEqual(2);
      // The card keeps its full weapon list under the unit's own menu.
      expect(await panel.locator(".uic-section").textContent()).toBe("WEAPONS · 1");
      expect(await panel.locator(".uic-weapon").count()).toBe(1);
      // The menu is pinned to the column's top, the panel to its bottom.
      const root = await boxOf(menu);
      const column = await boxOf(player.locator("[data-testid='unit-column']"));
      expect(Math.abs(root.y - column.y)).toBeLessThanOrEqual(2);
      expect(root.y + root.height).toBeLessThan(box.y);
      // A preview never moves the menu: a taller card (the hostile) overlays it upward, and a shorter
      // one (the weaponless ally) sits on the panel's bottom with the selection's height held.
      await rest(player, DRONE.id, DRONE.name);
      expect((await boxOf(panel)).height).toBeLessThan(box.height);
      expect(await boxOf(menu)).toEqual(root);
      await rest(player, HOSTILE.id, HOSTILE.name);
      expect((await boxOf(panel)).height).toBeGreaterThan(box.height);
      expect(await boxOf(menu)).toEqual(root);
      // It is drawn over the menu: its own header is on top where the two overlap (hit-tested with
      // the pointer-transparent card briefly made hittable).
      const over = await boxOf(panel);
      const onTop = await panel.evaluate((el, y) => {
        const card = el as HTMLElement;
        card.style.pointerEvents = "auto";
        const top = document.elementFromPoint(card.getBoundingClientRect().left + 40, y);
        card.style.pointerEvents = "";
        return card.contains(top);
      }, over.y + 12);
      expect(onTop).toBe(true);
      expect(Math.abs((await boxOf(panel)).y + (await boxOf(panel)).height - (box.y + box.height))).toBeLessThanOrEqual(1);
      const away = await boardCellPoint(player, EMPTY);
      await player.mouse.move(away.x, away.y, { steps: 2 });
      await waitFor(async () => (await panel.getAttribute("data-unit-id").catch(() => null)) === MECH.id, `${vp.width}: the panel reverts to the mech`, { timeoutMs: 8000 });
      await menuAction(player, MECH.id, ["attack"]);
      await waitFor(async () => (await menuCard(menu).getAttribute("data-screen").catch(() => null)) === "attack", `${vp.width}: the menu is on the attack card`, { timeoutMs: 8000 });
      const sub = await boxOf(menu);
      // The menu's top edge and the panel stay put; only the menu's bottom edge moves.
      expect(await boxOf(panel)).toEqual(box);
      expect(Math.abs(sub.y - root.y)).toBeLessThanOrEqual(1);
      // Armed, the targeting banner centres right of the column and clears the panel.
      await menuAction(player, MECH.id, ["attack", "skirmish", "mount:0"]);
      const banner = await boxOf(targetingBanner(player));
      expect(overlaps(banner, await boxOf(panel))).toBe(false);
      await player.close();
    }
  });

  test("the panel expands into the sheet: the menu folds to a strip, Esc and the strip collapse it, a switch keeps it, a deselect ends it", async () => {
    const player = await stack.newPage();
    await openBoard(player, "player", { width: 1280, height: 800 });
    await openCommandMenu(player, MECH.id);
    const slot = player.locator("[data-testid='unit-panel']");
    await player.locator(".uic-expand").click();
    await waitFor(async () => (await slot.getAttribute("data-expanded")) === "true", "the panel expands", { timeoutMs: 8000 });
    // Past the grow motion (220ms), so the box and the screenshot are the settled sheet.
    await waitFor(() => player.locator(".uic.is-sheet").evaluate((el) => el.getAnimations().length === 0), "the sheet's grow settles", { timeoutMs: 8000 });
    const stage = await boxOf(player.locator(".combat-stage-wrap"));
    const sheetBox = await boxOf(player.locator(".uic.is-sheet"));
    expect(Math.abs(sheetBox.width - 440)).toBeLessThanOrEqual(2);
    expect(Math.abs(stage.y + stage.height - (sheetBox.y + sheetBox.height) - 16)).toBeLessThanOrEqual(2);
    // The mech's sheet, with its REACTION column; the menu is its one-line strip above it.
    expect(await player.locator(".uic-sheet-body").textContent()).toContain("REACTION");
    const strip = player.locator(".tcm-strip");
    expect(await strip.textContent()).toContain("HAWK·ACTIONS");
    expect((await boxOf(strip)).y + (await boxOf(strip)).height).toBeLessThan(sheetBox.y);
    await player.screenshot({ path: `${shotDir()}/unit-panel-1280x800-player-mech-sheet.png` });
    // Esc collapses the sheet (layer 5) and keeps the selection.
    await player.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await player.keyboard.press("Escape");
    await waitFor(async () => (await slot.getAttribute("data-expanded")) === "false", "Esc collapses the sheet", { timeoutMs: 8000 });
    expect(await card(player).getAttribute("data-unit-id")).toBe(MECH.id);
    expect(await player.locator(".tcm-strip").count()).toBe(0);
    // The strip collapses it too, back to the menu's root.
    await player.locator(".uic-expand").click();
    await strip.click();
    await waitFor(async () => (await slot.getAttribute("data-expanded")) === "false", "the strip collapses the sheet", { timeoutMs: 8000 });
    expect(await menuCard(commandMenu(player, MECH.id)).getAttribute("data-screen")).toBe("root");
    await player.close();

    // The GM steps through NPCs with the sheet open, and a deselect ends it.
    const gm = await stack.newPage();
    await openBoard(gm, "gm", { width: 1600 });
    const at = await tokenPoint(gm, HOSTILE.id);
    await gm.mouse.click(at.x, at.y);
    const gslot = gm.locator("[data-testid='unit-panel']");
    await gm.locator(".uic-expand").click();
    await waitFor(async () => (await gslot.getAttribute("data-expanded")) === "true", "the GM's panel expands", { timeoutMs: 8000 });
    const ogre = await tokenPoint(gm, OGRE.id);
    await gm.mouse.click(ogre.x, ogre.y);
    await waitFor(async () => (await gm.locator(".uic.is-sheet").getAttribute("data-unit-id").catch(() => null)) === OGRE.id, "the sheet follows the selection to the Ogre", { timeoutMs: 8000 });
    expect(await gslot.getAttribute("data-expanded")).toBe("true");
    const empty = await boardCellPoint(gm, EMPTY);
    await gm.mouse.click(empty.x, empty.y);
    await waitFor(async () => (await gm.locator(".uic.is-sheet").count()) === 0, "a deselect ends the sheet", { timeoutMs: 8000 });
    await gm.close();
  });

  /** The left column's boxes, in viewport px. */
  const columnBoxes = (page: Page) =>
    page.evaluate(() => {
      const box = (sel: string) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) } : null;
      };
      const rows = document.querySelector(".tcm-presence:not(.is-leaving) .tcm-card.is-active > .tcm-rows");
      return {
        stage: box(".combat-stage-wrap"),
        header: box(".combat-roundheader"),
        column: box("[data-testid='unit-column']"),
        panel: box(".unit-column-panel:not(.is-leaving) > .uic"),
        menu: box(".tcm-presence:not(.is-leaving) .tcm"),
        screen: document.querySelector(".tcm-presence:not(.is-leaving) .tcm-card.is-active")?.getAttribute("data-screen") ?? null,
        rowsScroll: rows ? rows.scrollHeight > rows.clientHeight + 1 : null,
      };
    });
  /** A screenshot of the stage's left 520px: the unit column and what sits beside it. */
  const shootColumn = async (page: Page, name: string) => {
    const stage = await boxOf(page.locator(".combat-stage-wrap"));
    await page.screenshot({ path: `${shotDir()}/${name}.png`, clip: { x: stage.x, y: stage.y, width: Math.min(520, stage.width), height: stage.height } });
  };

  test.skipIf(!process.env.E2E_MEASURE)("measure: the unit column's heights at 1280×800 and 1440×900 (unit-panel 1.1), with screenshots", async () => {
    const out: Record<string, unknown> = {};
    for (const vp of VIEWPORTS) {
      const tag = `${vp.width}x${vp.height}`;
      const player = await stack.newPage();
      await openBoard(player, "player", vp);
      await openCommandMenu(player, MECH.id);
      const away = await boardCellPoint(player, EMPTY);
      await player.mouse.move(away.x, away.y, { steps: 2 });
      out[`${tag} player mech root`] = await columnBoxes(player);
      await shootColumn(player, `unit-panel-${tag}-player-mech-root`);
      await rest(player, HOSTILE.id, HOSTILE.name);
      out[`${tag} player masked npc preview`] = await columnBoxes(player);
      await shootColumn(player, `unit-panel-${tag}-player-mech-preview`);
      await player.mouse.move(away.x, away.y, { steps: 2 });
      await waitFor(async () => (await card(player).getAttribute("data-unit-id").catch(() => null)) === MECH.id, `${tag}: the panel reverts to the mech`, { timeoutMs: 8000 });
      await menuAction(player, MECH.id, ["attack", "skirmish", "mount:0"]);
      await targetingBanner(player).waitFor({ timeout: 8000 });
      await player.mouse.move(away.x, away.y, { steps: 2 });
      out[`${tag} player mech fire`] = await columnBoxes(player);
      await shootColumn(player, `unit-panel-${tag}-player-mech-fire`);
      await player.close();
    }
    // The GM's turn with the NPC: end the mech's turn and activate the Cataphract.
    const room = stack.world.resolveEncounter(ENC);
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: MECH.id } });
    room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: "gm", combatantId: CAT.id } });
    await waitFor(
      () => {
        const turn = serverState().activation.turn;
        return turn.phase === "acting" && turn.actor === CAT.id;
      },
      "the Cataphract is acting",
      { timeoutMs: 8000 },
    );
    for (const vp of VIEWPORTS) {
      const tag = `${vp.width}x${vp.height}`;
      const gm = await stack.newPage();
      await openBoard(gm, "gm", vp);
      await rest(gm, OGRE.id, OGRE.name);
      out[`${tag} gm ogre preview over the acting cataphract (4 weapons, full list)`] = await columnBoxes(gm);
      await openCommandMenu(gm, CAT.id);
      const away = await boardCellPoint(gm, EMPTY);
      await gm.mouse.move(away.x, away.y, { steps: 2 });
      out[`${tag} gm npc root`] = await columnBoxes(gm);
      await shootColumn(gm, `unit-panel-${tag}-gm-npc-root`);
      await menuAction(gm, CAT.id, ["Features"]);
      await gm.mouse.move(away.x, away.y, { steps: 2 });
      out[`${tag} gm npc features`] = await columnBoxes(gm);
      await menuAction(gm, CAT.id, ["Attack", "Skirmish", "mount:0"]);
      await targetingBanner(gm).waitFor({ timeout: 8000 });
      await gm.mouse.move(away.x, away.y, { steps: 2 });
      out[`${tag} gm npc fire`] = await columnBoxes(gm);
      await shootColumn(gm, `unit-panel-${tag}-gm-npc-fire`);
      await gm.close();
    }
    console.log(`[unit-panel:measure] ${JSON.stringify(out, null, 1)}`);
  });

  test("a ring is clipped by a wall, and covered cells hatch (range-preview-cover)", async () => {
    const gm = await stack.newPage();
    await openBoard(gm, "gm", { width: 1600 });
    await rest(gm, OGRE.id, OGRE.name);
    await waitFor(async () => (await rings(gm)) === 4, "the GM sees the Ogre's four rings", { timeoutMs: 8000 });
    const keys = await gm.evaluate(() => window.__combatBoardDebug?.getThreatRingKeys() ?? []);
    const outer = keys.reduce((a, b) => (b.length > a.length ? b : a));
    // The window: the outer ring holds a cell as far out beside the wall, so the missing cell is the wall's shadow.
    expect(outer).toContain(`${SHADOWED.x - 5},${SHADOWED.y}`);
    expect(outer).toContain(`${OGRE.at.x},${OGRE.at.y - 1}`);
    expect(outer).not.toContain(`${SHADOWED.x},${SHADOWED.y}`);
    expect(await gm.evaluate(() => window.__combatBoardDebug?.getThreatRingHatchCount() ?? -1)).toBeGreaterThan(0);
    await gm.screenshot({ path: `${shotDir()}/hover-intel-cover-rings.png` });
  });

  /** The centre cell of the smallest drawn ring (the hostile's Threat 1 maul), or `null` with no ring drawn. */
  const smallestRingCentre = (page: Page) =>
    page.evaluate(() => {
      const rings = window.__combatBoardDebug?.getThreatRingKeys() ?? [];
      if (rings.length === 0) return null;
      const keys = rings.reduce((a, b) => (b.length < a.length ? b : a));
      const cells = keys.map((k) => k.split(",").map(Number) as [number, number]);
      return { x: cells.reduce((n, c) => n + c[0], 0) / cells.length, y: cells.reduce((n, c) => n + c[1], 0) / cells.length };
    });

  test("a selected unit keeps its zones, and a drag's rings follow the drop cell", async () => {
    const gm = await stack.newPage();
    await openBoard(gm, "gm", { width: 1600 });
    const at = await tokenPoint(gm, HOSTILE.id);
    await gm.mouse.click(at.x, at.y);
    const away = await boardCellPoint(gm, EMPTY);
    await gm.mouse.move(away.x, away.y, { steps: 4 });
    await waitFor(async () => (await rings(gm)) === 2, "the selected hostile keeps both rings with the pointer away", { timeoutMs: 8000 });
    // Its card stays too, as the selection's (`projects/unit-panel.md`).
    expect(await card(gm).getAttribute("data-unit-id")).toBe(HOSTILE.id);
    expect(await card(gm).getAttribute("class")).not.toContain("is-preview");
    expect(await smallestRingCentre(gm)).toEqual(HOSTILE.at);
    expect(await moveBand(gm)).toBeGreaterThan(0);

    const first = { x: 8, y: 6 };
    const second = { x: 7, y: 7 };
    // Travel whole cells from the press, so the drop anchor is the hostile's cell plus the travel
    // wherever on the token the press lands.
    const from = await tokenPoint(gm, HOSTILE.id);
    const c0 = await boardCellPoint(gm, EMPTY);
    const cellPx = (await boardCellPoint(gm, { x: EMPTY.x + 1, y: EMPTY.y })).x - c0.x;
    const travel = (cell: { x: number; y: number }) => ({ x: from.x + (cell.x - HOSTILE.at.x) * cellPx, y: from.y + (cell.y - HOSTILE.at.y) * cellPx });
    await gm.mouse.move(from.x, from.y);
    await gm.mouse.down();
    const p1 = travel(first);
    await gm.mouse.move(p1.x, p1.y, { steps: 6 });
    await waitFor(async () => JSON.stringify(await smallestRingCentre(gm)) === JSON.stringify(first), "the rings re-centre on the first drop cell", { timeoutMs: 8000 });
    expect(await rings(gm)).toBe(2);
    // The move band stays where it was: it is the drag's legality cue, not an intel zone.
    expect(await moveBand(gm)).toBeGreaterThan(0);
    const p2 = travel(second);
    await gm.mouse.move(p2.x, p2.y, { steps: 4 });
    await waitFor(async () => JSON.stringify(await smallestRingCentre(gm)) === JSON.stringify(second), "the rings follow the pointer to the next drop cell", { timeoutMs: 8000 });
    await gm.screenshot({ path: `${shotDir()}/hover-intel-drag-rings.png` });
    await gm.mouse.up();
    await waitFor(async () => JSON.stringify(await smallestRingCentre(gm)) === JSON.stringify(HOSTILE.at), "the released planning drag puts the rings back where the hostile stands", { timeoutMs: 8000 });
    expect(serverState().combatants[HOSTILE.id]!.pos).toMatchObject(HOSTILE.at);
    expect(await moveBand(gm)).toBeGreaterThan(0);
  });
});
