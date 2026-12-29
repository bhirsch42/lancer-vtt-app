/**
 * The **GM directive subsystem**, end to end over real websockets against a **world-backed** Game
 * room — booted from an `InMemoryWorldStore` so the room is write-through-wired and view-state
 * directives really PERSIST to `session.json`.
 *
 * The load-bearing property is the **two-channel split**: standing view-state is durable and
 * re-sent on reconnect (`game_welcome.viewState`), while `game_fx` is fire-and-forget and must
 * NEVER be replayed. The banner-survives-reconnect and glitch-not-replayed pair is what proves the
 * channels actually differ; the rest covers targeting (all / single slot) and the GM-only gate.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`) so it
 * can't collide with the other real-ws tests over the shared module / `process.env`.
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
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { authToken } from "./testGameAuth";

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
        name: "Directive Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player"), bob: slot("bob", "Bob", "player") },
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

describe("Increment 6 — GM directives over real ws (Story E + targeting)", () => {
  test("a banner with target all reaches every connected player, tone included", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const bob = await join({ slotId: "bob" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    gm.send({ type: "game_set_view", target: "all", activeBanner: { text: "Hold the ridge.", tone: "narration" } });
    await waitFor(() => alice.has("game_view") && bob.has("game_view"));
    expect(alice.last("game_view")!.viewState).toEqual({ activeBanner: { text: "Hold the ridge.", tone: "narration" } });
    expect(bob.last("game_view")!.viewState).toEqual({ activeBanner: { text: "Hold the ridge.", tone: "narration" } });

    gm.close();
    alice.close();
    bob.close();
    await settle();
  });

  test("Story E: a banner PERSISTS across a reconnect (durable channel)", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const token = alice.token!;
    expect(token).toBeTruthy();

    gm.send({ type: "game_set_view", target: { slotIds: ["alice"] }, activeBanner: { text: "The vault grinds open." } });
    await waitFor(() => alice.has("game_view"));
    expect(alice.last("game_view")!.viewState).toMatchObject({ activeBanner: { text: "The vault grinds open." } });

    // Reconnecting with her token re-sends the banner via game_welcome.viewState, read back
    // from the persisted state.
    alice.close();
    await settle();
    const alice2 = new GameClient(gameUrl);
    await alice2.open();
    alice2.send({ type: "game_hello", token });
    await waitFor(() => alice2.has("game_welcome"));
    expect(alice2.last("game_welcome")!.viewState).toEqual({ activeBanner: { text: "The vault grinds open." } });

    gm.close();
    alice2.close();
    await settle();
  });

  test("glitch fires ONCE and is NOT replayed to a reconnecting client (ephemeral channel)", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });
    const token = bob.token!;

    gm.send({ type: "game_fx", target: { slotIds: ["bob"] }, directive: { type: "glitch" } });
    await waitFor(() => bob.has("game_fx_event"));
    expect(bob.count("game_fx_event")).toBe(1);
    expect(bob.last("game_fx_event")!.directive).toEqual({ type: "glitch" });

    // Reconnect: the fresh socket gets a welcome but NO fx event (never replayed).
    bob.close();
    await settle();
    const bob2 = new GameClient(gameUrl);
    await bob2.open();
    bob2.send({ type: "game_hello", token });
    await waitFor(() => bob2.has("game_welcome"));
    await settle();
    expect(bob2.has("game_fx_event")).toBe(false);

    gm.close();
    bob2.close();
    await settle();
  });

  test("single-slot targeting: only the named slot receives the directive", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const bob = await join({ slotId: "bob" });

    gm.send({ type: "game_fx", target: { slotIds: ["alice"] }, directive: { type: "glitch" } });
    await waitFor(() => alice.has("game_fx_event"));
    await settle();
    expect(alice.count("game_fx_event")).toBe(1);
    expect(bob.has("game_fx_event")).toBe(false);

    gm.close();
    alice.close();
    bob.close();
    await settle();
  });

  test("GM-only: a player's directive is a no-op", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const bob = await join({ slotId: "bob" });

    // Alice (a player) tries to banner everyone — should do nothing.
    alice.send({ type: "game_set_view", target: "all", activeBanner: { text: "hijacked" } });
    alice.send({ type: "game_fx", target: "all", directive: { type: "glitch" } });
    await settle();
    expect(bob.has("game_view")).toBe(false);
    expect(bob.has("game_fx_event")).toBe(false);
    expect(world.games.the().state.slots["bob"]!.viewState.activeBanner).toBeNull();

    gm.close();
    alice.close();
    bob.close();
    await settle();
  });
});
