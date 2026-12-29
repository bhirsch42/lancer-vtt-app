/**
 * The dropdown-login + slot lifecycle, end to end over real websockets. It re-serves
 * the **real Bun backend** (`/ws/game` handler + the live `GameRoom`) on an ephemeral
 * port and drives the login handshake with real `WebSocket`s.
 *
 * It exercises:
 *   - **the pre-connect slot list** over REST (`GET /api/game/slots`) — names, roles,
 *     taken-ness, password-required — never the hash;
 *   - **the two-step login**: `POST /api/game/login` with a credential mints a token;
 *     the token-only `/ws/game` hello then binds it;
 *   - a wrong password rejected at REST login; a second login to a live slot reclaims
 *     it and **kicks the incumbent** — the lock is enforced by eviction (single clear
 *     presence), not a `slot_taken` reject;
 *   - drop a client → reconnect *with its remembered token* reclaims the **same slot**
 *     and **kicks the stale socket**;
 *   - the **GM host-key** operator path (verified at REST login);
 *   - the slot's **standing view-state** re-sent on (re)join;
 *   - the **Origin guard** rejecting a cross-site ws upgrade at the handshake.
 *
 * The slots are seeded directly on the live singleton `activeGameRoom` (the test
 * seam the backend exports) — that's the "a GM defined these slots via the CLI /
 * world folder" precondition.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { WS_GAME_PATH, GAME_SLOTS_PATH, encode, decode } from "@lancer-vtt/shared";
import type { GameClientMessage, GameServerMessage, SlotListResponse } from "@lancer-vtt/shared";
// Isolate this file's default world folder before booting the real server.
import "../../../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../../../backend/src/index";
import { hashPassword } from "../../../../backend/src/passwords";
import { restLogin, loginForToken } from "./restLogin";

/** A thin real-WebSocket client that records every server message it receives. */
class GameClient {
  readonly messages: GameServerMessage[] = [];
  readonly ws: WebSocket;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => this.messages.push(decode<GameServerMessage>(String(ev.data))));
  }
  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", () => reject(new Error("ws error")));
    });
  }
  send(msg: GameClientMessage): void {
    this.ws.send(encode(msg));
  }
  last<T extends GameServerMessage["type"]>(type: T): Extract<GameServerMessage, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i]!.type === type) return this.messages[i] as Extract<GameServerMessage, { type: T }>;
    }
    return undefined;
  }
  has(type: GameServerMessage["type"]): boolean {
    return this.messages.some((m) => m.type === type);
  }
  close(): void {
    this.ws.close();
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

let server: ReturnType<typeof Bun.serve>;
let wsUrl: string;
let httpUrl: string;

beforeAll(async () => {
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  wsUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  httpUrl = `http://localhost:${server.port}`;

  // Precondition: a GM defined a gm slot + two player slots and set a room password.
  // This is the "world folder / CLI seeded the game" state the login flow assumes.
  // Idempotent: the singleton `activeGameRoom` is shared across the frontend real-ws
  // integration suites, and several of them now bootstrap a `gm` slot via the host-key
  // login (roster-slot-identity made roster/encounter sockets require a verified token,
  // so those suites authenticate as GM first). So only define a slot if it's absent —
  // a duplicate `define_slot` would throw out of the trusted `applyGameCommand`.
  const defineSlotIfAbsent = async (slotId: string, name: string, role: "gm" | "player") => {
    if (activeGameRoom.state.slots[slotId] !== undefined) return;
    await activeGameRoom.applyGameCommand({ type: "define_slot", actorId: "setup", slotId, name, role }, "setup");
  };
  await defineSlotIfAbsent("gm", "GM", "gm");
  await defineSlotIfAbsent("alice", "Alice", "player");
  await defineSlotIfAbsent("bob", "Bob", "player");
  await activeGameRoom.applyGameCommand({ type: "set_room_password", actorId: "setup", passwordHash: await hashPassword("hunter2") }, "setup");
  await activeGameRoom.applyGameCommand(
    { type: "set_slot_view", actorId: "setup", slotId: "alice", viewState: { activeBanner: { text: "Hold.", tone: "narration" } } },
    "setup",
  );
});

afterAll(async () => {
  // `activeGameRoom` is a module singleton shared across every real-ws integration suite in
  // this process. This suite sets a room password (`hunter2`); left set, a sibling suite's
  // passwordless `loginSlot` slot-pick is rejected (`bad_password`) and its
  // `waitFor(game_welcome)` times out at 2000ms — the long-standing "real-ws timeout flake"
  // (C3/C3-UI/U1). Reset to no-password so siblings log in regardless of file order
  // (`afterAll` completes before the next file's `beforeAll`).
  await activeGameRoom.applyGameCommand({ type: "set_room_password", actorId: "setup", passwordHash: null }, "setup");
  server.stop(true);
});

describe("Increment 3 — dropdown login + slot lifecycle (real ws)", () => {
  test("the pre-connect slot list advertises slots, roles, and password-required (no hash)", async () => {
    const res = await fetch(`${httpUrl}${GAME_SLOTS_PATH}`);
    const list = (await res.json()) as SlotListResponse;
    expect(list.passwordRequired).toBe(true);
    // CONTAINS (not exact-equals): the singleton `activeGameRoom` is shared across the
    // frontend real-ws suites, and sibling suites may define their own player slots in
    // it (e.g. the flow tests' `p1`), so assert our three are advertised rather than that
    // they're the ONLY ones — the slot-list contract (advertise slots+roles+password,
    // never the hash) holds regardless of co-resident slots.
    const ids = list.slots.map((s) => s.id);
    expect(ids).toContain("alice");
    expect(ids).toContain("bob");
    expect(ids).toContain("gm");
    expect(list.slots.find((s) => s.id === "gm")!.role).toBe("gm");
    expect(JSON.stringify(list)).not.toContain("hunter2");
    expect(JSON.stringify(list)).not.toContain("$argon");
  });

  test("Story F: wrong password rejected at REST login; correct password mints a token that connects as the slot's role", async () => {
    // Credential verify is REST: a wrong password is a 401 at `POST /api/game/login`,
    // never a ws frame.
    const badLogin = await restLogin({ slotId: "bob", password: "wrong" }, httpUrl);
    expect(badLogin.ok).toBe(false);
    if (!badLogin.ok) {
      expect(badLogin.error.status).toBe(401);
      expect(badLogin.error.reason).toBe("bad_password");
    }

    // The right password mints a token; the token-only ws hello then binds the slot.
    const token = await loginForToken({ slotId: "bob", password: "hunter2" }, httpUrl);
    const good = new GameClient(wsUrl);
    await good.open();
    good.send({ type: "game_hello", token });
    await waitFor(() => good.has("game_welcome"));
    expect(good.last("game_welcome")!.slotId).toBe("bob");
    expect(good.last("game_welcome")!.role).toBe("player");
    good.close();
    await waitFor(() => !activeGameRoom.connectedSlotIds().includes("bob"));
  });

  test("Story F (token model): a second login to a live slot kicks the incumbent (single clear presence)", async () => {
    // Both logins to the same slot mint the SAME per-slot token; the ws is token-only, so
    // the second connection RECLAIMS the slot and kicks the first — the lock is enforced by
    // eviction, not a `slot_taken` reject (aligns `/ws/game` with the 0016 roster/encounter
    // model; credential auth + any availability decision live at REST, not at ws-open).
    const token = await loginForToken({ slotId: "alice", password: "hunter2" }, httpUrl);

    const first = new GameClient(wsUrl);
    await first.open();
    first.send({ type: "game_hello", token });
    await waitFor(() => first.has("game_welcome"));

    const second = new GameClient(wsUrl);
    await second.open();
    second.send({ type: "game_hello", token });
    await waitFor(() => second.has("game_welcome"));

    // The incumbent was kicked; exactly one live connection holds the slot.
    await waitFor(() => first.has("game_kicked"));
    expect(activeGameRoom.connectedSlotIds().filter((id) => id === "alice")).toEqual(["alice"]);

    first.close();
    second.close();
    await waitFor(() => !activeGameRoom.connectedSlotIds().includes("alice"));
  });

  test("Story A: reconnect with the remembered token reclaims the same slot + kicks the stale socket", async () => {
    // First join — REST-login for the token (what the client puts in localStorage), then
    // present it on the token-only ws hello.
    const token = await loginForToken({ slotId: "alice", password: "hunter2" }, httpUrl);
    expect(token).toBeTruthy();
    const c1 = new GameClient(wsUrl);
    await c1.open();
    c1.send({ type: "game_hello", token });
    await waitFor(() => c1.has("game_welcome"));
    const welcome1 = c1.last("game_welcome")!;
    expect(welcome1.token).toBe(token); // echoed back
    // The slot's standing view-state is re-sent on join.
    expect(welcome1.viewState).toEqual({ activeBanner: { text: "Hold.", tone: "narration" } });

    // The client "drops" but its underlying socket lingers (a stale connection) —
    // we DON'T close c1; instead a fresh connection reconnects with the token.
    const c2 = new GameClient(wsUrl);
    await c2.open();
    c2.send({ type: "game_hello", token });
    await waitFor(() => c2.has("game_welcome"));
    const welcome2 = c2.last("game_welcome")!;
    expect(welcome2.slotId).toBe("alice"); // reclaimed the SAME slot
    expect(welcome2.token).toBe(token); // same token echoed back
    expect(welcome2.viewState).toEqual({ activeBanner: { text: "Hold.", tone: "narration" } }); // re-sent

    // The stale socket was kicked (game_kicked then close).
    await waitFor(() => c1.has("game_kicked"));
    expect(c1.has("game_kicked")).toBe(true);

    // Single clear presence: only one live connection holds the slot.
    expect(activeGameRoom.connectedSlotIds().filter((id) => id === "alice")).toEqual(["alice"]);

    c1.close();
    c2.close();
    await waitFor(() => !activeGameRoom.connectedSlotIds().includes("alice"));
  });

  test("the GM authenticates via the host key (operator path, verified at REST login)", async () => {
    const token = await loginForToken({ hostKey: "gm" }, httpUrl); // default host key in dev
    const gm = new GameClient(wsUrl);
    await gm.open();
    gm.send({ type: "game_hello", token });
    await waitFor(() => gm.has("game_welcome"));
    expect(gm.last("game_welcome")!.slotId).toBe("gm");
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // A wrong host key is rejected at REST login (no ws frame).
    const wrong = await restLogin({ hostKey: "nope" }, httpUrl);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.error.status).toBe(401);
      expect(wrong.error.reason).toBe("bad_host_key");
    }

    gm.close();
    await waitFor(() => !activeGameRoom.connectedSlotIds().includes("gm"));
  });

  test("the ws upgrade rejects a disallowed Origin (CSWSH guard) but allows a loopback one", async () => {
    // A browser stamps `Origin` on its ws handshake; Bun's WebSocket lets us set it here.
    // A foreign origin is rejected at upgrade (403 → the socket errors/closes without
    // opening); a loopback origin (the dev default allowlist) connects.
    const withOrigin = (origin: string): WebSocket =>
      new WebSocket(wsUrl, { headers: { Origin: origin } } as unknown as string[]);

    const evilOpened = await new Promise<boolean>((resolve) => {
      const evil = withOrigin("http://evil.example");
      evil.addEventListener("open", () => resolve(true));
      evil.addEventListener("error", () => resolve(false));
      evil.addEventListener("close", () => resolve(false));
    });
    expect(evilOpened).toBe(false);

    const okOpened = await new Promise<boolean>((resolve) => {
      const okWs = withOrigin("http://localhost:1234");
      okWs.addEventListener("open", () => {
        okWs.close();
        resolve(true);
      });
      okWs.addEventListener("error", () => resolve(false));
    });
    expect(okOpened).toBe(true);
  });
});
