/**
 * Emit proof for the **SLOTS.app room-password path**. `useGameSession`'s `setRoomPassword`
 * is the browser-side emitter SLOTS.app calls; this drives its *literal emit core*
 * (`setPasswordMessage`, the exported message
 * builder the hook sends verbatim) over a **real `/ws/game` round-trip**, mirroring
 * `removeSlotEmit.integration.test.ts`'s shape (same self-contained harness, same `GameClient`
 * helper) — but proving the ONE thing that makes this path genuinely different from
 * `define_slot`/`remove_slot`:
 *
 *   - `game_set_password` is NOT a `game_command` — it's its own dedicated message, because
 *     the server must hash the plaintext (argon2id) before it becomes `set_room_password`,
 *     work the pure reducer can't do;
 *   - the **plaintext never lands in the durable state** — the stored `passwordHash` is
 *     asserted to differ from the plaintext sent (the load-bearing proof server-side hashing
 *     actually happened, not a pass-through);
 *   - setting it flips the pre-connect REST `GET /api/game/slots` (`GameRoom.slotList()`)
 *     `passwordRequired` from `false` to `true`; clearing it (`null`) flips it back;
 *   - a **second, already-connected** client sees the change LIVE via `game_change` —
 *     `passwordSetFromState` (the live-derivation helper, counterpart to `slotsFromState`)
 *     reads the boolean straight off the broadcast `GameState`, never off the one-shot REST
 *     fetch.
 *
 * Self-contained (its own `WorldRooms` + Hono app over an ephemeral `Bun.serve`, mirrors
 * `removeSlotEmit.integration.test.ts` exactly) so it can't collide with the other real-ws
 * suites over the shared module / `process.env`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  decode,
  encode,
  type GameClientMessage,
  type GameServerMessage,
  type GameLoginRequest,
} from "@lancer-vtt/shared";
import { WorldRooms } from "../../../../backend/src/world/rooms";
import { InMemoryWorldStore } from "../../../../backend/src/world/memoryStore";
import { authToken } from "../../../../backend/src/testGameAuth";
import { setPasswordMessage, passwordSetFromState } from "./useGameSession";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Set Password Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: slot("gm", "GM", "gm"),
          alice: slot("alice", "Alice", "player"),
        },
      },
      tokens: {},
    },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let gameUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The Game-room ws handler — mirrors index.ts (per-connection `let slotId`/`socket`).
  app.get(
    WS_GAME_PATH,
    upgradeWebSocket(() => {
      let slotId: string | undefined;
      let authenticating = false;
      let socket: { send: (d: string) => void; close: () => void } | undefined;
      return {
        async onMessage(evt, ws) {
          let msg: GameClientMessage;
          try {
            msg = decode<GameClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "game_hello") {
            if (slotId !== undefined || authenticating) return;
            authenticating = true;
            socket = { send: (d: string) => ws.send(d), close: () => ws.close() };
            try {
              const outcome = await world.game.hello(socket, msg);
              if (outcome.ok) slotId = outcome.value.slot.id;
              else {
                ws.send(encode({ type: "game_reject", reason: outcome.error }));
                ws.close();
              }
            } finally {
              authenticating = false;
            }
            return;
          }
          if (slotId === undefined) return;
          void Promise.resolve(world.game.handle(slotId, msg)).catch(() => {});
        },
        onClose() {
          if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
});

afterEach(() => {
  server.stop(true);
});

/** A real-WebSocket Game client that records every message + its issued token. */
class GameClient {
  readonly messages: GameServerMessage[] = [];
  readonly ws: WebSocket;
  token: string | null = null;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<GameServerMessage>(String(ev.data));
      this.messages.push(msg);
      if (msg.type === "game_welcome") this.token = msg.token;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
  }
  send(msg: GameClientMessage): void {
    this.ws.send(encode(msg));
  }
  /** Send a pre-encoded frame — what the hook does with `encode(setPasswordMessage(...))`. */
  sendRaw(frame: string): void {
    this.ws.send(frame);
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
  count(type: GameServerMessage["type"]): number {
    return this.messages.filter((m) => m.type === type).length;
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

async function settle(ms = 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Connect + authenticate (two-step: REST-login-equivalent token mint, then token-only hello). */
async function join(credential: GameLoginRequest): Promise<GameClient> {
  const c = new GameClient(gameUrl);
  await c.open();
  const token = await authToken(world.game, credential);
  c.send({ type: "game_hello", token });
  await waitFor(() => c.has("game_welcome") || c.has("game_reject"));
  return c;
}

describe("Phase 3.1/3.2 — useGameSession.setRoomPassword (setPasswordMessage) over real ws", () => {
  test("setting a password hashes it server-side, flips the REST slot-list's passwordRequired, and a second connected client sees it live", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });

    // Before: no password set anywhere — REST, and the live broadcast-derived state.
    expect(world.game.slotList().passwordRequired).toBe(false);
    expect(passwordSetFromState(alice.last("game_welcome")!.state)).toBe(false);

    // The exact frame `setRoomPassword("hunter2")` would send — NOT wrapped in game_command.
    const beforeUndoCount = gm.count("game_undo_state");
    gm.sendRaw(encode(setPasswordMessage("hunter2")));

    // Alice — who sent nothing and did nothing but stay connected — gets a fresh broadcast
    // whose derived "password is set" boolean flips to true. This is the load-bearing half:
    // the change can only ever have reached Alice's client via the broadcast, since
    // `passwordSetFromState` reads only the wire state, never anything Alice's client set.
    await waitFor(() => passwordSetFromState(alice.last("game_change")?.state) === true);
    await waitFor(() => gm.count("game_undo_state") > beforeUndoCount);

    // The pre-connect REST endpoint (`GET /api/game/slots`, backed by `GameRoom.slotList()`)
    // now reports a password is required.
    expect(world.game.slotList().passwordRequired).toBe(true);

    // The load-bearing hashing proof: the stored hash is NOT the plaintext, and the
    // plaintext never appears anywhere in the persisted durable state.
    const storedHash = world.games.the().state.passwordHash;
    expect(storedHash).not.toBeNull();
    expect(storedHash).not.toBe("hunter2");
    expect(JSON.stringify(world.games.the().state)).not.toContain("hunter2");

    // Clearing it (null) flips everything back.
    const beforeChangeCount = alice.count("game_change");
    gm.sendRaw(encode(setPasswordMessage(null)));
    await waitFor(() => alice.count("game_change") > beforeChangeCount);
    await waitFor(() => passwordSetFromState(alice.last("game_change")?.state) === false);
    expect(world.game.slotList().passwordRequired).toBe(false);
    expect(world.games.the().state.passwordHash).toBeNull();

    gm.close();
    alice.close();
    await settle();
  });

  test("a non-GM sender's game_set_password is a silent no-op (the isGm gate is the wall)", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });

    // `game_set_password`'s `isGm` gate (`GameRoom.handle`) rejects and returns
    // SYNCHRONOUSLY, before `applySetPassword`'s async hashing ever starts — unlike a
    // rejected `game_command` (which still replies `game_undo_state`), there is no reply
    // of ANY kind for this gate specifically. So the positive witness here is a `ping`
    // sent right after, on the SAME connection: a single WebSocket delivers `onMessage`
    // in order, and the gate check ahead of it is itself synchronous (no `await` before
    // its `return`), so alice's `pong` landing proves the server has already finished
    // (synchronously) processing the `game_set_password` frame that preceded it on the
    // wire — only then do the absences below mean anything (not a hollow negative).
    const beforeChangeCount = gm.count("game_change");
    alice.sendRaw(encode(setPasswordMessage("hunter2")));
    alice.send({ type: "ping", t: 1 });
    await waitFor(() => alice.has("pong"));

    expect(gm.count("game_change")).toBe(beforeChangeCount); // no broadcast fired
    expect(world.games.the().state.passwordHash).toBeNull(); // unchanged
    expect(world.game.slotList().passwordRequired).toBe(false);

    gm.close();
    alice.close();
    await settle();
  });
});
