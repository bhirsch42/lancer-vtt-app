/**
 * Flow — **the token slide-parity regression guard.** A remotely-observed move must animate as a
 * walk (`presentationDirector.ts`'s `playMove`: a genuine cell→cell delta walks if a legal path
 * exists), and it must keep animating even when an unrelated state change lands mid-flight.
 *
 * The trap: `CombatApp.tsx`'s `Object.values(mapState.combatants)` mints a fresh array on every
 * re-render, so `pixiCombatBoard.ts`'s `setTokens` fires far more often than "a token actually
 * moved." If `setTokens` destroys and rebuilds every token container, it races whichever
 * `pixiAnimator.ts` tween is live and the token SNAPS to its destination instead of sliding. The fix
 * is reconciling by combatant id (create/restyle/remove) rather than a blanket rebuild, so a
 * persisting token's container survives a coincident call and its in-flight tween keeps writing into
 * the SAME container.
 *
 * **Why this drives a plain remote move, not the grapple-drag fixture:** `grapple-drag.e2e.ts`'s
 * mirrored `def` is really-`Immobilized`, so the Director's own `planMove` (`CombatApp.tsx` — reuses
 * the same `movePathAnchors` the drag-preview overlay does) legitimately returns `null` for it, and
 * an Immobilized mover is BY DESIGN a **teleport + blink**, not a slide. A plain, unobstructed
 * remote move (this flow's `mover`) is the shape that genuinely walks
 * (`animator.move`/`runStepAnimation`). It is driven by a direct `room.handle()` call against the
 * SAME live `EncounterRoom` the page is connected to — mirroring what a real GM client's own
 * `move_token` sends over the wire. The page never fires a local mousedown/mousemove/mouseup drag,
 * so the Director treats the change as genuinely REMOTE and animates it, rather than taking the
 * "own-drag" dedup path.
 *
 * This proves the behaviour **functionally**, not just visually: the board runs on a real,
 * WebGL-capable headless Chrome (the same `--use-gl=swiftshader` launch `combat-fps-cap.e2e.ts`
 * uses), so the token's live Pixi container position is real, not a Canvas2D stand-in. It:
 *
 *   1. Seeds a 10×8 encounter with one mech (`mover`, Speed 6) at (2,2) and activates it.
 *   2. Issues a REAL `move_token` to (7,2) (a clear, 5-tile straight line — well within Speed) via
 *      `room.handle()`, which the GM page observes as a remote diff and animates as a walk.
 *   3. WHILE that ~650ms 5-tile walk (`MOVE_STEP_MS` × 5) is still in flight, fires a SECOND,
 *      unrelated server command (`add_combatant` for a bystander elsewhere on the board) — that is
 *      what changes `EncounterState.combatants`' object identity and re-runs `setTokens`
 *      mid-animation. A unit test of `tween()` in isolation can never reach this race; it needs the
 *      real `setTokens` pass to fire while the tween owns the container.
 *   4. Samples `mover`'s LIVE rendered container position (`window.__combatBoardDebug.getTokenPos`,
 *      a TEST-ONLY hook on `CombatStage.tsx` wrapping the same `getNode` the animator itself reads)
 *      every ~15ms across the walk, and asserts AT LEAST ONE sample lands STRICTLY BETWEEN the
 *      origin and destination cell's world-px anchor — i.e. the token passes through in-between
 *      pixels, not a single snap — PLUS the correct final resting position (both the live container
 *      AND the server's authoritative `pos`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, loginAsGm } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "token-slide-parity";
const ENCOUNTER_NAME = "Slide Deck";
const CELL = 40;
const MOVER_NAME = "Mover";
// mover's origin/destination world-px anchors (its footprint's min-corner × CELL — a Size-1 unit's
// anchor IS its min-corner, `footprintBox`'s math). A clear 5-tile straight line: (2,2) → (7,2).
const MOVER_ORIGIN_PX = 2 * CELL;
const MOVER_DEST_PX = 7 * CELL;

/** A Size-1 mech with plenty of Speed for a clear, unobstructed 5-tile straight-line move. */
function moverCombatant(): Combatant {
  return {
    id: "mover",
    kind: "mech",
    name: MOVER_NAME,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(2, 2),
    controllerSlotId: null,
  };
}

/** A harmless bystander added MID-ANIMATION purely to change `EncounterState.combatants`' object
 *  identity — the trigger for `CombatApp.tsx`'s `Object.values(mapState.combatants)` to mint a
 *  fresh array and `pixiCombatBoard.ts`'s `setTokens` to reconcile again while `mover`'s slide is
 *  still in flight. Parked far from `mover` — never touches its footprint or path. */
