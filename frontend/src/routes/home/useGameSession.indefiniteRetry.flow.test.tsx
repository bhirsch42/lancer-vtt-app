/**
 * Proves `useGameSession`'s `scheduleReconnect` (the `/ws/game` login socket) directly against the
 * REAL hook. Sibling to `useGameSession.kickReason.flow.test.tsx` in this same directory (read that
 * one first for the harness shape — the fake `fetch`/`WebSocket` and the happy-DOM registrator
 * discipline). **It lives under `frontend/src/routes/home/` and NOT `frontend/src/lib/game/` on
 * purpose:** a happy-DOM registrator anywhere under `lib/` poisons every real-ws integration test
 * that runs later in the same `bun test` process shard.
 *
 * **Reconnect never gives up.** A retry cap that flipped `setReclaiming(false)` would let
 * `RequireAuth.tsx` fall through to `<Navigate to="/login" />`, unmounting the stage's COMBAT.app and
 * destroying Pixi's renderer/WebGL context/shaders — the exact teardown the reconnect path exists
 * to prevent. So there is no give-up block; only the backoff *exponent* is clamped at the cap, so
 * an overnight tab doesn't drift `2 ** n`.
 *
 * Two properties, both load-bearing — the second is what makes the first safe:
 *  1. Consecutive TRANSPORT drops (a socket closing with no `game_reject`) retry indefinitely: the
 *     hook keeps opening fresh sockets and `reclaiming` never flips false.
 *  2. A genuine auth failure (`game_reject{reason:"bad_token"}`) still ABANDONS — no further
 *     sockets, `reclaiming` goes false so the gate can legitimately fall through to `/login`.
 *     This is the guard that proves (1) didn't break login: only `abandonedRef` short-circuits
 *     `scheduleReconnect`, and only a real reject/kick sets it.
 *
 * **The real path IS driven, but not on the real clock** — `withFastTimers` below, shared with
 * `useRoomController.reconnectRetention.flow.test.tsx`. A synchronous `setTimeout` stub is safe
 * here specifically because this file's fakes never schedule a `setTimeout` themselves:
 * `startKeepalive` uses `setInterval` (untouched by the stub) and is never even started in the
 * transport-drop loop, since those sockets are never `open()`ed.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, a whole `bun test` shard is ONE process, and a
// second unconditional `.register()` throws — so guard on `isRegistered`. An unpaired registration
// hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs after this one, which
// reds any test that re-serves the backend through `Bun.serve`. `GmSlots.flow.test.tsx`'s header
// carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  GAME_SLOTS_PATH,
  GAME_LOGIN_PATH,
  PROTOCOL_VERSION,
  encode,
  type SlotListResponse,
  type GameLoginResponse,
  type GameLoginErrorResponse,
  type GameServerMessage,
} from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";

// Deferred: react + react-dom/client + the hook (which imports react) must load AFTER
// `GlobalRegistrator.register()` runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useGameSession } = await import("../../lib/game/useGameSession");
const { RECONNECT_MAX_ATTEMPTS } = await import("../../lib/roomWs");
const { tokenKey } = await import("../../lib/game/sessionKeys");
type UseGameSessionReturn = ReturnType<typeof useGameSession>;

const GAME_NAME = "Test Game";

// ── fetch fake ──────────────────────────────────────────────────────────────────────────
let slotListBody: SlotListResponse = { gameName: GAME_NAME, slots: [], passwordRequired: false };
let loginOutcome: () => { status: number; body: GameLoginResponse | GameLoginErrorResponse } = () => ({
  status: 200,
  body: { token: "tok-1", slotId: "gm", role: "gm" },
});

const realFetch = globalThis.fetch;

function installFetchFake(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    if (url === GAME_SLOTS_PATH && method === "GET") {
      return new Response(JSON.stringify(slotListBody), { status: 200 });
    }
    if (url === GAME_LOGIN_PATH && method === "POST") {
      const { status, body } = loginOutcome();
      return new Response(JSON.stringify(body), { status });
    }
    throw new Error(`useGameSession.indefiniteRetry.flow.test: unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
}

// ── WebSocket fake ──────────────────────────────────────────────────────────────────────
// Minimal — the hook only ever assigns `onopen`/`onclose`/`onerror`/`onmessage` (never
// `addEventListener`) and reads `readyState` against the constructor's static OPEN/
// CONNECTING, so that's all this needs to support.
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((evt: { data: string }) => void) | null = null;
  readonly sent: string[] = [];
  constructor(readonly url: string) {
    fakeSockets.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  // `startKeepalive` listens for inbound frames to notice a dead path; nothing here needs to drive it.
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
  /** Test-only: flip to OPEN and fire the handler the hook installed. */
  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  /** Test-only: deliver a server message exactly as the real socket would decode it. */
  receive(msg: GameServerMessage): void {
    this.onmessage?.({ data: encode(msg) });
  }
  /**
   * Test-only: simulate the TRANSPORT itself dropping — a NAT eviction, a sleeping laptop's
   * wifi, a server restart — as distinct from the hook's own `detachSocket` calling `close()`
   * (which the real `onclose` assignment is already cleared before, by design: see
   * `detachSocket` in `useGameSession.ts`). A real dropped socket fires its `close` EVENT,
   * i.e. invokes whatever handler is currently assigned — so this calls `onclose` directly,
   * exactly like `receive` calls `onmessage` directly.
   */
  dropTransport(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}
