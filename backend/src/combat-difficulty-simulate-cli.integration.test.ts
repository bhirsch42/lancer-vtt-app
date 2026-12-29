/**
 * `lvtt encounter simulate --n <N>` — the Monte-Carlo sweep + report, over a real backend and real
 * websockets. The sweep composes `packages/ai`'s `runSweep` + `aggregateSweep` on top of the SAME
 * single ws read the single-fight `simulate` already makes, so `--n` costs ONE room read regardless
 * of N (`packages/ai` itself stays backend-free).
 *
 * Three things this test asserts:
 *   - the report renders with the headline `P(PC win)` + Wilson 95% CI + the full 5-way outcome
 *     breakdown + the ALWAYS-printed honesty elements (mode/eps, the policy-relative note
 *     verbatim, the CI width);
 *   - **reproducibility** — the SAME `--seed <master> --n <N>` produces an IDENTICAL report
 *     across two separate `simulate` invocations (each its own ws round-trip against the SAME
 *     room snapshot);
 *   - the `--json` payload carries the run config (mode/eps/masterSeed) alongside the `SweepReport`
 *     aggregates.
 *
 * Fixture: the SAME armed-PC-vs-tier-1-NPC scenario `autoresolve-cli.integration.test.ts`/
 * `combat-autoresolution-parity.integration.test.ts` use (a rifle-armed Everest at (0,0) vs. a
 * real tier-1 assault NPC at (3,0), in weapon range) — a real two-sided fight, N kept small (5)
 * so the sweep stays fast. `simulate` never submits back to the room, so unlike `autoresolve` this
 * harness needs NONE of that file's dense-connection-churn fixes: one `add`/`edit-base`/`place`
 * sequence, then ONE ws read per `simulate` call regardless of `--n`. The bare `leave(id)` harness
 * form is enough here — `simulate` never opens the rapid connect/disconnect cycle `autoresolve` does.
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
// `autoresolve-cli.integration.test.ts`/`encounter-cli.integration.test.ts` use.
const PACKS_DIR = mkdtempSync(join(tmpdir(), "lvtt-simulate-sweep-cli-packs-"));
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
        name: "Simulate Sweep CLI Test",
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

describe("combat-difficulty Phase 2.4 — `simulate --n` sweep report over a real live room", () => {
  const ENC = "enc-simulate-sweep";
  const N = 5; // kept small so the sweep stays fast — reproducibility/report-shape are what this proves, not runtime.
  const MASTER_SEED = 424242;

  /** atk: a PC mech (RAVEN's Everest) with a sole rifle at (0,0); foe: a real tier-1 NPC at (3,0), already in weapon range — the same fixture `autoresolve-cli.integration.test.ts`'s own real-ws proof uses. */
  async function armedPcVsNpc(): Promise<void> {
    for (const argv of [
      ["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC],
      ["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC],
      ["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC],
      ["encounter", "add", "--npc", "assault", "--tier", "1", "--packs", PACKS_DIR, "--combatant-id", "foe", "--encounter", ENC],
      ["encounter", "place", "--combatant", "foe", "--to", "3,0", "--encounter", ENC],
    ]) {
      expect(await runEncounter(parseArgs(argv), true, { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" })).toBe(0);
    }
  }

  /** Run `simulate --n <N> --seed <MASTER_SEED> --json` over the real ws room and return the parsed payload. */
  async function runSweepJson(extra: string[] = []): Promise<Record<string, unknown>> {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs([
          "encounter",
          "simulate",
          "--n",
          String(N),
          "--seed",
          String(MASTER_SEED),
          "--packs",
          PACKS_DIR,
          "--encounter",
          ENC,
          "--json",
          ...extra,
        ]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }
    expect(lines.length).toBe(1);
    const payload = JSON.parse(lines[0]!) as Record<string, unknown>;
    return { ...payload, __exitCode: code } as Record<string, unknown>;
  }

  /** Run `simulate --n <N> --seed <MASTER_SEED>` (human table, no `--json`) and return the captured stdout lines. */
  async function runSweepTable(): Promise<string[]> {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    try {
      await runEncounter(
        parseArgs([
          "encounter",
          "simulate",
          "--n",
          String(N),
          "--seed",
          String(MASTER_SEED),
          "--packs",
          PACKS_DIR,
          "--encounter",
          ENC,
        ]),
        false,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }
    return lines;
  }

  test("the human table renders the headline, Wilson CI, 5-way breakdown, honesty note, and CI width", async () => {
    await armedPcVsNpc();
    const lines = await runSweepTable();
    const text = lines.join("\n");

    // Dice-only default — no --policy-noise passed.
    expect(text).toContain("mode: dice-only");
    // The policy-relative honesty note, verbatim.
    expect(text).toContain("estimates are policy-relative — only as good as the bot; treat as comparative (A vs B) before absolute.");
    // The full 5-way breakdown, never collapsed.
    expect(text).toContain("pc_win");
    expect(text).toContain("npc_win");
    expect(text).toContain("draw");
    expect(text).toContain("inconclusive");
    expect(text).toContain("aborted");
    expect(text).toMatch(/P\(PC win\): [\d.]+ {2}\(Wilson 95% CI \[[\d.]+, [\d.]+\], width [\d.]+\)/);
    // The CI width is the honest "N too small, rerun higher" signal — printed, not just computed.
    expect(text).toMatch(/width [\d.]+/);
    expect(text).toContain("Attrition — pc:");
    expect(text).toContain("Attrition — npc:");
    expect(text).toContain("Rounds to resolution:");
  }, 30_000);

  test("reproducibility — the SAME --seed <master> --n <N> produces an IDENTICAL report across two runs", async () => {
    await armedPcVsNpc();
    const first = await runSweepJson();
    const second = await runSweepJson();

    // Strip nothing — the whole payload (aggregates + run config) must match byte-for-byte,
    // since both runs read the SAME (untouched) room snapshot off the SAME master seed.
    expect(second).toEqual(first);
  }, 30_000);

  test("the --json payload carries mode/eps/master-seed alongside the SweepReport aggregates", async () => {
    await armedPcVsNpc();
    const payload = await runSweepJson();

    expect(payload.mode).toBe("dice-only");
    expect(payload.eps).toBeNull();
    expect(payload.masterSeed).toBe(MASTER_SEED);
    expect(payload.seedWasRandom).toBe(false);
    expect(payload.totalRuns).toBe(N);

    const outcomeCounts = payload.outcomeCounts as { pcWin: number; npcWin: number; draw: number; inconclusive: number; aborted: number };
    expect(outcomeCounts.pcWin + outcomeCounts.npcWin + outcomeCounts.draw + outcomeCounts.inconclusive + outcomeCounts.aborted).toBe(N);

    // Zero watchdog aborts on this clean, in-range fixture (a nonzero count would be a real
    // engine/policy bug this test is designed to catch, not tolerate) — and the honest reflection
    // of that in the exit code / `ok` flag.
    expect(outcomeCounts.aborted).toBe(0);
    expect(payload.ok).toBe(true);
    expect(payload.__exitCode).toBe(0);

    const winRate = payload.winRate as { n: number; pcWins: number; pHat: number; wilson95: { lo: number; hi: number; width: number } };
    expect(winRate.n).toBe(N - outcomeCounts.aborted);
    expect(winRate.wilson95.lo).toBeGreaterThanOrEqual(0);
    expect(winRate.wilson95.hi).toBeLessThanOrEqual(1);
    expect(winRate.wilson95.width).toBeCloseTo(winRate.wilson95.hi - winRate.wilson95.lo, 10);

    expect(payload.perSide).toBeDefined();
    expect(payload.roundsToResolution).toBeDefined();
  }, 30_000);

  test("--policy-noise <eps> is threaded and reported", async () => {
    await armedPcVsNpc();
    const payload = await runSweepJson(["--policy-noise", "0.2"]);
    expect(payload.mode).toBe("policy-noise");
    expect(payload.eps).toBe(0.2);
  }, 30_000);
});
