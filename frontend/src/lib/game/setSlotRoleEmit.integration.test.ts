/**
 * Emit proof for the **SLOTS.app set-slot-role path**. `useGameSession`'s `setSlotRole` is the
 * browser-side emitter SLOTS.app calls; this drives its *literal emit core*
 * (`setSlotRoleMessage`, the exported message builder the hook sends verbatim) over a **real
 * `/ws/game` round-trip**, mirroring `removeSlotEmit.integration.test.ts` exactly (same
 * self-contained harness, same `GameClient` helper), and asserts:
 *
 *   - the exact frame `setSlotRole(slotId, role)` would send changes the slot's role
 *     server-side (the reducer applies it, the durable game reflects the new role);
 *   - a **third, already-connected** client — one that took no part in the change — receives
 *     a fresh `game_change` broadcast whose `state.slots` carries the new role, so
 *     `slotsFromState` (what SLOTS.app renders off) reflects the change **without a reload**;
 *   - the reducer's last-GM-slot demote refusal (`packages/domain/src/game/reducer.ts`) is a
 *     **silent no-op on the wire** exactly like `remove_slot`'s own last-GM refusal — no
 *     `game_reject`, no broadcast — gated behind a positive witness (the issuing GM's own
 *     `game_undo_state` count increasing) so the absence assertions aren't a hollow negative;
 *   - promoting a player to `gm`, and a `gm`→`gm` no-op relabel, both stay legal even when
 *     the room currently has only one `gm` slot.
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
import { setSlotRoleMessage, slotsFromState } from "./useGameSession";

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
        name: "Set Slot Role Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: slot("gm", "GM", "gm"),
          gm2: slot("gm2", "GM Two", "gm"),
          alice: slot("alice", "Alice", "player"),
          bob: slot("bob", "Bob", "player"),
        },
      },
      tokens: {},
    },
  });
}

/**
 * Every server->client frame is delivered this late (order preserved). A loaded machine does
 * this for real: the server's in-memory state updates synchronously, but its broadcast and
 * `game_undo_state` frames reach the clients some time later. The injected latency keeps that
 * window open on every run, so a test that reads server state and then baselines client-side
 * counters fails here deterministically instead of only under a loaded `bun run test`.
 */
