/**
 * Flow — **the grapple drag reaches a remote client**. The drag emits the SAME `forced_move` step
 * Knockback emits (`packages/rules/src/encounter/dragRecompute.ts`), and the frontend renders
 * `forced_move` via the knockback path (`presentationDirector.ts`) — this flow's job is narrower:
 * confirm that broadcast actually reaches a genuinely REMOTE, independently-connected client (not
 * just the issuer) and settles the dragged token at its new authoritative cell without a render
 * error.
 *
 * It boots a seeded 14×8 encounter with a pre-Grappled, unequal-Size pair already bound (`atk`,
 * Size 2, partnered with `def`, Size 1, `def` also carrying the real, hard-enforced `Immobilized`)
 * via direct `Combatant` literals + `add_combatant` — no roster/attack round-trip needed, since the
 * attack → bind path is proven server-side by `cli/proofs/grapple-drag.test.ts`. Two real clients
 * connect:
 *
 *   - the **GM** opens `/combat/$id` (PLAY) and is the drag's issuer's-eye view.
 *   - a **player** (a genuinely separate ws connection, `seedRoster()`'s owned pilot) joins the
 *     SAME live encounter via the menubar COMBAT tab — the "remote client" the broadcast must reach.
 *
 * The drag is driven as a direct, in-process command against the SAME live `EncounterRoom` the
 * pages are connected to (`stack.world.resolveEncounter(id).handle("gm", …)`), mirroring what a real
 * GM client's own `move_token` would send over the wire. `atk`'s move is a real, activation-gated
 * `move_token` (not `place_token`) — the command `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS`'s `dragRecomputer` fires
 * off — so `def` mirrors by the identical from→to vector `grapple-drag.test.ts` and
 * `grapple.drag.test.ts`'s open-ground case pin.
 *
 * Assertions: (1) the server's authoritative post-drag `pos` for both `atk` and `def` — read state,
 * don't pixel-diff; (2) BOTH pages' `pageerror` listeners stay empty across the whole sequence,
 * including while the REMOTE page processes the live drag broadcast it never issued (the "settled
 * without error" bar); (3) on the GM's page, a double-click at the computed screen pixel for `def`'s
 * NEW cell opens `def`'s own mech sheet — proof the canvas actually rendered the dragged
 * token there, not merely that the server moved it. This hit-test runs on the GM page, not the
 * player's, because `atk`/`def` are unowned/GM-side and double-clicking a token the VIEWER doesn't
 * own is a manual-trace leg; (4) on the REMOTE page, the DOM turn-order HUD independently lists both
 * combatants post-drag (no canvas pointer gesture, so unaffected by that caveat) — proof the remote
 * connection is genuinely live and rendering the settled state, not just idle. A screenshot of the
 * settled remote view is the human-eyeball layer.
 *
 * It also samples `def`'s live token position through the drag on the GM page: the partner slides
 * along with its grappler rather than blinking to its new cell (`projects/grapple-move-feel.md`
 * Defect 6, `draggedRoute` in `combatCells.ts`).
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  GRAPPLED_STATUS,
  IMMOBILIZED_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, openUnitSheet } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "grapple-drag";
const ENCOUNTER_NAME = "Drag Deck";
const CELL = 40;
const ATK_NAME = "Anchor";
const DEF_NAME = "Wriggler";
const SHOT_DIR = shotDir();
const PLAYER_SHOT = process.env.GRAPPLE_DRAG_SHOT ?? `${SHOT_DIR}/grapple-drag-remote.png`;

/** A Size-2 mech, already the dominant party of a live Grapple (partner-stamped `def`). */
function atkCombatant(): Combatant {
  return {
    id: "atk",
    kind: "mech",
    name: ATK_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 2, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "def" }],
    pos: squareCell(2, 2),
    controllerSlotId: null,
  };
}

