/**
 * `parked-prompt-no-decider` over the REAL CLI/ws stack: the GM's `lvtt encounter attack` parks on
 * a player's Brace, the player has no live client, and the GM recovers with `decisions` and
 * `force-answer` from fresh connections that never saw the original prompt. The in-process
 * refusals and option handling are pinned in `decisionForceAnswer.integration.test.ts`; this file
 * proves the verbs reach the room. Harness copied from `haltableMovementCli.integration.test.ts`.
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { WS_ENCOUNTER_PATH, decode, type EncounterClientMessage } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { Combatant } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
import { EXIT } from "../../cli/src/report";

const HOST_KEY = "gm";
const GM_TOKEN = "tok-gm";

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
        name: "Force Answer CLI Test",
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

/** Boot a fresh world + real Hono/ws server (the `haltableMovementCli` harness) with scripted dice. */
async function bootHarness(diceValues: readonly number[]): Promise<void> {
  world = await WorldRooms.boot(freshStore(), {
    hostKey: HOST_KEY,
    diceFor: () => scriptedDiceSource(diceValues),
  });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: Awaited<ReturnType<typeof world.resolveEncounter>> | undefined;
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
              ws.send(JSON.stringify({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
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
}

afterEach(() => {
  server?.stop(true);
});

const mech = (id: string, x: number, controllerSlotId?: string): Combatant => ({
  id, kind: "mech", name: id,
  pos: { grid: "square", x, y: 0 },
  base: {
    maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
    weapons: [{ id: "mw_fist", name: "Fist", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
  },
  current: { hp: 20, heat: 0 }, statuses: [],
  ...(controllerSlotId !== undefined ? { controllerSlotId } : {}),
});

const env = () => ({ LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY });
const cli = (...args: string[]) => runEncounter(parseArgs(["encounter", ...args, "--encounter", "enc", "--json"]), true, env());

describe("parked-prompt-no-decider — `decisions` + `force-answer` over the real CLI", () => {
  test("a Brace parked on an absent player is listed and force-declined; full damage lands", async () => {
    await bootHarness([15, 4, 99, 99]);
    const room = world.resolveEncounter("enc");
    const gmId = room.join({ send: () => {} }, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: mech("amech", 0) } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: mech("bmech", 1, "bob") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "amech" } });
    room.leave(gmId);

    // The attack parks on bob's Brace; bob has no socket and the CLI connection closes.
    expect(await cli("attack", "amech", "bmech", "--weapon", "mw_fist")).toBe(EXIT.needsDecision);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    const logged: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: unknown) => { logged.push(String(line)); });
    let listCode: number;
    try {
      listCode = await cli("decisions");
    } finally {
      spy.mockRestore();
    }
    expect(listCode).toBe(EXIT.ok);
    const listed = JSON.parse(logged.join("")) as { decisions: { promptId: string }[] };
    expect(listed.decisions.map((d) => d.promptId)).toEqual(["brace:bmech"]);

    expect(await cli("force-answer", "--prompt", "brace:bmech")).toBe(EXIT.ok);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(16);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
  });
});
