/**
 * Pins `useGameSession`'s two event-driven slot-list refetch triggers against the REAL hook,
 * not a fake session: a `GmSlots.flow.test.tsx`-style fake `GameSession` can't see this class
 * of bug, because it lives INSIDE the hook that produces that session, not in a consumer of
 * it. This file mounts `useGameSession` itself under happy-dom (same registrator/dynamic-import
 * discipline as `GmSlots.flow.test.tsx` and `PilotSheetEdit.draftText.test.tsx`), with
 * `fetch` and `WebSocket` both faked so the hook's real code paths run end to end with no
 * network.
 *
 * Three cases:
 *  (a) a rejected join (`joinSlot` → REST 401) refetches the slot list exactly once beyond
 *      the mount fetch — the deterministic staleness signal.
 *  (b) a window `focus` event while parked unauthenticated (no successful join yet)
 *      refetches.
 *  (c) a window `focus` event once authenticated (a real `game_welcome` round-trip through
 *      the faked ws) triggers NO refetch — a **hollow-negative** risk (CLAUDE.md "Assertion
 *      races" shape (c)), so the window is established with two independent positive
 *      witnesses before the absence is asserted: `session.status === "authenticated"` (the
 *      authenticated state was genuinely reached, not assumed) AND a canary `focus`
 *      listener registered independently of the hook (the event was genuinely delivered to
 *      `window`, not silently swallowed). Proven discriminating by mutation: deleting the
 *      `statusRef.current === "authenticated"` guard in the hook's focus/visibility effect
 *      turns this case red with an extra slot-list fetch; restoring it turns it green.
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

// Deferred exactly like the other component-render tests: react + react-dom/client + the
// hook (which imports react) must load AFTER `GlobalRegistrator.register()` runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useGameSession } = await import("../../lib/game/useGameSession");
type UseGameSessionReturn = ReturnType<typeof useGameSession>;

// ── fetch fake ──────────────────────────────────────────────────────────────────────────
type FetchCall = { url: string; method: string };
let fetchCalls: FetchCall[] = [];
let slotListBody: SlotListResponse = { gameName: "Test Game", slots: [], passwordRequired: false };
let loginOutcome: () => { status: number; body: GameLoginResponse | GameLoginErrorResponse } = () => ({
  status: 401,
  body: { reason: "bad_password" },
});

const realFetch = globalThis.fetch;

function installFetchFake(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    fetchCalls.push({ url, method });
    if (url === GAME_SLOTS_PATH && method === "GET") {
      return new Response(JSON.stringify(slotListBody), { status: 200 });
    }
    if (url === GAME_LOGIN_PATH && method === "POST") {
      const { status, body } = loginOutcome();
      return new Response(JSON.stringify(body), { status });
    }
    throw new Error(`useGameSession.slotListRefetch.flow.test: unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
}

function slotsFetchCount(): number {
  return fetchCalls.filter((c) => c.url === GAME_SLOTS_PATH).length;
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

describe("useGameSession — pre-connect slot-list refetch (Phase 1.1/1.3)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fetchCalls = [];
    fakeSockets = [];
    slotListBody = { gameName: "Test Game", slots: [], passwordRequired: false };
    loginOutcome = () => ({ status: 401, body: { reason: "bad_password" } });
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

  test("a rejected join refetches the slot list exactly once", async () => {
    await mountAndSettle();
    expect(slotsFetchCount()).toBe(1); // the mount-effect fetch only, so far

    loginOutcome = () => ({ status: 401, body: { reason: "bad_password" } });
    await act(async () => {
      latestSession.joinSlot("bob", "wrongpw");
      await flush();
    });

    expect(latestSession.status).toBe("rejected");
    expect(latestSession.rejectReason).toBe("bad_password");
    expect(slotsFetchCount()).toBe(2); // exactly one refetch beyond the mount fetch

    // A second rejection fires exactly one more — not a growing pile, not zero.
    await act(async () => {
      latestSession.joinSlot("bob", "stillwrong");
      await flush();
    });
    expect(slotsFetchCount()).toBe(3);
  });

  test("window focus while parked unauthenticated triggers a refetch", async () => {
    await mountAndSettle();
    expect(slotsFetchCount()).toBe(1);
    expect(latestSession.status).not.toBe("authenticated"); // genuinely parked, not mid-login

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await flush();
    });

    expect(slotsFetchCount()).toBe(2);
  });

  test("window focus once authenticated triggers NO refetch", async () => {
    loginOutcome = () => ({ status: 200, body: { token: "tok-1", slotId: "gm", role: "gm" } });
    await mountAndSettle();
    expect(slotsFetchCount()).toBe(1);

    await act(async () => {
      latestSession.joinAsGm("hostkey");
      await flush();
    });
    expect(fakeSockets.length).toBe(1);
    const ws = fakeSockets[0]!;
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

    // ── Establish the window (hollow-negative guard, CLAUDE.md shape (c)) ──
    // Witness 1: authentication was genuinely reached, not assumed.
    expect(latestSession.status).toBe("authenticated");
    expect(latestSession.actorId).toBe("gm");
    // Witness 2: the focus event that follows is genuinely delivered to `window` — a
    // canary listener registered independently of the hook proves the dispatch isn't
    // silently swallowed before we read the (necessarily unchanged) fetch count.
    let canaryFires = 0;
    const canary = () => {
      canaryFires++;
    };
    window.addEventListener("focus", canary);

    const before = slotsFetchCount();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await flush();
    });

    expect(canaryFires).toBe(1); // the event really fired on window
    expect(slotsFetchCount()).toBe(before); // and the hook made no new REST call for it
    window.removeEventListener("focus", canary);
  });

  test("a single tab-restore firing BOTH focus and visibilitychange refetches exactly once", async () => {
    // A real tab-restore commonly fires both the `window` `focus` event and a `document`
    // `visibilitychange` (to "visible") for the SAME logical restore — both listeners are
    // kept (they cover genuinely different app-switch vs. tab-switch cases), but one
    // user-visible event should still cause exactly one network round-trip, not two.
    await mountAndSettle();
    expect(slotsFetchCount()).toBe(1); // the mount-effect fetch only, so far
    expect(latestSession.status).not.toBe("authenticated"); // genuinely parked, not mid-login
    expect(document.visibilityState).toBe("visible"); // happy-dom's default — no override needed

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
    });

    expect(slotsFetchCount()).toBe(2); // exactly one refetch beyond the mount fetch — not two
  });

  test("sequential (non-overlapping) focus events each still cause their own refetch", async () => {
    // Guards against the in-flight guard silently degenerating into "refetch once per
    // session" — a concurrent double-fire should coalesce, but two genuinely separate
    // later events must each still trigger a real refetch.
    await mountAndSettle();
    expect(slotsFetchCount()).toBe(1);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await flush();
    });
    expect(slotsFetchCount()).toBe(2);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await flush();
    });
    expect(slotsFetchCount()).toBe(3);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
