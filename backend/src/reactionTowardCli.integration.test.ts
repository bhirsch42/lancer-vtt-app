/**
 * The `attack` verb drives a defender-owned on-miss reaction move (Ace's Acrobatics carrier
 * vector) over the REAL CLI ws path:
 *
 *   `lvtt encounter attack` (no direction) → the resolver halts on the SPATIAL `needs_decision`
 *   (`answerKind: "direction"`) → the CLI surfaces it (mirrors `activate`'s "needs a choice" hint,
 *   `encounter-cli.ts`'s `makeAttackHandler` report callback) instead of misreporting a false
 *   outcome off zero applied steps; `lvtt encounter attack --react-toward <x,y>` (pre-declared,
 *   the scripted-answer precedent every other CLI proof already uses — `--choice`) resolves
 *   completely and the defender's position moves.
 *
 * Mirrors `encounter-cli.integration.test.ts`'s harness (its own self-contained `WorldRooms` +
 * Hono app, driving `runEncounter` over real ws) — but seeds combatants directly via
 * `EncounterRoom.handle` (`systemTraumaPromptRoundtrip.integration.test.ts`'s precedent: the
 * combatant-creation mechanism isn't the point under test) rather than through a roster pilot,
 * and mechanizes the on-miss reaction via a WORLD-level sidecar overriding the REAL `t_ace:1`
 * entity id — the GM-content-injection seam, exercised here as a TEST fixture rather than
 * touching `packs/core-rulebook`. `t_ace:1`'s base talent already resolves in the loaded core
 * compendium, so the sidecar's missing-content gate passes; `mergeOverlays(SEED_OVERLAY,
 * sidecarChain)` is last-argument-wins, so this world's sidecar entry is what actually mechanizes
 * the id here.
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { WS_ENCOUNTER_PATH, decode, type EncounterClientMessage } from "@lancer-vtt/shared";
import { scriptedDiceSource, exportSidecar } from "@lancer-vtt/rules";
import type { Combatant } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
import { EXIT } from "../../cli/src/report";

const HOST_KEY = "gm";

/** The sidecar entity id this fixture mechanizes — a REAL talent-rank id (`t_ace` is a core talent). */
const ACE_ID = "t_ace:1";

/** The world-level fixture sidecar: overrides `t_ace:1` with an on-miss "fly toward a chosen cell" reaction (Ace's Acrobatics carrier vector) — test-only, never touches `packs/core-rulebook`. */
/** The DECLARED-phase carrier for the Barrage half below — the shipped `t_hunter:1` Lunge shape
 * (`upTo: true`, `as: "flying"`, direction engine-derived), mechanized here through the same
 * world-sidecar seam so the Barrage tests need no pack write. */
const LUNGE_ID = "t_hunter:1";

const ACE_SIDECAR_FILES = exportSidecar(
  [
    {
      id: ACE_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: false },
          effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
        },
      ],
    },
    {
      id: LUNGE_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          effect: [{ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" }],
        },
      ],
    },
  ],
  { id: "test-ace-style-fixture", enriches: "core-rulebook" },
);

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
        name: "Reaction Toward CLI Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      tokens: { gm: GM_TOKEN },
    },
    sidecars: [{ name: "test-ace-style-fixture", files: ACE_SIDECAR_FILES }],
  });
}

const GM_TOKEN = "tok-gm";

const attacker = (id: string): Combatant => ({
  id,
  kind: "mech",
  name: id,
  pos: { grid: "square", x: 10, y: 10 },
  base: {
    maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
    weapons: [{ id: "mw_plain_cli", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
  },
  current: { hp: 10, heat: 0 },
  statuses: [],
});

/** The defender: carries `t_ace:1` as a frozen pilot effect (the carrier vector), evasion 20 so d20=1 always misses. */
const defender = (id: string): Combatant => ({
  id,
  kind: "mech",
  name: id,
  pos: { grid: "square", x: 0, y: 0 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc", pilotEffectIds: [ACE_ID] },
  current: { hp: 10, heat: 0 },
  statuses: [],
});

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: HOST_KEY, diceFor: () => scriptedDiceSource([1, 1, 1]) });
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
});

afterEach(() => {
  server.stop(true);
});

/** Seed the two combatants directly on the room (the seeding mechanism isn't under test — mirrors `systemTraumaPromptRoundtrip.integration.test.ts`). */
function seedCombatants(encounterId: string): void {
  const room = world.resolveEncounter(encounterId);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: attacker("atk") } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: defender("def") } });
  room.leave(gmId);
}

