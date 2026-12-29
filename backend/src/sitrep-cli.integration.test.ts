/**
 * `lvtt encounter sitrep set|show|clear` over the REAL ws path, mirroring
 * `engage-compcon-cli.integration.test.ts`'s harness shape (a throwaway `WorldRooms` +
 * Hono app on an ephemeral port, NOT the singleton `backend/src/index`). No roster wiring
 * needed — `sitrep` never touches a pilot/mech, so this harness only mounts
 * `/api/game/login` (host-key auth) + `/ws/encounter`.
 *
 *   - `sitrep set <type>` (`seedSitrep`) issues `set_sitrep` and the authoritative state
 *     carries the seeded config;
 *   - `sitrep show` reads it back (and reports "no sitrep (deathmatch)" when unset);
 *   - `sitrep clear` issues `set_sitrep` with `null`, back to deathmatch;
 *   - **two-client sync + undo**: a SECOND client joins the same encounter over real
 *     ws issuing no command of its own — it sees the `sitrep set` broadcast, then sees
 *     `undo` roll the sitrep back off (deathmatch again), proving the command is a
 *     real synced, undoable server-authoritative mutation, not a CLI-local echo.
 */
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
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import type { EncounterState, SitrepConfig, SitrepZoneKind } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { sitrepClearance, sitrepStatus } from "@lancer-vtt/rules";

const compendium = loadCoreCompendium();

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** The seeded GM reclaim token — the credential the GM-authenticated CLI's sockets bind with. */
const GM_TOKEN = "tok-gm";

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Sitrep CLI Test",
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
      let id: string | undefined;
      // The per-connection socket, captured once so `leave` drops THIS exact socket
      // from its slot's set on close — a slot may hold several live sockets at once
      // (the CLI's short-lived connection + a standing watcher both bound to `gm`,
      // `CommandRoom`'s doc comment). Omitting it on `leave` would drop the WHOLE
      // slot's socket set, evicting a co-viewer just because the CLI's own
      // connection closed — matching the production `roomWebSocket` discipline
      // (`backend/src/index.ts`) is load-bearing for this file's two-client proof.
      let socket: { send: (d: string) => void } | undefined;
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

