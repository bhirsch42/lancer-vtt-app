/**
 * The live-room integration proof for `lvtt encounter autoresolve`: it drives a REAL two-sided
 * fight (a rifle-armed PC mech vs. a real tier-1 NPC, `@lancer-vtt/ai`'s `runMatch` over a genuine
 * `WsMatchHandle`) to a clean `decided`/`inconclusive` outcome over a real backend + real
 * websockets — zero rejected commands, zero unanswered prompts, zero watchdog trips. If the seeded
 * fight ever aborts on the watchdog, that is a real engine/policy bug this test is designed to
 * catch, not paper over.
 *
 * Uses `--think-ms 0` (no pacing) so the whole match runs at full ws-round-trip speed — the
 * `--think-ms` flag's watchable delay is a CLI/spectator concern (`./pacedMatchHandle.ts`),
 * orthogonal to this proof's correctness.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`) so it
 * can't collide with other real-ws tests over the shared module/`process.env` — mirrors
 * `encounter-cli.integration.test.ts`'s harness (game + roster + encounter ws handlers) exactly,
 * since `autoresolve` (like `add --pilot`) needs the roster room too (the mech spawn's source).
 *
 * **Two harness details this test needs that its copied precedent doesn't**: (1) the
 * `/ws/encounter` handler's `onClose` must pass the joined `RoomSocket` to `room.leave(id, socket)`
 * — the bare `leave(id)` shortcut every OTHER integration harness here uses is safe only when a
 * slot never holds two overlapping connections, and `autoresolve` violates that (one short-lived
 * connection per submission, so a stale connection's delayed close can outlive a fresh one for the
 * SAME "gm" slot, and `leave(id)` deletes the WHOLE slot's socket set, silently dropping the fresh
 * connection's broadcasts — the symptom is an intermittent abort on a false "already used this
 * action" rejection); (2) `LVTT_WS_SETTLE_MS` is widened to 50ms for this file only (saved/restored
 * around each test, never the shared suite default) — see the comment on `PRIOR_SETTLE_MS` below.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { applyRoster, emptyRoster, type RosterState } from "@lancer-vtt/domain";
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
const RIFLE = "mw_assault_rifle"; // a Main-size weapon that fits the Everest's Main mount

// A real GM NPC pack, staged into a throwaway directory — the same fixture
// `encounter-cli.integration.test.ts`/`npcEncounter.integration.test.ts` use.
const PACKS_DIR = mkdtempSync(join(tmpdir(), "lvtt-autoresolve-cli-packs-"));
copyFileSync(
  join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"),
  join(PACKS_DIR, "lancer-npc-data-v3.lcp"),
);

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A level-2 Everest pilot (frame materialized, Main mount empty) named for spawn. */
function everestRoster(): RosterState {
  let s = emptyRoster();
  const ctx = { compendium };
  s = unwrap(applyRoster(s, { type: "create_pilot", actorId: "gm", pilotId: "p1", callsign: "RAVEN", name: "Raven", owner: null }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, ctx)).state;
  return s;
}

/** The seeded GM reclaim token — the credential the GM-authenticated CLI's sockets bind with. */
const GM_TOKEN = "tok-gm";

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Autoresolve CLI Test",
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

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

// `autoresolve` opens a MUCH denser sequence of short-lived ws connections than any other CLI verb
// (one per submission, dozens per match, back-to-back with no think-delay here). The default test
// settle window (`LVTT_WS_SETTLE_MS=15`, `scripts/test-preload.ts`) assumes a broadcast always
// lands well inside that quiet window; under this churn (rapid connect → resolve → disconnect →
// reconnect cycles contending for the same event loop) the round trip can settle a few ms before
// its own submission's broadcast arrives — a narrow timing race in the shared round-trip driver
// (`cli/src/wsRoundTrip.ts`), not a logic bug in the code under test. Widen the window for THIS
// FILE ONLY rather than loosening the shared default for every other test.
const PRIOR_SETTLE_MS = process.env.LVTT_WS_SETTLE_MS;

beforeEach(async () => {
  process.env.LVTT_WS_SETTLE_MS = "50";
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
  if (PRIOR_SETTLE_MS === undefined) delete process.env.LVTT_WS_SETTLE_MS;
  else process.env.LVTT_WS_SETTLE_MS = PRIOR_SETTLE_MS;
});

describe("combat-autoresolution Phase 2.4 — `autoresolve` over a real live room", () => {
  const ENC = "enc-autoresolve";

  /** atk: a PC mech (RAVEN's Everest) with a sole rifle at (0,0); foe: a real tier-1 NPC at (3,0), already in weapon range — the same fixture `autoplay`/`autoplay --side`'s own real-ws proofs use. Neither side is pre-activated: `autoresolve` drives activation itself. */
  async function armedPcVsNpc(): Promise<void> {
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--npc", "assault", "--tier", "1", "--packs", PACKS_DIR, "--combatant-id", "foe", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "foe", "--to", "3,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
  }

  test("drives BOTH sides to a clean decided/inconclusive outcome — zero rejections/prompts/watchdog trips", async () => {
    await armedPcVsNpc();

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs(["encounter", "autoresolve", "--think-ms", "0", "--packs", PACKS_DIR, "--encounter", ENC, "--json"]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }

    // `--json` reports through the shared reporter's single `console.log(JSON.stringify(...))` call.
    expect(lines.length).toBe(1);
    const payload = JSON.parse(lines[0]!) as {
      ok: boolean;
      kind: "decided" | "inconclusive" | "aborted";
      winner?: string;
      reason?: string;
      detail?: string;
      trace: string[];
    };

    // The honest failure mode FIRST: if the seeded fight ever aborts, surface exactly why — an
    // abort is a real engine/policy bug, and a bare "expected true, got false" would bury it.
    if (payload.kind === "aborted") {
      throw new Error(`autoresolve aborted (watchdog): ${payload.detail}\nFULL TRACE:\n${payload.trace.join("\n")}`);
    }

    expect(code).toBe(0);
    expect(payload.ok).toBe(true);
    expect(["decided", "inconclusive"]).toContain(payload.kind);

    // Zero rejected commands, read off the trace `PacedMatchHandle`'s `onSubmit` hook recorded for
    // every submission. Belt-and-braces, not the primary proof: a REJECTED submission halts
    // `autoplaySide` immediately, which `runMatch` always turns into `aborted` (thrown above).
    // A trace line CAN legitimately read "needs a choice" mid-match (a Brace/Overwatch/
    // variable-damage `needs_decision` the wire surfaces before the prompt policy resolves it on
    // the next submission) — that's the wire shape working as designed; only an `aborted` outcome
    // means the policy actually declined to answer one.
    expect(payload.trace.length).toBeGreaterThan(0);
    for (const line of payload.trace) {
      expect(line.startsWith("REJECTED")).toBe(false);
    }

    // The room actually played out — activation state moved past the untouched initial snapshot.
    const finalState = world.resolveEncounter(ENC).state;
    expect(finalState.activation.round).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
