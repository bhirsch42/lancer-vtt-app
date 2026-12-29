/**
 * Proves `useRoomController`'s retained-state contract directly against the REAL hook
 * (mirrors the discipline of
 * `useGameSession.slotListRefetch.flow.test.tsx` / `useGameSession.kickReason.flow.test.tsx`
 * in this same directory — happy-DOM + `createRoot`/`act`, deferred react imports, and this
 * file living under `routes/home/` rather than `lib/` so its happy-DOM registrator never
 * poisons a later real-ws integration test sharing the `bun test` process).
 *
 * `useRoomController` is generic over any `RemoteController<S, Cmd>`, so this drives a
 * minimal concrete subclass directly (no real `WebSocket`, no roster/encounter wire types) —
 * cheaper and more targeted than routing through `useEncounter`/`useRemoteRoster`, and it
 * proves the retention logic where it actually lives, at the layer that owns it.
 *
 * The one load-bearing distinction under test — and the correctness trap it guards: the
 * connect effect reruns on `[...deps, reconnectNonce]`, and retained state must survive ONLY a
 * `reconnectNonce` bump (same identity, a fresh unwelcomed controller swapped in) — a `deps`
 * change (a genuinely different identity, e.g. switching encounters) must DISCARD it, or a new
 * encounter's board would render the previous fight's tokens under the new id.
 *
 * `reconnectNonce` itself is a private implementation detail (the hook exposes no way to bump it
 * directly), so case (a) below drives the REAL mechanism end to end: it delivers
 * `onStatus("disconnected")` through the factory (exactly what the real transport wiring does on a
 * socket close) and lets the hook's own backoff effect schedule + fire the reconnect for real —
 * never stubbing `reconnectNonce` itself, which would prove the retention ref works without proving
 * a REAL reconnect reaches it — settling for a proxy when the real path is reachable is how a
 * designated red test misses the bug it was written for.
 *
 * **The real path IS driven, but not on the real clock.** `reconnectDelayMs(0)` is ~0.8–1.2s
 * nominally — fine in isolation, but this workspace regularly runs several concurrent agent
 * sessions sharing one CPU (`AGENTS.md`), and under that load a real `setTimeout` scheduled here
 * was measured taking **well over 15 seconds** to fire inside the full `bun run test` shard (486
 * files, one process) — not merely slow, but unreliable even at generous multi-second budgets, so
 * widening the timeout further only slowed a healthy run down without fixing the flake. `withFastTimers`
 * (below) instead makes every `setTimeout` in its window fire its handler EAGERLY — see that
 * helper's own doc for why a synchronous stub is safe here specifically (this test's fakes never
 * themselves schedule a timer) and why it sidesteps the real event loop's timer queue entirely
 * rather than trying to outwait whatever else is contending for it. `Object.defineProperty` +
 * restore-the-descriptor, not a bare reassignment (a stray un-restored global stub is a documented
 * footgun in this workspace) — the window is a handful of synchronous lines wrapped in
 * `try/finally`, and no other test in this shard ever observes the sped-up clock.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// `bun test` runs every matched file in ONE process — guard with `isRegistered` exactly
// like the other component-render tests in this suite (a second unconditional `.register()`
// throws).
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, and a whole `bun test` shard is ONE process, so an
// unpaired registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs
// after this one — which reds any test that re-serves the backend through `Bun.serve`.
// `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ok } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import {
  RemoteController,
  type RemoteConnection,
  type RemoteHistory,
  type RemoteProtocol,
} from "../../lib/remoteController";
import { LINK_DOWN_NOTE, RECONNECT_MAX_ATTEMPTS, type ConnStatus } from "../../lib/roomWs";
import { encode } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyRoster } from "@lancer-vtt/domain";
import { RemoteRosterController, type RosterConnection } from "../../lib/roster/remoteRosterController";
import { RemoteEncounterController, type EncounterConnection } from "../../lib/encounter/remoteEncounterController";
import { emptyEncounter, squareCell } from "@lancer-vtt/domain";

// Deferred exactly like the other component-render tests: react + react-dom/client + the
// hook (which imports react) must load AFTER `GlobalRegistrator.register()` runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useRoomController } = await import("../../lib/useRoomController");
const { useRemoteRoster } = await import("../../lib/roster/useRemoteRoster");
const { useEncounter } = await import("../../lib/encounter/useEncounter");
type UseRoomControllerReturn = ReturnType<typeof useRoomController<TestState, TestCmd, TestController>>;

// ── A minimal concrete RemoteController — no wire types, no real transport ────────────────
type TestState = { value: number };
type TestCmd = { type: "noop" };

const PROTOCOL: RemoteProtocol = {
  command: "test_command",
  undo: "test_undo",
  redo: "test_redo",
  welcome: "test_welcome",
  change: "test_change",
  rejected: "test_rejected",
};

class TestHistory implements RemoteHistory<TestState, TestCmd> {
  constructor(public state: TestState) {}
  applyCommand() {
    return ok(undefined);
  }
}

class TestConn implements RemoteConnection {
  closed = false;
  sent: string[] = [];
  constructor(public token: string) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
}

class TestController extends RemoteController<TestState, TestCmd> {
  protected notConnectedError(): string {
    return "not connected";
  }
}

/** A test-only server welcome — the only shape `handle()` actually reads for `protocol.welcome`. */
function welcome(actorId: string, value: number): unknown {
  return { type: PROTOCOL.welcome, you: { id: actorId, name: actorId }, state: { value } };
}

