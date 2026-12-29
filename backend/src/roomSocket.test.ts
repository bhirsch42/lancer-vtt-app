/**
 * `roomSocketFor` — the one ws send site, and specifically its **drop branch**.
 *
 * The defect this pins: Bun's `send()` returns `0` when it drops a frame past the
 * per-socket backpressure limit, the socket stays OPEN, and nothing else is raised. Hono's
 * `WSContext.send` returns `undefined`, so the pre-fix wrapper — a bare
 * `{ send: (data) => ws.send(data) }` — could not see it. Every test below drives a FAKE
 * raw socket (no real ws, no server): the return code is the whole input surface, so the
 * branch is exercised directly instead of through a stalled-reader wire test.
 *
 * The close is asserted **after a microtask**, and that is load-bearing, not incidental —
 * see the `defers the close` test.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { roomSocketFor, type RawServerSocket, type WsContextLike } from "./roomSocket";

const OPEN = 1;
const CLOSING = 2;

type Fake = {
  ws: WsContextLike;
  /** Frames handed to Hono's `WSContext.send` (the no-raw fallback path). */
  contextSends: string[];
  /** Frames handed to the raw Bun socket. */
  rawSends: string[];
  closes: Array<{ code?: number; reason?: string }>;
  contextCloses: number;
};

/** A `WSContext` + `raw` pair whose `send` return code and `readyState` the test dictates. */
function fakeSocket(opts: { returns?: number; readyState?: number; withRaw?: boolean }): Fake {
  const fake: Fake = { ws: undefined as never, contextSends: [], rawSends: [], closes: [], contextCloses: 0 };
  const raw: RawServerSocket = {
    send(data) {
      fake.rawSends.push(data);
      return opts.returns ?? data.length;
    },
    close(code, reason) {
      fake.closes.push({ code, reason });
    },
    readyState: opts.readyState ?? OPEN,
    getBufferedAmount: () => 16 * 1024 * 1024,
  };
  fake.ws = {
    send(data) {
      fake.contextSends.push(data);
    },
    close(code, reason) {
      fake.contextCloses += 1;
      fake.closes.push({ code, reason });
    },
    raw: opts.withRaw === false ? undefined : raw,
  };
  return fake;
}

/** Run pending microtasks — the wrapper defers its close into one on purpose. */
const flushMicrotasks = (): Promise<void> => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("roomSocketFor", () => {
  test("a delivered frame (send > 0) is silent — no log, no close", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ returns: 42 });
      roomSocketFor(fake.ws, "encounter", () => "gm").send("hello");
      await flushMicrotasks();
      expect(fake.rawSends).toEqual(["hello"]);
      expect(error).not.toHaveBeenCalled();
      expect(fake.closes).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a QUEUED frame (send === -1) is silent — backpressure that self-heals is not an error", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ returns: -1 });
      roomSocketFor(fake.ws, "encounter", () => "gm").send("queued");
      await flushMicrotasks();
      expect(fake.rawSends).toEqual(["queued"]);
      expect(error).not.toHaveBeenCalled();
      expect(fake.closes).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  // THE RED. Pre-fix this fails on both assertions: the wrapper ignored the return code,
  // so a dropped frame produced no log and no close and the client kept a live socket it
  // was silently missing frames on.
  test("a DROPPED frame (send === 0, socket still OPEN) is loud — logs and closes", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ returns: 0, readyState: OPEN });
      roomSocketFor(fake.ws, "encounter", () => "gm").send("lost");
      await flushMicrotasks();
      expect(error).toHaveBeenCalledTimes(1);
      const line = String(error.mock.calls[0]?.[0] ?? "");
      expect(line).toContain("encounter");
      expect(line).toContain("gm");
      expect(fake.closes).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  // False-positive guard: `send` also returns 0 on a CLOSING/CLOSED socket. That is not a
  // backpressure drop, and the log line must not claim it is.
  test("send === 0 on a CLOSING socket is not reported as a backpressure drop", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ returns: 0, readyState: CLOSING });
      roomSocketFor(fake.ws, "encounter", () => "gm").send("too late");
      await flushMicrotasks();
      expect(error).not.toHaveBeenCalled();
      expect(fake.closes).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  /**
   * Bun runs a `ServerWebSocket`'s `close` handler **SYNCHRONOUSLY** — measured, not
   * assumed (the project tracker's design had assumed the opposite). A room's `sendAll`
   * iterates a `Set<RoomSocket>` and the close handler re-enters `leave`, which mutates
   * that set AND `CommandRoom`'s parallel `watermarks` map. Closing inline would therefore
   * mutate both mid-iteration, so the close is deferred out of the fan-out frame.
   */
  test("defers the close out of the caller's frame so a fan-out loop can finish", () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ returns: 0, readyState: OPEN });
      roomSocketFor(fake.ws, "encounter", () => "gm").send("lost");
      expect(fake.closes).toEqual([]); // still nothing, synchronously after send returned
    } finally {
      error.mockRestore();
    }
  });

  test("with no raw (Hono types it optional) it degrades to a plain context send", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = fakeSocket({ withRaw: false });
      roomSocketFor(fake.ws, "presence").send("plain");
      await flushMicrotasks();
      expect(fake.contextSends).toEqual(["plain"]);
      expect(error).not.toHaveBeenCalled();
      expect(fake.closes).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("close() evicts through the context (the GameRoom kick path)", () => {
    const fake = fakeSocket({});
    roomSocketFor(fake.ws, "game", () => "gm").close();
    expect(fake.contextCloses).toBe(1);
  });
});
