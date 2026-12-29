/**
 * Flow — **the ghost-drag movement mechanic on the plain-walk path.**
 *
 * The contract: in PLAY, a drag does NOT move the real Pixi token under the pointer. It drives a
 * client-local, translucent **drag ghost** instead (`pixiCombatBoard.ts`'s ghost container/sprite),
 * with the move-path dot highlight still rendering. On drop, the ghost SNAPS to the drop cell and the
 * real command dispatches; `commitLocalMove` is gated to EDIT (`place_token`) only, so the dragger's
 * own real token walks off the authoritative echo exactly like a bystander's. The ghost tears down
 * once `PresentationDirector.watchSettle`'s seam fires.
 *
 * Why it matters: an optimistic commit makes the dragger's own token arrive before the server has a
 * say, which renders an interrupted move (an Overwatch move-checkpoint hold) unreadable.
 *
 * This flow covers the plain-walk path with NO watcher/checkpoint in play — the interrupt-legibility
 * proof is `ghost-drag-overwatch.e2e.ts`. It also covers only the COMMIT branch: an off-turn drag of a
 * unit you control is a planning drag (ghost and callout only, release dispatches nothing, no preview
 * streamed), and that branch is `off-turn-planning.e2e.ts`'s:
 *
 *   1. Seeds a 10×8 encounter with one activated Speed-6 mech (`mover`) and opens it as GM (PLAY is
 *      the default view mode).
 *   2. Drives a REAL local mouse drag (mousedown → move → move → mouseup) from the mover's cell toward
 *      a clear 4-tile straight line. Mid-drag, asserts: the drag-ghost sprite exists and has left the
 *      origin, the move-path dot preview is non-empty, and — the core regression guard — the REAL
 *      token's live container has NOT moved at all.
 *   3. On release, asserts the ghost snaps to the drop cell's exact anchor (not the raw last pointer
 *      position), then samples the REAL token's live position across the walk and asserts at least one
 *      sample lands STRICTLY BETWEEN origin and destination (`token-slide-parity.e2e.ts`'s same proof)
 *      — the shape an optimistic commit makes impossible.
 *   4. Asserts the real token settles at the drop cell (server-authoritative) and the ghost clears
 *      (the `watchSettle` teardown).
 *   5. A second test covers EDIT (`place_token`), where the real node DOES drag live, commits
 *      instantly on drop, and no ghost ever appears.
 *
 * Uses a WIDE viewport (2400px) — a fixed panel would otherwise occlude the token.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "ghost-drag";
const ENCOUNTER_NAME = "Ghost Deck";
const CELL = 40;
const MOVER_NAME = "Mover";
const MOVER_ID = "mover";
// A clear, unobstructed 4-tile straight-line move — well within Speed 6.
const MOVER_FROM = squareCell(2, 2);
const MOVER_TO = squareCell(6, 2);
const ORIGIN_PX = { x: MOVER_FROM.x * CELL, y: MOVER_FROM.y * CELL };
const DEST_PX = { x: MOVER_TO.x * CELL, y: MOVER_TO.y * CELL };

/** A Size-1 GM-controlled mech, activated so `request_move` is legal in PLAY. */
function moverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "mech",
    name: MOVER_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: MOVER_FROM,
    controllerSlotId: null,
  };
}

/** A 10×8 square encounter seeded with the one activated mech — no watcher, no checkpoint. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 8 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: moverCombatant() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MOVER_ID })).state;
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

/** The mover's LIVE rendered container position (`__combatBoardDebug.getTokenPos`), or `null` before mount. */
async function tokenPos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
}

/** The mover's LIVE drag-ghost position, or `null` when none exists right now. */
async function ghostPos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MOVER_ID);
}

/** How many move-path preview dots are currently drawn. */
async function movePathCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__combatBoardDebug?.getMovePathCount() ?? 0);
}

/** The mover's LIVE rendered CENTRE in viewport CSS px (`token-snapback.e2e.ts`'s technique — reads
 *  the token's actual screen position rather than reconstructing the pan/zoom centering formula). */
async function tokenScreenCenter(page: Page): Promise<{ x: number; y: number }> {
  const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
  if (!canvas) throw new Error("combat canvas not found");
  const g = await page.evaluate((id) => window.__combatBoardDebug?.getTokenScreenPos(id) ?? null, MOVER_ID);
  if (!g) throw new Error("token screen position unavailable");
  return { x: canvas.x + g.x + CELL / 2, y: canvas.y + g.y + CELL / 2 };
}

