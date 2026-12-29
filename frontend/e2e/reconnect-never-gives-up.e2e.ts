/**
 * Flow — **the room socket never gives up.** `useRoomController`'s retry/escalation/manual-reconnect
 * logic is covered as unit-level React hook behaviour, but only a real browser, running real timers
 * against a real (if uncooperative) server, can show that the client keeps trying past the ~45s
 * fast-backoff budget rather than merely that a mocked timer fired the right number of times.
 *
 * **The clock is compressed, not faked.** Claims 1 and 2 set `window.__reconnectTimeScale`
 * (`roomWs.ts`), a multiplier on every `reconnectDelayMs` result that production never sets. At
 * {@link FAST_SCALE} the ~45s budget is ~2.3s and the 15s cap ~0.75s, but the timers are still real
 * `setTimeout`s, and the escalation is still counted in ATTEMPTS (`RECONNECT_MAX_ATTEMPTS`), so the
 * same code path runs, only faster. What compression cannot see: a regression that adds a separate
 * wall-clock deadline (a hard-coded 60s give-up timer that does not go through `reconnectDelayMs`).
 * That is the price of this flow taking seconds instead of two minutes.
 *
 * The contract: retries continue forever at the 15s cap — there is no attempt limit — and `linkLost`
 * is a pure escalation signal ("this has been a while"), never "we gave up." A manual `reconnect()`
 * gives the user agency at that point.
 *
 * The outage simulator: `harness.ts`'s `holdEncounterDown` refuses every new `/ws/encounter`
 * connection (no `encounter_welcome`, ever), and `encounterJoinAttempts` is a monotonic count of
 * `encounter_join`s seen, incremented BEFORE the refusal so it counts attempts made *while* held
 * down — the only way to distinguish "still trying" from "gave up."
 *
 * Three claims, each with its own witness:
 *
 *   1. **The retry outlives the ~45s fast budget, and recovers with NO manual intervention.** Hold
 *      the server down, sever the live socket, wait for the `linkLost` escalation (the whole fast
 *      budget spent: at least `RECONNECT_MAX_ATTEMPTS` refused joins), then watch
 *      `encounterJoinAttempts()` keep climbing by at least two more across several cap intervals —
 *      not merely `> 0`, which a client that made a few attempts then stopped would also satisfy.
 *      Then let the server start accepting again and assert the board heals itself — never blanked,
 *      renderer never rebuilt (`window.__combatBoardBuildCount()` unchanged across the outage).
 *   2. **The manual control recovers FAST.** A second, independent outage: wait for
 *      `.lvtt-relink-btn` to appear (which only happens once `linkLost` fires — i.e. once the
 *      fast ~45s budget is spent — so its mere appearance is itself a witness that the escalation
 *      fired again on a fresh drop). Then PARK the automatic loop: raise the time scale so its
 *      next capped retry is hours away, and wait until the fast-clock retries already scheduled
 *      have drained. Only then let the server go healthy and click the button. Recovery must land
 *      within 6s; the automatic loop cannot produce any recovery at all in that window, so a
 *      no-op button goes red instead of being rescued by a lucky backoff timer.
 *   3. **A slow welcome still lands correctly, not raced.** A reconnect proof on localhost, where
 *      round-trips are sub-millisecond, is structurally unable to see a round-trip that resolves on
 *      *silence* rather than on the authority's actual answer — that class of bug is invisible at
 *      localhost RTT and broken at a few hundred ms. `setEncounterWelcomeDelay(300)` holds the
 *      reconnect's welcome (and subsequent frames) for 300ms; a `place_token` applied directly
 *      against the room while the client is offline means the delayed welcome must carry the FRESH
 *      position, not a stale or prematurely-resolved one, for the assertion to pass.
 *
 * **Timing budget.** Claim 1 is ~2.5s of fast budget plus a {@link CAP_WINDOW_MS} sample window;
 * claim 2 is another ~2.5s escalation plus a {@link PARK_SETTLE_MS} drain. Claim 3 runs on the real
 * clock (its first retry is ~1s). Before compression this flow spent ~2 minutes in real sleeps.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm } from "./steps";
import { RECONNECT_MAX_ATTEMPTS } from "../src/lib/roomWs";

const chrome = resolveChrome();
const ENCOUNTER_ID = "reconnect-never-gives-up";
const ENCOUNTER_NAME = "Never-Gives-Up Deck";
const CELL = 40; // world px per cell — matches `pixiCombatBoard.ts`'s `CELL` (see `reconnect-board-survives.e2e.ts`'s same local constant)
const MOVER_ID = "mover";
const START_POS = squareCell(2, 2);
// Where claim 3 moves the mover WHILE the browser's socket is down — a delayed-welcome reconnect
// must carry this, not `START_POS`, or claim 3's "not raced" assertion fails.
const DRIFT_POS = squareCell(5, 3);
// Claims 1 and 2's compressed clock: the ~45s fast budget becomes ~2.3s (≤2.7s with jitter), the
// 15s cap ~0.75s (0.6–0.9s).
const FAST_SCALE = 0.05;
// How long claim 1 samples the capped phase: ≥4 cap intervals, so a healthy loop makes ~5 more
// attempts and the assertion only needs two.
const CAP_WINDOW_MS = 4000;
// Claim 2's parked clock: the next capped retry is 15s × 10 000 ≈ 42 hours away.
const PARKED_SCALE = 10_000;
// Claim 2 treats the automatic loop as parked once no join has arrived for this long — more than
// twice the fast clock's longest cap delay, so no fast-clock timer can still be pending.
const PARK_SETTLE_MS = 2000;

/** A Size-1 GM-controlled mech — no activation/turn-order needed; `place_token` (claim 3) is a
 *  force-apply command that ignores both. */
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

