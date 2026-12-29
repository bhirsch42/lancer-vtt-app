/**
 * The **match-level parity proof** (headless≡room, at whole-match grain): over the SAME starting
 * encounter scenario and the SAME dice seed, the live ws-room path (`lvtt encounter autoresolve`,
 * driving `@lancer-vtt/ai`'s `runMatch` over a real `WsMatchHandle` against a real backend + real
 * websockets) and the headless direct-referee path (`runMatch` over `DirectRefereeHandle`,
 * in-process, no transport) produce an **IDENTICAL outcome**. It is the honesty check on
 * `DirectRefereeHandle` being adjudication-identical to the live room "by construction", rather
 * than merely by argument.
 *
 * **Comparison grain: the FULL persisted forward log, not just the outcome tuple.** An
 * outcome-only compare would pass even if both paths drifted identically through a shared bug.
 * `EncounterRoom.retainedLog()` and `DirectRefereeHandle.resolvedLog()` both surface the same
 * `ForwardLogEntry[]` shape (both are literally `EncounterHistory.resolvedLog()` under the hood),
 * so they're directly comparable: no per-viewer projection/feed-suppression rider lives in the
 * PERSISTED log (`broadcastRider` is opaque to the referee; room-side `visibleTo`/`feedOmitted`
 * are wire-only), so nothing room-only should leak into this comparison. The weaker outcome-only
 * compare is also asserted, as a belt-and-braces check that fails first with a more legible
 * message if the logs ever diverge.
 *
 * **Getting identical dice into both paths.** The direct path seeds `seededDiceSource(seed)`
 * (`@lancer-vtt/rules`) directly; the ws-room path seeds the SAME way, since
 * `backend/src/index.ts`'s `makeDiceFactory` imports `seededDiceSource` rather than hand-rolling a
 * second copy of the LCG. This test's own harness doesn't boot `backend/src/index.ts` (a
 * top-level-await singleton module, unsafe to import twice across parallel test files), so it
 * passes `diceFor: () => seededDiceSource(seed)` straight into `WorldRooms.boot` — the SAME
 * function the production `LVTT_DICE_SEED` path calls, just wired directly instead of through an
 * env var, exactly like this harness passes `hostKey` directly instead of via `LVTT_HOST_KEY`. ONE
 * shared generator instance is returned regardless of how many times `diceFor(id)` is invoked
 * (mirroring `makeDiceFactory`'s own "one shared generator" design) so a room rebuild mid-test can
 * never reset the stream.
 *
 * **Dice-draw ORDER matches because both paths run the IDENTICAL `@lancer-vtt/ai` code** —
 * `runMatch`/`autoplaySide`/`autoplayActivation`/the prompt policy are the SAME functions, only the
 * `MatchHandle` differs (ws-client vs. direct-referee). Planning (macro-move generation + EV
 * scoring) is closed-form, drawing zero dice, so the op SEQUENCE submitted is a deterministic
 * function of state alone — identical for both handles given the identical starting state. Each
 * submitted op then routes through the SAME referee entry points on both sides — the room is a
 * transport shell that walks the referee's plan, and `DirectRefereeHandle` is the other shell — so
 * the NUMBER and ORDER of dice draws per op match too. The fixture below has no
 * fog-of-war/Concealed content, so `revealConcealed`'s pre-referee auto-reveal (which
 * `DirectRefereeHandle` skips, by documented design) never fires on the room side either, removing
 * that one known asymmetry from the picture.
 *
 * Self-contained harness (its own `WorldRooms` + Hono app), copying
 * `autoresolve-cli.integration.test.ts`'s precedent (including its two ws-harness fixes: passing
 * the joined `RoomSocket` to `room.leave(id, socket)`, and widening `LVTT_WS_SETTLE_MS` for this
 * file only) since this test drives `autoresolve` too and needs the same dense-connection
 * tolerance.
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
import { applyRoster, emptyRoster, type EncounterState, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { seededDiceSource } from "@lancer-vtt/rules";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { mountWorldSidecars } from "./worldSidecars";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
// `@lancer-vtt/ai` isn't a formal backend dependency (backend's production code never needs it —
// see that package's own header, "never backend/frontend/cli" runs the other direction: ITS deps,
// not who may depend on IT). This test reaches across by relative path, mirroring `runEncounter`'s
// own import above — test-only cross-package coupling, not a new production edge.
import { DirectRefereeHandle } from "../../packages/ai/src/directRefereeHandle";
import { runMatch, type MatchOutcome } from "../../packages/ai/src/matchRunner";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const RIFLE = "mw_assault_rifle"; // a Main-size weapon that fits the Everest's Main mount

// A real GM NPC pack, staged into a throwaway directory — same fixture
// `autoresolve-cli.integration.test.ts`/`encounter-cli.integration.test.ts` use.
const PACKS_DIR = mkdtempSync(join(tmpdir(), "lvtt-autoresolve-parity-packs-"));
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

const GM_TOKEN = "tok-gm";

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Autoresolution Parity Test",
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

/**
 * Boot a throwaway world + ws server whose EVERY encounter room's dice come from ONE
 * `seededDiceSource(seed)` instance (mirrors `backend/src/index.ts`'s `LVTT_DICE_SEED` "one
 * shared generator" behavior — see this file's header). Widens `LVTT_WS_SETTLE_MS` for the
 * duration (restored after), matching `autoresolve-cli.integration.test.ts`'s own harness note:
 * `autoresolve`'s one-ws-connection-per-submission workload needs the wider window.
 */
