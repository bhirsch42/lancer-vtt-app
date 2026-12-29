/**
 * Emit proof for the **GM directive UI emit path**. `useGameSession`'s `sendFx`/`setView`
 * are the browser-side emitters the GM panel calls; this drives their *literal emit core*
 * (`fxMessage`/`setViewMessage`, the exported message builders the hook sends verbatim)
 * over a **real `/ws/game` round-trip** and asserts the load-bearing **two-channel split**:
 *
 *   - **ephemeral FX** (`sendFx` → `fxMessage` → `game_fx`) arrives on a second connected
 *     slot as `game_fx_event` and is **NOT** persisted to the durable game (`session.json`);
 *   - **standing view-state** (`setView` → `setViewMessage` → `game_set_view`) **persists**
 *     to the durable game and **replays** on a fresh `game_hello` reconnect via
 *     `game_welcome.viewState`.
 *
 * The hook itself has no headless renderer (the repo has no jsdom/testing-library — its
 * "hook" integration tests drive the real connection code path, e.g. `openEncounterConnection`
 * in `encounter.flow.test.ts`). So this exercises the builders the hook emits — the same
 * shape on the wire, with no hand-copy to drift. The GM gate on the methods themselves is an
 * affordance over the server's real wall (`GameRoom.handle` rejects a non-`gm` directive,
 * proven in `backend/src/directives.integration.test.ts`).
 *
 * Self-contained (its own `WorldRooms` + Hono app over an ephemeral `Bun.serve`, NOT the
 * singleton `backend/src/index`) so it can't collide with the other real-ws suites over the
 * shared module / `process.env`. The ws handler closure mirrors `index.ts`'s Game room.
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
import { fxMessage, setViewMessage } from "./useGameSession";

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
        name: "Emit Test",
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
  /** Send a raw client message (the hello handshake). */
  send(msg: GameClientMessage): void {
    this.ws.send(encode(msg));
  }
  /** Send a pre-encoded frame — what the hook does with `encode(fxMessage(...))`. */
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

describe("Phase 1 — useGameSession emit (sendFx/setView) over real ws", () => {
  test("sendFx: an FX reaches a second slot as game_fx_event and is NOT persisted", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // The exact frame `sendFx({ type: "glitch" }, { slotIds: ["alice"] })` puts on the wire.
    gm.sendRaw(encode(fxMessage({ type: "glitch", payload: { intensity: 2 } }, { slotIds: ["alice"] })));

    await waitFor(() => alice.has("game_fx_event"));
    expect(alice.count("game_fx_event")).toBe(1);
    expect(alice.last("game_fx_event")!.directive).toEqual({ type: "glitch", payload: { intensity: 2 } });

    // Ephemeral: the durable game (session.json) is untouched — no FX trace in the slot's
    // persisted view-state, and a fresh reconnect replays NOTHING.
    await settle();
    expect(world.games.the().state.slots["alice"]!.viewState).toEqual({ activeBanner: null });

    const token = alice.token!;
    alice.close();
    await settle();
    const alice2 = new GameClient(gameUrl);
    await alice2.open();
    alice2.send({ type: "game_hello", token });
    await waitFor(() => alice2.has("game_welcome"));
    await settle();
    expect(alice2.has("game_fx_event")).toBe(false);

    gm.close();
    alice2.close();
    await settle();
  });

  test("setView: a standing view PERSISTS and REPLAYS on a fresh reconnect", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const token = alice.token!;
    expect(token).toBeTruthy();

    // The exact frame `setView({ activeBanner }, { slotIds: ["alice"] })` emits, tone included.
    gm.sendRaw(
      encode(
        setViewMessage(
          { activeBanner: { text: "The vault grinds open.", tone: "alert" } },
          { slotIds: ["alice"] },
        ),
      ),
    );

    // Durable channel: a live `game_view` push lands now, AND the persisted state is patched.
    await waitFor(() => alice.has("game_view"));
    expect(alice.last("game_view")!.viewState).toEqual({ activeBanner: { text: "The vault grinds open.", tone: "alert" } });
    expect(world.games.the().state.slots["alice"]!.viewState).toEqual({ activeBanner: { text: "The vault grinds open.", tone: "alert" } });

    // Replay: alice drops and reconnects with her token — the banner, in its tone, comes back on the
    // welcome (re-sent on reconnect via game_welcome.viewState, read from persisted state).
    alice.close();
    await settle();
    const alice2 = new GameClient(gameUrl);
    await alice2.open();
    alice2.send({ type: "game_hello", token });
    await waitFor(() => alice2.has("game_welcome"));
    expect(alice2.last("game_welcome")!.viewState).toEqual({ activeBanner: { text: "The vault grinds open.", tone: "alert" } });

    gm.close();
    alice2.close();
    await settle();
  });
});
