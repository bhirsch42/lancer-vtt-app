/**
 * Emit proof for the **SLOTS.app define-slot path**. `useGameSession`'s `defineSlot` is
 * the browser-side emitter SLOTS.app calls; this drives its *literal emit core*
 * (`defineSlotMessage`, the exported message builder the hook sends verbatim) over a
 * **real `/ws/game` round-trip** and asserts:
 *
 *   - the exact frame `defineSlot(name)` would send defines the slot server-side
 *     (the reducer applies it, the durable game gains the slot);
 *   - a **second, already-connected** client — one that took no part in the define —
 *     receives a fresh `game_change` broadcast whose `state.slots` now carries the new
 *     slot, so `slotsFromState` (what SLOTS.app renders off) reflects it **without a
 *     reload**. That second half is the point: nothing here is asserted off local state,
 *     only off what the OTHER client's socket received.
 *
 * Self-contained (its own `WorldRooms` + Hono app over an ephemeral `Bun.serve`, mirrors
 * `gmDirectiveEmit.integration.test.ts` exactly) so it can't collide with the other
 * real-ws suites over the shared module / `process.env`.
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
import { defineSlotMessage, slotsFromState } from "./useGameSession";
import { mintSlotId } from "./slotAdmin";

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
        name: "Define Slot Test",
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
  send(msg: GameClientMessage): void {
    this.ws.send(encode(msg));
  }
  /** Send a pre-encoded frame — what the hook does with `encode(defineSlotMessage(...))`. */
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

describe("Phase 1.3 — useGameSession.defineSlot (defineSlotMessage) over real ws", () => {
  test("defines a slot and a SECOND already-connected client sees it via game_change, unreloaded", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // Alice hasn't seen "bob" yet.
    expect(slotsFromState(alice.last("game_welcome")!.state, []).some((s) => s.id === "bob")).toBe(false);

    // The exact frame `defineSlot("Bob")` would send — id minted the same way the hook mints it.
    const existingIds = slotsFromState(gm.last("game_welcome")!.state, []).map((s) => s.id);
    const slotId = mintSlotId("Bob", existingIds);
    expect(slotId).toBe("bob");
    gm.sendRaw(encode(defineSlotMessage({ actorId: "gm", slotId, name: "Bob", role: "player" })));

    // Alice — who sent nothing and did nothing but stay connected — gets a fresh
    // broadcast whose derived slot-presence list now carries "bob". This is the load-
    // bearing half: the row can ONLY have come from the broadcast, since Alice's own
    // client never touched local slot state.
    await waitFor(() => slotsFromState(alice.last("game_change")?.state, []).some((s) => s.id === "bob"));
    const bobFromAlice = slotsFromState(alice.last("game_change")!.state, [])!.find((s) => s.id === "bob")!;
    expect(bobFromAlice).toMatchObject({ id: "bob", name: "Bob", role: "player" });

    // The GM's own view (round-tripped through its own game_change) agrees.
    await waitFor(() => slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "bob"));

    // Persisted: the durable game really gained the slot (not just an in-flight broadcast).
    expect(world.games.the().state.slots["bob"]).toMatchObject({ id: "bob", name: "Bob", role: "player" });

    gm.close();
    alice.close();
    await settle();
  });

  test("a collision is a silent no-op (mirrors the CLI's reducer reject) — the UI's job is to avoid it, not recover from it", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });

    // Sending `define_slot` for the ALREADY-EXISTING "alice" slot (bypassing mintSlotId,
    // simulating what would happen if a caller forgot to mint against live state) gets no
    // reply at all beyond the routine undo_state — no game_reject, no game_change.
    const beforeChangeCount = alice.count("game_change");
    const beforeUndoCount = gm.count("game_undo_state");
    gm.sendRaw(encode(defineSlotMessage({ actorId: "gm", slotId: "alice", name: "Alice Again", role: "player" })));

    // Witness: `applyWireCommand`'s reject branch (`backend/src/gameRoom.ts`) still calls
    // `sendUndoState(slotId)` for the ISSUING slot even when the reducer rejects the
    // command — so the GM (who sent this) receiving a fresh `game_undo_state` is proof the
    // server has actually finished processing the colliding command. Only once that's
    // landed do the absences below mean anything; without a witness like this, "no
    // game_change" could just as well be "hasn't happened yet" (a hollow negative — see
    // this worktree's CLAUDE.md "Assertion races" shape (c)).
    await waitFor(() => gm.count("game_undo_state") > beforeUndoCount);

    expect(alice.count("game_change")).toBe(beforeChangeCount); // no broadcast fired
    expect(gm.has("game_reject")).toBe(false); // no error reply either
    expect(world.games.the().state.slots["alice"]).toMatchObject({ name: "Alice" }); // unchanged

    gm.close();
    alice.close();
    await settle();
  });
});
