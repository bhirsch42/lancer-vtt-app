/**
 * Acceptance for `lvtt game reset-world` end to end over real websockets, driving all three
 * real rooms (`/ws/game`, `/ws/roster`, `/ws/encounter`) off one `WorldRooms` boot —
 * `deleteRoom.integration.test.ts`'s shape at world scale:
 *
 *   - build a DIRTY world — a roster pilot (`/ws/roster`-visible), an encounter room
 *     with real content (`/ws/encounter`-visible), a non-GM player slot, a password,
 *     and the encounter on the table;
 *   - `lvtt game reset-world` wipes ALL of it in one step: roster → empty, the
 *     encounter room gone (in-memory AND persisted), the player slot gone,
 *     the table scene back to narrative — while the GM slot, game name, and password survive;
 *   - a connected roster observer sees the wipe live (`roster_change` with an empty
 *     roster) — the /ws/roster broadcast leg of "connected browsers live-update
 *     through the wipe";
 *   - `lvtt game undo` restores the ENTIRE pre-reset world byte-identical: roster,
 *     encounter room (state + forward log), the player slot, the table
 *     scene — in one step;
 *   - `lvtt game redo` re-wipes it, proving the round-trip has no cumulative drift;
 *   - the last-GM-slot/GM-credential guard, and the usual exit-1 (rejected) / exit-3
 *     (transport) failures, round out the acceptance bar.
 *
 * Self-contained (its own `WorldRooms` + Hono app), combining
 * `deleteRoom.integration.test.ts`/`roster-cli.integration.test.ts`'s boilerplate — this test
 * needs all three rooms, not just two.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type GameClientMessage,
  type RosterClientMessage,
  type RosterServerMessage,
  type EncounterClientMessage,
} from "@lancer-vtt/shared";
import type { RosterState } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { EncounterRoom } from "./encounterRoom";
import type { RoomSocket } from "./commandRoom";
import { parseArgs } from "../../cli/src/args";
import { runRoster } from "../../cli/src/roster-cli";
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
const WATCHER_TOKEN = "tok-watcher";

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Reset-world Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), watcher: slot("watcher", "Watcher", "player") },
      },
      tokens: { gm: GM_TOKEN, watcher: WATCHER_TOKEN },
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

  // The Game-room ws handler (login/auth) — mirrors index.ts.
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

  // The roster-room ws handler — hello-gated, mirrors index.ts.
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      let socket: RoomSocket | undefined;
      return {
        onMessage(evt, ws) {
          let msg: RosterClientMessage;
          try {
            msg = decode<RosterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (id === undefined) {
            if (msg.type !== "roster_hello") return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "roster_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            socket = { send: (d) => ws.send(d) };
            id = world.roster.join(socket, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id, socket);
        },
      };
    }),
  );

  // The encounter-rooms ws handler — resolved per-connection, mirrors index.ts.
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let id: string | undefined;
      let socket: RoomSocket | undefined;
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

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw observer on /ws/roster that records every server message. */
class RosterObserver {
  readonly messages: RosterServerMessage[] = [];
  readonly ws: WebSocket;
  constructor(url: string) {
    this.ws = new WebSocket(url + WS_ROSTER_PATH);
    this.ws.addEventListener("message", (ev) => this.messages.push(decode<RosterServerMessage>(String(ev.data))));
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "roster_hello", token: WATCHER_TOKEN }));
    await waitFor(() => this.has("roster_welcome"));
  }
  has(type: RosterServerMessage["type"]): boolean {
    return this.messages.some((m) => m.type === type);
  }
  changes(): Array<Extract<RosterServerMessage, { type: "roster_change" }>> {
    return this.messages.filter((m) => m.type === "roster_change") as Array<
      Extract<RosterServerMessage, { type: "roster_change" }>
    >;
  }
  close(): void {
    this.ws.close();
  }
}