async function withHarness<T>(seed: number, fn: (ctx: { world: WorldRooms; serverUrl: string }) => Promise<T>): Promise<T> {
  const priorSettle = process.env.LVTT_WS_SETTLE_MS;
  process.env.LVTT_WS_SETTLE_MS = "50";
  const dice = seededDiceSource(seed);
  const world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium, diceFor: () => dice });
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

  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  const serverUrl = `ws://localhost:${server.port}`;
  try {
    return await fn({ world, serverUrl });
  } finally {
    server.stop(true);
    if (priorSettle === undefined) delete process.env.LVTT_WS_SETTLE_MS;
    else process.env.LVTT_WS_SETTLE_MS = priorSettle;
  }
}

/** Same fixture `autoresolve-cli.integration.test.ts` uses: a rifle-armed PC mech vs. a real tier-1 NPC, both in weapon range, neither pre-activated. */
async function armedPcVsNpc(serverUrl: string, encounterId: string): Promise<void> {
  const env = { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" };
  expect(await runEncounter(parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", encounterId]), true, env)).toBe(0);
  expect(await runEncounter(parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", encounterId]), true, env)).toBe(0);
  expect(await runEncounter(parseArgs(["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", encounterId]), true, env)).toBe(0);
  expect(
    await runEncounter(
      parseArgs(["encounter", "add", "--npc", "assault", "--tier", "1", "--packs", PACKS_DIR, "--combatant-id", "foe", "--encounter", encounterId]),
      true,
      env,
    ),
  ).toBe(0);
  expect(await runEncounter(parseArgs(["encounter", "place", "--combatant", "foe", "--to", "3,0", "--encounter", encounterId]), true, env)).toBe(0);
}

describe("combat-autoresolution Phase 3.3 — the match-level parity proof", () => {
  const ENC = "enc-parity";

  test("SAME seed produces an IDENTICAL outcome + forward log over the ws-room handle vs. the direct-referee handle", async () => {
    const seed = 20260717;

    const result = await withHarness(seed, async ({ world, serverUrl }) => {
      await armedPcVsNpc(serverUrl, ENC);

      // The IDENTICAL starting scenario both paths simulate from — captured once, right before
      // either path draws a single die. The room's OWN forward log already has the setup
      // commands (add/edit-base/place) recorded on it from `armedPcVsNpc` — record how many
      // entries that is, so the comparison below can slice them off: the direct handle starts
      // fresh from this snapshot and so never sees them, but the room's log is one continuous
      // history for the room's whole lifetime.
      const startState: EncounterState = structuredClone(world.resolveEncounter(ENC).state);
      const preFightLogLength = world.resolveEncounter(ENC).retainedLog().length;

      // Path A: the live ws room, driven by `autoresolve` (`runMatch` over a real `WsMatchHandle`)
      // — real dice from the room's seeded factory (the SAME seed).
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
      expect(lines.length).toBe(1);
      const roomPayload = JSON.parse(lines[0]!) as {
        ok: boolean;
        kind: "decided" | "inconclusive" | "aborted";
        winner?: string;
        reason?: string;
        detail?: string;
      };
      // Only the FIGHT's own entries — slice off the pre-fight setup prefix recorded above, so
      // this is comparable to the direct handle's log (which never saw the setup at all, since
      // it starts fresh from the post-setup snapshot).
      const roomLog = world.resolveEncounter(ENC).retainedLog().slice(preFightLogLength);

      // Path B: the headless direct-referee handle, in-process, over a FRESH clone of the SAME
      // captured starting state + the SAME seed — zero ws, zero transport.
      const directHandle = new DirectRefereeHandle({ state: structuredClone(startState), dice: seededDiceSource(seed) });
      const directOutcome: MatchOutcome = await runMatch({ handle: directHandle, compendium });
      const directLog = directHandle.resolvedLog();

      return { code, roomPayload, roomLog, directOutcome, directLog };
    });

    const { code, roomPayload, roomLog, directOutcome, directLog } = result;

    // Surface exactly which side (if either) aborted, with detail, rather than failing on a bare
    // assertion that says nothing about where the abort came from.
    if (roomPayload.kind === "aborted") {
      throw new Error(`ws-room autoresolve aborted (watchdog): ${roomPayload.detail}`);
    }
    if (directOutcome.kind === "aborted") {
      throw new Error(`direct-referee simulate aborted (watchdog): ${directOutcome.detail}`);
    }

    expect(code).toBe(0);
    expect(["decided", "inconclusive"]).toContain(roomPayload.kind);
    expect(["decided", "inconclusive"]).toContain(directOutcome.kind);

    // Grain 1 (weaker, belt-and-braces): the `MatchOutcome` tuple itself.
    expect(roomPayload.kind).toBe(directOutcome.kind);
    if (roomPayload.kind === "decided" && directOutcome.kind === "decided") {
      expect(roomPayload.winner).toBe(directOutcome.winner);
    }
    if (roomPayload.kind === "inconclusive" && directOutcome.kind === "inconclusive") {
      expect(roomPayload.reason).toBe(directOutcome.reason);
    }

    // Grain 2 (the load-bearing claim): the full persisted forward log, entry-for-entry.
    expect(directLog).toEqual(roomLog);
    // Non-vacuous: a real fight actually happened (more than the zero-entry "nothing occurred" log).
    expect(roomLog.length).toBeGreaterThan(0);
  }, 30_000);

  test("a DIFFERENT seed is free to diverge (sanity — the log comparison above isn't a vacuous always-equal check)", async () => {
    const seed = 20260717;
    const otherSeed = 7172026;

    const startState = await withHarness(seed, async ({ world, serverUrl }) => {
      await armedPcVsNpc(serverUrl, ENC);
      return structuredClone(world.resolveEncounter(ENC).state) as EncounterState;
    });

    const handleA = new DirectRefereeHandle({ state: structuredClone(startState), dice: seededDiceSource(seed) });
    const outcomeA = await runMatch({ handle: handleA, compendium });

    const handleB = new DirectRefereeHandle({ state: structuredClone(startState), dice: seededDiceSource(otherSeed) });
    const outcomeB = await runMatch({ handle: handleB, compendium });

    expect(outcomeA.kind).not.toBe("aborted");
    expect(outcomeB.kind).not.toBe("aborted");
    expect(handleB.resolvedLog()).not.toEqual(handleA.resolvedLog());
  }, 30_000);
});
