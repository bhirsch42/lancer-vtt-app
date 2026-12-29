/**
 * Flow — **the Measure tool** (`projects/measurement-tool.md` Phase 3): the private ruler in a real
 * browser. The ruler's transitions and Esc walk are unit-tested (`measureTool.test.ts`,
 * `measureTool.flow.test.tsx`); this flow proves the board wiring those tests cannot reach.
 *
 *   - **Rail, GM, EDIT.** Arm Measure from the rail, click a Size-2 unit and move to a cell. The
 *     board's ruler reads the engine's `combatantCellRange` for the same ends, counted cell by cell;
 *     the press bound the unit instead of dragging it. The second click dismisses the ruler, a drag's
 *     release dismisses it, and neither leaves anything on the board (developer, 2026-09-28). Esc
 *     clears a live ruler with the tool still armed, and Esc again disarms it. Held M then ends on whichever of the Size-2 unit's four
 *     cells the pointer is over, not on the footprint's nearest cell (developer, 2026-09-28).
 *   - **Touch, GM, EDIT.** On a touch-emulating page, a finger press-drag from the Size-2 unit shows
 *     the ruler and the lift dismisses it; a tap, tap shows the second tap's line, which fades out
 *     on its own (`useMeasureTouch`, developer 2026-09-28).
 *   - **Hold-M, player, PLAY.** Aim a Skirmish from the command menu, hold M over the player's own
 *     mech and move to the target: the ruler reads `combatantRange` and the aim stays armed. Releasing
 *     M clears the ruler, and a click on the target fires the Skirmish.
 *   - **Shared live (Phase 4).** A player holds M; the GM's board shows the player's ruler with the
 *     same distance. Releasing M clears it on the GM's side, and so does the player's socket dropping.
 *   - **No trace.** After each dismissal the ruler reads `null`, and the server's encounter state is
 *     byte-identical to before measuring (nothing was dispatched, so nothing entered the undo stack).
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type SquareCell, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { combatantCellRange, combatantRange, measureBetween } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor } from "./harness";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";
import { deployMech } from "../src/lib/encounter/deploy";
import { armRailTool, boardCellPoint, joinLiveCombat, loginAsGm, loginAsPlayer, menuAction, menuRow, openCombat, railTool, targetingBanner, tokenPoint, setBoardMode } from "./steps";

const chrome = resolveChrome();

/** The board to `shotDir()` (the tracker's 5.2 screenshots), once two frames have painted the ruler. */
async function shootBoard(page: Page, name: string): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.locator(".combat-stage-wrap").screenshot({ path: `${shotDir()}/${name}` });
}
const ENCOUNTER_ID = "measure";
const MECH_ID = "player-mech";
const TARGET_ID = "target";
const BIG_ID = "big";
const END_CELL = { x: 10, y: 6 } as const;

/** The player slot's pilot (`seedRoster()`'s "Recon"), flying an Everest with one Assault Rifle. */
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
    mechs: [
      {
        id: "seed-mech-1",
        name: "Recon One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

function npc(id: string, opts: { x: number; y: number; size: number }): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 20, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
    controllerSlotId: null,
  };
}