// ── Built-controller registry — the factory records every controller it builds (one per
// connect-effect run) AND the `onStatus` callback the hook handed it, so the test can drive
// each controller's welcome, or simulate a real transport-level drop, independently. ──
let built: TestController[] = [];
let onStatusCalls: Array<(s: ConnStatus) => void> = [];
function factory(onStatus: (s: ConnStatus) => void) {
  onStatusCalls.push(onStatus);
  const conn = new TestConn(`tok-${built.length}`);
  const controller = new TestController({
    conn,
    protocol: PROTOCOL,
    initial: new TestHistory({ value: -1 }), // sentinel — never read: `connected` is false pre-welcome
    reseed: (state) => new TestHistory(state),
  });
  built.push(controller);
  return { controller, close: () => conn.close() };
}

/**
 * Run `fn` with every `setTimeout` firing its handler IMMEDIATELY and SYNCHRONOUSLY, instead of
 * deferring it to a real macrotask. `reconnectDelayMs(0)` is only ~0.8–1.2s nominally, but a real
 * `setTimeout(..., ~1000)` scheduled from inside this file was measured to take well over 15
 * REAL seconds to fire when run as part of the full `bun run test` shard (486 files, one process,
 * this workspace's normal footprint of several concurrent agent sessions sharing one CPU —
 * `AGENTS.md`) — not merely slow, but unreliable even at generous multi-second budgets, so
 * widening the timeout further only slows down a healthy run without fixing the flake. This
 * sidesteps the REAL event loop's timer queue entirely rather than trying to outwait whatever is
 * contending for it: the handler still runs through a genuine (very-long-delay, never-fires-on-
 * its-own) `setTimeout` handle first — so a caller's `clearTimeout(id)` on that handle behaves
 * exactly as it would for a real pending timer — but the callback itself is invoked eagerly, so
 * nothing here waits on the wall clock or the timer queue's backlog. Safe here specifically because
 * this test's fakes (`TestConn`/`TestController`) never themselves schedule a timer (no keepalive
 * interval, no real socket) — the only `setTimeout` call in play is the hook's own reconnect
 * scheduling, so firing it eagerly collapses the whole disconnect→reconnect cascade into the SAME
 * synchronous `act()` call that delivers the drop; the test reads `built.length`/`state` right after
 * that call returns, with no polling needed at all. `Object.defineProperty` + restore-the-descriptor
 * in a `finally`, not a bare reassignment, so a thrown assertion inside `fn` can't leave the sped-up
 * clock installed for whatever test/file runs next in this shared process.
 */