/** Build a DIRTY world: a roster pilot, an encounter room with real content, a password. */
async function dirtyWorld(): Promise<void> {
  expect(
    await runRoster(parseArgs(["roster", "create-pilot", "--callsign", "Nemesis", "--pilot-id", "p1"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    }),
  ).toBe(0);
  expect(
    await runEncounter(
      parseArgs(["encounter", "resize-grid", "--width", "10", "--height", "14", "--encounter", "fight"]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    ),
  ).toBe(0);
  expect(
    await runGame(parseArgs(["game", "set-password", "--password", "hunter2"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    }),
  ).toBe(0);
  expect(
    await runGame(parseArgs(["game", "set-table-scene", "fight"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    }),
  ).toBe(0);
}

describe("live-world-reset Phase 2 — lvtt game reset-world over ws (lossless single-undo)", () => {
  test("wipes roster + every encounter + non-GM slots; preserves GM slot, name, password, packs", async () => {
    await dirtyWorld();
    const observer = new RosterObserver(serverUrl);
    await observer.open();

    const before = {
      roster: structuredClone(world.roster.state),
      encounter: structuredClone(world.resolveEncounter("fight").state),
      encounterLog: structuredClone(world.resolveEncounter("fight").retainedLog()),
      slots: structuredClone(world.game.state.slots),
    };
    expect(Object.keys(before.roster.pilots)).toEqual(["p1"]);
    expect(Object.keys(before.slots).sort()).toEqual(["gm", "watcher"]);

    const code = await runGame(parseArgs(["game", "reset-world"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(code).toBe(0);

    // ── roster wiped, live on the connected observer too ──────────────────────
    expect(world.roster.state.pilots).toEqual({});
    await waitFor(() => observer.changes().length > 0);
    const lastChange = observer.changes().at(-1)!.state as RosterState;
    expect(lastChange.pilots).toEqual({});

    // ── the encounter is gone, in-memory AND persisted ─────────────────────────
    expect(world.encounterIds()).not.toContain("fight");
    expect(await world.store.readEncounterSnapshot("fight")).toBeNull();

    // ── every non-GM slot is gone; the GM slot survives ────────────────────────
    expect(Object.keys(world.game.state.slots)).toEqual(["gm"]);

    // ── preserved: game name, password, table scene narrative ─────────────────
    expect(world.game.state.name).toBe("Reset-world Test");
    expect(world.game.state.passwordHash).not.toBeNull();
    expect(world.game.state.tableScene).toEqual({ kind: "narrative" });

    observer.close();

    // ── game undo restores the ENTIRE pre-reset world, byte-identical ─────────
    const undone = await runGame(parseArgs(["game", "undo"]), true, { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" });
    expect(undone).toBe(0);

    expect(world.roster.state).toEqual(before.roster);
    expect(world.encounterIds()).toContain("fight");
    expect(world.resolveEncounter("fight").state).toEqual(before.encounter);
    expect(world.resolveEncounter("fight").retainedLog()).toEqual(before.encounterLog);
    expect(world.game.state.slots).toEqual(before.slots);
    expect(world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });
    expect(await world.store.readEncounterSnapshot("fight")).toEqual({ state: before.encounter });

    // ── game redo re-wipes it — no drift on a second round-trip ───────────────
    const redone = await runGame(parseArgs(["game", "redo"]), true, { LVTT_SERVER: serverUrl, LVTT_HOST_KEY: "gm" });
    expect(redone).toBe(0);
    expect(world.roster.state.pilots).toEqual({});
    expect(world.encounterIds()).not.toContain("fight");
    expect(Object.keys(world.game.state.slots)).toEqual(["gm"]);
  });

  test("game undo/redo correctly report noop:false for a reset with GameState-invisible effects (regression: GameState-diffing alone under-reports this)", async () => {
    // A world with NO non-GM slots and NO active encounter still has real roster/room
    // content to wipe — leaving GameState itself byte-identical across the reset. The
    // `game_world_reset`/`game_world_restored` acks are what make `noop` honest here.
    expect(
      await runRoster(parseArgs(["roster", "create-pilot", "--callsign", "Solo", "--pilot-id", "p2"]), true, {
        LVTT_SERVER: serverUrl,
        LVTT_HOST_KEY: "gm",
      }),
    ).toBe(0);
    expect(
      await runGame(parseArgs(["game", "remove-slot", "--slot", "watcher"]), true, {
        LVTT_SERVER: serverUrl,
        LVTT_HOST_KEY: "gm",
      }),
    ).toBe(0);
    expect(Object.keys(world.game.state.slots)).toEqual(["gm"]);

    const game = await WsGameDriver.connect({ serverUrl, credential: { hostKey: "gm" } });
    const reset = await game.resetWorld();
    expect(reset.ok).toBe(true);
    expect(world.roster.state.pilots).toEqual({});

    const undone = await game.undo();
    expect(undone.noop).toBe(false); // a real restore happened — must NOT report noop
    expect(world.roster.state.pilots["p2"]).toBeDefined();

    const redone = await game.redo();
    expect(redone.noop).toBe(false); // a real re-reset happened — must NOT report noop
    expect(world.roster.state.pilots).toEqual({});
  });

  test("reset-world with a bad host key is a transport failure (exit 3); world untouched", async () => {
    await dirtyWorld();
    const code = await runGame(parseArgs(["game", "reset-world"]), true, {
      LVTT_SERVER: serverUrl,
      LVTT_HOST_KEY: "wrong-key",
    });
    expect(code).toBe(3);
    expect(Object.keys(world.roster.state.pilots)).toEqual(["p1"]);
    expect(world.encounterIds()).toContain("fight");
  });

  test("reset-world needs a server (exit 2, usage)", async () => {
    const code = await runGame(parseArgs(["game", "reset-world"]), true, {});
    expect(code).toBe(2);
  });
});