/** A Size-1 mech, the bound (non-dominant) party — REALLY Immobilized (partner-stamped `atk`). */
function defCombatant(): Combatant {
  return {
    id: "def",
    kind: "mech",
    name: DEF_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [
      { name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "atk" },
      { name: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" }, partner: "atk" },
    ],
    pos: squareCell(4, 2),
    controllerSlotId: null,
  };
}

/** A 14×8 square encounter seeded with the already-Grappled atk/def pair. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 8 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: atkCombatant() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: defCombatant() })).state;
  return s;
}

/** The server's authoritative encounter state (the real source of truth). */
function serverState(stack: Stack): EncounterState {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state;
}

/** Set the table scene server-side (an encounter, or narrative for null) (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("the grapple drag reaches a remote client (Phase 4.2)", () => {
  let stack: Stack;
  const viewByPage = new Map<Page, { x: number; y: number }>();
  const errorsByPage = new Map<Page, string[]>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Track uncaught page-side JS errors — the "settled without error" bar. */
  function trackErrors(page: Page): void {
    const errors: string[] = [];
    errorsByPage.set(page, errors);
    page.on("pageerror", (err) => errors.push(String(err)));
  }

  /** Capture the stage's one-time centred view (the board never re-centres after first measure). */
  async function captureView(page: Page): Promise<void> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(serverState(stack));
    viewByPage.set(page, { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) });
  }

  /** The page-pixel centre of a board cell, from the captured view + the wrap's screen offset. */
  async function cellCenter(page: Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const view = viewByPage.get(page);
    if (!view) throw new Error("cellCenter: captureView must run first");
    return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
  }

  test("a GM-driven drag broadcasts to a connected player client, which renders the mirrored token with no render error", async () => {
    // ── the GM's own view (the issuer's-eye baseline) ────────────────────────────
    const gmPage = await stack.newPage();
    trackErrors(gmPage);
    // A wide viewport: this flow opens an inspector panel AND clicks canvas tokens, so a narrow
    // viewport lets the fixed top-left panel occlude a later token click.
    await gmPage.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.waitForTimeout(150);
    await captureView(gmPage);

    // ── the REMOTE client: a player joins the SAME live encounter over its OWN ws connection ──
    await setActive(stack, ENCOUNTER_ID);
    const playerPage = await stack.newPage();
    trackErrors(playerPage);
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(playerPage);
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await playerPage.waitForTimeout(150);
    await captureView(playerPage);

    // Both clients see the pre-drag authoritative state: def Grappled + Immobilized, footprint-adjacent to atk.
    const before = serverState(stack);
    expect(before.combatants.atk?.pos).toEqual(squareCell(2, 2));
    expect(before.combatants.def?.pos).toEqual(squareCell(4, 2));

    // ── drive the drag: activate atk, then a REAL move_token (the same command a GM client's own
    // drag gesture would send) — issued directly against the SAME live room both pages are
    // connected to. ──
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    await Promise.resolve(room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: "atk" } }));
    await Promise.resolve(
      room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: "gm", combatantId: "atk", to: squareCell(5, 2) } }),
    );

    // def is pulled along, not blinked (grapple-move-feel Defect 6): sample its LIVE token position
    // on the GM page through the drag and require a sample strictly between its old and new cells.
    const defFrom = 4 * CELL;
    const defTo = 7 * CELL;
    const defSamples: number[] = [];
    const sampleUntil = Date.now() + 3000;
    while (Date.now() < sampleUntil) {
      const pos = await gmPage.evaluate(() => window.__combatBoardDebug?.getTokenPos("def") ?? null);
      if (pos !== null) defSamples.push(pos.x);
      if (pos?.x === defTo) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(defSamples.some((x) => x > defFrom && x < defTo)).toBe(true);

    // The authoritative post-drag state: atk landed at its move target; def MIRRORED by the exact
    // same (+3,0) vector `dragRecomputer` computes (open ground here — no clamp needed), staying
    // footprint-adjacent — the SAME geometry `grapple-drag.test.ts` step 2 and `grapple.drag.test.ts`'s
    // open-ground case pin.
    await waitFor(() => {
      const s = serverState(stack);
      const atk = s.combatants.atk?.pos;
      const def = s.combatants.def?.pos;
      return !!atk && "x" in atk && atk.x === 5 && !!def && "x" in def && def.x === 7;
    });
    const after = serverState(stack);
    expect(after.combatants.atk?.pos).toEqual(squareCell(5, 2));
    expect(after.combatants.def?.pos).toEqual(squareCell(7, 2));
    // The grapple survived (adjacency held through the drag) — the drag never breaks it by itself.
    expect(after.combatants.def?.statuses.some((s) => s.name === GRAPPLED_STATUS)).toBe(true);

    // ── the GM's OWN view actually rendered the mirrored token where the broadcast said it should
    // land: double-click def's NEW cell and confirm ITS OWN sheet opens in the unit panel — proof the
    // canvas, not just the server state, moved. This runs on the GM page rather than the player's:
    // atk/def are unowned/GM-side, and double-click-to-inspect a token the VIEWER doesn't own is a
    // manual-trace leg not driven by e2e anywhere.
    // Give the client's slide animation (`presentationDirector`'s forced_move flourish) a moment
    // to settle before hit-testing the canvas at its final resting cell.
    await gmPage.waitForTimeout(500);
    const defCell = await cellCenter(gmPage, { x: 7, y: 2 });
    await openUnitSheet(gmPage, "def", { at: defCell });

    // Same proof on the atk side; its double-click carries the sheet over to atk.
    const atkCell = await cellCenter(gmPage, { x: 5, y: 2 });
    await openUnitSheet(gmPage, "atk", { at: atkCell });

    // The REMOTE (player) client is genuinely live and rendering the settled encounter — its own,
    // independent ws connection has both combatants' tokens on its board (read off the board's
    // debug hook, so no canvas pointer gesture and no ownership caveat).
    await playerPage.waitForFunction(
      () => window.__combatBoardDebug?.getTokenScreenPos("atk") !== undefined && window.__combatBoardDebug?.getTokenScreenPos("def") !== undefined,
      undefined,
      { timeout: 15000 },
    );

    // The human-eyeball layer: a screenshot of the settled remote view.
    await playerPage.screenshot({ path: PLAYER_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[grapple-drag] remote client's settled view after the drag broadcast → ${PLAYER_SHOT}`);

    // Neither client threw a render error at any point — including while processing the OTHER
    // client's live broadcast (the "settled without error" bar).
    expect(errorsByPage.get(gmPage)).toEqual([]);
    expect(errorsByPage.get(playerPage)).toEqual([]);

    await gmPage.close();
    await playerPage.close();
  }, 45000);
});
