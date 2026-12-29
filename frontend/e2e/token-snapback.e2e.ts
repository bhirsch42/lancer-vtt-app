/**
 * Flow — **a same-cell token drop snaps the sprite back to its cell anchor**.
 * The Pixi drag model is "the renderer moves the container live on every `mousemove`,
 * state commits on drop" (`CombatStage.tsx`'s `onMouseMove`/`finishTokenDrag`), and the `setTokens`
 * reconciler (`pixiCombatBoard.ts`) only repositions a container on a genuine RESTING-ANCHOR change
 * (a real move or a hard snap) — deliberately, so it never fights an in-flight `pixiAnimator` tween
 * or a remote slide (that rule is the `token-slide-parity.e2e.ts` guard). The bug this flow pins:
 * dragging a token a little but releasing it back in the SAME cell resolves to the origin anchor, so
 * NO move fires and the reconciler never runs — leaving the sprite frozen at the awkward drag offset
 * instead of centred on its cell. The fix snaps the container back to its rest anchor directly on a
 * same-cell drop (the drag-END path in `finishTokenDrag`).
 *
 * This drives a REAL local mouse drag on the canvas (`combat-annotations.e2e.ts`'s mousedown → move →
 * mouseup technique) — the local-drag path `token-slide-parity.e2e.ts` deliberately never exercises.
 * It runs in EDIT mode so the token is draggable with no activation/budget gate (`place_token`), and
 * so the same-cell drop deterministically resolves to a reducer-accepted no-op (`reducer.ts`'s
 * `isNoop` short-circuit) — the exact shape that leaves the sprite stuck. Coordinates come from
 * the token's LIVE rendered position (`__combatBoardDebug.getTokenScreenPos`, canvas-relative CSS px),
 * NOT the wrap-centering formula the other flows use: EDIT's authoring rail shrinks the canvas below
 * the wrap height, so that formula mis-locates the token vertically. It:
 *
 *   1. Seeds a 10×8 encounter with one Size-1 mech at (3,3) and opens it as GM, flipped to EDIT.
 *   2. Reads the token's live world position — its resting cell anchor (min-corner × CELL).
 *   3. Presses on the token's rendered centre, drags a few px WITHIN the same cell (asserting the
 *      live container actually left its anchor mid-drag — the offset the bug would freeze), releases.
 *   4. Asserts the live container is back EXACTLY at its cell anchor (not the drag offset), and the
 *      server's authoritative `pos` never changed.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, loginAsGm, setBoardMode } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "token-snapback";
const ENCOUNTER_NAME = "Snap Deck";
const CELL = 40;
const MECH_NAME = "Nudger";
// The token's origin cell + its resting world-px anchor (a Size-1 unit's anchor IS its min-corner,
// `footprintBox`'s math): (3,3) → (120,120).
const ORIGIN = squareCell(3, 3);
const ANCHOR_PX = { x: 3 * CELL, y: 3 * CELL };

/** A Size-1 GM-controlled mech (drag-eligible in EDIT via `place_token`, no activation needed). */
function mechCombatant(): Combatant {
  return {
    id: "nudger",
    kind: "mech",
    name: MECH_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: ORIGIN,
    controllerSlotId: null,
  };
}

/** A 10×8 square encounter seeded with the one mech. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 8 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mechCombatant() })).state;
  return s;
}

/** The server's authoritative encounter state (the real source of truth). */
function serverState(stack: Stack): EncounterState {
  return stack.world.resolveEncounter(ENCOUNTER_ID).state;
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Poll a predicate (ws settling / mount) instead of a fixed sleep. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** The mech's LIVE world (container-local) position — the value the reconciler resettles to rest. */
async function livePos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate(() => window.__combatBoardDebug?.getTokenPos("nudger") ?? null);
}

/** The mech's LIVE rendered CENTRE in viewport CSS px — its canvas-relative Pixi position plus the
 *  canvas's screen offset, plus half a cell to hit the footprint centre. Drives the real drag AT the
 *  token wherever the stage actually placed it (no centering-formula reconstruction). */
async function tokenScreenCenter(page: Page): Promise<{ x: number; y: number }> {
  const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!canvas) throw new Error("combat canvas not found");
  const g = await page.evaluate(() => window.__combatBoardDebug?.getTokenScreenPos("nudger") ?? null);
  if (!g) throw new Error("token screen position unavailable");
  return { x: canvas.x + g.x + CELL / 2, y: canvas.y + g.y + CELL / 2 };
}

describe.skipIf(chrome === null)("a same-cell token drop snaps back to its cell anchor", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("dragging a token within its own cell releases it centred on the cell, not at the drag offset", async () => {
    const errors: string[] = [];
    const gmPage = await stack.newPage();
    gmPage.on("pageerror", (err) => errors.push(String(err)));
    await gmPage.setViewportSize({ width: 1600, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await setActive(stack, ENCOUNTER_ID);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    // EDIT mode: `place_token` makes the token draggable with no activation/budget gate, and its
    // same-cell drop is a no-op the reducer accepts — the exact stuck shape under test.
    await setBoardMode(gmPage, "edit");
    await gmPage.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await livePos(gmPage)) !== null);

    // Sanity: the token starts exactly at its resting cell anchor.
    expect(await livePos(gmPage)).toEqual(ANCHOR_PX);

    // ── the drag: press on the rendered centre, pull ~10px (well within the 40px cell), release. ──
    const center = await tokenScreenCenter(gmPage);
    await gmPage.mouse.move(center.x, center.y);
    await gmPage.mouse.down();
    await gmPage.mouse.move(center.x + 10, center.y + 6, { steps: 4 });
    // Mid-drag, the live container has genuinely left its anchor — this is the offset the bug froze.
    const midDrag = await livePos(gmPage);
    expect(midDrag).not.toBeNull();
    expect(midDrag).not.toEqual(ANCHOR_PX);
    await gmPage.mouse.up();

    // The drop resolved back to the origin cell, so the container snaps home to its exact cell
    // anchor rather than freezing at the drag offset (which is where the bug leaves it).
    await waitFor(async () => {
      const pos = await livePos(gmPage);
      return pos !== null && pos.x === ANCHOR_PX.x && pos.y === ANCHOR_PX.y;
    });
    expect(await livePos(gmPage)).toEqual(ANCHOR_PX);

    // And the authoritative state never moved — a same-cell drag is not a move.
    expect(serverState(stack).combatants.nudger?.pos).toEqual(ORIGIN);

    // No render error across the whole gesture.
    expect(errors).toEqual([]);

    await gmPage.close();
  }, 45000);
});