async function withFastTimers<T>(fn: () => Promise<T>): Promise<T> {
  const real = globalThis.setTimeout;
  const fast = ((handler: TimerHandler, _timeout?: number, ...args: unknown[]) => {
    const id = real(() => {}, 999_999); // a real, harmless, never-fires-on-its-own handle for `clearTimeout` to target
    if (typeof handler === "function") handler(...args);
    return id;
  }) as unknown as typeof setTimeout;
  Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value: fast });
  try {
    return await fn();
  } finally {
    Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value: real });
  }
}

// ── harness ─────────────────────────────────────────────────────────────────────────────
// `retain: true` here mirrors the real options of both shipped rooms (`useEncounter`,
// `useRemoteRoster`). The `retain`-omitted test below pins the non-retaining default
// separately, against the SAME fixture, so the two contracts can't silently drift; the roster
// room's own opt-in is pinned through the real `useRemoteRoster` further down.
let latestRoom: UseRoomControllerReturn;
function Harness({ depKey, retain }: { depKey: number; retain?: boolean }) {
  const room = useRoomController<TestState, TestCmd, TestController>(factory, [depKey], {
    notConnectedError: "not connected",
    retainStateAcrossReconnect: retain,
  });
  latestRoom = room;
  return null;
}

describe("useRoomController — retained state across a controller swap (Phase 1.1)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    built = [];
    onStatusCalls = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("a REAL reconnect (same deps, socket drop → the hook's own backoff → a fresh controller) retains the last state", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    expect(built.length).toBe(1);

    // Pre-welcome: the honest first-load blank.
    expect(latestRoom.loading).toBe(true);
    expect(latestRoom.state).toBeNull();

    // The server welcomes us with state — the normal first connect.
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 });
    expect(latestRoom.connStatus).toBe("connected");

    // Simulate a genuine transport-level drop exactly like the real `openEncounterConnection`
    // wiring does on the socket's `onclose` — deliver `onStatus("disconnected")` through the SAME
    // callback the hook handed the factory. This is what flips `connStatus`, which is what the
    // hook's own reconnect-backoff effect watches to schedule `reconnectNonce`'s bump — REAL
    // scheduling logic, run with `withFastTimers` active (see its own doc for why firing eagerly is
    // safe here): the disconnect → backoff-effect → `setReconnectNonce` → connect-effect-reruns →
    // fresh-controller-built cascade all lands within this ONE `act()` call, so there is no separate
    // moment to observe "disconnected but not yet reconnecting" as its own tick — the whole point of
    // eager firing is that nothing here waits on wall-clock time to see the reconnect complete.
    await withFastTimers(async () => {
      await act(async () => {
        onStatusCalls[0]!("disconnected");
      });
    });

    // ── The core assertion: a SECOND, fresh, UNWELCOMED controller is now live under the SAME
    // deps — proving a genuine reconnect fired (not just a `connStatus` flag flip) — and retained
    // state survived the whole cascade: this is what stops the board from blanking. ──
    expect(built.length).toBe(2); // a real reconnect swapped in a fresh controller
    expect(latestRoom.loading).toBe(false); // NOT the first-load blank
    expect(latestRoom.state).toEqual({ value: 10 }); // the OLD state, retained — not null
    expect(latestRoom.actorId).toBe("p1"); // and the identity with it: the viewer still controls their units
    expect(latestRoom.connStatus).toBe("connecting"); // the fresh controller hasn't welcomed yet

    // And the new controller's own welcome supersedes it cleanly (a real reconnect completing).
    await act(async () => {
      built[1]!.handle(welcome("p1", 11) as never);
    });
    expect(latestRoom.connStatus).toBe("connected");
    expect(latestRoom.state).toEqual({ value: 11 });
  });

  test("a deps change (a different identity) DISCARDS retained state — never renders the old identity's board", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 }); // encounter #1's board, genuinely loaded

    // Switch to a DIFFERENT identity (e.g. the GM opens a different encounter) — `depKey`
    // changes, so the connect effect's `deps` array changes too, and a fresh controller is
    // built for it (same code path as a reconnect's swap, but under different deps).
    await act(async () => {
      root.render(<Harness depKey={2} retain />);
    });
    expect(built.length).toBe(2); // a fresh controller was built for the new identity

    // The fresh controller for identity #2 has not welcomed yet — this must read exactly like
    // a genuine first load for #2, NEVER encounter #1's retained `{ value: 10 }`. This is the
    // correctness trap: a version that retains across a deps change would fail exactly this
    // assertion (state would wrongly read `{ value: 10 }` under identity #2).
    expect(latestRoom.loading).toBe(true);
    expect(latestRoom.state).toBeNull();
    expect(latestRoom.actorId).toBeNull();

    // And #2's own welcome seeds its own state cleanly, unpolluted by #1's.
    await act(async () => {
      built[1]!.handle(welcome("p2", 99) as never);
    });
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.state).toEqual({ value: 99 });
  });

  // Retention is opt-in, default OFF — this pins the default, against the exact same
  // real-reconnect mechanism the retaining test above drives (no stubbed `reconnectNonce` here
  // either). No shipped room uses the default any more: the roster room opted in with
  // `connection-grace` 1.3, once the app-wide link pill and the write gate made a retained,
  // dropped roster visible and unwritable (see the roster case below).
  test("WITHOUT retention (the default), a real reconnect blanks back to loading, not the old state", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} />); // `retain` omitted — the default, false
    });
    // Pre-welcome, non-retaining `state` is the live controller's raw snapshot — the
    // placeholder sentinel this fixture seeds (`{ value: -1 }`), not `null` (see
    // `useRoomController.ts`'s `state` doc: it never falls back to a retained value in
    // this mode, so there's nothing to make it `null` here beyond "no controller yet").
    expect(latestRoom.loading).toBe(true);
    expect(latestRoom.state).toEqual({ value: -1 });

    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 });
    expect(latestRoom.connStatus).toBe("connected");

    // The same REAL disconnect → backoff → reconnect cascade as the retaining test above —
    // only `retain` differs.
    await withFastTimers(async () => {
      await act(async () => {
        onStatusCalls[0]!("disconnected");
      });
    });

    // ── The core assertion: WITHOUT retention, the fresh (unwelcomed) controller's raw,
    // real-but-meaningless placeholder snapshot leaks straight through as `state` — never
    // the prior `{ value: 10 }` — and `loading` goes back to `true`, exactly like a genuine
    // first load. ──
    expect(built.length).toBe(2); // a real reconnect swapped in a fresh controller
    expect(latestRoom.loading).toBe(true); // back to the honest first-load blank — NOT false
    expect(latestRoom.state).toEqual({ value: -1 }); // the FRESH controller's placeholder — NOT { value: 10 }
    expect(latestRoom.connStatus).toBe("connecting");

    // And the new controller's own welcome lands cleanly, same as always.
    await act(async () => {
      built[1]!.handle(welcome("p1", 11) as never);
    });
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.connStatus).toBe("connected");
    expect(latestRoom.state).toEqual({ value: 11 });
  });

  // ── `linkLost` — the exhausted-budget flag ────────────────────────────────────────────────
  //
  // Why this exists: with retention ON, a room that has given up renders a COMPLETE, plausible,
  // permanently stale board. Showing a "RELINKING…" affordance there is a lie — it will never
  // relink. `linkLost` is what lets COMBAT.app say something terminal instead. The flag is
  // therefore only worth anything if it fires at exactly the right moment, so this test pins
  // BOTH edges: still false while retries remain (otherwise the terminal copy would appear over
  // a board that is about to recover on its own), and true once they're gone.
  test("linkLost stays false while the backoff budget remains and flips true only once it is spent", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });
    expect(latestRoom.linkLost).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 });

    // Each delivered "disconnected" spends exactly one attempt: the backoff effect bumps
    // `reconnectNonce`, the connect effect rebuilds, and the fresh controller reports
    // "connecting" — never welcomed here, so the next delivery spends the next attempt. Drive
    // the budget right up to its edge WITHOUT crossing it.
    for (let attempt = 0; attempt < RECONNECT_MAX_ATTEMPTS; attempt++) {
      await withFastTimers(async () => {
        await act(async () => {
          onStatusCalls[onStatusCalls.length - 1]!("disconnected");
        });
      });
      // The load-bearing half of this test: a room that is STILL RETRYING must not claim the
      // link is lost. If `linkLost` were wired to "disconnected" rather than to the spent
      // budget, this would fail on the very first iteration.
      expect(latestRoom.linkLost).toBe(false);
    }

    // One more drop — now `attemptRef` is at the cap, the effect returns without scheduling,
    // and nothing will ever retry again.
    await withFastTimers(async () => {
      await act(async () => {
        onStatusCalls[onStatusCalls.length - 1]!("disconnected");
      });
    });
    expect(latestRoom.linkLost).toBe(true);
    // The board is still fully renderable — which is exactly why the terminal copy is needed.
    expect(latestRoom.loading).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 });

    // And a welcome (e.g. after a remount) clears it rather than latching forever.
    await act(async () => {
      built[built.length - 1]!.handle(welcome("p1", 12) as never);
    });
    expect(latestRoom.linkLost).toBe(false);
    expect(latestRoom.state).toEqual({ value: 12 });
  });

  // ── The retry never gives up ──────────────────────────────────────────────────────────────
  //
  // A room socket that stops retrying is an UNRECOVERABLE dead end. `/ws/game` at least gives up
  // into a reachable login form and carries an `online`/`visibilitychange` revival; a room socket
  // has neither, and nothing remounts it mid-fight — so a laptop that slept through a turn would
  // come back to a healed session sitting over a board that never reconnects on its own.
  test("retries continue INDEFINITELY past the old give-up point — a new controller is still built", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });

    // Spend the whole automatic budget, plus one more attempt past its end.
    for (let attempt = 0; attempt <= RECONNECT_MAX_ATTEMPTS; attempt++) {
      await withFastTimers(async () => {
        await act(async () => {
          onStatusCalls[onStatusCalls.length - 1]!("disconnected");
        });
      });
    }
    expect(latestRoom.linkLost).toBe(true); // escalated — but NOT stopped
    const builtAtGiveUpPoint = built.length;

    // ── The core assertion: three more drops past the escalation point each still build a
    // FRESH controller. A give-up would freeze this number — the effect returning without
    // scheduling, so nothing ever bumps `reconnectNonce` again. ──
    for (let extra = 0; extra < 3; extra++) {
      await withFastTimers(async () => {
        await act(async () => {
          onStatusCalls[onStatusCalls.length - 1]!("disconnected");
        });
      });
    }
    expect(built.length).toBe(builtAtGiveUpPoint + 3);

    // And it still RECOVERS: a welcome on the newest controller clears everything, with the
    // retained board intact the whole way through.
    await act(async () => {
      built[built.length - 1]!.handle(welcome("p1", 99) as never);
    });
    expect(latestRoom.linkLost).toBe(false);
    expect(latestRoom.connStatus).toBe("connected");
    expect(latestRoom.state).toEqual({ value: 99 });
  });

  // Wake-up revival: the backoff tops out at 15s, so without this a machine returning from sleep
  // sits stale for up to that long before anything tries. Both listeners mean "the environment
  // just changed, try NOW" — and the reset of the attempt budget is the point, since inheriting a
  // 15s tail would defeat the purpose.
  test.each([
    ["online", () => window.dispatchEvent(new Event("online"))],
    ["visibilitychange", () => document.dispatchEvent(new Event("visibilitychange"))],
  ])("a %s wake-up retries IMMEDIATELY instead of waiting out the backoff", async (_name, fire) => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });

    // Drop, and let the hook schedule its retry — but do NOT let that timer fire. The real clock
    // is in play here (no `withFastTimers`), so the pending reconnect is ~1s away and cannot land
    // inside this test's synchronous window. Any new controller from here is the wake-up's doing.
    await act(async () => {
      onStatusCalls[0]!("disconnected");
    });
    const builtBeforeWake = built.length;

    await act(async () => {
      fire();
    });

    // The wake-up bumped the nonce synchronously, so the connect effect has already rebuilt.
    expect(built.length).toBe(builtBeforeWake + 1);
    // The board was never given up on while all this happened.
    expect(latestRoom.state).toEqual({ value: 10 });
  });

  // ── The manual control ────────────────────────────────────────────────────────────────────
  //
  // Automatic retry already recovers on its own, so this is about agency: at the 15s cap a
  // GM is staring at a stale board with no way to say "try now". Two properties are pinned, and
  // the SECOND is the one a naive implementation gets wrong — resetting the attempt budget. Without
  // it, pressing the button and failing leaves the next automatic retry inheriting the 15s tail,
  // i.e. the user is punished for having asked.
  test("reconnect() rebuilds immediately AND resets the backoff, so a failed manual try isn't penalised", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });

    // Burn the whole automatic budget so any further AUTOMATIC retry would be at the 15s cap.
    for (let attempt = 0; attempt <= RECONNECT_MAX_ATTEMPTS; attempt++) {
      await withFastTimers(async () => {
        await act(async () => {
          onStatusCalls[onStatusCalls.length - 1]!("disconnected");
        });
      });
    }
    expect(latestRoom.linkLost).toBe(true);
    const builtBeforePress = built.length;

    // Press it. No `withFastTimers` — a manual reconnect must not wait on ANY timer, so if this
    // needed the backoff to elapse the assertion below would fail on the real clock.
    await act(async () => {
      latestRoom.reconnect();
    });
    expect(built.length).toBe(builtBeforePress + 1);

    // The budget reset: the very next automatic retry is attempt 0 (~1s), not the 15s cap. Read it
    // through observable behaviour rather than poking `attemptRef` — a drop now must schedule a
    // retry that fires, which under `withFastTimers` it does regardless of delay, so instead assert
    // the honest consequence: the room is still actively retrying and still holding the board.
    await withFastTimers(async () => {
      await act(async () => {
        onStatusCalls[onStatusCalls.length - 1]!("disconnected");
      });
    });
    // linkLost cleared by the manual press's fresh budget, and NOT immediately re-escalated —
    // one post-press drop is attempt 1 of 6, not the cap.
    expect(latestRoom.linkLost).toBe(false);
    expect(latestRoom.state).toEqual({ value: 10 }); // board retained throughout

    // And it recovers.
    await act(async () => {
      built[built.length - 1]!.handle(welcome("p1", 77) as never);
    });
    expect(latestRoom.connStatus).toBe("connected");
    expect(latestRoom.state).toEqual({ value: 77 });
  });

  // ── The write gate (connection-grace 2.1) ─────────────────────────────────────────────────
  //
  // Between a close and the reconnect, the OLD controller is still in place and still holds `you`,
  // so an ungated `dispatch` applies optimistically and sends into the dead socket; the reconnect
  // then builds a fresh controller, the unacked queue goes with the old one, and the change snaps
  // back. A lost action with no feedback. The gate refuses it up front instead.
  test("a dispatch in the backoff window is refused with the link-down note and never applied or sent", async () => {
    await act(async () => {
      root.render(<Harness depKey={1} retain />);
    });
    await act(async () => {
      built[0]!.handle(welcome("p1", 10) as never);
    });
    const conn = (built[0] as unknown as { conn: TestConn }).conn;
    // Witness the ungated path first: while connected, the same dispatch IS sent.
    let result: ReturnType<UseRoomControllerReturn["dispatch"]> | undefined;
    await act(async () => {
      result = latestRoom.dispatch({ type: "noop" });
    });
    expect(result!.ok).toBe(true);
    const sentWhileLive = conn.sent.length;
    expect(sentWhileLive).toBeGreaterThan(0);

    // Drop — on the REAL clock, so the reconnect is ~1s away and the old controller is still the
    // live one for everything below (the backoff window).
    await act(async () => {
      onStatusCalls[0]!("disconnected");
    });
    expect(built.length).toBe(1);
    expect(latestRoom.isLive()).toBe(false);

    await act(async () => {
      result = latestRoom.dispatch({ type: "noop" });
    });
    expect(result).toEqual({ ok: false, error: LINK_DOWN_NOTE });
    expect(latestRoom.undo()).toBe(false);
    expect(latestRoom.redo()).toBe(false);
    // ── The core assertion: nothing left for the dead socket. ──
    expect(conn.sent.length).toBe(sentWhileLive);
    expect(latestRoom.state).toEqual({ value: 10 });

    // And the reconnect carries nothing across either: the fresh controller's socket sends only
    // what IT is asked to send after its own welcome.
    await withFastTimers(async () => {
      await act(async () => {
        latestRoom.reconnect();
      });
    });
    const fresh = built[built.length - 1]!;
    await act(async () => {
      fresh.handle(welcome("p1", 10) as never);
    });
    expect((fresh as unknown as { conn: TestConn }).conn.sent).toEqual([]);
    expect(latestRoom.isLive()).toBe(true);
  });

  // The roster room's real opt-in (connection-grace 1.3), through the real `useRemoteRoster` with
  // an injected connection: a `/ws/roster` drop keeps the desktop's roster, instead of blanking
  // `GmDesktop`/`PlayerLanding` back to their "Linking to the omninet…" card.
  test("the roster room retains its state across a reconnect — loading stays false", async () => {
    const compendium = loadCoreCompendium();
    const rosterBuilt: RemoteRosterController[] = [];
    const rosterStatus: Array<(s: ConnStatus) => void> = [];
    const connect = (c: typeof compendium, onStatus: (s: ConnStatus) => void) => {
      const conn: RosterConnection = { send: () => {}, close: () => {}, token: "tok" };
      const controller = new RemoteRosterController(c, conn);
      rosterBuilt.push(controller);
      rosterStatus.push(onStatus);
      return { controller, close: () => {} };
    };
    let latestRoster: ReturnType<typeof useRemoteRoster> | undefined;
    function RosterHarness() {
      latestRoster = useRemoteRoster(compendium, { connect });
      return null;
    }
    await act(async () => {
      root.render(<RosterHarness />);
    });
    await act(async () => {
      rosterBuilt[0]!.onMessage(encode({ type: "roster_welcome", protocol: 1, you: { id: "p1", name: "P1" }, state: emptyRoster(), packs: [] }));
    });
    expect(latestRoster!.loading).toBe(false);
    const before = latestRoster!.state;

    await withFastTimers(async () => {
      await act(async () => {
        rosterStatus[0]!("disconnected");
      });
    });
    expect(rosterBuilt.length).toBe(2); // a real reconnect built a fresh, unwelcomed controller
    expect(latestRoster!.connStatus).toBe("connecting");
    // ── The core assertion: still loaded, still the last WELCOMED roster object — not the fresh
    // controller's own (equal-looking, distinct) `emptyRoster()` placeholder. ──
    expect(latestRoster!.loading).toBe(false);
    expect(latestRoster!.state).toBe(before);
    expect(latestRoster!.state).not.toBe(rosterBuilt[1]!.getSnapshot().state);
  });

  // useEncounter's own sends go to the controller directly, so the room's dispatch gate does not
  // cover them: intents, moves and prompt answers are gated in `useEncounter` on the same live read,
  // and each refusal raises the local link-down rejection the board's toast and ghost snap-back read.
  test("useEncounter refuses intents, moves and decision answers while down, and raises the link rejection", async () => {
    const compendium = loadCoreCompendium();
    const sent: string[] = [];
    const encStatus: Array<(s: ConnStatus) => void> = [];
    const encBuilt: RemoteEncounterController[] = [];
    const connect = (encounterId: string, onStatus: (s: ConnStatus) => void) => {
      const conn: EncounterConnection = { send: (d) => sent.push(d), close: () => {}, token: "tok" };
      const controller = new RemoteEncounterController(encounterId, conn);
      encBuilt.push(controller);
      encStatus.push(onStatus);
      return { controller, close: () => {} };
    };
    let enc: ReturnType<typeof useEncounter> | undefined;
    function EncHarness() {
      enc = useEncounter(compendium, "enc-1", { connect });
      return null;
    }
    await act(async () => {
      root.render(<EncHarness />);
    });
    await act(async () => {
      encBuilt[0]!.onMessage(
        encode({ type: "encounter_welcome", protocol: 1, you: { id: "p1", name: "P1" }, encounterId: "enc-1", state: emptyEncounter("enc-1", "Fight"), packs: [] }),
      );
    });
    expect(enc!.connStatus).toBe("connected");
    expect(enc!.rejection).toBeNull();

    await act(async () => {
      encStatus[0]!("disconnected"); // real clock: the reconnect stays pending
    });
    const sentBefore = sent.length;
    let intent = true;
    let decision = "";
    let move: ReturnType<ReturnType<typeof useEncounter>["dispatchMove"]> | undefined;
    await act(async () => {
      intent = enc!.sendIntent({ type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 0 } as never);
      decision = enc!.answerDecision("brace:x", "brace");
      move = enc!.dispatchMove("atk", squareCell(1, 1));
    });
    expect(intent).toBe(false);
    expect(decision).toBe("offline");
    expect(move).toEqual({ ok: false, error: LINK_DOWN_NOTE });
    expect(sent.length).toBe(sentBefore);
    expect(enc!.rejection?.category).toBe("link");
    expect(enc!.rejection?.reason).toBe(LINK_DOWN_NOTE);
    expect(enc!.rejection!.seq).toBeLessThan(0);
  });

  // connection-grace 2.5: the encounter room's identity survives a SESSION reclaim. `useEncounter`'s
  // deps are `[compendium, encounterId, url, token, connect]`, and the session's `token` is what
  // changes if anything does: the server echoes the same reclaim token (`gameRoom.test.ts`, "a second
  // socket with it reclaims … same token echoed back"), so the deps stay equal and the board is kept.
  // This pins the consequence: an equal token after a reclaim builds nothing and keeps the board; a
  // re-minted token would be a new identity, rebuilding the room and blanking to its first load.
  test("a session reclaim that keeps the token keeps the encounter room; a re-minted token would reset it", async () => {
    const compendium = loadCoreCompendium();
    const encBuilt: RemoteEncounterController[] = [];
    const connect = (encounterId: string) => {
      const conn: EncounterConnection = { send: () => {}, close: () => {}, token: "tok" };
      const controller = new RemoteEncounterController(encounterId, conn);
      encBuilt.push(controller);
      return { controller, close: () => {} };
    };
    let enc: ReturnType<typeof useEncounter> | undefined;
    function EncHarness({ token }: { token: string }) {
      enc = useEncounter(compendium, "enc-1", { token, connect });
      return null;
    }
    await act(async () => {
      root.render(<EncHarness token={"tok-" + "1"} />);
    });
    await act(async () => {
      encBuilt[0]!.onMessage(
        encode({ type: "encounter_welcome", protocol: 1, you: { id: "p1", name: "P1" }, encounterId: "enc-1", state: emptyEncounter("enc-1", "Fight"), packs: [] }),
      );
    });
    const board = enc!.state;

    // The session dropped and reclaimed: a fresh string, equal value.
    await act(async () => {
      root.render(<EncHarness token={["tok", "1"].join("-")} />);
    });
    expect(encBuilt.length).toBe(1);
    expect(enc!.loading).toBe(false);
    expect(enc!.state).toBe(board);

    // The trap this pins: a re-minted token is a new identity.
    await act(async () => {
      root.render(<EncHarness token="tok-2" />);
    });
    expect(encBuilt.length).toBe(2);
    expect(enc!.loading).toBe(true);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
