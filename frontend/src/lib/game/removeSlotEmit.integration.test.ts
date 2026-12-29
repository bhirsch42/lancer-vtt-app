/**
 * Emit proof for the **SLOTS.app remove-slot path**. `useGameSession`'s `removeSlot` is the
 * browser-side emitter SLOTS.app calls; this drives its *literal emit core*
 * (`removeSlotMessage`, the exported message builder the hook sends verbatim) over a **real
 * `/ws/game` round-trip**, mirroring `defineSlotEmit.integration.test.ts` exactly (same
 * self-contained harness, same `GameClient` helper), and asserts:
 *
 *   - the exact frame `removeSlot(slotId)` would send removes the slot server-side (the
 *     reducer applies it, the durable game loses the slot);
 *   - a **third, already-connected** client — one that took no part in the removal — receives
 *     a fresh `game_change` broadcast whose `state.slots` no longer carries the removed slot,
 *     so `slotsFromState` (what SLOTS.app renders off) reflects the removal **without a
 *     reload**;
 *   - the reducer's last-GM-slot refusal (`packages/domain/src/game/reducer.ts`) is a
 *     **silent no-op on the wire** exactly like a `define_slot` collision — no `game_reject`,
 *     no broadcast — gated behind a positive witness (the issuing GM's own `game_undo_state`
 *     count increasing) so the absence assertions aren't a hollow negative.
 *
 * Self-contained (its own `WorldRooms` + Hono app over an ephemeral `Bun.serve`, mirrors
 * `defineSlotEmit.integration.test.ts` exactly) so it can't collide with the other real-ws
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
import { defineSlotMessage, passwordSetFromState, removeSlotMessage, slotsFromState } from "./useGameSession";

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
        name: "Remove Slot Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: slot("gm", "GM", "gm"),
          alice: slot("alice", "Alice", "player"),
          bob: slot("bob", "Bob", "player"),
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
  /** Send a pre-encoded frame — what the hook does with `encode(removeSlotMessage(...))`. */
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

describe("Phase 2.2 — useGameSession.removeSlot (removeSlotMessage) over real ws", () => {
  test("removes a slot and a THIRD already-connected client sees it via game_change, unreloaded", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    const bob = await join({ slotId: "bob" });
    expect(gm.last("game_welcome")!.role).toBe("gm");

    // Bob has seen "alice" in his own welcome state.
    expect(slotsFromState(bob.last("game_welcome")!.state, []).some((s) => s.id === "alice")).toBe(true);

    // The exact frame `removeSlot("alice")` would send.
    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "alice" })));

    // Bob — who sent nothing and did nothing but stay connected — gets a fresh broadcast
    // whose derived slot-presence list no longer carries "alice". This is the load-bearing
    // half: the row can only ever have disappeared from Bob's OWN client via the broadcast,
    // since Bob's client never touched local slot state.
    await waitFor(() => !slotsFromState(bob.last("game_change")?.state, []).some((s) => s.id === "alice"));

    // The GM's own view (round-tripped through its own game_change) agrees.
    await waitFor(() => !slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "alice"));

    // Persisted: the durable game really lost the slot (not just an in-flight broadcast).
    expect(world.games.the().state.slots["alice"]).toBeUndefined();

    gm.close();
    alice.close();
    bob.close();
    await settle();
  });

  test("removing the room's only GM slot is a silent no-op (mirrors the define_slot collision reject)", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });

    // "gm" is the only gm-role slot in this fixture — the reducer's last-GM guard
    // (`packages/domain/src/game/reducer.ts`) hard-rejects removing it.
    const beforeChangeCount = alice.count("game_change");
    const beforeUndoCount = gm.count("game_undo_state");
    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "gm" })));

    // Witness: `applyWireCommand`'s reject branch (`backend/src/gameRoom.ts`) still calls
    // `sendUndoState(slotId)` for the ISSUING slot even when the reducer rejects the command —
    // so the GM (who sent this) receiving a fresh `game_undo_state` is proof the server has
    // actually finished processing the rejected command. Only once that's landed do the
    // absences below mean anything (a hollow negative otherwise — this worktree's CLAUDE.md
    // "Assertion races" shape (c)).
    await waitFor(() => gm.count("game_undo_state") > beforeUndoCount);

    expect(alice.count("game_change")).toBe(beforeChangeCount); // no broadcast fired
    expect(gm.has("game_reject")).toBe(false); // no error reply either
    expect(world.games.the().state.slots["gm"]).toMatchObject({ role: "gm" }); // unchanged, still present

    gm.close();
    alice.close();
    await settle();
  });
});