const env = () => ({ LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" });

describe("sitrep-engine Phase 2.5 — `lvtt encounter sitrep` over real ws", () => {
  test("show on a fresh encounter reports no sitrep (deathmatch)", async () => {
    const ENC = "enc-sitrep-show-empty";
    const code = await runEncounter(parseArgs(["encounter", "sitrep", "show", "--encounter", ENC]), true, env());
    expect(code).toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep).toBeUndefined();
  });

  test("set seeds each of the six sitrep types with the right round limit + zone kinds, show reads it back", async () => {
    const cases: { type: SitrepConfig["type"]; roundLimit: number; kinds: SitrepZoneKind[] }[] = [
      { type: "control", roundLimit: 6, kinds: ["control", "control", "control", "control"] },
      { type: "recon", roundLimit: 6, kinds: ["control", "control", "control", "control"] },
      { type: "holdout", roundLimit: 6, kinds: ["control"] },
      { type: "gauntlet", roundLimit: 8, kinds: ["control"] },
      { type: "escort", roundLimit: 8, kinds: ["extraction", "objective"] },
      { type: "extraction", roundLimit: 10, kinds: ["extraction", "objective"] },
    ];
    for (const { type, roundLimit, kinds } of cases) {
      const ENC = `enc-sitrep-set-${type}`;
      const code = await runEncounter(
        parseArgs(["encounter", "sitrep", "set", type, "--encounter", ENC]),
        true,
        env(),
      );
      expect(code).toBe(0);
      const sitrep = world.resolveEncounter(ENC).state.sitrep;
      expect(sitrep?.type).toBe(type);
      expect(sitrep?.roundLimit).toBe(roundLimit);
      expect((sitrep?.zones ?? []).map((z) => z.kind).sort()).toEqual([...kinds].sort());
      expect(sitrep?.objectiveId).toBeUndefined();

      const showCode = await runEncounter(
        parseArgs(["encounter", "sitrep", "show", "--encounter", ENC]),
        true,
        env(),
      );
      expect(showCode).toBe(0);
    }
  });

  test("recon's seeded True CZ is exactly one hidden zone", async () => {
    const ENC = "enc-sitrep-recon-hidden";
    await runEncounter(parseArgs(["encounter", "sitrep", "set", "recon", "--encounter", ENC]), true, env());
    const sitrep = world.resolveEncounter(ENC).state.sitrep!;
    expect(sitrep.zones.filter((z) => z.hidden === true)).toHaveLength(1);
  });

  test("--round-limit and --map-w/--map-h override the seed defaults", async () => {
    const ENC = "enc-sitrep-override";
    const code = await runEncounter(
      parseArgs([
        "encounter", "sitrep", "set", "control",
        "--round-limit", "3", "--map-w", "12", "--map-h", "8",
        "--encounter", ENC,
      ]),
      true,
      env(),
    );
    expect(code).toBe(0);
    const sitrep = world.resolveEncounter(ENC).state.sitrep!;
    expect(sitrep.roundLimit).toBe(3);
    for (const z of sitrep.zones) {
      for (const r of z.rects) {
        expect(r.x + r.w).toBeLessThanOrEqual(12);
        expect(r.y + r.h).toBeLessThanOrEqual(8);
      }
    }
  });

  test("clear issues set_sitrep(null), back to deathmatch", async () => {
    const ENC = "enc-sitrep-clear";
    await runEncounter(parseArgs(["encounter", "sitrep", "set", "holdout", "--encounter", ENC]), true, env());
    expect(world.resolveEncounter(ENC).state.sitrep).toBeDefined();

    const code = await runEncounter(parseArgs(["encounter", "sitrep", "clear", "--encounter", ENC]), true, env());
    expect(code).toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep).toBeUndefined();
  });

  test("two-client sync + undo: a second client sees the sitrep broadcast, then sees undo roll it back", async () => {
    const ENC = "enc-sitrep-sync-undo";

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

    const setCode = await runEncounter(
      parseArgs(["encounter", "sitrep", "set", "gauntlet", "--encounter", ENC]),
      true,
      env(),
    );
    expect(setCode).toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep?.type).toBe("gauntlet");

    await new Promise((resolve) => setTimeout(resolve, 30));
    const sawSet = secondSocketMessages.some((m) => {
      if (m.type !== "encounter_change") return false;
      const st = m.state as EncounterState;
      return st.sitrep?.type === "gauntlet";
    });
    expect(sawSet).toBe(true);

    // Mark how many broadcasts the second client had seen so far, so the post-undo check
    // below only looks at NEW messages (an empty-sitrep message could otherwise be
    // trivially satisfied by an earlier pre-set broadcast).
    const beforeUndoCount = secondSocketMessages.length;
    const undoCode = await runEncounter(parseArgs(["encounter", "undo", "--encounter", ENC]), true, env());
    expect(undoCode).toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 30));
    const sawUndo = secondSocketMessages.slice(beforeUndoCount).some((m) => {
      if (m.type !== "encounter_change") return false;
      const st = m.state as EncounterState;
      return st.sitrep === undefined;
    });
    expect(sawUndo).toBe(true);

    ws2.close();
  });
});

/**
 * The homebrew `clear` sitrep over the SAME real-ws path. Proves three things the pure
 * predicate tests can't: that `clear` seeds and round-trips through `set_sitrep` like any
 * other type, that `link-objective` wires the objective rig to an ALREADY-SPAWNED combatant
 * (which a `spawn-objective` verb could not provide), and that clearance is read off the
 * authoritative server state — a `terrain set` landing on the board flips `sitrep status`
 * from decided back to active.
 */