/** A minimal square encounter seeded with the one mech, built through the real reducer
 *  (`add_combatant`) — same discipline as `reconnect-board-survives.e2e.ts`'s `seededEncounter`. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: moverCombatant() })).state;
  return s;
}

/** Set the page's `window.__reconnectTimeScale` (`roomWs.ts`); `undefined` restores the real clock.
 *  Read on every `reconnectDelayMs` call, so it applies from the next scheduled retry on. */
async function setReconnectTimeScale(page: Awaited<ReturnType<Stack["newPage"]>>, scale: number | undefined): Promise<void> {
  await page.evaluate((s) => {
    window.__reconnectTimeScale = s;
  }, scale);
}

/** Put the encounter on the table server-side — mirrors `reconnect-board-survives.e2e.ts`'s `setActive`. */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Apply a `place_token` directly against the room, with NO live socket attached — the "someone else
 *  changed the encounter while this client was offline" beat (claim 3). Mirrors
 *  `reconnect-board-survives.e2e.ts`'s `forceMoveWhileOffline`. */
async function forceMoveWhileOffline(stack: Stack, to: ReturnType<typeof squareCell>): Promise<void> {
  await Promise.resolve(
    stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "place_token", actorId: "gm", combatantId: MOVER_ID, to },
    }),
  );
}