describe("fire-context-map-click Phase 1 — `lvtt encounter attack` drives Ace's on-miss reaction move over real ws", () => {
  test("no --react-toward — the CLI surfaces the SPATIAL needs_decision (answerKind: direction) instead of a false outcome; the defender does not move", async () => {
    const enc = "enc-ace-halt";
    seedCombatants(enc);

    const code = await runEncounter(
      parseArgs(["encounter", "attack", "atk", "def", "--weapon", "mw_plain_cli", "--encounter", enc, "--json"]),
      true,
      { LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY },
    );
    // `drive()` returns EXIT.needsDecision for a surfaced decision — a halt applied nothing,
    // so it is neither a success nor a rejection (`cli-needs-decision-exit-code`; this line
    // asserted 0 before that landed). The unmoved defender below is the other half: the code
    // and the no-op are asserted together so neither can pass on a coincidence.
    expect(code).toBe(EXIT.needsDecision);

    const enc2 = world.resolveEncounter(enc);
    expect(enc2.state.combatants.def!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // unmoved — no resolution applied
  });

  test("--react-toward 3,0 (pre-declared, the --choice precedent) — the reaction resolves completely; the defender flies toward the recorded cell", async () => {
    const enc = "enc-ace-resolved";
    seedCombatants(enc);

    const code = await runEncounter(
      parseArgs([
        "encounter", "attack", "atk", "def",
        "--weapon", "mw_plain_cli",
        "--react-toward", "3,0",
        "--encounter", enc,
      ]),
      true,
      { LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY },
    );
    expect(code).toBe(0);

    const enc2 = world.resolveEncounter(enc);
    // A miss (evasion 20 vs d20=1) fired the reaction; a straight, unobstructed 3-space
    // flight from (0,0) toward (3,0) lands exactly on it.
    expect(enc2.state.combatants.def!.pos).toEqual({ grid: "square", x: 3, y: 0 });
  });
});

/**
 * The CLI half of Barrage's spatial answer. `barrage` carries `--react-toward` (and
 * `RequestBarrage` the `reactionToward` wire field it rides) because a Barrage shot's DECLARED
 * phase fires `on_attack_declared` clauses exactly like a Skirmish does: `t_hunter:1`'s Lunge
 * halts for a magnitude the intent must be able to carry back, or the shot can never be completed.
 */
const barrager = (id: string): Combatant => ({
  id,
  kind: "mech",
  name: id,
  pos: { grid: "square", x: 0, y: 0 },
  base: {
    maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
    pilotEffectIds: [LUNGE_ID],
    // TWO weapons: a Barrage opener needs two (or one Superheavy) to be legal at all.
    weapons: [
      { id: "mw_barrage_a", name: "Rifle A", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
      { id: "mw_barrage_b", name: "Rifle B", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
    ],
  },
  current: { hp: 10, heat: 0 },
  statuses: [],
});

/** The Barrage target: evasion 20 so the scripted d20=1 always misses (no damage roll drawn). */
const barrageTarget = (id: string): Combatant => ({
  id,
  kind: "mech",
  name: id,
  pos: { grid: "square", x: 8, y: 0 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
});

function seedBarrage(encounterId: string): void {
  const room = world.resolveEncounter(encounterId);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: barrager("atk") } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: barrageTarget("def") } });
  room.leave(gmId);
}

describe("granted-movement-allowances Phase 3 addendum — `lvtt encounter barrage --react-toward` answers a declared-phase Lunge", () => {
  test("no --react-toward — the shot halts on the SPATIAL needs_decision and nothing applies (pre-addendum this was unanswerable: the echoed request_barrage had no slot)", async () => {
    const enc = "enc-barrage-halt";
    seedBarrage(enc);

    const code = await runEncounter(
      parseArgs(["encounter", "barrage", "atk", "--weapon", "mw_barrage_a", "--mounts", "mw_barrage_a", "--target", "def", "--encounter", enc, "--json"]),
      true,
      { LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY },
    );
    expect(code).toBe(EXIT.needsDecision); // a halt, not a success — see the `attack` case above

    const room = world.resolveEncounter(enc);
    expect(room.state.combatants.atk!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // a pure halt
  });

  test("--react-toward 1,0 — the Barrage completes and the Lunge lands EXACTLY on the answered cell, short of the authored 3 (the 'up to' magnitude)", async () => {
    const enc = "enc-barrage-answered";
    seedBarrage(enc);

    const code = await runEncounter(
      parseArgs([
        "encounter", "barrage", "atk",
        "--weapon", "mw_barrage_a",
        "--mounts", "mw_barrage_a",
        "--target", "def",
        "--react-toward", "1,0",
        "--encounter", enc,
      ]),
      true,
      { LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY },
    );
    expect(code).toBe(0);

    const room = world.resolveEncounter(enc);
    // (1,0), not (3,0): the answered cell CAPS the walk. Reading back live state, never the
    // exit code — `lvtt` exiting 0 is not evidence the command applied.
    expect(room.state.combatants.atk!.pos).toEqual({ grid: "square", x: 1, y: 0 });
  });
});
