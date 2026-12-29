/**
 * Printed-mech state — the **between-encounter attrition loop**, end to end over the real `lvtt`
 * CLI against a live world-folder server. The strongest proof short of a browser: it drives the
 * genuine `runRoster` / `runEncounter` ws-client entrypoints (not the rooms directly), so the
 * deploy-seed + commit seam is exercised across the real `/ws/game` + `/ws/roster` +
 * `/ws/encounter` boundary.
 *
 * The loop:
 *   1. Deploy a mech into encounter A → it starts FULL with Repair Cap = the computed max.
 *   2. Apply HP damage + spend Repair Cap; `commit`.
 *   3. Deploy the SAME mech into encounter B → it CARRIES the reduced HP + spent Repair Cap.
 *   4. Between fights `roster repair` draws the Cap down; an over-Cap spend is REJECTED.
 *   5. `roster full-repair` clears the record; the next deploy is pristine again.
 *
 * Self-contained (its own `WorldRooms` + Hono app) so it never collides with the other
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
  unwrap,
  type GameClientMessage,
  type RosterClientMessage,
  type EncounterClientMessage,
} from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { compute } from "@lancer-vtt/rules";
import { applyRoster, emptyRoster, type RosterState } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { mountWorldSidecars } from "./worldSidecars";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runRoster } from "../../cli/src/roster-cli";
import { runEncounter } from "../../cli/src/encounter-cli";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const GM_TOKEN = "tok-gm";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id, name, role, viewState: { activeBanner: null },
});

/** A level-2 Everest pilot (frame materialized) named RAVEN — the deploy source. */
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
        schemaVersion: 1, id: "g", name: "Attrition Test", passwordHash: null,
        tableScene: { kind: "narrative" }, savedRulings: {}, backdrop: null, slots: { gm: slot("gm", "GM", "gm") },
      },
      tokens: { gm: GM_TOKEN },
    },
    roster: { state: everestRoster() },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  // REST login endpoint: the CLI authenticates here first.
  mountGameLogin(app, world.game);
  mountWorldSidecars(app, world);

  app.get(WS_GAME_PATH, upgradeWebSocket(() => {
    let slotId: string | undefined;
    let authenticating = false;
    let socket: { send: (d: string) => void; close: () => void } | undefined;
    return {
      async onMessage(evt, ws) {
        let msg: GameClientMessage;
        try { msg = decode<GameClientMessage>(String(evt.data)); } catch { return; }
        if (msg.type === "game_hello") {
          if (slotId !== undefined || authenticating) return;
          authenticating = true;
          socket = { send: (d) => ws.send(d), close: () => ws.close() };
          try {
            const outcome = await world.game.hello(socket, msg);
            if (outcome.ok) slotId = outcome.value.slot.id;
            else { ws.send(encode({ type: "game_reject", reason: outcome.error })); ws.close(); }
          } finally { authenticating = false; }
          return;
        }
        if (slotId === undefined) return;
        void Promise.resolve(world.game.handle(slotId, msg)).catch(() => {});
      },
      onClose() { if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket); },
    };
  }));

  app.get(WS_ROSTER_PATH, upgradeWebSocket(() => {
    let id: string | undefined;
    let socket: RoomSocket | undefined;
    return {
      onMessage(evt, ws) {
        let msg: RosterClientMessage;
        try { msg = decode<RosterClientMessage>(String(evt.data)); } catch { return; }
        if (id === undefined) {
          if (msg.type !== "roster_hello") return;
          const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
          if (slotId === undefined) { ws.send(encode({ type: "roster_reject", reason: "bad_token" })); ws.close(); return; }
          socket = { send: (d) => ws.send(d) };
          id = world.roster.join(socket, slotId);
          return;
        }
        void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
      },
      onClose() { if (id !== undefined) world.roster.leave(id, socket); },
    };
  }));

  app.get(WS_ENCOUNTER_PATH, upgradeWebSocket(() => {
    let room: EncounterRoom | undefined;
    let id: string | undefined;
    let socket: RoomSocket | undefined;
    return {
      onMessage(evt, ws) {
        let msg: EncounterClientMessage;
        try { msg = decode<EncounterClientMessage>(String(evt.data)); } catch { return; }
        if (msg.type === "encounter_join") {
          if (room !== undefined) return;
          const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
          if (slotId === undefined) { ws.send(encode({ type: "encounter_reject", reason: "bad_token" })); ws.close(); return; }
          room = world.resolveEncounter(msg.encounterId);
          socket = { send: (d) => ws.send(d) };
          id = room.join(socket, slotId);
          return;
        }
        if (room === undefined || id === undefined) return;
        void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
      },
      onClose() { if (room !== undefined && id !== undefined) room.leave(id, socket); },
    };
  }));

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  serverUrl = `ws://localhost:${server.port}`;
});