describe.skipIf(chrome === null)("COMBAT.app's encounter socket never gives up on a long outage (reconnect-preserves-the-board Phase 2.3)", () => {
  let stack: Stack;
  let gm: Awaited<ReturnType<Stack["newPage"]>>;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
    gm = await stack.newPage();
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
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test(
    "claim 1 — the retry outlives the ~45s fast budget, and heals with no manual intervention",
    async () => {
      const buildCountBefore = await gm.evaluate(() => window.__combatBoardBuildCount!());
      expect(buildCountBefore).toBeGreaterThan(0);
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
      await setReconnectTimeScale(gm, FAST_SCALE);
      const attemptsBeforeDrop = stack.encounterJoinAttempts();

      // Simulate an unreachable/refusing server (NOT a one-shot drop): every reconnect attempt from
      // here on is refused before it can complete the handshake.
      stack.holdEncounterDown(true);
      expect(stack.dropEncounterSockets()).toBeGreaterThan(0);

      // Establish the window (hollow-negative guard, CLAUDE.md "Assertion races" shape (c)): the
      // client's own pill is the positive witness it noticed the drop at all.
      await gm.locator(".lvtt-link-pill").waitFor({ timeout: 5000 });

      // The escalation (`linkLost`) fires once the whole fast schedule (~1+2+4+8+15+15 ≈ 45s on the
      // real clock) has been refused, attempt by attempt — the server saw every one of them.
      await gm.locator(".lvtt-link-pill--lost").waitFor({ timeout: 10_000 });
      const attemptsAtLost = stack.encounterJoinAttempts();
      expect(attemptsAtLost - attemptsBeforeDrop).toBeGreaterThanOrEqual(RECONNECT_MAX_ATTEMPTS);

      // Past the budget the join-attempt witness must KEEP CLIMBING at the cap cadence — at least two
      // more across several cap intervals, stronger than "> 0" (which a client that made a few
      // attempts and then quit would satisfy) and than "> previous" (a single straggler).
      await new Promise((r) => setTimeout(r, CAP_WINDOW_MS));
      expect(stack.encounterJoinAttempts() - attemptsAtLost).toBeGreaterThanOrEqual(2);

      // Across the whole outage the board never blanked and the renderer was never rebuilt —
      // same witnesses `reconnect-board-survives.e2e.ts` uses for a single drop, held over a MUCH
      // longer one.
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
      expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildCountBefore);

      // Recovery: let the server start accepting again, with NO manual intervention — the automatic
      // loop must find its own way back.
      stack.holdEncounterDown(false);
      await gm.locator(".lvtt-link-pill").waitFor({ state: "detached", timeout: 10_000 });
      await setReconnectTimeScale(gm, undefined);

      expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildCountBefore);
      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
    },
    30_000,
  );

  test(
    "claim 2 — the manual control recovers fast, without waiting on the automatic backoff",
    async () => {
      const buildCountBefore = await gm.evaluate(() => window.__combatBoardBuildCount!());
      await setReconnectTimeScale(gm, FAST_SCALE);

      // A second, INDEPENDENT outage — claim 1 already left the room healthy and the retry budget
      // reset (a `connected` status resets `attemptRef`/`linkLost`, per `useRoomController.ts`).
      stack.holdEncounterDown(true);
      expect(stack.dropEncounterSockets()).toBeGreaterThan(0);

      // The button only renders once `linkLost` is set (`LinkPill`, `lib/linkHealth.tsx`), i.e. once the fast ~45s
      // budget is spent again — so waiting for it doubles as proof the escalation re-fires on a
      // fresh drop, and it's the positive event that makes the timing claim below meaningful.
      await gm.locator(".lvtt-relink-btn").waitFor({ timeout: 10_000 });

      // Park the automatic loop, so the only way back inside the timing window below is the button.
      // The scale is read when each retry is SCHEDULED, so a fast-clock timer set before this line
      // still fires (and is refused, the server being down); the retry after it lands ~42h out.
      // Wait until the join count has been still for PARK_SETTLE_MS: from then on nothing but the
      // parked timer is pending.
      await setReconnectTimeScale(gm, PARKED_SCALE);
      let joins = stack.encounterJoinAttempts();
      await waitFor(async () => {
        await new Promise((r) => setTimeout(r, PARK_SETTLE_MS));
        const now = stack.encounterJoinAttempts();
        const settled = now === joins;
        joins = now;
        return settled;
      }, "the automatic retry loop parked (no join attempt for PARK_SETTLE_MS)");

      // Now let the server go healthy and press the button.
      stack.holdEncounterDown(false);
      const clickedAt = Date.now();
      await gm.locator(".lvtt-relink-btn").click();

      // A wide outer timeout so a genuine failure reports a clean "it never came back" rather than
      // masquerading as the tighter timing assertion below.
      await gm.locator(".lvtt-link-pill").waitFor({ state: "detached", timeout: 10_000 });
      const elapsedMs = Date.now() - clickedAt;
      await setReconnectTimeScale(gm, undefined);

      // The discriminating property: with the automatic loop parked, no recovery at all could have
      // come from the backoff — only the manual reset-and-retry-now path — and it is fast in real
      // seconds too, well inside the 15s cap a user would otherwise sit through.
      expect(elapsedMs).toBeLessThan(6_000);

      expect(await gm.locator(".combat-app-loading").count()).toBe(0);
      expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildCountBefore);
    },
    30_000,
  );

  test(
    "claim 3 — a 300ms-delayed welcome still lands on the fresh authoritative state, not a race",
    async () => {
      stack.setEncounterWelcomeDelay(300);
      try {
        // Held down until the pill shows: the app-wide pill waits 1s, longer than a localhost
        // relink, so an unheld drop could heal before there is anything to see.
        stack.holdEncounterDown(true);
        expect(stack.dropEncounterSockets()).toBeGreaterThan(0);
        await gm.locator(".lvtt-link-pill").waitFor({ timeout: 5000 });

        // While offline (and the eventual welcome is queued behind a 300ms hold), the encounter
        // changes server-side — the delayed welcome must carry THIS, not the pre-drop position.
        await forceMoveWhileOffline(stack, DRIFT_POS);
        stack.holdEncounterDown(false);

        await gm.locator(".lvtt-link-pill").waitFor({ state: "detached", timeout: 15_000 });

        await waitFor(async () => {
          const pos = await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
          return pos !== null && pos.x === DRIFT_POS.x * CELL && pos.y === DRIFT_POS.y * CELL;
        }, "the reconnected board shows the mover at its fresh, mid-drop position despite a 300ms-delayed welcome (not stale, not raced)");
      } finally {
        stack.holdEncounterDown(false);
        stack.setEncounterWelcomeDelay(0);
      }
    },
    20_000,
  );
});
