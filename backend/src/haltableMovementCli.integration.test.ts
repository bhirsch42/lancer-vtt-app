/**
 * The haltable-movement interleaving + re-validation proof, over the REAL CLI/ws stack (harness
 * precedent: `reactionTowardCli.integration.test.ts` — real CLI over real ws). The in-process
 * proof (`haltableMovementCheckpoint.test.ts`) covers the halt/round-trip loop's cross-actor
 * routing/attribution via `EncounterRoom.handle()` directly; THIS file proves the SAME seam
 * end-to-end through the real `lvtt encounter` CLI verbs (`move`/`attack`) over a real websocket,
 * with the **interleaving contract** exercised for real: the watcher's "take" is a genuine SIBLING
 * ATTACK RESOLUTION run to completion against the un-moved mover (not an inline choice string), and
 * a mover invalidated by that sibling resolution re-validates FRESH on re-submit (an honest reject,
 * never a silent drop).
 *
 * A synthetic checkpoint consumer (`alwaysOffers`) is injected through `WorldRooms.boot`'s
 * `moveCheckpointConsumers` opt (threaded through every `EncounterRoom` construction site the SAME
 * way `overlay` already is), never through the production `MOVE_CHECKPOINT_CONSUMERS` list (which
 * stays EMPTY). So this is a FUNCTION proof (the seam works), not a REACHABILITY proof — nothing
 * real sits on the checkpoint registry yet.
 *
 * **The halting `move` returns `EXIT.needsDecision` (4), not 0.** It used to return 0 — a command
 * that applied nothing reporting success — which is the defect `cli-needs-decision-exit-code`
 * closed at `drive()`'s funnel. Each halt below asserts that code AND the mover's unchanged
 * position, so neither half can pass on a coincidence. `EXIT.failed` (1) still means a genuine
 * REJECTION, which is what the re-submits in (c)/(d) prove after the sibling resolution
 * invalidates the mover — the two outcomes are deliberately different codes.
 *
 * Every actor here authenticates as the GM (`authenticateCli` resolved to the host-key
 * credential — the CLI can also authenticate a named player slot via `--as`/`LVTT_AS`,
 * `player-credential`, but that's not this file's subject) — the "two-socket" shape is
 * TWO SEPARATE ws connections (each `runEncounter` invocation opens and closes its own),
 * not two distinct player slots. Cross-actor watcher/GM/mover routing is proved in-process
 * elsewhere; this file's job is the real-round-trip + real-sibling-attack mechanics.
 */
import type { RoomSocket } from "./commandRoom";
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { WS_ENCOUNTER_PATH, decode, type EncounterClientMessage } from "@lancer-vtt/shared";
import {
  scriptedDiceSource,
  moveCheckpointPromptId,
  type MoveCheckpointConsumer,
  type MoveCheckpointContext,
  type MoveCheckpointOffer,
} from "@lancer-vtt/rules";
import type { Combatant } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";
import { EXIT } from "../../cli/src/report";

const HOST_KEY = "gm";
const GM_TOKEN = "tok-gm";
const CONSUMER_ID = "test";
const WATCHER_ID = "watcher";
const MOVER_ID = "mover";
const PROMPT_ID = moveCheckpointPromptId(CONSUMER_ID, WATCHER_ID);

/** A synthetic checkpoint consumer that unconditionally offers ONE decision keyed to `watcher` —
 *  the SAME shape `haltableMovementCheckpoint.test.ts` uses, injected here through the real
 *  `WorldRooms.boot` seam instead of a bare `EncounterRoom` constructor. */
function alwaysOffersOnWatcher(): MoveCheckpointConsumer {
  return {
    id: CONSUMER_ID,
    compile: (_ctx: MoveCheckpointContext): MoveCheckpointOffer[] => [
      {
        id: `${CONSUMER_ID}:${WATCHER_ID}`,
        watcherId: WATCHER_ID,
        who: () => WATCHER_ID,
        promptId: () => PROMPT_ID,
        prompt: () => `${WATCHER_ID}: react to the declared move?`,
        options: [
          { id: "take", label: "Take it" },
          { id: "decline", label: "Decline" },
        ],
      },
    ],
  };
}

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
        name: "Haltable Movement CLI Test",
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

