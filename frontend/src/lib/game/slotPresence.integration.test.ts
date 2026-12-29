/**
 * **Live slot presence** over real websockets.
 *
 * The slot-based "who's here" is driven by the Game room's `game_change` broadcast: every
 * join/leave/reclaim re-broadcasts the full authoritative `state` (the slot roster) plus
 * the live `connected` set. This is the server half, driven against the **real Bun
 * backend** (`/ws/game` + the live `GameRoom`) re-served on an ephemeral port with real
 * `WebSocket`s.
 *
 * It proves:
 *   - two clients log into different slots → each sees BOTH slots, and the OTHER's slot
 *     reported `connected` with its role, off the live `game_change` broadcast;
 *   - one disconnects → the remaining client receives a fresh `game_change` whose
 *     `connected` set no longer includes the departed slot (its slot is "available").
 *
 * The frontend half — `useGameSession` deriving `session.slots` from this
 * same `game_change` (state.slots ⋈ connected) and the lobby rendering it — is a pure
 * mapping (`slotsFromState`) over exactly the `{ state, connected }` this test asserts,
 * so proving the broadcast carries the right data proves the pane shows the right data.
 *
 * Slots are seeded directly on the live singleton `activeGameRoom` (the backend's test
 * seam) — the "a GM defined these slots" precondition. No password here, so the focus
 * stays on join/leave presence rather than the auth paths (covered in
 * `remoteGame.integration.test.ts`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "./restLogin";
import { WS_GAME_PATH, encode, decode } from "@lancer-vtt/shared";
import type { GameClientMessage, GameServerMessage } from "@lancer-vtt/shared";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../../backend/src/testWorldEnv";
import backend, { activeGameRoom } from "../../../../backend/src/index";
import { slotsFromState, type SlotPresence } from "./useGameSession";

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
  /** The most recent `game_change` (the live presence broadcast). */
  lastChange(): Extract<GameServerMessage, { type: "game_change" }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i]!.type === "game_change") return this.messages[i] as Extract<GameServerMessage, { type: "game_change" }>;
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

/** The slot-presence list as the lobby would derive it from a client's latest change. */
function presenceFrom(client: GameClient): SlotPresence[] {
  const change = client.lastChange();
  if (change === undefined) return [];
  return slotsFromState(change.state, change.connected);
}

let server: ReturnType<typeof Bun.serve>;
let wsUrl: string;

beforeAll(async () => {
  const b = backend as { fetch: (req: Request, server: unknown) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  wsUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;

  // Precondition: a GM defined a gm slot + two player slots (no room password). The
  // `activeGameRoom` is a process-wide singleton shared with the other game integration
  // tests, so guard each `define_slot` — a sibling test may already have defined `gm`,
  // and `define_slot` on an existing slot rejects ("slot already exists"). We pick
  // test-unique player slot ids (`cass`/`dex`) so the presence assertions are isolated.
  // Clear any room password a sibling integration test left on the shared singleton, so
  // these password-less joins are deterministic regardless of test-file order (files run
  // sequentially in one Bun process; a later suite re-sets its own password in its setup).
  await activeGameRoom.applyGameCommand({ type: "set_room_password", actorId: "setup", passwordHash: null }, "setup");
  const existing = (id: string): boolean => activeGameRoom.state.slots[id] !== undefined;
  if (!existing("gm")) await activeGameRoom.applyGameCommand({ type: "define_slot", actorId: "setup", slotId: "gm", name: "GM", role: "gm" }, "setup");
  if (!existing("cass")) await activeGameRoom.applyGameCommand({ type: "define_slot", actorId: "setup", slotId: "cass", name: "Cass", role: "player" }, "setup");
  if (!existing("dex")) await activeGameRoom.applyGameCommand({ type: "define_slot", actorId: "setup", slotId: "dex", name: "Dex", role: "player" }, "setup");
});

afterAll(() => {
  server.stop(true);
});

describe("Phase 2 — live slot presence (real ws)", () => {
  test("two clients in different slots each see the other's slot connected, with role", async () => {
    const cass = new GameClient(wsUrl);
    await cass.open();
    cass.send({ type: "game_hello", token: await loginForToken({ slotId: "cass" }, wsUrl) });
    await waitFor(() => cass.has("game_welcome"));

    const dex = new GameClient(wsUrl);
    await dex.open();
    dex.send({ type: "game_hello", token: await loginForToken({ slotId: "dex" }, wsUrl) });
    await waitFor(() => dex.has("game_welcome"));

    // Both connected → the room re-broadcast a `game_change` carrying both as connected.
    await waitFor(() => (cass.lastChange()?.connected ?? []).includes("dex"));
    await waitFor(() => (dex.lastChange()?.connected ?? []).includes("cass"));

    // What the lobby pane would render for each client (slot ⋈ connected):
    const cassView = presenceFrom(cass);
    const dexSlotFromCass = cassView.find((s) => s.id === "dex")!;
    expect(dexSlotFromCass).toEqual({ id: "dex", name: "Dex", role: "player", connected: true });
    // Cass also sees its own slot connected, and the (empty) gm slot not connected.
    expect(cassView.find((s) => s.id === "cass")!.connected).toBe(true);
    expect(cassView.find((s) => s.id === "gm")!.connected).toBe(false);

    const dexView = presenceFrom(dex);
    expect(dexView.find((s) => s.id === "cass")!).toEqual({ id: "cass", name: "Cass", role: "player", connected: true });

    cass.close();
    dex.close();
    await waitFor(() => activeGameRoom.connectedSlotIds().length === 0);
  });

  test("one disconnects → the remaining client's slot view shows it available", async () => {
    const cass = new GameClient(wsUrl);
    await cass.open();
    cass.send({ type: "game_hello", token: await loginForToken({ slotId: "cass" }, wsUrl) });
    await waitFor(() => cass.has("game_welcome"));

    const dex = new GameClient(wsUrl);
    await dex.open();
    dex.send({ type: "game_hello", token: await loginForToken({ slotId: "dex" }, wsUrl) });
    await waitFor(() => dex.has("game_welcome"));
    await waitFor(() => (cass.lastChange()?.connected ?? []).includes("dex"));

    // Dex leaves → the room broadcasts a fresh `game_change` to the survivors.
    dex.close();
    await waitFor(() => !(cass.lastChange()?.connected ?? []).includes("dex"));

    const cassView = presenceFrom(cass);
    // Dex's slot is still listed (it's a defined slot) but now reads as not-connected.
    expect(cassView.find((s) => s.id === "dex")!.connected).toBe(false);
    expect(cassView.find((s) => s.id === "cass")!.connected).toBe(true);

    cass.close();
    await waitFor(() => activeGameRoom.connectedSlotIds().length === 0);
  });
});
