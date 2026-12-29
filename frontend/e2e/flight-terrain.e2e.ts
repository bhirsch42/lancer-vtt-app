/**
 * Flow — **flight-relevant terrain, authored live and proven against the movement overlay.** The
 * engine half (`blocksFlight` on cells/edges, enforced in the one shared movement seam) is covered
 * at the domain + CLI tiers, and the render treatments in `combatCells.test.ts`'s `cellChannels`.
 * This is the browser-tier proof neither can stand in for: a GM painting real terrain through the
 * rail's BUILD tools, and a real Flying unit's movement-range overlay reading differently from a
 * grounded unit's over the SAME authored map.
 *
 * **The board** (12×3 square, `resize_grid`): a full-height **Pit** column at `x=4` (all 3 rows,
 * painted with ONE box-drag of the Pit brush, key `9`). A lone single-cell pit or wall is diagonally
 * detourable, so this seals the FULL band — the same wall-sealing discipline
 * `player-wall-and-cover.e2e.ts` uses. A full-height **Wall** (the Wall tool's default height, key
 * `6`) between columns `x=8`/`x=9`, also spanning all 3 rows via one vertex-to-vertex drag — blocks
 * movement, sight, AND flight. A short **low** wall segment (the height toggle, cover grade
 * explicitly set to **hard** so the assertion discriminates a wired grade from an always-default
 * one) between columns `x=2`/`x=3` on a single row — porous by construction, painted purely to
 * exercise the toggle and prove the wire/render distinction, and sited clear of the reachability
 * proof below so it can't perturb that math. The authored edge is asserted against the server's
 * authoritative state to carry `cover: "hard"`.
 *
 * **Two hand-built combatants** (no pilot/compendium needed — this is pure movement-engine proof): a
 * **ground** mech at `(0,0)`, Speed 8 — enough budget that it WOULD reach past the pit column if the
 * pit didn't block it (distance to `x=7` is 7 ≤ 8), so its failure to cross is the pit's doing, not
 * a budget artifact. A **flying** mech at `(0,2)`, Speed 14, granted the real `Flying` status via
 * `apply_status` — enough budget that it WOULD reach the board's far edge (`x=11`, distance 11) if
 * the wall didn't block it, so its cap at `x=8` is the wall's doing. The ground mech is activated at
 * seed time; the flying mech is switched in mid-flow via a direct `end_turn` + `activate_unit`
 * against the live room (`stack.world.resolveEncounter(…).handle(…)`) — a fixture transition, not
 * the thing under test, so it never goes through a turn-taking UI this flow isn't exercising.
 *
 * **Ground truth, independently derived**: the real `reachableCells` domain function is called
 * directly against the server's own authoritative (post-paint) state for each combatant, and the
 * browser's non-visual overlay read (`window.__combatBoardDebug.getMoveRangeKeys()`) is asserted to
 * equal it EXACTLY — so this proves the UI-authored terrain reaches the real movement engine and
 * renders the real overlay, not that the engine itself is correct. Positive witnesses
 * (`getMoveRangeCount() > 0`) precede every exact-set read, the hollow-negative guard `CLAUDE.md`
 * names.
 *
 * Screenshots: `FLIGHT_TERRAIN_TREATMENTS_SHOT` (EDIT, all three classes freshly painted, no overlay
 * clutter — a "do they read distinctly" eyeball) and `FLIGHT_TERRAIN_OVERLAY_SHOT` (PLAY, the flying
 * mech selected, its reach wash visibly crossing the pit and stopping at the wall).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  propertiesAtKey,
  applyEncounter,
  emptyEncounter,
  gridExtent,
  reachableCells,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { edgeKey, squareSpace } from "@lancer-vtt/space";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { armBuildTool, gotoStage, loginAsGm, roundReadout, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "flight-terrain";
const SHOT_DIR = shotDir();
const FLIGHT_TERRAIN_TREATMENTS_SHOT = `${SHOT_DIR}/flight-terrain-treatments.png`;
const FLIGHT_TERRAIN_OVERLAY_SHOT = `${SHOT_DIR}/flight-terrain-overlay.png`;
const CELL = 40;

const WIDTH = 12;
const HEIGHT = 3;
const GROUND_ID = "ground";
const FLYER_ID = "flyer";
const GROUND_NAME = "Grunt";
const FLYER_NAME = "Skyhawk";

const PIT_X = 4;
const WALL_X = 9; // vertex line between cell columns 8 and 9
const LOW_WALL_X = 3; // vertex line between cell columns 2 and 3 (single row — deliberately porous)

/** A hand-built ground mech (no pilot/compendium — pure movement-engine proof).
 *  Speed 8: enough that it would reach past the
 *  pit column (distance to x=7 is 7) if the pit didn't block entry — so its cap proves the pit, not
 *  a budget shortfall. */
