/**
 * Unit proofs for the two room-socket liveness primitives (`roomWs.ts`).
 *
 * These exist because both primitives fail SILENTLY when they regress: a keepalive that
 * stops sending doesn't throw, it just lets the socket go quiet until something mid-route
 * evicts it a minute later; a backoff that loses its cap doesn't throw either, it just
 * makes a dropped player wait longer and longer for a reconnect nobody is watching. So the
 * timing contract is pinned here rather than left to the integration tiers, which can only
 * observe the *effects* of these on a healthy localhost socket that never drops.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { decode } from "@lancer-vtt/shared";
import { startKeepalive, reconnectDelayMs, RECONNECT_MAX_ATTEMPTS, KEEPALIVE_MS, DEAD_PATH_MS } from "./roomWs";

/** The two `readyState` values the keepalive branches on (the DOM WebSocket constants). */
const OPEN = 1;
const CLOSED = 3;

type FakeSocket = {
  readyState: number;
  sent: string[];
  closed: boolean;
  send: (d: string) => void;
  close: () => void;
  addEventListener: (type: string, fn: () => void) => void;
  removeEventListener: (type: string, fn: () => void) => void;
  /** Test-only: deliver an inbound frame to the keepalive's message listener. */
  receive: () => void;
};

/** A stand-in socket that records what the keepalive sent, with a settable `readyState`. */
function fakeSocket(readyState: number = OPEN): FakeSocket {
  const sent: string[] = [];
  const listeners = new Set<() => void>();
  const ws: FakeSocket = {
    readyState,
    sent,
    closed: false,
    send: (d: string) => sent.push(d),
    close: () => {
      ws.closed = true;
    },
    addEventListener: (type, fn) => {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener: (type, fn) => {
      if (type === "message") listeners.delete(fn);
    },
    receive: () => {
      for (const fn of listeners) fn();
    },
  };
  return ws;
}

/**
 * Run `startKeepalive` against a fake socket for exactly `ticks` intervals of `intervalMs`, on
 * fake timers. Real timers made the ping count depend on the event loop: under a loaded full
 * suite, `setInterval` callbacks coalesced and three real 20ms intervals delivered one ping.
 */
function runTicks(ws: ReturnType<typeof fakeSocket>, intervalMs: number, ticks: number): () => void {
  const stop = startKeepalive(ws as unknown as WebSocket, { intervalMs });
  jest.advanceTimersByTime(intervalMs * ticks);
  return stop;
}

describe("startKeepalive", () => {
  // Fake timers are process-wide in a shard, so every test restores the real ones.
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("sends a well-formed `ping` on every interval while the socket is OPEN", () => {
    const ws = fakeSocket(OPEN);
    const stop = runTicks(ws, 20, 3);
    stop();
    // Three intervals elapsed, so three pings — the point is that it keeps firing, not
    // that it fired once (a one-shot keepalive would leave the socket idle from then on).
    expect(ws.sent.length).toBe(3);
    // Every frame must be the real protocol `ping` the rooms answer, carrying a client clock.
    for (const raw of ws.sent) {
      const msg = decode<{ type: string; t: number }>(raw);
      expect(msg.type).toBe("ping");
      expect(typeof msg.t).toBe("number");
      expect(msg.t).toBeGreaterThan(0);
    }
  });

  test("stops sending once stopped — a retired socket must not keep a timer alive", () => {
    const ws = fakeSocket(OPEN);
    const stop = runTicks(ws, 20, 2);
    stop();
    expect(ws.sent.length).toBe(2); // it was firing, so the silence below is the stop's doing
    jest.advanceTimersByTime(20 * 3);
    expect(ws.sent.length).toBe(2); // not one more frame after the stop
  });

  test("stop() is idempotent — the owner and the close handler both call it", () => {
    const ws = fakeSocket(OPEN);
    const stop = startKeepalive(ws as unknown as WebSocket, { intervalMs: 20 });
    stop();
    expect(() => stop()).not.toThrow();
  });

  test("never sends on a socket that isn't OPEN (sending on a CONNECTING socket throws)", () => {
    const ws = fakeSocket(CLOSED);
    const stop = runTicks(ws, 20, 3);
    stop();
    expect(ws.sent).toEqual([]);
  });

  test("the default interval leaves real headroom under the ~60s idle cutoff measured live", () => {
    // Not a style preference: an idle socket to the live deployment died at 60.4s, three
    // runs out of three. A default at or above that cutoff would be a keepalive that
    // reliably arrives too late, and nothing else in the suite would notice.
    expect(KEEPALIVE_MS).toBeLessThan(30_000);
  });
});

describe("startKeepalive — a dead path is noticed without waiting for TCP (connection-grace 3.1)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("inbound silence past DEAD_PATH_MS closes the socket and calls onDead exactly once", () => {
    const ws = fakeSocket(OPEN);
    let dead = 0;
    const stop = startKeepalive(ws as unknown as WebSocket, { onDead: () => (dead += 1) });
    jest.advanceTimersByTime(DEAD_PATH_MS - 5_000);
    expect(dead).toBe(0);
    jest.advanceTimersByTime(10_000);
    expect(dead).toBe(1);
    expect(ws.closed).toBe(true);
    jest.advanceTimersByTime(DEAD_PATH_MS * 2);
    expect(dead).toBe(1); // stopped with it: no second call, no more pings
    stop();
  });

  test("a live socket (the server's pongs arriving) is never declared dead", () => {
    const ws = fakeSocket(OPEN);
    let dead = 0;
    const stop = startKeepalive(ws as unknown as WebSocket, { onDead: () => (dead += 1) });
    for (let i = 0; i < 10; i++) {
      jest.advanceTimersByTime(KEEPALIVE_MS);
      ws.receive(); // the pong
    }
    expect(dead).toBe(0);
    expect(ws.closed).toBe(false);
    stop();
  });

  test("a stopped keepalive never declares its retired socket dead", () => {
    const ws = fakeSocket(OPEN);
    let dead = 0;
    const stop = startKeepalive(ws as unknown as WebSocket, { onDead: () => (dead += 1) });
    stop();
    jest.advanceTimersByTime(DEAD_PATH_MS * 2);
    expect(dead).toBe(0);
  });
});

