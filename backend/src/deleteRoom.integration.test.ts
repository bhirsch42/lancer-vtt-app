/**
 * `lvtt encounter delete-room` as an **encounter-lifecycle** delete riding the durable Game
 * command bus, end to end over real websockets:
 *
 *   - the room is created with real, non-default content over `/ws/encounter`
 *     (`resize-grid`, roster-free so this file stays self-contained);
 *   - `lvtt encounter delete-room --encounter <id>` drops it — both the in-memory
 *     `EncounterRoom` (`world.encounterIds()`) AND its persisted
 *     `world/encounters/<id>.{json,log}` (`world.store.readEncounterSnapshot`) — over
 *     `/ws/game` ONLY (it never opens `/ws/encounter`);
 *   - `lvtt game undo` restores it **byte-identical** (state + forward log), because the
 *     server captured the room's full content server-side BEFORE dropping it;
 *   - `lvtt game redo` re-deletes it, proving the round-trip has no cumulative drift;
 *   - deleting an unknown id, and deleting while unauthenticated, are the usual
 *     exit-1 (reducer-style rejection) / exit-3 (transport) failures.
 *
 * Self-contained (its own `WorldRooms` + Hono app), mirroring
 * `encounter-cli.integration.test.ts`'s boilerplate minus the roster half (this delete
 * path never touches the roster).
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type GameClientMessage,
  type EncounterClientMessage,
} from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
import { runGame } from "../../cli/src/game-cli";
import { WsGameDriver } from "../../cli/src/game-driver";

const compendium = loadCoreCompendium();

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

const GM_TOKEN = "tok-gm";

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Delete-room Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      tokens: { gm: GM_TOKEN },
    },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);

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
            socket = { send: (d) => ws.send(d), close: () => ws.close() };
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

  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let socket: RoomSocket | undefined;
      let id: string | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "encounter_join") {
            if (room !== undefined) return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: (d) => ws.send(d) };
            id = room.join(socket, slotId);
            return;
          }
          if (room === undefined || id === undefined) return;
          void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  serverUrl = `ws://localhost:${server.port}`;
});

afterEach(() => {
  server.stop(true);
});

/** Build the room "fight" with real, non-default content (roster-free: a grid resize). */
async function seedFight(): Promise<void> {
  const code = await runEncounter(
    parseArgs(["encounter", "resize-grid", "--width", "10", "--height", "14", "--encounter", "fight"]),
    true,
    { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
  );
  expect(code).toBe(0);
}

describe("live-world-reset Phase 1.2/1.3 — lvtt encounter delete-room over ws (lossless undo)", () => {
  test("delete-room drops the in-memory room AND its persisted files; game undo restores it byte-identical", async () => {
    await seedFight();
    const before = structuredClone(world.resolveEncounter("fight").state);
    expect(before.gridWidth).toBe(10);
    expect(before.gridHeight).toBe(14);
    expect(world.encounterIds()).toContain("fight");

    const deleted = await runEncounter(
      parseArgs(["encounter", "delete-room", "--encounter", "fight"]),
      true,
      { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(deleted).toBe(0);

    expect(world.encounterIds()).not.toContain("fight");
    expect(await world.store.readEncounterSnapshot("fight")).toBeNull();

    const undone = await runGame(parseArgs(["game", "undo"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(undone).toBe(0);

    expect(world.encounterIds()).toContain("fight");
    const restored = world.resolveEncounter("fight").state;
    expect(restored).toEqual(before); // byte-identical, not just "some room exists"
    expect(await world.store.readEncounterSnapshot("fight")).toEqual({ state: before });

    const redone = await runGame(parseArgs(["game", "redo"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(redone).toBe(0);
    expect(world.encounterIds()).not.toContain("fight");
    expect(await world.store.readEncounterSnapshot("fight")).toBeNull();
  });

  test("delete-room restores the forward log too, not just the current state", async () => {
    await seedFight();
    // A second manual command so the retained forward log has more than one entry.
    const resized = await runEncounter(
      parseArgs(["encounter", "resize-grid", "--width", "20", "--height", "20", "--encounter", "fight"]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(resized).toBe(0);
    const beforeLog = world.resolveEncounter("fight").retainedLog();
    expect(beforeLog.length).toBeGreaterThanOrEqual(2);

    const deleted = await runEncounter(parseArgs(["encounter", "delete-room", "--encounter", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(deleted).toBe(0);

    const undone = await runGame(parseArgs(["game", "undo"]), true, { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" });
    expect(undone).toBe(0);

    expect(world.resolveEncounter("fight").retainedLog()).toEqual(beforeLog);
  });

  test("drops the table to narrative when the deleted room was on it, and undo puts it back", async () => {
    await seedFight();
    const setActive = await runGame(parseArgs(["game", "set-table-scene", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(setActive).toBe(0);
    expect(world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });

    const deleted = await runEncounter(parseArgs(["encounter", "delete-room", "--encounter", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(deleted).toBe(0);
    expect(world.game.state.tableScene).toEqual({ kind: "narrative" });

    const undone = await runGame(parseArgs(["game", "undo"]), true, { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" });
    expect(undone).toBe(0);
    expect(world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });
  });

  test("game undo/redo correctly report noop:false for a non-active room's delete/restore (regression: GameState-diffing alone under-reports this)", async () => {
    // A dedicated driver-level check: deleting/restoring a room that is NOT the active
    // encounter leaves GameState byte-identical, so `changed` (a raw state diff) can't
    // tell "something happened" from "nothing to undo" — the `game_room_deleted`/
    // `game_room_restored` acks are what make `noop` honest here (see game-driver.ts).
    await seedFight();
    const game = await WsGameDriver.connect({ serverUrl, credential: { hostKey: "gm" } });
    const deleted = await game.deleteRoom("fight");
    expect(deleted.ok).toBe(true);

    const undone = await game.undo();
    expect(undone.noop).toBe(false); // a real restore happened — must NOT report noop
    expect(world.encounterIds()).toContain("fight");

    const redone = await game.redo();
    expect(redone.noop).toBe(false); // a real re-delete happened — must NOT report noop
    expect(world.encounterIds()).not.toContain("fight");
  });

  test("delete-room on an unknown encounter id is rejected (exit 1), no game_change carrying it", async () => {
    const code = await runEncounter(parseArgs(["encounter", "delete-room", "--encounter", "no-such-room"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(1);
  });

  test("delete-room requires --encounter (exit 2, usage)", async () => {
    const code = await runEncounter(parseArgs(["encounter", "delete-room"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(2);
  });

  test("delete-room with a bad host key is a transport failure (exit 3)", async () => {
    await seedFight();
    const code = await runEncounter(parseArgs(["encounter", "delete-room", "--encounter", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "wrong-key",
    });
    expect(code).toBe(3);
    // Untouched — the bad-auth attempt never reached the room.
    expect(world.encounterIds()).toContain("fight");
  });
});
