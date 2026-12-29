/**
 * The wire-boundary proof that a real socket, talking to the real `GameRoom` over a real
 * `/ws/game` connection, never receives `passwordHash` in either payload it can see. The
 * sibling pins (`packages/domain/src/game/project.test.ts`,
 * `frontend/src/lib/game/setPasswordEmit.integration.test.ts`) prove things ABOUT the
 * projection and its consumers; this one proves the claim itself.
 *
 * Lives in `backend/` because it's a claim about what the **room emits**, not about a UI
 * affordance — it must not depend on any frontend helper.
 *
 * **Both payloads, both roles.** `game_welcome` is the FIRST payload a client receives, so a
 * proof exercising only `broadcastChange()`'s `game_change` would be a false green. Nobody gets
 * the hash, not even the GM, so the GM's two payloads get identical treatment to the player's.
 *
 * **Key-absent, not merely value-absent.** `Object.keys(state)` must not contain
 * `"passwordHash"` at all (a value-only check would pass with the field present as `undefined`),
 * AND the raw hash string must not appear anywhere in the serialized payload — defense in depth
 * against a future field carrying the hash under a different name.
 *
 * **The window is positive content, not ping/pong.** A round-trip proves a SILENT DROP: a frame
 * that vanished with no reply of any kind. This claim is a different shape — a field absent from
 * a payload that demonstrably arrived. The payload's own `passwordSet === true` is what proves
 * we're looking at a real post-password-set payload; only then is the absence of `passwordHash`
 * on that same object meaningful.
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
import type { PublicGameState } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { authToken } from "./testGameAuth";
import { hashPassword } from "./passwords";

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
        name: "Wire Projection Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player") },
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
  // A room password ACTUALLY set, before anyone connects — the durable state this
  // whole test is trying to prove never crosses the wire.
  await world.game.applyGameCommand(
    { type: "set_room_password", actorId: "setup", passwordHash: await hashPassword("hunter2") },
    "setup",
  );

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

/** A real-WebSocket Game client that records every message. */
class GameClient {
  readonly messages: GameServerMessage[] = [];
  readonly ws: WebSocket;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      this.messages.push(decode<GameServerMessage>(String(ev.data)));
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

/** Assert a payload's projected state carries no trace of the room password. */
function assertNoPasswordLeak(state: PublicGameState, storedHash: string): void {
  expect(state.passwordSet).toBe(true); // the positive content that establishes the window
  expect(Object.keys(state)).not.toContain("passwordHash"); // key-absent, not just value-absent
  expect(JSON.stringify(state)).not.toContain(storedHash);
}

describe("gameStateProjection — the room never puts passwordHash on the wire", () => {
  test("game_welcome carries no password hash, for a player or the GM", async () => {
    // Password was already set in beforeEach, before either client connects, so
    // game_welcome's very first payload already reflects it.
    const alice = await join({ slotId: "alice", password: "hunter2" });
    const gm = await join({ hostKey: "gm" });

    const storedHash = world.games.the().state.passwordHash;
    expect(storedHash).not.toBeNull();

    const aliceWelcome = alice.last("game_welcome");
    const gmWelcome = gm.last("game_welcome");
    expect(aliceWelcome).toBeDefined();
    expect(gmWelcome).toBeDefined();

    assertNoPasswordLeak(aliceWelcome!.state as PublicGameState, storedHash!);
    assertNoPasswordLeak(gmWelcome!.state as PublicGameState, storedHash!);

    alice.close();
    gm.close();
    await settle();
  });

  test("game_change carries no password hash, for a player or the GM", async () => {
    const alice = await join({ slotId: "alice", password: "hunter2" });
    const gm = await join({ hostKey: "gm" });

    // Drive a real durable-state change so broadcastChange() actually fires a fresh
    // game_change on both sockets — re-setting the room password to a DIFFERENT
    // value, so the hash that would leak (if it did) also changes underneath us.
    const aliceChangesBefore = alice.count("game_change");
    const gmChangesBefore = gm.count("game_change");
    gm.send({
      type: "game_set_password",
      password: "a-different-password",
    });

    await waitFor(() => alice.count("game_change") > aliceChangesBefore);
    await waitFor(() => gm.count("game_change") > gmChangesBefore);
    // Establish the window: wait for the broadcast payload to actually carry
    // passwordSet === true before treating the hash's absence as meaningful.
    await waitFor(() => (alice.last("game_change")!.state as PublicGameState).passwordSet === true);
    await waitFor(() => (gm.last("game_change")!.state as PublicGameState).passwordSet === true);

    // Read the CURRENT stored hash — after the change we just drove — which also proves the
    // hash still exists server-side, so the absence on the wire isn't because no password
    // was set.
    const storedHash = world.games.the().state.passwordHash;
    expect(storedHash).not.toBeNull();
    expect(storedHash).not.toBe("a-different-password");

    assertNoPasswordLeak(alice.last("game_change")!.state as PublicGameState, storedHash!);
    assertNoPasswordLeak(gm.last("game_change")!.state as PublicGameState, storedHash!);

    alice.close();
    gm.close();
    await settle();
  });
});
