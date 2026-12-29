/**
 * Flow — **the combat board survives an encounter-socket reconnect.** The hook-level behaviour is
 * covered headlessly (`useRoomController.reconnectRetention.flow.test.tsx`,
 * `remoteEncounterController.reconnectSafety.test.ts`,
 * `usePresentationDirector.reconnectSnap.flow.test.tsx`), but only a real browser can see whether the
 * PIXI RENDERER — its WebGL context, its compiled shaders — genuinely survives a drop, because that
 * is a browser-owned resource no headless test can observe.
 *
 * Three claims, each with its own witness:
 *   1. **The renderer was never rebuilt.** `window.__combatBoardBuildCount()` (`pixiCombatBoard.ts`)
 *      is module state that survives `CombatStage.tsx`'s mount/unmount cycles — unlike
 *      `window.__combatBoardDebug`, which that component `delete`s on every unmount. Read before the
 *      drop and after the reconnect, and asserted EQUAL. An implementation that still
 *      unmounts-and-remounts increments this and fails here even if the board LOOKS fine.
 *   2. **The board never blanks.** `.combat-app-loading` (the full-screen "LINKING TO ENCOUNTER…"
 *      panel) must have zero matches throughout — including WHILE disconnected, not just
 *      before/after.
 *   3. **The reconnected board shows CURRENT authoritative state, not the pre-drop snapshot.** While
 *      the browser's own socket is down, a `place_token` (the GM force-apply move, which ignores
 *      turn order and movement budget) is applied directly against the room — "another client/CLI
 *      changed the encounter while this player was offline." The reconnected board's live Pixi token
 *      position must land on the NEW cell, proving `usePresentationDirector`'s
 *      `director.snap(authoritative)` reconciles against fresh state on the disconnected→connected
 *      edge.
 *
 * A caution for anyone tightening the guard this protects: `state` does NOT go null across a
 * reconnect — every `RemoteController` subclass seeds a non-null placeholder history before its
 * first welcome — so a guard keyed on `loading` alone blanks the subtree while state is perfectly
 * intact.
 *
 * The drop is severed at the transport (`stack.dropEncounterSockets()`, harness.ts's `/ws/encounter`
 * twin of `dropGameSockets`) with no clean protocol goodbye — the shape of a real network drop. The
 * non-blocking `.lvtt-link-pill` is the client's own positive witness that it genuinely
 * observed BOTH the drop and the recovery, establishing the window the absence/equality checks live
 * inside (the hollow-negative guard, CLAUDE.md "Assertion races" shape (c)) — the assertions inside
 * that window mean nothing without it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "reconnect-board";
const ENCOUNTER_NAME = "Reconnect Deck";
const CELL = 40; // world px per cell — matches `pixiCombatBoard.ts`'s `CELL` (see `ghost-drag.e2e.ts`'s same local constant)
const MOVER_ID = "mover";
const START_POS = squareCell(2, 2);
// Where the encounter moves to WHILE the browser's socket is down — the reconnect's welcome must
// carry this, not `START_POS`, or claim 3 fails.
const RECONNECT_POS = squareCell(6, 5);

/** A Size-1 GM-controlled mech — no activation/turn-order needed; `place_token` is a force-apply
 *  command that ignores both. */
function moverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "mech",
    name: "Mover",
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: START_POS,
    controllerSlotId: null,
  };
}

/** A minimal square encounter seeded with the one mech, built through the real reducer (`add_combatant`)
 *  rather than a hand-rolled object literal, so `order`/`activation` etc. stay internally consistent —
 *  the same discipline `ghost-drag.e2e.ts`'s `seededEncounter` follows. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: moverCombatant() })).state;
  return s;
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command) —
 *  mirrors `ghost-drag.e2e.ts`'s `setActive`. */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Apply a `place_token` directly against the room, with NO live socket attached — the "someone
 *  else changed the encounter while this client was offline" beat. `EncounterRoom.handle` is public
 *  and stamps the command under the given id regardless of any prior join, exactly like a real
 *  GM-authenticated socket would. */