afterEach(() => server.stop(true));

/** The computed Everest blueprint maxima (the test asserts against the live derivation). */
const EXPECT = (() => {
  const { mechs } = compute(everestRoster().pilots.p1!, compendium);
  const s = mechs[0]!.stats;
  const frame = compendium.getById("frame", EVEREST)!;
  return { maxHp: s.hp, repcap: s.repcap, maxStructure: frame.stats.structure as number };
})();

const env = (): Record<string, string | undefined> => ({ LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" });

const deployedCombatant = (enc: string, id: string) =>
  world.resolveEncounter(enc).state.combatants[id];
const printedM1 = () => world.roster.state.pilots.p1!.printedMechs.m1;

describe("printed-mech-state — the between-encounter attrition loop over the real CLI", () => {
  test("the full loop: deploy-full → damage+commit → carries → repair draws cap → over-spend rejected → full-repair → pristine", async () => {
    // 1. Deploy into encounter A → starts FULL with Repair Cap = the computed max.
    expect(await runEncounter(parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", "a"]), true, env())).toBe(0);
    const a = deployedCombatant("a", "atk")!;
    expect(a.current.hp).toBe(EXPECT.maxHp);
    expect(a.current.resources?.repair_cap).toBe(EXPECT.repcap);
    expect(a.sourcePrintedMechId).toBe("m1");
    expect(a.pilotId).toBe("p1");

    // 2. Apply HP damage + spend 2 Repair Cap, then COMMIT back to the roster.
    expect(await runEncounter(parseArgs(["encounter", "set-hp", "--combatant", "atk", "--hp", "5", "--encounter", "a"]), true, env())).toBe(0);
    expect(await runEncounter(parseArgs(["encounter", "resource", "delta", "--combatant", "atk", "--key", "repair_cap", "--delta", "-2", "--encounter", "a"]), true, env())).toBe(0);
    expect(await runEncounter(parseArgs(["encounter", "commit", "--encounter", "a"]), true, env())).toBe(0);
    // The roster now carries the sparse delta (HP 5, Repair Cap remaining = max-2).
    expect(printedM1()).toEqual({ hp: 5, repairsRemaining: EXPECT.repcap - 2 });

    // 3. Deploy the SAME mech into encounter B → it CARRIES the reduced HP + spent Cap.
    expect(await runEncounter(parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk2", "--encounter", "b"]), true, env())).toBe(0);
    const b = deployedCombatant("b", "atk2")!;
    expect(b.current.hp).toBe(5);
    expect(b.current.resources?.repair_cap).toBe(EXPECT.repcap - 2);

    // 4. Between fights, `roster repair --hp` restores HP to full and draws the Cap down 1.
    expect(await runRoster(parseArgs(["roster", "repair", "--pilot", "RAVEN", "--mech", "m1", "--hp"]), true, env())).toBe(0);
    expect(printedM1()).toEqual({ repairsRemaining: EXPECT.repcap - 3 }); // HP now full (dropped); cap drawn down.

    // Drain the rest of the Cap with structure repairs — 1 EACH, not the flat RAW default 2: this
    // fixture is an Everest, which carries the "Replaceable parts" trait's `cheap_struct` bonus
    // ("1 Repair per 1 structure damage, instead of 2"). Then over-spend is REJECTED at 0 remaining.
    let remaining = EXPECT.repcap - 3;
    while (remaining >= 1) {
      expect(await runRoster(parseArgs(["roster", "repair", "--pilot", "RAVEN", "--mech", "m1", "--structure"]), true, env())).toBe(0);
      remaining -= 1;
    }
    // Now `remaining` is 0: a structure repair (cost 1, the Everest's discounted rate) can't be
    // covered → exit 1, state unchanged.
    const before = JSON.stringify(printedM1() ?? null);
    expect(await runRoster(parseArgs(["roster", "repair", "--pilot", "RAVEN", "--mech", "m1", "--structure"]), true, env())).toBe(1);
    expect(JSON.stringify(printedM1() ?? null)).toBe(before);

    // 5. Full Repair clears the record; the next deploy is pristine again.
    expect(await runRoster(parseArgs(["roster", "full-repair", "--pilot", "RAVEN", "--mech", "m1"]), true, env())).toBe(0);
    expect(printedM1()).toBeUndefined();

    expect(await runEncounter(parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk3", "--encounter", "c"]), true, env())).toBe(0);
    const c = deployedCombatant("c", "atk3")!;
    expect(c.current.hp).toBe(EXPECT.maxHp);
    expect(c.current.resources?.repair_cap).toBe(EXPECT.repcap);
  });
});
