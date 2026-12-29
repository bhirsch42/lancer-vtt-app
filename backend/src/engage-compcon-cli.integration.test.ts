/**
 * `request_engage_compcon` validated over the REAL ws path, mirroring
 * `encounter-cli.integration.test.ts`'s harness shape (a throwaway `WorldRooms` +
 * Hono app on an ephemeral port, NOT the singleton `backend/src/index`):
 *
 *   - `lvtt encounter engage-compcon <actor>` on a REAL Everest mech (spawned via
 *     `add --pilot`, no systems) is REJECTED — "no COMP/CON-class system";
 *   - the SAME verb on a combatant carrying a system tagged BOTH `tg_ai` AND
 *     `tg_no_cascade` — the real `ms_comp_con_class_assistant_unit` shape, where the
 *     cascade-immunity fact IS the comp/con-class marker (no invented tag) — seeded
 *     directly via `add_combatant` in-process — lands
 *     the marker-only `"COMP/CON Engaged"` status and broadcasts to a SECOND client
 *     that issued no command; a `tg_ai`-ONLY (technophile-style) carrier is REJECTED;
 *   - a re-fire on the now-Engaged combatant is REJECTED (idempotent — "already Engaged").
 *
 * Self-contained (its own `WorldRooms` + Hono app) so it can't collide with other
 * real-ws tests over the shared module / `process.env`.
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
  type EncounterClientMessage,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import {
  applyRoster,
  emptyRoster,
  type RosterState,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { mountWorldSidecars } from "./worldSidecars";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A level-0 Everest pilot (frame materialized, no systems). */
function everestRoster(): RosterState {
  let s = emptyRoster();
  const ctx = { compendium };
  s = unwrap(applyRoster(s, { type: "create_pilot", actorId: "gm", pilotId: "p1", callsign: "RAVEN", name: "Raven", owner: null }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, ctx)).state;
  return s;
}

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Engage COMP/CON CLI Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      tokens: { gm: GM_TOKEN },
    },
    roster: { state: everestRoster() },
  });
}

/** The seeded GM reclaim token — the credential the GM-authenticated CLI's sockets bind with. */
const GM_TOKEN = "tok-gm";

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);
  mountWorldSidecars(app, world);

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
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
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
            const sock: RoomSocket = { send: (d) => ws.send(d) };
            id = world.roster.join(sock, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id);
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

describe("ai-cascade-subsystem P3 — engage-compcon over real ws", () => {
  test("REJECTED — a real Everest with no COMP/CON-class system carries nothing to engage", async () => {
    const ENC = "enc-engage-none";
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);

    const code = await runEncounter(
      parseArgs(["encounter", "engage-compcon", "atk", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — a rejected intent.
    const statuses = world.resolveEncounter(ENC).state.combatants.atk!.statuses;
    expect(statuses.some((s) => s.name === "COMP/CON Engaged")).toBe(false);
  });

  test("REJECTED — a technophile-style tg_ai-ONLY carrier has no COMP/CON to engage", async () => {
    const ENC = "enc-engage-technophile";
    const technophileMech = {
      id: "tp",
      kind: "mech" as const,
      name: "Technophile Test Mech",
      base: {
        maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, save: 10,
        attackBonus: 0, allegiance: "pc" as const,
        equippedSystems: [{ id: "ms_technophile_1", instanceId: "system:0", name: "Test Technophile NHP", tags: [{ id: "tg_ai" }] }],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      controllerSlotId: null,
      pos: null,
    };
    world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: technophileMech } });

    const code = await runEncounter(
      parseArgs(["encounter", "engage-compcon", "tp", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — tg_ai alone is NOT sufficient.
    const statuses = world.resolveEncounter(ENC).state.combatants.tp!.statuses;
    expect(statuses.some((s) => s.name === "COMP/CON Engaged")).toBe(false);
  });

  test("ACCEPTED — a cascade-immune AI carrier (tg_ai + tg_no_cascade) Engages; the marker lands + broadcasts to a SECOND client", async () => {
    const ENC = "enc-engage-accept";
    // Seed the real comp/con shape directly (in-process `add_combatant`) — `tg_ai` +
    // `tg_no_cascade` together IS the comp/con-class marker; proves REAL reachability
    // off `equippedSystems`.
    const compconMech = {
      id: "cc",
      kind: "mech" as const,
      name: "COMP/CON Test Mech",
      base: {
        maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, save: 10,
        attackBonus: 0, allegiance: "pc" as const,
        equippedSystems: [{ id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", name: "Test COMP/CON", tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }] }],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      controllerSlotId: null,
      pos: null,
    };
    world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: compconMech } });

    // A second client joins the SAME encounter over real ws, issuing no command of its own.
    const secondSocketMessages: EncounterServerMessage[] = [];
    const ws2 = new WebSocket(`${serverUrl}${WS_ENCOUNTER_PATH}`);
    await new Promise<void>((resolve, reject) => {
      ws2.addEventListener("open", () => resolve());
      ws2.addEventListener("error", reject);
    });
    ws2.addEventListener("message", (evt) => secondSocketMessages.push(decode<EncounterServerMessage>(String(evt.data))));
    ws2.send(encode({ type: "encounter_join", encounterId: ENC, token: GM_TOKEN }));
    await new Promise((resolve) => setTimeout(resolve, 30)); // settle the join + welcome.

    const code = await runEncounter(
      parseArgs(["encounter", "engage-compcon", "cc", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);
    const statuses = world.resolveEncounter(ENC).state.combatants.cc!.statuses;
    expect(statuses.some((s) => s.name === "COMP/CON Engaged")).toBe(true);

    // The second client (which issued no command) saw the broadcast too.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sawIt = secondSocketMessages.some((m) => {
      if (m.type !== "encounter_change") return false;
      const st = m.state as EncounterState;
      return st.combatants.cc?.statuses.some((s) => s.name === "COMP/CON Engaged") ?? false;
    });
    expect(sawIt).toBe(true);
    ws2.close();

    // A re-fire on the now-Engaged combatant is REJECTED (idempotent).
    const code2 = await runEncounter(
      parseArgs(["encounter", "engage-compcon", "cc", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code2).toBe(1);
  });
});