/**
 * `evictOrphanedConnections()` — removing a slot must not leave its socket lingering,
 * orphaned, receiving broadcasts forever. Extends the harness above (same self-contained
 * `WorldRooms` + real ws).
 */
describe("Phase 2.4 — evictOrphanedConnections (removal kicks the orphaned connection)", () => {
  test("(a) a seated player's socket gets game_kicked{reason:removed} AND actually closes, and leaves connectedSlotIds()", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });
    expect(world.game.connectedSlotIds()).toContain("bob");

    let bobSocketClosed = false;
    bob.ws.addEventListener("close", () => {
      bobSocketClosed = true;
    });

    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "bob" })));

    // The positive witness: the message itself. "Reconnect fails" would be a false green
    // (it also fails for the UNRELATED reason of the slot being gone), and "the command
    // returned success" is no evidence the *socket* did anything.
    await waitFor(() => bob.has("game_kicked"));
    expect(bob.last("game_kicked")).toEqual({ type: "game_kicked", reason: "removed" });

    // The socket actually closed at the transport level.
    await waitFor(() => bobSocketClosed);
    expect(bobSocketClosed).toBe(true);

    // And the room's own bookkeeping agrees — the slot left the live connection set.
    await waitFor(() => !world.game.connectedSlotIds().includes("bob"));
    expect(world.game.connectedSlotIds()).not.toContain("bob");

    gm.close();
    await settle();
  });

  test("(b) THE RE-ADMIT PIN: after remove + redefine of a same-id slot, the old remembered token is rejected (bad_token), never re-admitted past the room password", async () => {
    const gm = await join({ hostKey: "gm" });

    // A room password is set so the bypass under test is meaningful: a genuinely NEW
    // player joining "bob" must supply it. The defect was that the OLD token skipped
    // this entirely (the token path has no password check, by design — it's the
    // reclaim credential) once a same-id slot existed again.
    gm.sendRaw(encode({ type: "game_set_password", password: "hunter2" }));
    await waitFor(() => passwordSetFromState(gm.last("game_change")?.state));

    const bob = await join({ slotId: "bob", password: "hunter2" });
    const bobToken = bob.token;
    expect(bobToken).toBeTruthy();

    // GM removes bob's slot.
    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "bob" })));
    await waitFor(() => !slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "bob"));

    // GM later redefines a NEW slot that happens to slugify to the same id "bob" (e.g.
    // re-typing "Bob" into SLOTS.app — `mintSlotId` is deterministic on the name).
    gm.sendRaw(encode(defineSlotMessage({ actorId: "gm", slotId: "bob", name: "Bob", role: "player" })));
    await waitFor(() => slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "bob"));

    // The impostor presents the OLD token on a token-only hello. Pre-fix this
    // authenticates OK (the token still resolves via `slotForToken` to the live "bob"
    // slot) — WITHOUT ever touching the room password. Post-fix it must be `bad_token`:
    // removal revoked the token, so the new "bob" is a stranger to it.
    const impostor = new GameClient(gameUrl);
    await impostor.open();
    impostor.send({ type: "game_hello", token: bobToken! });
    await waitFor(() => impostor.has("game_reject") || impostor.has("game_welcome"));
    expect(impostor.last("game_reject")?.reason).toBe("bad_token");
    expect(impostor.has("game_welcome")).toBe(false);

    gm.close();
    impostor.close();
    await settle();
  });

  test("(c) redo of remove_slot ALSO kicks whatever is now bound to the slot (proves the sweep sits at broadcastChange, not the wire handler)", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });

    // Direct removal (setup — establishes an undo/redo pair on the GM's stack).
    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "bob" })));
    await waitFor(() => bob.has("game_kicked"));

    // Undo restores the "bob" slot. Its old token was revoked at removal, so a fresh
    // connection has to log in anew (no password set in this test's fixture).
    gm.sendRaw(encode({ type: "game_undo", actorId: "gm" }));
    await waitFor(() => slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "bob"));

    const bob2 = await join({ slotId: "bob" });
    expect(bob2.has("game_welcome")).toBe(true);
    await waitFor(() => world.game.connectedSlotIds().includes("bob"));

    // Redo re-applies the removal — via `game_redo`, NOT the `remove_slot` wire
    // command's own branch — and must ALSO kick whoever is now bound to "bob". If the
    // sweep were hard-coded into `applyWireCommand`'s `remove_slot` case instead of
    // living at the generic `broadcastChange()` chokepoint, this would never fire.
    gm.sendRaw(encode({ type: "game_redo", actorId: "gm" }));
    await waitFor(() => bob2.has("game_kicked"));
    expect(bob2.last("game_kicked")).toEqual({ type: "game_kicked", reason: "removed" });
    await waitFor(() => !world.game.connectedSlotIds().includes("bob"));

    gm.close();
    await settle();
  });

  test("(d) removing a FREE (unconnected) slot kicks nobody and disturbs no other connection", async () => {
    const gm = await join({ hostKey: "gm" });
    const alice = await join({ slotId: "alice" });
    // "bob" is defined in the fixture but never connects.

    const aliceKickedBefore = alice.count("game_kicked");
    const gmKickedBefore = gm.count("game_kicked");

    gm.sendRaw(encode(removeSlotMessage({ actorId: "gm", slotId: "bob" })));
    await waitFor(() => !slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "bob"));

    // No kick anywhere — neither connected slot was ever bound to "bob".
    expect(alice.count("game_kicked")).toBe(aliceKickedBefore);
    expect(gm.count("game_kicked")).toBe(gmKickedBefore);
    expect(world.game.connectedSlotIds().sort()).toEqual(["alice", "gm"]);

    gm.close();
    alice.close();
    await settle();
  });

  test("(e) undo of define_slot ALSO kicks whatever connected to the newly-defined slot (the original justification for the broadcastChange chokepoint — must survive the reset-cause fix)", async () => {
    const gm = await join({ hostKey: "gm" });

    // The GM defines a brand-new slot (not in the fixture) and someone connects to it.
    gm.sendRaw(encode(defineSlotMessage({ actorId: "gm", slotId: "carol", name: "Carol", role: "player" })));
    await waitFor(() => slotsFromState(gm.last("game_change")?.state, []).some((s) => s.id === "carol"));

    const carol = await join({ slotId: "carol" });
    expect(carol.has("game_welcome")).toBe(true);
    await waitFor(() => world.game.connectedSlotIds().includes("carol"));

    // Undo walks back the define_slot — its inverse is `remove_slot`, a plain "command"
    // cause (no world-reset event), so this must still evict, exactly like a direct
    // `remove_slot` would. This is the scenario the chokepoint placement (at
    // `broadcastChange`, not the wire `remove_slot` handler) exists to cover — a blanket
    // "don't evict on undo/redo" would break it.
    gm.sendRaw(encode({ type: "game_undo", actorId: "gm" }));
    await waitFor(() => carol.has("game_kicked"));
    expect(carol.last("game_kicked")).toEqual({ type: "game_kicked", reason: "removed" });
    await waitFor(() => !world.game.connectedSlotIds().includes("carol"));
    expect(world.game.state.slots["carol"]).toBeUndefined();

    gm.close();
    await settle();
  });
});

