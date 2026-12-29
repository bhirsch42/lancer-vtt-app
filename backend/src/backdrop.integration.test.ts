/**
 * **The narrative backdrop persists and reaches a reconnecting client** (narrative-backdrop 1.1).
 *
 * The real `WorldRooms` boot over an `InMemoryWorldStore`; a second boot over the same store stands
 * in for a server restart, and a fresh socket's `game_welcome` stands in for a player reconnecting.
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
        name: "Backdrop Test",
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
  /** The backdrop on the last state this socket was sent (welcome or change). */
  backdrop(): unknown {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.type === "game_welcome" || m.type === "game_change") return (m.state as { backdrop?: unknown }).backdrop;
    }
    return undefined;
  }
}

const reboot = (store: InMemoryWorldStore) => WorldRooms.boot(store, { hostKey: "gm", compendium });
const setBackdrop = (world: WorldRooms, entryId: string | null) =>
  world.game.handle("gm", { type: "game_command", actorId: "gm", command: { type: "set_backdrop", actorId: "gm", entryId } });

/** A player reconnecting to `world` on a fresh socket (which kicks the old one); returns the new socket. */
async function reconnect(world: WorldRooms): Promise<FakeSocket> {
  const sock = new FakeSocket();
  await world.game.hello(sock, { token: "tok-alice" });
  return sock;
}

describe("the narrative backdrop (narrative-backdrop 1.1)", () => {
  test("set reaches a live player, a reconnecting player, and a restarted server; clear and undo do too", async () => {
    const store = freshStore();
    const world = await reboot(store);
    let alice = await reconnect(world);
    expect(alice.backdrop()).toBeNull();

    // Live, then on a reconnect to the same server, then on a restarted one.
    await setBackdrop(world, "verdigris");
    expect(alice.backdrop()).toBe("verdigris");
    alice = await reconnect(world);
    expect(alice.backdrop()).toBe("verdigris");
    expect((await reconnect(await reboot(store))).backdrop()).toBe("verdigris");

    await setBackdrop(world, null);
    expect(alice.backdrop()).toBeNull();
    expect((await reconnect(await reboot(store))).backdrop()).toBeNull();

    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(alice.backdrop()).toBe("verdigris");
    expect((await reconnect(await reboot(store))).backdrop()).toBe("verdigris");
  });

  test("a player cannot set the backdrop", async () => {
    const world = await reboot(freshStore());
    await world.game.handle("alice", { type: "game_command", actorId: "alice", command: { type: "set_backdrop", actorId: "alice", entryId: "verdigris" } });
    expect(world.game.state.backdrop).toBeNull();
  });
});
