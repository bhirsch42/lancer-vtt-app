/**
 * **Undo/redo of an event-less Game command must persist and broadcast** (game-undo-eventless-flush).
 *
 * Most Game commands (`set_slot_role`, `define_slot`, view-state…) emit no domain events, and
 * `History.undo`/`redo` return `ok([])` both for "applied, event-less" and "nothing happened".
 * A room that gates its flush on the event count therefore changes memory only: the undo never
 * reaches `session.json`, never reaches the other sockets, and a restart silently reverts it.
 *
 * Driven at the tier where the bug lives: the real `WorldRooms` boot over an
 * `InMemoryWorldStore`, then a SECOND boot over the same store stands in for a server restart.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { decode, type GameServerMessage } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";

const compendium = loadCoreCompendium();

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore(): InMemoryWorldStore {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Undo Persist Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player") },
      },
      tokens: { gm: "tok-gm", alice: "tok-alice" },
    },
  });
}

class FakeSocket {
  readonly messages: GameServerMessage[] = [];
  send(data: string): void {
    this.messages.push(decode<GameServerMessage>(data));
  }
  close(): void {}
  changes(): number {
    return this.messages.filter((m) => m.type === "game_change").length;
  }
}

const promoteAlice = (world: WorldRooms) =>
  world.game.handle("gm", {
    type: "game_command",
    actorId: "gm",
    command: { type: "set_slot_role", actorId: "gm", slotId: "alice", role: "gm" },
  });

const reboot = (store: InMemoryWorldStore) => WorldRooms.boot(store, { hostKey: "gm", compendium });

describe("GameRoom — undo/redo of an event-less command (game-undo-eventless-flush)", () => {
  test("undo of set_slot_role survives a restart and reaches the other sockets", async () => {
    const store = freshStore();
    const world = await reboot(store);
    const alice = new FakeSocket();
    await world.game.hello(alice, { token: "tok-alice" });

    await promoteAlice(world);
    // The window: the forward command itself persists (it always did).
    expect((await reboot(store)).game.state.slots.alice!.role).toBe("gm");

    const before = alice.changes();
    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(world.game.state.slots.alice!.role).toBe("player");
    expect((await reboot(store)).game.state.slots.alice!.role).toBe("player");
    expect(alice.changes()).toBe(before + 1);

    await world.game.handle("gm", { type: "game_redo", actorId: "gm" });
    expect(alice.changes()).toBe(before + 2);
    expect((await reboot(store)).game.state.slots.alice!.role).toBe("gm");
  });

  test("an undo with nothing on the stack flushes and broadcasts nothing", async () => {
    const store = freshStore();
    const world = await reboot(store);
    const alice = new FakeSocket();
    await world.game.hello(alice, { token: "tok-alice" });
    const before = alice.changes();
    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(alice.changes()).toBe(before);
  });
});