function bystanderCombatant(): Combatant {
  return {
    id: "bystander",
    kind: "mech",
    name: "Bystander",
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(2, 6),
    controllerSlotId: null,
  };
}

/** A 10×8 square encounter seeded with `mover` alone. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 8 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: moverCombatant() })).state;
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

/** Poll a predicate (ws settling / animation progress) instead of a fixed sleep. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Read `mover`'s LIVE rendered container position off the TEST-ONLY debug hook
 *  (`CombatStage.tsx`'s `window.__combatBoardDebug`), or `null` before the board/token has mounted. */
async function moverLivePos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate(() => window.__combatBoardDebug?.getTokenPos("mover") ?? null);
}

describe.skipIf(chrome === null)("a remotely-observed move slide survives a coincident setTokens rebuild (Phase 5.7)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("mover's remote move interpolates through intermediate pixels, not a single snap, even when a token gets added mid-flight", async () => {
    const errors: string[] = [];
    const gmPage = await stack.newPage();
    gmPage.on("pageerror", (err) => errors.push(String(err)));
    await gmPage.setViewportSize({ width: 1600, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await setActive(stack, ENCOUNTER_ID);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    // The debug hook is populated once `mountCombatBoard`'s async `Application` resolves — wait for
    // it explicitly rather than a fixed sleep (the same "poll, don't guess" convention `waitFor` uses).
    await gmPage.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await waitFor(async () => (await moverLivePos(gmPage)) !== null);

    // Sanity: mover starts exactly at its resting pre-move anchor.
    const before = await moverLivePos(gmPage);
    expect(before).toEqual({ x: MOVER_ORIGIN_PX, y: 2 * CELL });

    // ── drive the move: activate mover, then a REAL move_token — issued directly against the SAME
    // live room the page is connected to. This command did NOT come from a local mouse drag on this
    // page, so the Director treats it as a genuinely REMOTE move and animates it (no "own-drag"
    // dedup applies here). ──
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    await Promise.resolve(room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: "mover" } }));
    await Promise.resolve(
      room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: "gm", combatantId: "mover", to: squareCell(7, 2) } }),
    );

    // Sample mover's LIVE container position every ~15ms across the ~650ms 5-tile walk, and — midway
    // through it — fire the coincidental bystander `add_combatant`: a `combatants`-identity change
    // arriving while a tween owns the container. The reconcile must keep the SAME container (and
    // thus the SAME in-flight tween) alive through it rather than destroying and rebuilding it.
    const samples: { x: number; y: number }[] = [];
    let bystanderAdded = false;
    const start = Date.now();
    const deadline = start + 1500;
    while (Date.now() < deadline) {
      const pos = await moverLivePos(gmPage);
      if (pos) samples.push(pos);
      const elapsed = Date.now() - start;
      if (!bystanderAdded && elapsed > 200) {
        bystanderAdded = true;
        await Promise.resolve(
          room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: bystanderCombatant() } }),
        );
      }
      if (pos && pos.x === MOVER_DEST_PX && elapsed > 400) break; // settled well past the mid-flight rebuild
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(bystanderAdded).toBe(true);

    // The core proof: at least one sampled x is STRICTLY between origin and destination — the token
    // passed through in-between pixels, it did not jump straight there.
    const strictlyBetween = samples.filter((p) => p.x > MOVER_ORIGIN_PX && p.x < MOVER_DEST_PX);
    expect(strictlyBetween.length).toBeGreaterThan(0);
    // And it never regressed BEHIND its origin or overshot past its destination (a reconcile bug
    // could plausibly reset it backward on a coincident rebuild rather than merely freezing it).
    for (const p of samples) {
      expect(p.x).toBeGreaterThanOrEqual(MOVER_ORIGIN_PX);
      expect(p.x).toBeLessThanOrEqual(MOVER_DEST_PX);
    }

    // The correct final resting position — both the live container AND the server's authoritative
    // state (read state, don't pixel-diff).
    await waitFor(async () => {
      const pos = await moverLivePos(gmPage);
      return pos !== null && pos.x === MOVER_DEST_PX && pos.y === 2 * CELL;
    });
    const after = serverState(stack);
    expect(after.combatants.mover?.pos).toEqual(squareCell(7, 2));
    expect(after.combatants.bystander?.pos).toEqual(squareCell(2, 6));

    // No render error at any point — the reconcile and the destroyed-node guard both held.
    expect(errors).toEqual([]);

    await gmPage.close();
  }, 45000);
});
