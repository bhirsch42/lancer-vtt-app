/**
 * Proves `useGameSession`'s `game_kicked` reason branch directly against the REAL hook. Sibling to
 * the refetch flow test in this same directory (read that one first for the harness shape — the
 * fake `fetch`/`WebSocket` and the happy-DOM registrator discipline). **It lives under
 * `frontend/src/routes/home/` and NOT `frontend/src/lib/game/` on purpose:** a happy-DOM
 * registrator anywhere under `lib/` poisons every real-ws integration test that runs later in the
 * same `bun test` process shard.
 *
 * Two cases, both authenticate first (a real `game_welcome` round-trip through the faked
 * ws, which stores the reclaim token in `localStorage` exactly like the real client), then
 * deliver a `game_kicked`:
 *  (a) `reason: "removed"` — the remembered token is CLEARED from `localStorage`, status
 *      becomes `"kicked"`, `kickReason` is `"removed"`, and the session stays down (no new
 *      socket is opened on its own).
 *  (b) `reason: "evicted"` — the token is NOT cleared, status/kickReason are the evicted
 *      equivalents, and the session likewise stays down.
 *
 * (b) is a negative/unchanged-state assertion, so the window is established first: the kick's
 * positive effects (status really became `"kicked"`, `kickReason` really became `"evicted"`) are
 * asserted before the token-survival check, so "unchanged" can't be mistaken for "kick never
 * delivered."
 *
 * A third case proves the reason clears on the next deliberate join attempt, so a kicked player
 * who logs in fresh never sees a stale kick line.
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
type UseGameSessionReturn = ReturnType<typeof useGameSession>;

const GAME_NAME = "Test Game";
const TOKEN_KEY = `lvtt.game.token:${GAME_NAME}`;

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
    throw new Error(`useGameSession.kickReason.flow.test: unexpected fetch ${method} ${url}`);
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
}
let fakeSockets: FakeWebSocket[] = [];
const RealWebSocket = globalThis.WebSocket;

installFetchFake();
(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;

afterAll(() => {
  globalThis.fetch = realFetch;
  (globalThis as { WebSocket: unknown }).WebSocket = RealWebSocket;
});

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

describe("useGameSession — game_kicked reason branch (Phase 2.3)", () => {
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

  /** Drive the hook to `"authenticated"` as the GM, mirroring the real welcome round-trip
   * (including the token write to `localStorage` the real client does on `game_welcome`). */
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
    expect(localStorage.getItem(TOKEN_KEY)).toBe("tok-1"); // sanity: the real welcome-token write happened
  }

  test('game_kicked{reason:"removed"} clears the stored token, sets the removed reason, and stays down', async () => {
    await authenticate();
    const ws = fakeSockets.at(-1)!;
    const socketsBefore = fakeSockets.length;

    await act(async () => {
      ws.receive({ type: "game_kicked", reason: "removed" });
      await flush();
    });

    // ── positive witnesses the kick was genuinely delivered and processed ──
    expect(latestSession.status).toBe("kicked");
    expect(latestSession.kickReason).toBe("removed");

    // ── the removed-reason effect: the remembered token is gone ──
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();

    // Stays down: no auto-reconnect fires on its own (abandonedRef short-circuits
    // `scheduleReconnect`), so no new socket gets opened after the kick settles.
    await act(async () => {
      await flush();
    });
    expect(fakeSockets.length).toBe(socketsBefore);
    expect(latestSession.status).toBe("kicked");
  });

  test('game_kicked{reason:"evicted"} leaves the stored token intact, sets the evicted reason, and stays down', async () => {
    await authenticate();
    const ws = fakeSockets.at(-1)!;
    const socketsBefore = fakeSockets.length;

    await act(async () => {
      ws.receive({ type: "game_kicked", reason: "evicted" });
      await flush();
    });

    // ── Establish the window (hollow-negative guard, CLAUDE.md "Assertion races" shape
    // (c)): prove the kick was genuinely delivered and processed BEFORE trusting that the
    // token survived — an unprocessed message would also leave the token untouched, which
    // would make the assertion below meaningless. ──
    expect(latestSession.status).toBe("kicked");
    expect(latestSession.kickReason).toBe("evicted");

    // ── the evicted-reason non-effect: the remembered token is untouched ──
    // (Discrimination, measured by hand rather than asserted here: routing the `"evicted"` branch
    // through the same token-clear as `"removed"` turns this `toBe("tok-1")` into a `toBeNull()`
    // failure.)
    expect(localStorage.getItem(TOKEN_KEY)).toBe("tok-1");

    await act(async () => {
      await flush();
    });
    expect(fakeSockets.length).toBe(socketsBefore);
    expect(latestSession.status).toBe("kicked");
  });

  test("a kick reason clears once a fresh join attempt starts", async () => {
    await authenticate();
    const ws = fakeSockets.at(-1)!;
    await act(async () => {
      ws.receive({ type: "game_kicked", reason: "removed" });
      await flush();
    });
    expect(latestSession.kickReason).toBe("removed");

    // A deliberate fresh login attempt (the player retrying from the now-reason-carrying
    // `/login` card) must not leave the stale kick line hanging around.
    loginOutcome = () => ({ status: 200, body: { token: "tok-2", slotId: "gm", role: "gm" } });
    await act(async () => {
      latestSession.joinAsGm("hostkey");
      await flush();
    });

    expect(latestSession.kickReason).toBeNull();
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