/** A 14×10 board: the player's mech at 2,2 (acting), a target at 8,2, and a Size-2 unit anchored at 3,6. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Measure Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: MECH_ID });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: MECH_ID, to: squareCell(2, 2) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc(TARGET_ID, { x: 8, y: 2, size: 1 }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc(BIG_ID, { x: 3, y: 6, size: 2 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: PLAYER_SLOT, combatantId: MECH_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — the Measure tool (measurement-tool Phase 3)", () => {
  let stack: Stack;
  const serverState = () => stack.world.resolveEncounter(ENCOUNTER_ID).state;
  const measure = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getMeasure().local ?? null);

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  }, 30000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM in EDIT: rail Measure from a Size-2 unit reads the engine's range; click-move-click and drag both end with nothing left; Esc clears, Esc again disarms", async () => {
    const before = JSON.stringify(serverState());
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true, settleMs: 0 });
    await setBoardMode(page, "edit");

    const button = railTool(page, "measure");
    // Hovering the rail button shows the app tooltip (`lib/tooltip.ts`): name, the hold key, and what it does.
    await button.hover();
    const tip = page.locator("#app-tip");
    await tip.waitFor({ state: "visible", timeout: 5000 });
    expect(await tip.locator(".app-tip-key").textContent()).toBe("hold M");
    expect(await tip.locator(".app-tip-hint").textContent()).toMatch(/^measure distance in spaces/);
    expect(await button.getAttribute("aria-describedby")).toBe("app-tip");
    await armRailTool(page, "measure");

    // Click the Size-2 token (binding it, not dragging it), then move to the end cell: the end follows.
    const big = await tokenPoint(page, BIG_ID);
    await page.mouse.click(big.x, big.y);
    const end = await boardCellPoint(page, END_CELL);
    await page.mouse.move(end.x, end.y, { steps: 3 });

    const expected = combatantCellRange(serverState(), BIG_ID, squareCell(END_CELL.x, END_CELL.y));
    expect(expected).toBe(6);
    await waitFor(async () => (await measure(page))?.to !== undefined && "cell" in (await measure(page))!.to, "the ruler's end follows the pointer onto the cell");
    const m = (await measure(page))!;
    // The press bound the unit, anchored on the footprint cell under the pointer.
    expect("unit" in m.from && m.from.unit).toBe(BIG_ID);
    // The board is square: every cell here is a `SquareCell`.
    const at = ("unit" in m.from ? m.from.at : undefined) as SquareCell | undefined;
    const footprint = measureBetween({ state: serverState(), from: { unit: BIG_ID }, to: { unit: BIG_ID } })!.fromCells as SquareCell[];
    expect(footprint).toContainEqual(at!);
    expect(m.range).toBe(expected!);
    expect(m.distance).toBe(Math.max(Math.abs(END_CELL.x - at!.x), Math.abs(END_CELL.y - at!.y)));
    expect(m.counted).toHaveLength(m.distance);
    expect(m.counted.at(-1)).toBe(`${END_CELL.x},${END_CELL.y}`);

    await shootBoard(page, "measure-size2.png");

    // The second click dismisses it, and nothing comes back as the pointer moves on (developer, 2026-09-28).
    await page.mouse.click(end.x, end.y);
    await waitFor(async () => (await measure(page)) === null, "the second click dismisses the ruler");
    await page.mouse.move(end.x - 120, end.y - 80, { steps: 2 });
    expect(await measure(page)).toBeNull();

    // A drag from the token shows the ruler while held; the release dismisses it.
    await page.mouse.move(big.x, big.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await waitFor(async () => (await measure(page))?.counted.at(-1) === `${END_CELL.x},${END_CELL.y}`, "the dragged ruler follows the pointer");
    expect((await measure(page))!.range).toBe(expected!);
    await page.mouse.up();
    await waitFor(async () => (await measure(page)) === null, "the drag's release dismisses the ruler");
    await page.mouse.move(end.x - 120, end.y - 80, { steps: 2 });
    expect(await measure(page)).toBeNull();

    // Esc dismisses a live ruler with Measure still armed; Esc again disarms it.
    await page.mouse.click(big.x, big.y);
    await page.mouse.move(end.x, end.y, { steps: 3 });
    await waitFor(async () => (await measure(page)) !== null, "a clicked ruler is live again");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    await waitFor(async () => (await measure(page)) === null, "the first Esc clears the ruler");
    expect(await button.getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("Escape");
    await waitFor(async () => (await button.getAttribute("aria-pressed")) === "false", "the second Esc disarms Measure");

    // Held M from the end cell: the ruler ends on whichever footprint cell the pointer is over.
    await page.mouse.move(end.x, end.y);
    await page.keyboard.down("m");
    for (const cell of footprint) {
      const p = await boardCellPoint(page, cell);
      await page.mouse.move(p.x, p.y, { steps: 2 });
      const key = `${cell.x},${cell.y}`;
      await waitFor(async () => (await measure(page))?.counted.at(-1) === key, `the held ruler ends on the hovered footprint cell ${key}`);
      const h = (await measure(page))!;
      expect(h.to).toEqual({ unit: BIG_ID, at: cell });
      expect(h.range).toBe(expected!);
    }
    await page.keyboard.up("m");
    await waitFor(async () => (await measure(page)) === null, "releasing M clears the held ruler");

    // Nothing reached the server: the Size-2 unit never moved and no command entered the undo stack.
    expect(JSON.stringify(serverState())).toBe(before);
  }, 30000);

  test("touch in EDIT: a finger press-drag shows the ruler until the lift; tap, tap shows the second tap's line, then fades", async () => {
    // A touch-emulating page, tracked by hand: `stack.newPage()` takes no context options.
    const page = await stack.browser.newPage({ hasTouch: true, viewport: { width: 1440, height: 900 } });
    try {
      await loginAsGm(page, stack.frontendUrl);
      await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true, settleMs: 0 });
      await setBoardMode(page, "edit");
      await armRailTool(page, "measure");

      const big = await tokenPoint(page, BIG_ID);
      const end = await boardCellPoint(page, END_CELL);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", p?: { x: number; y: number }) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] });

      await touch("touchStart", big);
      for (let i = 1; i <= 4; i++) await touch("touchMove", { x: big.x + ((end.x - big.x) * i) / 4, y: big.y + ((end.y - big.y) * i) / 4 });
      await waitFor(async () => (await measure(page))?.counted.at(-1) === `${END_CELL.x},${END_CELL.y}`, "the finger's ruler follows it to the end cell");
      expect("unit" in (await measure(page))!.from).toBe(true);
      await touch("touchEnd");
      await waitFor(async () => (await measure(page)) === null, "lifting the finger dismisses the ruler");

      await page.touchscreen.tap(big.x, big.y);
      await page.touchscreen.tap(end.x, end.y);
      await waitFor(async () => (await measure(page))?.counted.at(-1) === `${END_CELL.x},${END_CELL.y}`, "the second tap's line shows");
      expect((await measure(page))!.range).toBe(combatantCellRange(serverState(), BIG_ID, squareCell(END_CELL.x, END_CELL.y))!);
      await waitFor(async () => (await measure(page)) === null, "the tap, tap line fades out on its own", { timeoutMs: 5000 });
    } finally {
      await page.close();
    }
  }, 30000);

  test("player in PLAY: hold M during an armed Skirmish, read the range, release, and the click still fires", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(page);
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });

    const menu = await menuAction(page, MECH_ID, ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const before = JSON.stringify(serverState());

    const own = await tokenPoint(page, MECH_ID);
    const target = await tokenPoint(page, TARGET_ID);
    await page.mouse.move(own.x, own.y);
    await page.keyboard.down("m");
    await page.mouse.move(target.x, target.y, { steps: 4 });
    await waitFor(async () => {
      const m = await measure(page);
      return m !== null && "unit" in m.to && m.to.unit === TARGET_ID;
    }, "the held ruler follows the pointer onto the target");
    const m = (await measure(page))!;
    expect("unit" in m.from && m.from.unit).toBe(MECH_ID);
    // Both Size-1 ends: the pointed cells are the footprints, so the count is the range.
    expect(m.distance).toBe(combatantRange(serverState(), MECH_ID, TARGET_ID)!);
    expect(m.range).toBe(m.distance);
    expect(m.distance).toBe(6);
    expect(m.sight.visible).toBe(true);
    expect(await targetingBanner(page).count()).toBe(1);
    await shootBoard(page, "measure-hold-during-aim.png");

    await page.keyboard.up("m");
    await waitFor(async () => (await measure(page)) === null, "releasing M clears the ruler");
    expect(await targetingBanner(page).count()).toBe(1);
    expect(JSON.stringify(serverState())).toBe(before);

    // The aim was never disarmed: a click on the target fires the Skirmish.
    await page.mouse.click(target.x, target.y);
    await waitFor(async () => ((await menuRow(menu, "attack", "skirmish").getAttribute("class").catch(() => "")) ?? "").includes("is-used"), "the Skirmish fires and is struck on the Attack card", { timeoutMs: 10000 });
  }, 30000);

  test("shared live: a player's held ruler shows on the GM's board, and clears on release and on a dropped socket", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENCOUNTER_ID, boardDebug: true, settleMs: 0 });
    const remote = () => gm.evaluate(() => window.__combatBoardDebug?.getMeasure().remote ?? []);

    const player = await stack.newPage();
    await player.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(player);
    await player.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });

    const hold = async () => {
      const own = await tokenPoint(player, MECH_ID);
      const target = await tokenPoint(player, TARGET_ID);
      await player.mouse.move(own.x, own.y);
      await player.keyboard.down("m");
      await player.mouse.move(target.x, target.y, { steps: 4 });
      await waitFor(async () => {
        const r = await remote();
        return r.length === 1 && "unit" in r[0]!.to && r[0]!.to.unit === TARGET_ID;
      }, "the player's held ruler reaches the GM's board");
    };

    await hold();
    const [r] = await remote();
    expect(r!.by).toBe(PLAYER_SLOT);
    expect("unit" in r!.from && r!.from.unit).toBe(MECH_ID);
    expect("unit" in r!.from && r!.from.at).toEqual(squareCell(2, 2));
    expect(r!.distance).toBe(combatantRange(serverState(), MECH_ID, TARGET_ID)!);
    // The GM's own ruler is untouched: the player's is remote only.
    expect(await measure(gm)).toBeNull();

    await player.keyboard.up("m");
    await waitFor(async () => (await remote()).length === 0, "releasing M clears the ruler on the GM's board");

    await hold();
    await player.close();
    await waitFor(async () => (await remote()).length === 0, "the player's dropped socket clears the ruler on the GM's board");
  }, 30000);
});