const DELIVERY_LATENCY_MS = 25;
function deliverLate(send: () => void): void {
  setTimeout(send, DELIVERY_LATENCY_MS);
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
            socket = { send: (d: string) => deliverLate(() => ws.send(d)), close: () => ws.close() };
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
  /** Send a pre-encoded frame — what the hook does with `encode(setSlotRoleMessage(...))`. */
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

/**
 * Demote "gm2" and wait until the command's frames have LANDED on the clients: Alice's
 * `game_change` showing the demotion, and the GM's `game_undo_state` reply. Waiting on server
 * state instead returns while those frames are still in flight; they then arrive after the
 * caller baselines its counts and get miscounted as the next command's broadcast/witness.
 */
async function demoteGm2(gm: GameClient, alice: GameClient): Promise<void> {
  const undoBefore = gm.count("game_undo_state");
  gm.sendRaw(encode(setSlotRoleMessage({ actorId: "gm", slotId: "gm2", role: "player" })));
  await waitFor(() => slotsFromState(alice.last("game_change")?.state, []).find((s) => s.id === "gm2")?.role === "player");
  await waitFor(() => gm.count("game_undo_state") > undoBefore);
}

describe("Phase 2.1 — useGameSession.setSlotRole (setSlotRoleMessage) over real ws", () => {
  test("promotes a player to gm and a THIRD already-connected client sees it via game_change, unreloaded", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const bob = await join({ slotId: "bob" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // Bob has seen "alice" as a player in his own welcome state.
    expect(slotsFromState(bob.last("game_welcome")!.state, []).find((s) => s.id === "alice")?.role).toBe("player");

    // The exact frame `setSlotRole("alice", "gm")` would send.
    gm.sendRaw(encode(setSlotRoleMessage({ actorId: "gm", slotId: "alice", role: "gm" })));

    // Bob — who sent nothing and did nothing but stay connected — gets a fresh broadcast
    // whose derived slot-presence list shows "alice" promoted. This is the load-bearing
    // half: the row can only ever have changed on Bob's OWN client via the broadcast,
    // since Bob's client never touched local slot state.
    await waitFor(() => slotsFromState(bob.last("game_change")?.state, []).find((s) => s.id === "alice")?.role === "gm");

    // The GM's own view (round-tripped through its own game_change) agrees.
    await waitFor(() => slotsFromState(gm.last("game_change")?.state, []).find((s) => s.id === "alice")?.role === "gm");

    // Persisted: the durable game really holds the new role (not just an in-flight broadcast).
    expect(world.games.the().state.slots["alice"]).toMatchObject({ role: "gm" });

    gm.close();
    alice.close();
    bob.close();
    await settle();
  });

  test("demotes a gm to player when a second gm slot remains", async () => {
    const gm = await join({ hostKey: "gm" });
    const gm2 = await join({ slotId: "gm2" });
    const alice = await join({ slotId: "alice" });

    // Two gm slots exist in this fixture ("gm", "gm2"), so demoting "gm2" is legal.
    gm.sendRaw(encode(setSlotRoleMessage({ actorId: "gm", slotId: "gm2", role: "player" })));

    await waitFor(() => slotsFromState(alice.last("game_change")?.state, []).find((s) => s.id === "gm2")?.role === "player");
    expect(world.games.the().state.slots["gm2"]).toMatchObject({ role: "player" });

    gm.close();
    gm2.close();
    alice.close();
    await settle();
  });

  test("demoting the room's only GM slot is a silent no-op (mirrors remove_slot's last-GM refusal)", async () => {
    const gm = await join({ hostKey: "gm" });
    const gm2 = await join({ slotId: "gm2" });
    const alice = await join({ slotId: "alice" });

    // Demote BOTH gm slots down to one first, so "gm" is genuinely the room's sole gm slot —
    // then the guard under test applies to it.
    await demoteGm2(gm, alice);

    const beforeChangeCount = alice.count("game_change");
    const beforeUndoCount = gm.count("game_undo_state");
    gm.sendRaw(encode(setSlotRoleMessage({ actorId: "gm", slotId: "gm", role: "player" })));

    // Witness: `applyWireCommand`'s reject branch (`backend/src/gameRoom.ts`) still calls
    // `sendUndoState(slotId)` for the ISSUING slot even when the reducer rejects the command —
    // so the GM (who sent this) receiving a fresh `game_undo_state` is proof the server has
    // actually finished processing the rejected command. Only once that's landed do the
    // absences below mean anything (a hollow negative otherwise — this worktree's CLAUDE.md
    // "Assertion races" shape (c)).
    await waitFor(() => gm.count("game_undo_state") > beforeUndoCount);

    expect(alice.count("game_change")).toBe(beforeChangeCount); // no broadcast fired
    expect(gm.has("game_reject")).toBe(false); // no error reply either
    expect(world.games.the().state.slots["gm"]).toMatchObject({ role: "gm" }); // unchanged, still gm

    gm.close();
    gm2.close();
    alice.close();
    await settle();
  });

  test("a gm-to-gm no-op relabel stays legal even as the room's sole GM", async () => {
    const gm = await join({ hostKey: "gm" });
    const gm2 = await join({ slotId: "gm2" });
    const alice = await join({ slotId: "alice" });

    await demoteGm2(gm, alice);

    // "gm" is now the sole gm slot — a gm->gm relabel (no actual demotion) must still succeed.
    const beforeChangeCount = alice.count("game_change");
    gm.sendRaw(encode(setSlotRoleMessage({ actorId: "gm", slotId: "gm", role: "gm" })));

    await waitFor(() => alice.count("game_change") > beforeChangeCount);
    expect(world.games.the().state.slots["gm"]).toMatchObject({ role: "gm" });

    gm.close();
    gm2.close();
    alice.close();
    await settle();
  });
});