let fakeSockets: FakeWebSocket[] = [];
const RealWebSocket = globalThis.WebSocket;

installFetchFake();
(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;

afterAll(() => {
  globalThis.fetch = realFetch;
  (globalThis as { WebSocket: unknown }).WebSocket = RealWebSocket;
});

/**
 * Run `fn` with every `setTimeout` firing its handler IMMEDIATELY and SYNCHRONOUSLY, instead of
 * deferring it to a real macrotask. Copied verbatim (module-scope only, no shared import — the
 * repo has no shared test-utils home for this yet) from
 * `useRoomController.reconnectRetention.flow.test.tsx`'s `withFastTimers`; see that file's own
 * doc for the full "why a real `setTimeout` measured >15s under this workspace's concurrent-agent
 * load" rationale. `Object.defineProperty` + restore-the-descriptor, not a bare reassignment, so a
 * thrown assertion inside `fn` can't leave the sped-up clock installed for whatever test/file runs
 * next in this shared process. Safe here specifically because this file's fakes never themselves
 * schedule a `setTimeout` (`startKeepalive` uses `setInterval`, untouched by this stub, and is only
 * ever started by a socket this file calls `.open()` on — the transport-drop loop below never does).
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
let latestSession: UseGameSessionReturn;
function Harness() {
  const session = useGameSession();
  latestSession = session;
  return null;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("useGameSession — indefinite reconnect vs. genuine abandon (Phase 2.1)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fakeSockets = [];
    slotListBody = { gameName: GAME_NAME, slots: [], passwordRequired: false };
    loginOutcome = () => ({ status: 200, body: { token: "tok-1", slotId: "gm", role: "gm" } });
    localStorage.clear();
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

  async function mountAndSettle(): Promise<void> {
    await act(async () => {
      root.render(<Harness />);
    });
    await act(async () => {
      await flush();
    });
  }

  /** Drive the hook to `"authenticated"` as the GM, mirroring the real welcome round-trip. */
  async function authenticate(): Promise<void> {
    await mountAndSettle();
    await act(async () => {
      latestSession.joinAsGm("hostkey");
      await flush();
    });
    const ws = fakeSockets.at(-1)!;
    await act(async () => {
      ws.open();
      await flush();
    });
    await act(async () => {
      ws.receive({
        type: "game_welcome",
        protocol: PROTOCOL_VERSION,
        slotId: "gm",
        role: "gm",
        token: "tok-1",
        state: { slots: {}, tableScene: { kind: "narrative" }, passwordSet: false },
        viewState: null,
        feed: [],
      });
      await flush();
    });
    expect(latestSession.status).toBe("authenticated");
  }

  test("consecutive transport drops retry PAST the old give-up point, and reclaiming never flips false", async () => {
    await authenticate();

    // Drive one MORE than the old cap's worth of consecutive transport-level closes — no
    // `game_reject` involved, purely "the socket died." Each iteration never `open()`s the
    // fresh socket the reconnect built, so the NEXT drop is a genuine transport failure again,
    // not a welcomed-then-dropped session.
    for (let attempt = 0; attempt < RECONNECT_MAX_ATTEMPTS; attempt++) {
      const ws = fakeSockets.at(-1)!;
      const before = fakeSockets.length;
      await withFastTimers(async () => {
        await act(async () => {
          ws.dropTransport();
        });
      });
      expect(fakeSockets.length).toBe(before + 1); // a fresh socket was built for this attempt
      // The load-bearing half: still holding the reconnecting state, never bounced to "gave up."
      expect(latestSession.reclaiming).toBe(true);
    }
    const countAtOldCap = fakeSockets.length;

    // ── The core assertion: THREE MORE drops past the point the old code would have called
    // `setReclaiming(false)` and stopped. A count that keeps rising is the only thing that
    // distinguishes "still retrying" from "gave up" — `> 0` alone would pass even frozen. ──
    for (let extra = 0; extra < 3; extra++) {
      const ws = fakeSockets.at(-1)!;
      await withFastTimers(async () => {
        await act(async () => {
          ws.dropTransport();
        });
      });
      expect(latestSession.reclaiming).toBe(true); // still never false, this far past the old cap
    }
    expect(fakeSockets.length).toBe(countAtOldCap + 3); // kept climbing — not frozen at the old cap
    expect(latestSession.status).not.toBe("kicked");
    expect(latestSession.status).not.toBe("rejected");
  });

  test("a genuine game_reject{bad_token} still abandons — no further sockets, reclaiming goes false", async () => {
    await authenticate();
    const ws = fakeSockets.at(-1)!;
    const socketsBefore = fakeSockets.length;

    // Mirror the real server exactly (`backend/src/index.ts`'s ws-game handler: `ws.send(...
    // game_reject...); ws.close();`) — the reject message is followed by the transport
    // itself closing, which is what would normally invoke `scheduleReconnect` via `onclose`.
    await withFastTimers(async () => {
      await act(async () => {
        ws.receive({ type: "game_reject", reason: "bad_token" });
        await flush();
        ws.dropTransport();
      });
    });

    // ── The abandon fired: settled to "rejected" and dropped the reconnecting state so the
    // gate can legitimately fall through to `/login`. ──
    expect(latestSession.status).toBe("rejected");
    expect(latestSession.reclaiming).toBe(false);
    expect(fakeSockets.length).toBe(socketsBefore); // no further socket, even after the transport close
  });

  // `bad_token` is NOT a clean isolation of `abandonedRef` alone: the handler ALSO clears
  // `tokenRef.current` to `null` on that specific reason (see the doc on `scheduleReconnect`:
  // "early-returns on BOTH"), and `scheduleReconnect`'s `token === null` check independently
  // halts the retry — so the test above stays GREEN even with `abandonedRef.current = true`
  // deleted from the `game_reject` handler (verified by hand: deleting just that line and
  // re-running the test above leaves it passing, because the null-token guard alone still
  // suppresses the reconnect). That redundancy is intentional belt-and-suspenders for
  // `bad_token` specifically, but it means the test above cannot, on its own, tell a broken
  // `abandonedRef` from a working one.
  //
  // This test isolates `abandonedRef` as the ONLY guard: `bad_host_key` is a genuine credential
  // rejection (today only reachable via `POST /api/game/login`'s 401 in the real app, not the ws
  // `game_reject` path per the doc on `GameRejectMessage` — but the hook's `game_reject` handling
  // is generic over every `GameRejectReason`, and this proves that generic handling doesn't rely
  // on the token-clearing side effect that happens to be bundled with `bad_token`), so `tokenRef`
  // stays populated (`"tok-1"`) through the reject — if `abandonedRef` weren't set, `scheduleReconnect`
  // would find a non-null token and retry for real.
  test("a genuine credential reject that does NOT clear the token still abandons via abandonedRef alone", async () => {
    await authenticate();
    const ws = fakeSockets.at(-1)!;
    const socketsBefore = fakeSockets.length;

    await withFastTimers(async () => {
      await act(async () => {
        ws.receive({ type: "game_reject", reason: "bad_host_key" });
        await flush();
        ws.dropTransport(); // same real-server shape as the bad_token case above
      });
    });

    expect(latestSession.status).toBe("rejected");
    expect(latestSession.reclaiming).toBe(false);
    // ── The core assertion: no new socket, even though the token was NEVER cleared for this
    // reason — the only thing stopping the retry is `abandonedRef`. ──
    expect(fakeSockets.length).toBe(socketsBefore);
  });

  // ── linkDown / linkStale / reconnect (connection-grace 1.1) ─────────────────────────────────
  //
  // `RequireAuth` keeps the surface mounted while `linkDown`, so the flag has to be exactly "a
  // session this page welcomed is reclaiming after a transport close": true through the drop with
  // identity untouched, and false for every auth loss (which must still leave the surface).
  const welcomeMsg: GameServerMessage = {
    type: "game_welcome",
    protocol: PROTOCOL_VERSION,
    slotId: "gm",
    role: "gm",
    token: "tok-1",
    state: { slots: {}, tableScene: { kind: "narrative" }, passwordSet: false },
    viewState: null,
    feed: [],
  };

  test("a transport drop of a welcomed session is linkDown with identity intact; the next welcome clears it", async () => {
    await authenticate();
    expect(latestSession.linkDown).toBe(false);

    await act(async () => {
      fakeSockets.at(-1)!.dropTransport(); // real clock: the retry stays pending
    });
    expect(latestSession.linkDown).toBe(true);
    expect(latestSession.linkStale).toBe(false);
    expect(latestSession.actorId).toBe("gm");
    expect(latestSession.token).toBe("tok-1");
    expect(latestSession.role).toBe("gm");

    // RELINK NOW opens a fresh socket immediately, ahead of the pending ~1s retry.
    const before = fakeSockets.length;
    await act(async () => {
      latestSession.reconnect();
    });
    expect(fakeSockets.length).toBe(before + 1);
    const fresh = fakeSockets.at(-1)!;
    await act(async () => {
      fresh.open();
      fresh.receive(welcomeMsg);
      await flush();
    });
    expect(latestSession.status).toBe("authenticated");
    expect(latestSession.linkDown).toBe(false);
  });

  test("linkStale escalates only once the fast budget is spent, and reconnect() re-arms it", async () => {
    await authenticate();
    for (let attempt = 0; attempt < RECONNECT_MAX_ATTEMPTS; attempt++) {
      await withFastTimers(async () => {
        await act(async () => {
          fakeSockets.at(-1)!.dropTransport();
        });
      });
      expect(latestSession.linkStale).toBe(false);
    }
    await withFastTimers(async () => {
      await act(async () => {
        fakeSockets.at(-1)!.dropTransport();
      });
    });
    expect(latestSession.linkStale).toBe(true);
    expect(latestSession.linkDown).toBe(true);

    // The manual press: a fresh socket NOW, with the escalation cleared by its fresh budget.
    fakeSockets.at(-1)!.readyState = FakeWebSocket.CLOSED;
    const before = fakeSockets.length;
    await act(async () => {
      latestSession.reconnect();
    });
    expect(fakeSockets.length).toBe(before + 1);
    expect(latestSession.linkStale).toBe(false);
  });

  test.each([
    ["rejected", (ws: FakeWebSocket) => ws.receive({ type: "game_reject", reason: "bad_host_key" })],
    ["kicked", (ws: FakeWebSocket) => ws.receive({ type: "game_kicked", reason: "evicted" })],
  ])("an auth loss (%s) is never linkDown, so the surface still leaves through the login path", async (_name, lose) => {
    await authenticate();
    // Drop first, so the loss lands on a relinking session (the case where `linkDown` is true
    // and must be cleared), then deliver the loss on the reclaim socket.
    await act(async () => {
      fakeSockets.at(-1)!.dropTransport();
    });
    expect(latestSession.linkDown).toBe(true);
    await act(async () => {
      latestSession.reconnect();
    });
    const ws = fakeSockets.at(-1)!;
    await withFastTimers(async () => {
      await act(async () => {
        ws.open();
        lose(ws);
        await flush();
        ws.dropTransport();
      });
    });
    expect(latestSession.linkDown).toBe(false);
    expect(latestSession.linkStale).toBe(false);
  });

  // connection-grace 2.2: a session writer reports whether it sent, so its caller keeps the input.
  test("session writers return false while the link is down (and on an open but unwelcomed socket), true when live", async () => {
    await authenticate();
    const live = fakeSockets.at(-1)!;
    expect(latestSession.postChat("hello")).toBe(true);
    expect(latestSession.setTableScene({ kind: "encounter", encounterId: "enc" })).toBe(true);
    const sentWhileLive = live.sent.length;

    await act(async () => {
      live.dropTransport();
    });
    expect(latestSession.postChat("lost?")).toBe(false);
    expect(latestSession.setView({ activeBanner: null })).toBe(false);
    expect(latestSession.saveRuling({ id: "r", label: "R", status: "x", reason: "", ruling: "x" } as never)).toBe(false);
    expect(live.sent.length).toBe(sentWhileLive);

    // The reclaim socket opens but has not been welcomed: still refused, not sent into a socket
    // the server has not bound yet.
    await act(async () => {
      latestSession.reconnect();
    });
    const reclaim = fakeSockets.at(-1)!;
    await act(async () => {
      reclaim.open();
    });
    expect(latestSession.postChat("early")).toBe(false);
    expect(reclaim.sent.every((m) => !m.includes("chat_post"))).toBe(true);
  });

  test("a first-load reclaim that drops before any welcome is NOT linkDown — RequireAuth keeps its relink card", async () => {
    localStorage.setItem(tokenKey(GAME_NAME), "tok-1");
    await mountAndSettle();
    const ws = fakeSockets.at(-1);
    expect(ws).toBeDefined();
    await act(async () => {
      ws!.dropTransport();
    });
    expect(latestSession.reclaiming).toBe(true);
    expect(latestSession.linkDown).toBe(false);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
