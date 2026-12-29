/**
 * Regression: `connectRoster` (`cli/src/encounter-cli.ts`) must build its spawn-side
 * compendium from `<world>/packs` (`resolvePacksDir`/`loadWorldPacks` →
 * `buildCompendium(packs)`), not from a packs-less `buildCompendium()`. With no packs, a
 * world-pack SYSTEM's frozen `tags` silently drop out of a spawned mech's
 * `equippedSystems`, because `freezeSystems` no-ops on an unresolved compendium id
 * (`packages/rules/src/encounter/spawn.ts`).
 *
 * The property pinned here is GENERIC — **a world-pack SYSTEM's tag survives spawn
 * through `connectRoster`** — so the fixture uses a NEUTRAL, made-up tag with no
 * relationship to any feature. `engage-compcon-cli.integration.test.ts` looks like it
 * covers the same ground but does not: it hand-seeds its fixture system DIRECTLY onto
 * the combatant via `add_combatant`, bypassing `connectRoster`/`spawnMech`/`freezeSystems`.
 * This drives the REAL `lvtt encounter add --pilot` spawn path over real ws with a REAL
 * on-disk `.lcp` pack under `<world>/packs/`.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`)
 * so it can't collide with other real-ws tests.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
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
} from "@lancer-vtt/shared";
import {
  applyRoster,
  emptyRoster,
  type RosterState,
  type MechData,
  type LoadoutData,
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

// Deliberately unrelated to any real feature tag (never `tg_ai`/`tg_no_cascade`), so this
// proves the GENERIC connectRoster→loadWorldPacks→freezeSystems tag-survival behavior.
const NEUTRAL_SYSTEM_ID = "sys_tag_survival_marker";
const NEUTRAL_TAG_ID = "tg_test_marker";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/**
 * A level-0 Everest pilot whose mech's active loadout carries `NEUTRAL_SYSTEM_ID` in its
 * `systems` list. The id is hand-injected onto the reducer-built `LoadoutData` rather than
 * routed through `equip_system`, because that command's license/SP gate resolves against
 * the SERVER's boot compendium (core-only here) — irrelevant to the bug under test, which
 * is entirely about the CLI-side `connectRoster` spawn compendium.
 */
function everestRosterWithSystem(): RosterState {
  let s = emptyRoster();
  const ctx = { compendium };
  s = unwrap(applyRoster(s, { type: "create_pilot", actorId: "gm", pilotId: "p1", callsign: "RAVEN", name: "Raven", owner: null }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, ctx)).state;

  const pilot = s.pilots.p1!;
  const mech: MechData = pilot.mechs[0]!;
  const loadout: LoadoutData = mech.loadouts[mech.activeLoadoutIndex]!;
  const patchedLoadout: LoadoutData = { ...loadout, systems: [NEUTRAL_SYSTEM_ID] };
  const patchedMech: MechData = {
    ...mech,
    loadouts: mech.loadouts.map((l, i) => (i === mech.activeLoadoutIndex ? patchedLoadout : l)),
  };
  return { ...s, pilots: { ...s.pilots, p1: { ...pilot, mechs: [patchedMech] } } };
}

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Connect-Roster Tag-Survival Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      // The GM reclaim token: the GM-authenticated CLI reclaims it and presents it on
      // both the roster and encounter sockets.
      tokens: { gm: GM_TOKEN },
    },
    roster: { state: everestRosterWithSystem() },
  });
}

const GM_TOKEN = "tok-gm";

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;
let worldDir: string;
let packsDir: string;

beforeEach(async () => {
  // A REAL on-disk world-pack `.lcp` carrying the neutral system + tag — the pack
  // `connectRoster` must load. Without it, `spawnMech`'s `freezeSystems` can't resolve
  // `NEUTRAL_SYSTEM_ID` and the test proves nothing.
  worldDir = await mkdtemp(join(tmpdir(), "lvtt-connect-roster-tag-"));
  packsDir = join(worldDir, "packs");
  await mkdir(packsDir, { recursive: true });
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Tag Survival Test Pack", author: "test", version: "1.0.0" })),
    "systems.json": strToU8(
      JSON.stringify([{ id: NEUTRAL_SYSTEM_ID, name: "Tag Survival Marker System", tags: [{ id: NEUTRAL_TAG_ID }] }]),
    ),
  });
  await writeFile(join(packsDir, "tag-survival.lcp"), zip);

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

afterEach(async () => {
  server.stop(true);
  await rm(worldDir, { recursive: true, force: true });
});

describe("ai-cascade-subsystem fixup — connectRoster world-pack system-tag survival", () => {
  test("connectRoster resolves world-pack system tags at spawn — a pack SYSTEM's frozen tag survives into equippedSystems (regression: empty-packs compendium bug)", async () => {
    const ENC = "enc-tag-survival";
    const code = await runEncounter(
      parseArgs([
        "encounter",
        "add",
        "--pilot",
        "RAVEN",
        "--combatant-id",
        "atk",
        "--encounter",
        ENC,
        "--packs",
        packsDir,
      ]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);

    const combatant = world.resolveEncounter(ENC).state.combatants.atk;
    expect(combatant).toBeDefined();
    expect(combatant!.kind).toBe("mech");

    const frozenSystem = combatant!.base.equippedSystems?.find((sys) => sys.id === NEUTRAL_SYSTEM_ID);
    expect(frozenSystem).toBeDefined();
    expect(frozenSystem!.name).toBe("Tag Survival Marker System");
    expect(frozenSystem!.tags?.some((t) => t.id === NEUTRAL_TAG_ID)).toBe(true);
  });
});