/** A watcher mech, armed, parked beside the mover — the reaction's sibling-attack ATTACKER. */
function watcherCombatant(): Combatant {
  return {
    id: WATCHER_ID,
    kind: "mech",
    name: "Watcher",
    pos: { grid: "square", x: 1, y: 0 },
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      weapons: [{ id: "mw_watcher", name: "Watcher Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A plain mech mover — cases (a)/(b): halted, then cleared, never destroyed/stunned. */
function moverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "mech",
    name: "Mover",
    pos: { grid: "square", x: 0, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** Case (c): a PILOT-kind (on-foot, no structure track) mover — RAW's no-structure-track "0 HP"
 *  fork lands `"Down and Out"` (`tables.ts`'s `resolveDamageCascade`, `destructionOutcome:
 *  "downAndOut"`), which `voluntaryMoveBar` bars — the EXACT same reject wall case (d) exercises,
 *  reached here via a genuinely lethal SIBLING ATTACK rather than a manual status fiat. maxHp is
 *  low enough that a single 2d6 hit overkills it in one shot (no multi-iteration cascade). */
function downableMoverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "pilot",
    name: "Mover",
    pos: { grid: "square", x: 0, y: 0 },
    base: { maxHp: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", destructionOutcome: "downAndOut" },
    current: { hp: 6, heat: 0 },
    statuses: [],
  };
}

/** Case (d): a MECH mover with `maxStructure: 4` — a single hit that reaches exactly 0 HP marks
 *  ONE structure point (`remainingStructure === 3`), and a scripted structure-table roll of `1`
 *  (Direct Hit, `remainingStructure >= 3`) lands `"Stunned"` — RAW's genuine "before they move"
 *  consequence, not a manual status fiat. HP resets to full (RAW: structure tracks separately),
 *  so ONLY the Stunned status (not survival) is what bars the re-submitted move. */
function stunnableMoverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "mech",
    name: "Mover",
    pos: { grid: "square", x: 0, y: 0 },
    base: { maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc", mounts: [], weapons: [] },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

/** Boot a fresh world + real Hono/ws server, with the synthetic checkpoint consumer injected
 *  through `WorldRooms.boot`'s `moveCheckpointConsumers` opt and a scripted dice source sized to
 *  the test's sibling-attack draws. */
async function bootHarness(diceValues: readonly number[]): Promise<void> {
  world = await WorldRooms.boot(freshStore(), {
    hostKey: HOST_KEY,
    diceFor: () => scriptedDiceSource(diceValues),
    moveCheckpointConsumers: [alwaysOffersOnWatcher()],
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

/** Seed `mover` + `watcher` directly on the room and activate the mover's turn — the seeding
 *  mechanism isn't under test (mirrors `reactionTowardCli.integration.test.ts`'s `seedCombatants`). */
function seed(encounterId: string, mover: Combatant): void {
  const room = world.resolveEncounter(encounterId);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: mover } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: watcherCombatant() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: MOVER_ID } });
  room.leave(gmId);
}

const env = () => ({ LVTT_URL: `${serverUrl}/ws/encounter`, LVTT_HOST_KEY: HOST_KEY });

async function cliMove(encounterId: string, to: string, choice?: string): Promise<number> {
  const args = ["encounter", "move", "--combatant", MOVER_ID, "--to", to, "--encounter", encounterId, "--json"];
  if (choice !== undefined) args.push("--choice", choice);
  return runEncounter(parseArgs(args), true, env());
}

/** Fires the watcher's shot as a REACTION (`--overwatch`) — the sibling resolution runs outside
 *  the mover's own turn window (a reaction spends the global reaction slot, not an action point),
 *  the same action-economy shape a real Overwatch consumer will use once one is on the checkpoint
 *  registry. Watcher and mover are 1 cell apart — within the untagged weapon's default THREAT
 *  (1, melee reach). The mover (a mech) carries the built-in Brace reaction — pre-recorded as
 *  `decline` (`brace:<mover>`, the SAME `--choice` scripted-answer precedent this whole seam
 *  reuses) so the attack resolves to completion in one shot instead of halting on the defender's
 *  OWN reaction. */
async function cliAttack(encounterId: string): Promise<number> {
  return runEncounter(
    parseArgs([
      "encounter", "attack", WATCHER_ID, MOVER_ID,
      "--weapon", "mw_watcher", "--overwatch",
      "--choice", `brace:${MOVER_ID}=decline`,
      "--encounter", encounterId, "--json",
    ]),
    true,
    env(),
  );
}

describe("haltable-movement Phase 3.1 — the interleaving contract over the real CLI/ws stack", () => {
  test("(a) halt -> decline -> move applies", async () => {
    await bootHarness([]); // decline draws no dice at all
    const enc = "enc-decline";
    seed(enc, moverCombatant());

    const haltCode = await cliMove(enc, "3,0");
    expect(haltCode).toBe(EXIT.needsDecision); // applied nothing — see the header
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // still parked

    const resolveCode = await cliMove(enc, "3,0", `${PROMPT_ID}=decline`);
    expect(resolveCode).toBe(0);
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
  });

  test("(b) halt -> take -> a SIBLING attack resolves to completion against the un-moved mover -> recorded take re-submit -> move applies", async () => {
    // A modest, non-lethal hit: d20=8 (a hit vs evasion 8), 2d6 damage = 3+2=5 (well under the 20 HP mover).
    await bootHarness([8, 3, 2]);
    const enc = "enc-take";
    seed(enc, moverCombatant());

    const haltCode = await cliMove(enc, "3,0");
    expect(haltCode).toBe(EXIT.needsDecision); // applied nothing — see the header
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 });

    // The "take" is a REAL sibling attack resolution, run to completion, BEFORE the move
    // re-submits — RAW's "before they move" satisfied by construction: the mover is still at
    // its pre-move anchor when this attack resolves.
    const attackCode = await cliAttack(enc);
    expect(attackCode).toBe(0);
    const midState = world.resolveEncounter(enc).state;
    expect(midState.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // still un-moved
    expect(midState.combatants[MOVER_ID]!.current.hp).toBe(15); // 20 - 5

    const resolveCode = await cliMove(enc, "3,0", `${PROMPT_ID}=take`);
    expect(resolveCode).toBe(0);
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
  });

  test("(c) mover incapacitated (Down and Out) by the sibling resolution -> the re-submitted move re-validates fresh -> honest reject", async () => {
    // A lethal hit on a no-structure-track (pilot) mover: d20=15 (hit vs evasion 8), 2d6=6+6=12
    // (overkills the 6-HP mover in one shot) — forced dice, never a real kill off random rolls.
    await bootHarness([15, 6, 6]);
    const enc = "enc-downed";
    seed(enc, downableMoverCombatant());

    const haltCode = await cliMove(enc, "3,0");
    expect(haltCode).toBe(EXIT.needsDecision); // applied nothing — see the header

    const attackCode = await cliAttack(enc);
    expect(attackCode).toBe(0);
    const midState = world.resolveEncounter(enc).state;
    expect(midState.combatants[MOVER_ID]!.current.hp).toBe(0);
    expect(midState.combatants[MOVER_ID]!.statuses.some((s) => s.name === "Down and Out")).toBe(true);
    expect(midState.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // still un-moved

    // The re-submit re-validates FRESH through the unchanged reducer (`voluntaryMoveBar`,
    // `movement.ts:500`) against the world the sibling attack left — an honest reject, not a
    // silent drop: the mover never displaces.
    const resolveCode = await cliMove(enc, "3,0", `${PROMPT_ID}=take`);
    expect(resolveCode).toBe(EXIT.failed);
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });

  test("(d) mover Stunned by the sibling resolution's own Structure Damage check (a genuine Direct Hit, not a manual fiat) -> honest reject", async () => {
    // d20=10 (hit vs evasion 1), 2d6=5+5=10 (exactly the 10-HP mover's maxHp -> ONE structure
    // point marked, remainingStructure=3), then a scripted structure-table d6=1 (Direct Hit,
    // remainingStructure>=3 -> Stunned, no further dice).
    await bootHarness([10, 5, 5, 1]);
    const enc = "enc-stunned";
    seed(enc, stunnableMoverCombatant());

    const haltCode = await cliMove(enc, "3,0");
    expect(haltCode).toBe(EXIT.needsDecision); // applied nothing — see the header

    const attackCode = await cliAttack(enc);
    expect(attackCode).toBe(0);
    const midState = world.resolveEncounter(enc).state;
    expect(midState.combatants[MOVER_ID]!.statuses.some((s) => s.name === "Stunned")).toBe(true);
    expect(midState.combatants[MOVER_ID]!.current.hp).toBe(10); // RAW: structure absorbs the hit, HP resets to full
    expect(midState.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // still un-moved

    const resolveCode = await cliMove(enc, "3,0", `${PROMPT_ID}=decline`);
    expect(resolveCode).toBe(EXIT.failed);
    expect(world.resolveEncounter(enc).state.combatants[MOVER_ID]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });
});