describe("terraformer-encounter Phase 3 — `clear` sitrep over real ws", () => {
  /** A 6x6 seed puts the landing zone at {x:2,y:2,w:2,h:2} — cells (2,2),(3,2),(2,3),(3,3). */
  const seedClear = (enc: string) =>
    runEncounter(
      parseArgs(["encounter", "sitrep", "set", "clear", "--map-w", "6", "--map-h", "6", "--encounter", enc]),
      true,
      env(),
    );

  test("set clear seeds one clear-kind landing zone and round-trips through the server", async () => {
    const ENC = "enc-sitrep-set-clear";
    expect(await seedClear(ENC)).toBe(0);
    const sitrep = world.resolveEncounter(ENC).state.sitrep;
    expect(sitrep?.type).toBe("clear");
    expect((sitrep?.zones ?? []).map((z) => z.kind)).toEqual(["clear"]);
    expect(sitrep?.zones[0]?.rects).toEqual([{ x: 2, y: 2, w: 2, h: 2 }]);
    expect(sitrep?.objectiveId).toBeUndefined();
    expect(await runEncounter(parseArgs(["encounter", "sitrep", "show", "--encounter", ENC]), true, env())).toBe(0);
  });

  test("clearance is read off authoritative state — planting terrain flips decided ⇒ active", async () => {
    const ENC = "enc-sitrep-clear-terrain";
    await seedClear(ENC);
    // A virgin board is already flat, so the zone reads clear and the fight is won.
    expect(sitrepStatus(world.resolveEncounter(ENC).state)).toEqual({ phase: "decided", winner: "pc" });

    const set = await runEncounter(
      parseArgs(["encounter", "terrain", "set", "--cell", "2,2", "--solid", "--encounter", ENC]),
      true,
      env(),
    );
    expect(set).toBe(0);
    const withRubble = world.resolveEncounter(ENC).state;
    expect(sitrepStatus(withRubble)).toEqual({ phase: "active" });
    expect(sitrepClearance(withRubble, withRubble.sitrep!)).toEqual({
      total: 4,
      clear: 3,
      obstructed: 1,
      zones: [{ zoneId: "lz", total: 4, clear: 3, obstructed: 1, obstructedCells: [{ x: 2, y: 2 }] }],
    });
    // `sitrep status` renders it without erroring.
    expect(await runEncounter(parseArgs(["encounter", "sitrep", "status", "--encounter", ENC]), true, env())).toBe(0);
  });

  test("link-objective wires an ALREADY-SPAWNED combatant as the rig (ruling 5)", async () => {
    const ENC = "enc-sitrep-link-objective";
    await seedClear(ENC);
    const add = await runEncounter(
      parseArgs(["encounter", "add", "--object", "Terraformer", "--combatant-id", "rig", "--encounter", ENC]),
      true,
      env(),
    );
    expect(add).toBe(0);
    expect(world.resolveEncounter(ENC).state.combatants["rig"]).toBeDefined();

    const link = await runEncounter(
      parseArgs(["encounter", "sitrep", "link-objective", "rig", "--encounter", ENC]),
      true,
      env(),
    );
    expect(link).toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep?.objectiveId).toBe("rig");
  });

  test("link-objective REJECTS an unknown id — a dangling rig would read as an instant loss", async () => {
    const ENC = "enc-sitrep-link-bad";
    await seedClear(ENC);
    const code = await runEncounter(
      parseArgs(["encounter", "sitrep", "link-objective", "typo", "--encounter", ENC]),
      true,
      env(),
    );
    expect(code).not.toBe(0);
    expect(world.resolveEncounter(ENC).state.sitrep?.objectiveId).toBeUndefined();
  });

  test("link-objective with no sitrep set is rejected", async () => {
    const ENC = "enc-sitrep-link-nosit";
    const code = await runEncounter(
      parseArgs(["encounter", "sitrep", "link-objective", "whatever", "--encounter", ENC]),
      true,
      env(),
    );
    expect(code).not.toBe(0);
  });
});
