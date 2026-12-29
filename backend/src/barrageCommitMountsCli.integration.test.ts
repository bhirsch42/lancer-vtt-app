/**
 * CLI parity for the committed-mount Barrage (`decisions/0049`'s 2026-09-24 amendment,
 * `token-command-menu` 2.5.4): `lvtt encounter barrage --mounts`, any-order fire,
 * `stop-as-skirmish` and `end-attack` over the REAL CLI ws path.
 *
 * Harness mirrors `reactionTowardCli.integration.test.ts` (a self-contained `WorldRooms` + Hono
 * app, combatants seeded straight onto the room). Every to-hit rolls 1 against Evasion 20, so each
 * shot misses and draws no damage die — the lock and the budget are what is under test.
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { WS_ENCOUNTER_PATH, decode, type EncounterClientMessage } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { activeAttack, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";

const HOST_KEY = "gm";
const GM_TOKEN = "tok-gm";

const slot = (id: string, name: string, role: "gm" | "player") => ({ id, name, role, viewState: { activeBanner: null } });

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: { schemaVersion: 1, id: "g", name: "Barrage Commit CLI Test", passwordHash: null, tableScene: { kind: "narrative" }, savedRulings: {}, backdrop: null, slots: { gm: slot("gm", "GM", "gm") } },
      tokens: { gm: GM_TOKEN },
    },
  });
}

const weapon = (id: string, over: Partial<WeaponProfile> = {}): WeaponProfile => ({ id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...over });

/** Mount 0 (Main): `m0`. Mount 1 (Main/Aux): `main1` + `aux1`. Mount 2 (Aux/Aux): `auxA` + `auxB`. */
const attacker = (): Combatant =>
  ({
    id: "atk", kind: "mech", name: "atk", pos: { grid: "square", x: 0, y: 0 },
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      weapons: [weapon("m0"), weapon("main1"), weapon("aux1", { mount: "Auxiliary" }), weapon("auxA", { mount: "Auxiliary" }), weapon("auxB", { mount: "Auxiliary" })],
      mounts: [
        { type: "Main", slots: [{ weaponInstanceId: "m0" }] },
        { type: "Main/Aux", slots: [{ weaponInstanceId: "main1" }, { weaponInstanceId: "aux1" }] },
        { type: "Aux/Aux", slots: [{ weaponInstanceId: "auxA" }, { weaponInstanceId: "auxB" }] },
      ],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  });

const target = (): Combatant =>
  ({
    id: "def", kind: "npc", name: "def", pos: { grid: "square", x: 3, y: 0 },
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  });

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: HOST_KEY, diceFor: () => scriptedDiceSource(Array.from({ length: 20 }, () => 1)) });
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
              ws.send(JSON.stringify({ type: "encounter_reject", reason: "bad_token" }));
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

function seed(encounterId: string): void {
  const room = world.resolveEncounter(encounterId);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: attacker() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: target() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "atk" } });
  room.leave(gmId);
}

const lvtt = (enc: string, ...args: string[]) =>
  runEncounter(parseArgs(["encounter", ...args, "--encounter", enc, "--json"]), true, { LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY });

function budget(state: EncounterState) {
  const t = state.activation.turn;
  if (t.phase !== "acting") throw new Error("expected an acting turn");
  return t.budget;
}

describe("lvtt encounter barrage --mounts / stop-as-skirmish / end-attack", () => {
  test("--mounts takes a bare index and a weapon ref; later shots fire in any order; off-mount shots are rejected; end-attack ends it early", async () => {
    const enc = "enc-cli-commit";
    seed(enc);
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "aux1", "--target", "def", "--mounts", "1,m0")).toBe(0);
    const room = world.resolveEncounter(enc);
    expect(activeAttack(room.state.activation)).toEqual({ action: "barrage", weapons: ["aux1"], mounts: ["mount:1", "mount:0"], ordnanceWindow: true });

    expect(await lvtt(enc, "barrage", "atk", "--weapon", "m0", "--target", "def")).toBe(0); // the other mount, before main1
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "auxA", "--target", "def")).not.toBe(0); // not committed
    expect(activeAttack(room.state.activation)?.weapons).toEqual(["aux1", "m0"]);

    expect(await lvtt(enc, "stop-as-skirmish", "atk")).not.toBe(0); // both mounts fired
    expect(await lvtt(enc, "end-attack", "atk")).toBe(0);
    expect(activeAttack(room.state.activation)).toBe(null);
    expect(budget(room.state).actionUses).toEqual({ barrage: 1 });
  });

  test("stop-as-skirmish after one mount re-prices the action; undo restores the Barrage", async () => {
    const enc = "enc-cli-stop";
    seed(enc);
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "auxA", "--target", "def", "--mounts", "mount:2,mount:0")).toBe(0);
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "auxB", "--target", "def")).toBe(0);
    expect(await lvtt(enc, "stop-as-skirmish", "atk")).toBe(0);
    const room = world.resolveEncounter(enc);
    expect(activeAttack(room.state.activation)).toBe(null);
    expect(budget(room.state).actions).toBe(1);
    expect(budget(room.state).actionUses).toEqual({ skirmish: 1 });

    expect(await lvtt(enc, "undo")).toBe(0);
    expect(activeAttack(room.state.activation)?.weapons).toEqual(["auxA", "auxB"]);
    expect(budget(room.state).actions).toBe(0);
    expect(budget(room.state).actionUses).toEqual({ barrage: 1 });
  });

  test("the Barrage auto-closes once every weapon on the committed mounts fired", async () => {
    const enc = "enc-cli-auto";
    seed(enc);
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "m0", "--target", "def", "--mounts", "0,main1")).toBe(0);
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "aux1", "--target", "def")).toBe(0);
    const room = world.resolveEncounter(enc);
    expect(activeAttack(room.state.activation)).not.toBe(null); // main1 still to fire
    expect(await lvtt(enc, "barrage", "atk", "--weapon", "main1", "--target", "def")).toBe(0);
    expect(activeAttack(room.state.activation)).toBe(null);
  });
});
