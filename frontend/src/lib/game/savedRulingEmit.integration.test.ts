/**
 * Emit proof for the **saved-ruling library path**. `useGameSession`'s
 * `saveRuling`/`deleteSavedRuling` are the browser-side emitters the palette's KEEP affordance and
 * the EDIT-surface library manager call; this drives their *literal emit cores*
 * (`saveRulingMessage`/`deleteSavedRulingMessage`, the exported builders the hook sends verbatim)
 * over a **real `/ws/game` round-trip**.
 *
 * Two claims, and the second is the one that needs a real socket:
 *
 *   - the exact frame the hook would send lands the entry server-side (the reducer applies it,
 *     the durable game gains the row);
 *   - a **second, already-connected** client — which took no part in the save — receives a fresh
 *     `game_change` whose `state.savedRulings` carries the new entry, so `savedRulingsFromState`
 *     (what the palette renders off) reflects it **without a reload**. Nothing is asserted off
 *     local state, only off what the OTHER client's socket received.
 *
 * It also pins the projection at the wire: the second client here is a **PLAYER**, and it
 * genuinely receives the library. That is deliberate, not an oversight — `projectGame` is
 * role-blind, a player client simply has no UI that reads the field, and a test that used a GM
 * for this would quietly stop noticing if someone added a role branch.
 *
 * Self-contained (its own `WorldRooms` + Hono app over an ephemeral `Bun.serve`) so it can't
 * collide with the other real-ws suites over the shared module / `process.env`.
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
import { deleteSavedRulingMessage, saveRulingMessage, savedRulingsFromState } from "./useGameSession";
import { mintSavedRulingId } from "../encounter/savedRulings";
import type { SavedRuling } from "@lancer-vtt/domain";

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
        name: "Saved Ruling Test",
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
  /** Send a pre-encoded frame — what the hook does with `encode(saveRulingMessage(...))`. */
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


const FLANK: SavedRuling = {
  id: "flanking",
  label: "Flanking",
  status: "GM Ruling: Flank",
  defaultReason: "you flanked them",
  ruling: { accuracy: 1, consumeOnAttack: true },
};

describe("saved rulings — saveRuling/deleteSavedRuling emit over real ws", () => {
  test("a GM save reaches a SECOND already-connected client via game_change, unreloaded", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // Alice's library starts empty — a fresh world ships no saved rulings, only code presets.
    expect(savedRulingsFromState(alice.last("game_welcome")!.state)).toEqual([]);

    // The exact frame the palette's KEEP affordance would send, id minted the hook's way.
    const id = mintSavedRulingId("Flanking", []);
    expect(id).toBe("flanking");
    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: FLANK })));

    await waitFor(() => savedRulingsFromState(alice.last("game_change")?.state).length === 1);
    const seen = savedRulingsFromState(alice.last("game_change")!.state);
    expect(seen[0]).toEqual(FLANK);
    // The authoritative state agrees with what crossed the wire.
    expect(world.game.state.savedRulings["flanking"]).toEqual(FLANK);
  });

  test("a save onto an EXISTING id overwrites in place — the rename path (D4)", async () => {
    const gm = await join({ hostKey: "gm" });
    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: FLANK })));
    await waitFor(() => Object.keys(world.game.state.savedRulings).length === 1);

    // What the EDIT-surface manager's RENAME sends: the whole entry, same id, new label.
    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: { ...FLANK, label: "Flanking (revised)" } })));
    await waitFor(() => world.game.state.savedRulings["flanking"]?.label === "Flanking (revised)");
    expect(Object.keys(world.game.state.savedRulings)).toEqual(["flanking"]);
  });

  test("delete removes the row and the other client sees the removal", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: FLANK })));
    await waitFor(() => savedRulingsFromState(alice.last("game_change")?.state).length === 1);

    gm.sendRaw(encode(deleteSavedRulingMessage({ actorId: "gm", id: "flanking" })));
    await waitFor(() => savedRulingsFromState(alice.last("game_change")?.state).length === 0);
    expect(world.game.state.savedRulings).toEqual({});
  });

  test("a GM undo brings a deleted row back — the wholesale-snapshot inverse over the wire", async () => {
    const gm = await join({ hostKey: "gm" });
    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: FLANK })));
    await waitFor(() => Object.keys(world.game.state.savedRulings).length === 1);
    gm.sendRaw(encode(deleteSavedRulingMessage({ actorId: "gm", id: "flanking" })));
    await waitFor(() => Object.keys(world.game.state.savedRulings).length === 0);

    gm.send({ type: "game_undo", actorId: "gm" });
    await waitFor(() => Object.keys(world.game.state.savedRulings).length === 1);
    expect(world.game.state.savedRulings["flanking"]).toEqual(FLANK);
  });

  /**
   * The projection is role-blind, so a PLAYER's socket carries the library
   * too. Asserted positively rather than left implicit — if someone later adds a role branch to
   * `projectGame` to "hide" this, this test is what goes red and points at the decision.
   */
  test("a PLAYER client receives the library — projectGame is role-blind by design (D1)", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    expect(alice.last("game_welcome")!.role).toBe("player");

    gm.sendRaw(encode(saveRulingMessage({ actorId: "gm", savedRuling: FLANK })));
    await waitFor(() => savedRulingsFromState(alice.last("game_change")?.state).length === 1);
    expect(savedRulingsFromState(alice.last("game_change")!.state)[0]!.label).toBe("Flanking");
  });

  /**
   * The server wall, not the UI gate: a player who forged the frame is refused. The palette is
   * `isGm`-gated at its host, but that is an affordance — this is the wall behind it.
   */
  test("a PLAYER cannot save a ruling — the server gate refuses it", async () => {
    const alice = await join({ slotId: "alice" });
    alice.sendRaw(encode(saveRulingMessage({ actorId: "alice", savedRuling: FLANK })));
    await settle();
    expect(world.game.state.savedRulings).toEqual({});
    // And the refusal is SPOKEN, not a silent no-op: a
    // private `chat_appended` system entry on the refused socket alone. It names the inner
    // command's own verb, which is why `GAME_COMMAND_VERB` gained a `save_ruling` entry.
    const refusal = alice.messages.find(
      (m): m is Extract<typeof m, { type: "chat_appended" }> =>
        m.type === "chat_appended" && m.entry.kind === "system" && m.entry.event === "refused",
    );
    expect(refusal).toBeDefined();
    expect(refusal!.entry.kind === "system" && refusal!.entry.text).toBe("Refused — save a GM ruling is GM-only");
  });
});