describe("reconnectDelayMs", () => {
  test("grows with each attempt and caps, so a long outage doesn't stretch to minutes", () => {
    // Jitter is ±20%, so compare against the jitter-free bounds rather than exact values.
    const lo = (base: number) => base * 0.8 - 1;
    const hi = (base: number) => base * 1.2 + 1;
    for (const [attempt, base] of [[0, 1000], [1, 2000], [2, 4000], [3, 8000]] as const) {
      const d = reconnectDelayMs(attempt);
      expect(d).toBeGreaterThanOrEqual(lo(base));
      expect(d).toBeLessThanOrEqual(hi(base));
    }
    // Capped past the knee — attempt 8 would be 256s uncapped.
    for (const attempt of [4, 5, 8, 20]) {
      expect(reconnectDelayMs(attempt)).toBeLessThanOrEqual(hi(15_000));
    }
  });

  test("the first retry is fast — a player who drops mid-turn comes back in about a second", () => {
    expect(reconnectDelayMs(0)).toBeLessThanOrEqual(1_300);
  });

  test("is jittered, so a server restart doesn't bring every client back in lockstep", () => {
    const samples = new Set(Array.from({ length: 40 }, () => reconnectDelayMs(3)));
    // A fixed schedule would collapse to a single value; jitter spreads it.
    expect(samples.size).toBeGreaterThan(1);
  });

  test("the full attempt budget is a bounded wait, not an unbounded spinner", () => {
    let worst = 0;
    for (let i = 0; i < RECONNECT_MAX_ATTEMPTS; i++) worst += 15_000 * 1.2 + 1;
    expect(worst).toBeLessThan(120_000); // give up and surface the login well inside two minutes
  });

  test("the e2e time-scale knob is inert unless set, and scales the whole schedule when it is", () => {
    // Production never sets it: the unscaled schedule is what every test above pinned.
    expect(globalThis.__reconnectTimeScale).toBeUndefined();
    globalThis.__reconnectTimeScale = 0.01;
    const scaled = [0, 3, 6].map((attempt) => reconnectDelayMs(attempt));
    globalThis.__reconnectTimeScale = undefined;
    expect(scaled[0]).toBeLessThanOrEqual(1_000 * 1.2 * 0.01 + 1);
    expect(scaled[1]).toBeLessThanOrEqual(8_000 * 1.2 * 0.01 + 1);
    expect(scaled[2]).toBeGreaterThanOrEqual(15_000 * 0.8 * 0.01 - 1);
    expect(scaled[2]).toBeLessThanOrEqual(15_000 * 1.2 * 0.01 + 1);
    // Cleared again, the next delay is back on the real clock.
    expect(reconnectDelayMs(6)).toBeGreaterThanOrEqual(15_000 * 0.8 - 1);
  });
});