describe.skipIf(chrome === null)("ghost-drag movement — the plain-walk path (ghost-drag-movement Phase 1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("PLAY-drag: a ghost + path preview render, the real token stays put, then walks off the drop", async () => {
    const errors: string[] = [];
    const gm = await stack.newPage();
    gm.on("pageerror", (err) => errors.push(String(err)));
    await gm.setViewportSize({ width: 2400, height: 1100 }); // wide — the fixed panel must not occlude the token.
    await loginAsGm(gm, stack.frontendUrl);
    await setActive(stack, ENCOUNTER_ID);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gm.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await tokenPos(gm)) !== null, "mover token mounted");

    // Sanity: mover rests exactly at its origin anchor; no ghost yet.
    expect(await tokenPos(gm)).toEqual(ORIGIN_PX);
    expect(await ghostPos(gm)).toBeNull();

    // ── the drag: press on the token, travel one cell (arms the ghost), assert mid-drag invariants,
    // then travel the rest of the way to the drop cell and release. ──
    const center = await tokenScreenCenter(gm);
    await gm.mouse.move(center.x, center.y);
    await gm.mouse.down();
    await gm.mouse.move(center.x + CELL, center.y, { steps: 4 });

    await waitFor(async () => (await ghostPos(gm)) !== null, "drag-ghost armed after 1-cell travel");
    const ghostMidDrag = await ghostPos(gm);
    expect(ghostMidDrag).not.toBeNull();
    expect(ghostMidDrag!.x).toBeGreaterThan(ORIGIN_PX.x); // the ghost followed the pointer
    expect(await movePathCount(gm)).toBeGreaterThan(0); // the existing move-path highlight still renders
    // THE core regression guard: the REAL token's live container never left its rest anchor.
    expect(await tokenPos(gm)).toEqual(ORIGIN_PX);

    const destScreen = { x: center.x + (DEST_PX.x - ORIGIN_PX.x), y: center.y };
    await gm.mouse.move(destScreen.x, destScreen.y, { steps: 4 });
    await gm.mouse.up();

    // The drop: the ghost snaps to the drop cell's exact anchor immediately.
    await waitFor(
      async () => {
        const g = await ghostPos(gm);
        return g !== null && g.x === DEST_PX.x && g.y === DEST_PX.y;
      },
      "drag-ghost snaps to drop-cell anchor",
    );
    // The real token has NOT teleported there yet — it walks off the authoritative echo.
    //
    // Assert a BOUND, never exact equality against ORIGIN_PX. The invariant here is only "the
    // dragger's own token did not optimistically teleport to the drop cell"; the walk legitimately
    // starts advancing the token a few px in the gap between the `waitFor` above (which waits only
    // for the GHOST to snap) and this read, so exact equality flakes on a correct walk. The positive
    // half — that the token genuinely walks — is carried by the `strictlyBetween` sample loop below.
    // `toBeLessThan(DEST_PX.x)` plus a tight tolerance around ORIGIN_PX still fails hard on a full
    // 160px jump or any partial teleport past the tolerance.
    const posAfterDrop = await tokenPos(gm);
    expect(posAfterDrop).not.toBeNull();
    expect(posAfterDrop!.y).toEqual(ORIGIN_PX.y); // this path is horizontal-only; y never moves
    expect(posAfterDrop!.x).toBeLessThan(DEST_PX.x); // never teleported all the way to the drop cell
    expect(Math.abs(posAfterDrop!.x - ORIGIN_PX.x)).toBeLessThan(20); // still essentially at the origin

    // Sample the REAL token's live position across the walk: at least one sample must land STRICTLY
    // between origin and destination (`token-slide-parity.e2e.ts`'s same proof) — an optimistic
    // commit would jump the dragger's own client straight to the drop cell instead.
    const samples: { x: number; y: number }[] = [];
    const start = Date.now();
    while (Date.now() - start < 1500) {
      const p = await tokenPos(gm);
      if (p) samples.push(p);
      if (p && p.x === DEST_PX.x && Date.now() - start > 100) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const strictlyBetween = samples.filter((p) => p.x > ORIGIN_PX.x && p.x < DEST_PX.x);
    expect(strictlyBetween.length).toBeGreaterThan(0);

    // Arrival: the real token settles at the drop cell (both the live container and the server's
    // authoritative state), and the ghost clears (`watchSettle`'s teardown).
    await waitFor(
      async () => {
        const p = await tokenPos(gm);
        return p !== null && p.x === DEST_PX.x && p.y === DEST_PX.y;
      },
      "real token settles at drop cell",
    );
    await waitFor(async () => (await ghostPos(gm)) === null, "drag-ghost clears after settle");
    expect(serverState(stack).combatants[MOVER_ID]?.pos).toEqual(MOVER_TO);

    expect(errors).toEqual([]);
    await gm.close();
  }, 45000);

  test("EDIT (place_token) is unchanged: the real node drags live, commits instantly, no ghost", async () => {
    const errors: string[] = [];
    const gm = await stack.newPage();
    gm.on("pageerror", (err) => errors.push(String(err)));
    await gm.setViewportSize({ width: 2400, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    // EDIT mode: `place_token` is free authoring placement (no turn/budget gate).
    await setBoardMode(gm, "edit");
    await gm.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await tokenPos(gm)) !== null, "mover token mounted (EDIT)");

    // The prior test left `mover` resting at MOVER_TO — read wherever it actually is now.
    const before = await tokenPos(gm);
    expect(before).not.toBeNull();
    expect(await ghostPos(gm)).toBeNull();

    const center = await tokenScreenCenter(gm);
    await gm.mouse.move(center.x, center.y);
    await gm.mouse.down();
    await gm.mouse.move(center.x + CELL, center.y, { steps: 4 });

    // The real node itself is being live-dragged — the EDIT contract — and no ghost appears.
    const midDrag = await tokenPos(gm);
    expect(midDrag).not.toBeNull();
    expect(midDrag!.x).toBeGreaterThan(before!.x);
    expect(await ghostPos(gm)).toBeNull();

    await gm.mouse.move(center.x + CELL * 2, center.y, { steps: 4 });
    await gm.mouse.up();

    // Instant commit — no walk to await (`commitLocalMove` dedupes the echo for EDIT).
    const expectedPx = { x: before!.x + CELL * 2, y: before!.y };
    await waitFor(
      async () => {
        const p = await tokenPos(gm);
        return p !== null && p.x === expectedPx.x && p.y === expectedPx.y;
      },
      `real token commits to expected drop px ${JSON.stringify(expectedPx)}`,
    );
    expect(await ghostPos(gm)).toBeNull();
    expect(serverState(stack).combatants[MOVER_ID]?.pos).toEqual(squareCell(expectedPx.x / CELL, expectedPx.y / CELL));

    expect(errors).toEqual([]);
    await gm.close();
  }, 45000);
});
