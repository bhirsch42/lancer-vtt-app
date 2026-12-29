/**
 * Flow — **overlay-mode exclusivity**: the board's cell-dot overlays are modal, exactly ONE dot
 * vocabulary active at a time. The move-range wash must gate on the armed `aim` as well as on
 * `viewMode === "play" && selectedId`, or it stacks underneath the attack wash.
 *
 * Asserted PURELY off the three non-visual `window.__combatBoardDebug` counts
 * (`getMoveRangeCount`/`getAttackOverlayCount`/`getSensorRangeCount`) — a stacked-vs-exclusive wash
 * isn't otherwise DOM-observable, since the board is a Pixi canvas. One placed, weaponed,
 * sensor-equipped Everest mech on a 12×12 board:
 *
 *   1. The mech is pre-ACTIVATED, so the turn start selects it and its command menu shows (the menu
 *      is the selection; nothing armed) → the move-range wash renders, attack/sensor washes stay
 *      empty.
 *   2. Arm Skirmish from the menu (Attack → Skirmish → the rifle's mount, which arms the weapon
 *      and enters targeting mode) → the move wash clears, the attack wash renders, the sensor wash
 *      stays empty.
 *   3. Disarm (Escape, which disarms an armed aim first) → the move wash reappears (the selection
 *      never left), the attack wash clears.
 *   4. Arm Search from the same still-selected unit's menu (Maneuver → Search: a Sensors-scoped
 *      aim, `SENSORS_SCOPED_AIM_MODES`, whose chooser card opens with the aim armed) → the sensor
 *      wash renders, move/attack stay empty.
 *
 * The menu previews a row's wash on hover, so after each menu gesture the pointer is parked on an
 * empty board cell (well clear of the docked menu) before the washes are read. Board coordinates
 * are computed from the one-time centred view, exactly as `range-enforcement.e2e.ts` /
 * `skirmish-hud.e2e.ts`. No sheet window opens.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { commandMenu, gotoStage, loginAsGm, menuAction, menuCard, targetingBanner } from "./steps";

const chrome = resolveChrome();
const ENC = "overlay-modes";

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const ATK_NAME = "Overlay Tester";

const CELL = 40;
const ATK = { x: 4, y: 4 };
/** An empty cell far from the mech and the docked menu: where the pointer rests while washes are read. */
const PARK = { x: 10, y: 10 };

/** A level-2 Everest pilot, one Main-mounted Assault Rifle — the same freeze-a-weapon shape
 *  `range-enforcement.e2e.ts`/`skirmish-hud.e2e.ts` use, plus the Everest's frozen Sensors (needed
 *  for the Search aim's tech reach wash to compute non-null). */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "OVERLAY",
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
        id: "m1",
        name: ATK_NAME,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }],
      },
    ],
    owner: "gm",
  };
}

/** A 12×12 square encounter with one real, placed, weaponed, ACTIVATED Everest at (4,4). Activated
 *  (not left in SETUP) because the move-range wash's own domain rule (`reachableForCombatant` →
 *  `mayPlayMove`) only paints reach for the unit whose activation is live — the same wall
 *  `move_token` enforces, so this flow's "movement" assertion needs a real active turn, not merely a
 *  placed unit. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Overlay Modes", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: ATK.x, y: ATK.y } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app overlay-mode exclusivity (targeting-overlay-modes Phase 1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("exactly one dot vocabulary renders at a time: movement → attack → movement → tech", async () => {
    const page = await stack.newPage();
    // Wide viewport: the docked command menu covers the canvas's top-left; a wide stage keeps the
    // board clear of it.
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENC);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENC).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    // An empty cell far from the token and the menu: the pointer's parking spot, so no menu row's
    // hover preview paints a wash while the counts are read.
    const park = { x: wrap.x + view.x + PARK.x * CELL + CELL / 2, y: wrap.y + view.y + PARK.y * CELL + CELL / 2 };

    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    const counts = () =>
      page.evaluate(() => ({
        move: window.__combatBoardDebug!.getMoveRangeCount(),
        attack: window.__combatBoardDebug!.getAttackOverlayCount(),
        sensor: window.__combatBoardDebug!.getSensorRangeCount(),
      }));

    // 1. The turn start selected the active mech (its menu shows — the menu is the selection), with
    // nothing armed. The move-range wash renders; attack and sensor stay empty.
    await commandMenu(page, "atk").waitFor({ timeout: 15000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) > 0, { timeout: 5000 });
    const afterSelect = await counts();
    expect(afterSelect.move).toBeGreaterThan(0);
    expect(afterSelect.attack).toBe(0);
    expect(afterSelect.sensor).toBe(0);

    // 2. Arm Skirmish on the rifle's mount — the attack-range wash renders, and the move-range wash
    // must clear the instant the aim arms rather than stacking underneath it.
    await menuAction(page, "atk", ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await page.mouse.move(park.x, park.y);

    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 5000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) === 0, { timeout: 5000 });
    const afterArmSkirmish = await counts();
    expect(afterArmSkirmish.move).toBe(0);
    expect(afterArmSkirmish.attack).toBeGreaterThan(0);
    expect(afterArmSkirmish.sensor).toBe(0);

    // 3. Disarm (Escape disarms the armed aim first). The move-range wash reappears — the selection
    // never left (the menu is still shown) — and the attack wash clears.
    await page.keyboard.press("Escape");
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) > 0, { timeout: 5000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) === 0, { timeout: 5000 });
    const afterDisarm = await counts();
    expect(afterDisarm.move).toBeGreaterThan(0);
    expect(afterDisarm.attack).toBe(0);
    expect(afterDisarm.sensor).toBe(0);
    expect(await commandMenu(page, "atk").count()).toBe(1);

    // 4. Arm Search — a Sensors-scoped aim (`quick_tech`/`full_tech` share the same reach-wash gate;
    // Search arms its aim as its chooser card opens, so it paints its reach wash immediately). The
    // sensor wash renders; move AND attack both stay empty.
    const menu = await menuAction(page, "atk", ["Maneuver", "Search"]);
    await menuCard(menu, "search").waitFor({ timeout: 8000 });
    await page.mouse.move(park.x, park.y);

    await page.waitForFunction(() => (window.__combatBoardDebug?.getSensorRangeCount() ?? 0) > 0, { timeout: 5000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) === 0, { timeout: 5000 });
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) === 0, { timeout: 5000 });
    const afterArmSearch = await counts();
    expect(afterArmSearch.move).toBe(0);
    expect(afterArmSearch.attack).toBe(0);
    expect(afterArmSearch.sensor).toBeGreaterThan(0);

    await page.close();
  }, 45000);
});