function groundMech(pos: NonNullable<Combatant["pos"]>): Combatant {
  return {
    id: GROUND_ID,
    kind: "mech",
    name: GROUND_NAME,
    pos,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 8, size: 1, allegiance: "pc", weapons: [] },
    current: { hp: 10 },
    statuses: [],
  };
}

/** A hand-built flying mech. Speed 14: enough that it would reach the board's far edge (x=11,
 *  distance 11) if the full wall didn't block it — so its cap at x=8 proves the wall, not a budget
 *  shortfall. Flying is granted separately via {@link grantFlying} (the real `apply_status` command). */
function flyerMech(pos: NonNullable<Combatant["pos"]>): Combatant {
  return {
    id: FLYER_ID,
    kind: "mech",
    name: FLYER_NAME,
    pos,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 14, size: 1, allegiance: "pc", weapons: [] },
    current: { hp: 10 },
    statuses: [],
  };
}

/** A bare 12×3 board: two hand-built mechs, NO terrain yet — the pit/wall/low-wall are painted live
 *  through the browser (the thing this flow proves). The ground mech is activated at seed time (its
 *  turn is live for the first half of the flow); the flying mech gets its real `Flying` status here
 *  but is switched in as the acting unit mid-flow via a direct room command (see the file header). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Flight Reach E2E", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: WIDTH, height: HEIGHT })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: groundMech(squareCell(0, 0)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: flyerMech(squareCell(0, 2)) })).state;
  s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: FLYER_ID, status: "Flying" })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: GROUND_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — flight-relevant terrain authored live, movement overlay splits on Flying (flight-relevant-terrain Phase 2.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's authoritative encounter state, re-fetched fresh on every call — never cached, so
   *  every read after a paint/turn-switch sees the real post-broadcast state. */
  function serverState(): EncounterState {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state as EncounterState;
  }

  test("GM authors a pit + full wall + low wall live; a Flying unit's reach overlay crosses the pit and stops at the full wall, a grounded unit's doesn't cross either", async () => {
    const page = await stack.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    try {
      await page.setViewportSize({ width: 2400, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default

      // Capture the one-time board centring. `view` is fixed at the first PLAY measure and never
      // recomputed, because that is exactly what the app does: the board centres ONCE against
      // whichever wrap it first measured, so a later re-measure after any layout change would give a
      // DIFFERENT (and wrong) `view.x`. The wrap's screen OFFSET can shift, so every pixel helper
      // below re-fetches its bounding box fresh.
      await page.waitForTimeout(150);
      const wrap0 = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap0) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(serverState());
      const view = {
        x: Math.round((wrap0.width - ext.width * CELL) / 2),
        y: Math.round((wrap0.height - ext.height * CELL) / 2),
      };
      const wrapNow = async () => {
        const w = await page.locator(".combat-stage-wrap").boundingBox();
        if (!w) throw new Error("combat-stage-wrap not found");
        return w;
      };
      const cellCenter = async (cell: { x: number; y: number }) => {
        const w = await wrapNow();
        return { x: w.x + view.x + cell.x * CELL + CELL / 2, y: w.y + view.y + cell.y * CELL + CELL / 2 };
      };
      const vertexPx = async (v: { x: number; y: number }) => {
        const w = await wrapNow();
        return { x: w.x + view.x + v.x * CELL, y: w.y + view.y + v.y * CELL };
      };

      // ── Flip to EDIT. The BUILD tools live on the rail, so no window floats over the board. ──
      await setBoardMode(page, "edit");

      // ── 1. PIT: arm the rail's Tile tool, open its ADVANCED fold (the custom-cell brushes live
      //      there since terrain-tile-types Phase 4), arm the Pit brush (key 9), box-drag the FULL
      //      height band (x=4, y=0..2) ──
      const tilePanel = await armBuildTool(page, "tile");
      await tilePanel.getByRole("button", { name: /Advanced/ }).click();
      const pit = tilePanel.locator('button[data-brush="pit"]');
      await pit.click();
      await waitFor(async () => (await pit.getAttribute("aria-pressed")) === "true", "Pit brush armed");
      {
        const from = await cellCenter({ x: PIT_X, y: 0 });
        const to = await cellCenter({ x: PIT_X, y: HEIGHT - 1 });
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y);
        await page.mouse.up();
      }
      await waitFor(() => propertiesAtKey(serverState().terrain, `${PIT_X},1`)?.blocksMovement === true, "pit band landed at x=4");
      expect(serverState().terrain[`${PIT_X},1`]).toEqual({ tile: "custom", properties: { blocksMovement: true } });
      expect(propertiesAtKey(serverState().terrain, `${PIT_X},0`)?.blocksMovement).toBe(true);
      expect(propertiesAtKey(serverState().terrain, `${PIT_X},2`)?.blocksMovement).toBe(true);

      // ── 2. FULL WALL: arm Wall (rail key 6, default height "full"), vertex-drag the full band ──
      await armBuildTool(page, "wall");
      {
        const from = await vertexPx({ x: WALL_X, y: 0 });
        const to = await vertexPx({ x: WALL_X, y: HEIGHT });
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y);
        await page.mouse.up();
      }
      const fullWallKey = edgeKey(squareSpace, squareCell(WALL_X - 1, 1), squareCell(WALL_X, 1));
      await waitFor(() => serverState().edges[fullWallKey]?.blocksFlight === true, "full wall band landed at x=8|9");
      expect(serverState().edges[fullWallKey]).toEqual({ blocksMovement: true, blocksSight: true, blocksFlight: true });

      // ── 3. LOW WALL: toggle height to "low", pick the HARD cover grade — exercising the chip
      //      rather than riding its soft default, so the assertion below discriminates a wired grade
      //      from an always-default one — then vertex-drag ONE segment (single row, porous by
      //      construction, so it can't perturb the reachability proof below). ──────────────────
      await page.getByRole("button", { name: "low", exact: true }).click();
      const wallCoverHard = page.getByRole("button", { name: "hard", exact: true });
      await wallCoverHard.click();
      await waitFor(async () => (await wallCoverHard.getAttribute("aria-pressed")) === "true", "wall cover grade armed hard");
      {
        const from = await vertexPx({ x: LOW_WALL_X, y: 1 });
        const to = await vertexPx({ x: LOW_WALL_X, y: 2 });
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y);
        await page.mouse.up();
      }
      const lowWallKey = edgeKey(squareSpace, squareCell(LOW_WALL_X - 1, 1), squareCell(LOW_WALL_X, 1));
      await waitFor(() => serverState().edges[lowWallKey]?.blocksMovement === true, "low wall segment landed at x=2|3");
      // No blocksSight/blocksFlight — flyable, sight passes — but it DOES carry the picked cover
      // grade, which the wall tool's low height writes. Read off the server's authoritative
      // post-paint state, never anything client-local.
      expect(serverState().edges[lowWallKey]).toEqual({ blocksMovement: true, cover: "hard" });

      // ── Back to PLAY — the BUILD tools and their panel leave, so the board is unoccluded for the human
      //    eyeball: all three classes freshly painted, no overlay wash yet (no token selected),
      //    no window in the way. ─────────────────────────────────────────────────────────────
      await setBoardMode(page, "play");
      await roundReadout(page).waitFor({ timeout: 8000 });
      await page.waitForTimeout(150);
      await page.screenshot({ path: FLIGHT_TERRAIN_TREATMENTS_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[flight-terrain] treatments screenshot → ${FLIGHT_TERRAIN_TREATMENTS_SHOT}`);

      // ── Ground mech's reach: bounded by the pit, well within its own Speed budget ─────────────
      const groundTruth = Array.from(reachableCells(serverState(), serverState().combatants[GROUND_ID]!) ?? []).sort();
      expect(groundTruth.length).toBeGreaterThan(1); // a positive witness before trusting the shape
      const groundX = (k: string) => Number(k.split(",")[0]);
      expect(groundTruth.every((k) => groundX(k) <= PIT_X - 1)).toBe(true); // never crosses the pit
      expect(groundTruth.some((k) => groundX(k) === PIT_X - 1)).toBe(true); // but DOES reach right up to it

      const groundPx = await cellCenter({ x: 0, y: 0 });
      await page.mouse.click(groundPx.x, groundPx.y);
      await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) > 0, { timeout: 5000 });
      const groundKeys = (await page.evaluate(() => window.__combatBoardDebug!.getMoveRangeKeys())).sort();
      // The direct browser twin of the domain ground truth: if the pit's `blocksFlight`-absent
      // authoring hadn't reached the wire correctly, this could read as a much larger set (the
      // overlay pathing straight through the "hole" the way `player-wall-and-cover.e2e.ts` guards
      // against for a stripped wall's `objectProfile`).
      expect(groundKeys).toEqual(groundTruth);

      // ── Switch the active unit to the flyer — a direct room command (fixture transition, not the
      //    thing under test). ────────────────────────────────────────────────────────────────────
      stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
        type: "encounter_command",
        seq: 1,
        command: { type: "end_turn", actorId: "gm", combatantId: GROUND_ID },
      });
      stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
        type: "encounter_command",
        seq: 1,
        command: { type: "activate_unit", actorId: "gm", combatantId: FLYER_ID },
      });
      await waitFor(() => {
        const turn = serverState().activation.turn;
        return turn.phase === "acting" && turn.actor === FLYER_ID;
      }, "the flyer became the acting unit");

      // ── Flyer's reach: crosses the pit (can't END there), capped by the full wall despite a
      //    Speed budget that would otherwise clear the board's far edge ─────────────────────────
      const flyerTruth = Array.from(reachableCells(serverState(), serverState().combatants[FLYER_ID]!) ?? []).sort();
      expect(flyerTruth.length).toBeGreaterThan(1);
      const flyerX = (k: string) => Number(k.split(",")[0]);
      expect(flyerTruth.some((k) => flyerX(k) === WALL_X - 1)).toBe(true); // reaches right up to the wall (x=8)
      expect(flyerTruth.every((k) => flyerX(k) <= WALL_X - 1)).toBe(true); // never crosses it (would reach x=11 unblocked)
      expect(flyerTruth.some((k) => flyerX(k) === PIT_X)).toBe(false); // still endpoint-blocked over the pit itself
      expect(flyerTruth.some((k) => flyerX(k) > PIT_X && flyerX(k) < WALL_X)).toBe(true); // but genuinely CROSSED it

      const flyerPx = await cellCenter({ x: 0, y: 2 });
      await page.mouse.click(flyerPx.x, flyerPx.y);
      await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeCount() ?? 0) > 0, { timeout: 5000 });
      const flyerKeys = (await page.evaluate(() => window.__combatBoardDebug!.getMoveRangeKeys())).sort();
      expect(flyerKeys).toEqual(flyerTruth);

      await page.waitForTimeout(150);
      await page.screenshot({ path: FLIGHT_TERRAIN_OVERLAY_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[flight-terrain] overlay screenshot → ${FLIGHT_TERRAIN_OVERLAY_SHOT}`);

      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45000);
});