/**
 * `broadcastChange`'s `"world-reset"` cause. `reset_world`'s reducer case keeps only GM
 * slots (`packages/domain/src/game/reducer.ts`, `slots: gmSlots`), so a world reset makes
 * every connected PLAYER's slot absent from `state.slots` — the exact same observable
 * condition `remove_slot` produces, but from a different intent (wipe-and-rebuild, not
 * "this person no longer belongs here"). The eviction sweep above fires on that absence,
 * so these cases pin that it must NOT fire when the absence comes from a reset, in either
 * direction (forward, and redo of one) — the mirror of (c) above, which pins that redo of
 * `remove_slot` MUST still evict.
 */
describe("BLOCKER close-out — reset_world does NOT evict (same absence, different intent)", () => {
  test("(e) a forward reset_world evicts nobody: the player stays connected, in connectedSlotIds(), with its token intact", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });
    const bobToken = bob.token;
    expect(bobToken).toBeTruthy();
    expect(world.game.connectedSlotIds().sort()).toEqual(["bob", "gm"]);

    const bobKickedBefore = bob.count("game_kicked");
    gm.sendRaw(encode({ type: "game_reset_world" }));

    // Positive witness the reset actually ran (the dedicated ack), before trusting any
    // absence below — a hollow negative otherwise.
    await waitFor(() => gm.has("game_world_reset"));

    // The reducer really did drop bob's slot from GameState (only GM slots survive) —
    // so the "no eviction" result below is a genuine test of the eviction gate, not a
    // vacuous pass because there was nothing to evict in the first place.
    expect(world.game.state.slots["bob"]).toBeUndefined();
    expect(world.game.state.slots["gm"]).toBeDefined();

    // bob's socket never got kicked, never closed, and the room still counts it live.
    expect(bob.count("game_kicked")).toBe(bobKickedBefore);
    expect(bob.has("game_kicked")).toBe(false);
    expect(world.game.connectedSlotIds()).toContain("bob");
    // The reclaim token is untouched — revocation is scoped to removal, not to every way
    // a slot can vanish from state.
    expect(world.game.tokenSnapshot()["bob"]).toBe(bobToken!);

    gm.close();
    bob.close();
    await settle();
  });

  test("(f) redo of reset_world ALSO evicts nobody (proves the sweep sits at broadcastChange's cause, not just the forward wire path)", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });
    const bobToken = bob.token;

    gm.sendRaw(encode({ type: "game_reset_world" }));
    await waitFor(() => gm.has("game_world_reset"));
    expect(world.game.state.slots["bob"]).toBeUndefined();
    expect(bob.has("game_kicked")).toBe(false);

    // Undo restores the full pre-reset roster (world_restored) — bob's slot (and its
    // still-live, still-bound socket) comes back. Nothing to evict here either, since
    // bob was never kicked in the first place.
    gm.sendRaw(encode({ type: "game_undo", actorId: "gm" }));
    await waitFor(() => world.game.state.slots["bob"] !== undefined);
    expect(bob.has("game_kicked")).toBe(false);
    expect(world.game.connectedSlotIds()).toContain("bob");

    // Redo re-applies reset_world — via `game_redo`, not the forward `resetWorld` wire
    // path — and must likewise NOT kick bob.
    const bobKickedBeforeRedo = bob.count("game_kicked");
    gm.sendRaw(encode({ type: "game_redo", actorId: "gm" }));
    await waitFor(() => world.game.state.slots["bob"] === undefined);

    expect(bob.count("game_kicked")).toBe(bobKickedBeforeRedo);
    expect(bob.has("game_kicked")).toBe(false);
    expect(world.game.connectedSlotIds()).toContain("bob");
    expect(world.game.tokenSnapshot()["bob"]).toBe(bobToken!);

    gm.close();
    bob.close();
    await settle();
  });

  test("(g) a LATER unrelated command-cause broadcast after a reset does NOT retroactively evict the still-connected player (the fix the browser flow was catching)", async () => {
    const gm = await join({ hostKey: "gm" });
    const bob = await join({ slotId: "bob" });
    const bobToken = bob.token;

    gm.sendRaw(encode({ type: "game_reset_world" }));
    await waitFor(() => gm.has("game_world_reset"));
    // Positive witness the reset actually ran (dropped bob's slot) before trusting the
    // "not evicted yet" read below — a hollow negative otherwise.
    expect(world.game.state.slots["bob"]).toBeUndefined();
    expect(bob.has("game_kicked")).toBe(false);

    // An UNRELATED later command — a plain "command"-cause `broadcastChange()` (here
    // `applySetPassword`, which touches no slot) — must not re-run the eviction sweep
    // against bob's now-permanently-missing slot and kick him retroactively, when the
    // ONLY thing that ever happened to him was the reset the "world-reset" cause
    // exemption protects. `live-world-reset.e2e.ts` covers the same ground in a browser.
    const gmGameChangesBefore = gm.count("game_change");
    gm.sendRaw(encode({ type: "game_set_password", password: "hunter2" }));
    // Positive witness the unrelated broadcast actually fired, read off the GM's own
    // socket. Bob's socket cannot be the witness: if the regression is present he is
    // kicked-and-closed BEFORE the send loop runs and never receives this game_change, so
    // a `waitFor` on bob's own count would time out instead of catching the kick.
    await waitFor(() => gm.count("game_change") > gmGameChangesBefore);

    expect(bob.has("game_kicked")).toBe(false);
    expect(world.game.connectedSlotIds()).toContain("bob");
    expect(world.game.tokenSnapshot()["bob"]).toBe(bobToken!);

    gm.close();
    bob.close();
    await settle();
  });
});