async function forceMoveWhileOffline(stack: Stack, to: ReturnType<typeof squareCell>): Promise<void> {
  await Promise.resolve(
    stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "place_token", actorId: "gm", combatantId: MOVER_ID, to },
    }),
  );
}

describe.skipIf(chrome === null)("COMBAT.app board survives a /ws/encounter reconnect (reconnect-preserves-the-board Phase 1.4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test(
    "a severed encounter socket reconnects without rebuilding Pixi, never blanks the board, and lands on fresh state",
    async () => {
      const gm = await stack.newPage();
      await loginAsGm(gm, stack.frontendUrl);
      await setActive(stack, ENCOUNTER_ID);
      await gotoStage(gm, stack, ENCOUNTER_ID);
      await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await gm.locator(".combat-stage-wrap canvas").first().waitFor({ timeout: 15000 });
      await gm.waitForFunction(() => window.__combatBoardBuildCount !== undefined, { timeout: 15000 });
      await waitFor(
        async () => (await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID)) !== null,
        "mover token mounted",
      );

      // ── Baseline: fully up, no blank, one canvas, the mover at its seeded position. ──
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
      expect(await gm.locator(".combat-stage-wrap canvas").count()).toBe(1);
      expect(await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id), MOVER_ID)).toEqual({
        x: START_POS.x * CELL,
        y: START_POS.y * CELL,
      });
      const buildCountBefore = await gm.evaluate(() => window.__combatBoardBuildCount!());
      expect(buildCountBefore).toBeGreaterThan(0);

      // Sever the transport the way the network does — no clean protocol goodbye, the same shape as
      // `session-reconnect.e2e.ts`'s `dropGameSockets()` on `/ws/game` — and hold the room down
      // until the pill shows: the app-wide pill waits 1s, longer than a localhost relink.
      stack.holdEncounterDown(true);
      expect(stack.dropEncounterSockets()).toBeGreaterThan(0);

      // Establish the window (hollow-negative guard, CLAUDE.md "Assertion races" shape (c)): the
      // client's OWN reconnect pill is the positive witness it genuinely observed the drop — only
      // THEN do the absence/equality checks below mean anything.
      await gm.locator(".lvtt-link-pill").waitFor({ timeout: 5000 });

      // ── Claims 1 & 2, mid-drop: the board is STILL fully mounted, and the renderer has not
      // rebuilt. ──
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
      expect(await gm.locator(".combat-stage-wrap canvas").count()).toBe(1);
      expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildCountBefore);

      // While offline, the encounter changes server-side — claim 3's setup.
      await forceMoveWhileOffline(stack, RECONNECT_POS);
      stack.holdEncounterDown(false);

      // The hook's own real backoff reconnects on its own (attempt 0 is ~0.8–1.2s, `reconnectDelayMs`)
      // — wait for the pill to clear, the client's own positive signal that `connStatus` is back to
      // "connected".
      await gm.locator(".lvtt-link-pill").waitFor({ state: "detached", timeout: 15000 });

      // ── Claim 1, the core witness: the renderer was NEVER rebuilt across the whole drop→reconnect
      // cycle — same build, same WebGL context, same compiled shaders. ──
      expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildCountBefore);
      expect(await gm.locator(".combat-stage-wrap canvas").count()).toBe(1); // still exactly one canvas

      // ── Claim 2, confirmed: the blank panel never appeared at any point in the cycle. ──
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);

      // ── Claim 3: the reconnected board shows CURRENT authoritative state (the mid-drop move),
      // not the pre-drop snapshot — `director.snap` reconciling on the disconnected→connected edge. ──
      await waitFor(async () => {
        const pos = await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
        return pos !== null && pos.x === RECONNECT_POS.x * CELL && pos.y === RECONNECT_POS.y * CELL;
      }, "the reconnected board shows the mover at its NEW, mid-drop position (not the stale pre-drop one)");
    },
    30000,
  );
});
