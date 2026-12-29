/**
 * A move that parks behind an Overwatch move-checkpoint must read through the drive session as a
 * **visible halt**, never a silent success, with a **positive witness** (the mover's exact
 * authoritative position) proving it — never an exit code, never "no error". A parked move once
 * returned exit 0 and made a proof script vacuously green; this drive session has no exit code at
 * all to lean on, which is exactly why the `prompt`/`paused` events below have to carry the whole
 * weight.
 *
 * This file is self-contained (its own `WorldRooms` + Hono app, NOT the singleton
 * `backend/src/index`), sharing `encounterDrivePushed.integration.test.ts`'s harness shape
 * (`WorldRooms.boot` + `mountGameLogin` + injected `scriptedDiceSource`). The checkpoint fixture
 * itself (a hostile watcher parked adjacent to the mover's `from`, activated turn) follows
 * `haltableMovementCli.integration.test.ts`'s `watcherCombatant`/`moverCombatant`/`seed` shape and
 * `cli/proofs/overwatch-checkpoint.test.ts`'s beat 1/2 recipe — those files encode the working recipe
 * for actually getting a checkpoint to fire; this test does NOT derive it from scratch.
 *
 * **Deliberately the REAL production Overwatch consumer, not a synthetic injected one.** Unlike
 * `haltableMovementCli.integration.test.ts` (which injects a synthetic `MoveCheckpointConsumer`
 * through `WorldRooms.boot`'s `moveCheckpointConsumers` opt to test the generic gather/round-trip
 * loop), this file leaves that opt UNSET so `EncounterRoom` falls back to its own default
 * (`packages/rules`' `MOVE_CHECKPOINT_CONSUMERS`) — the built-in Overwatch offer is live in
 * production by default, so this is a reachability proof through the drive session, not just a
 * function proof of the generic gather. The fixture doesn't need real NPC/.lcp loading
 * (`overwatch-checkpoint.test.ts`'s heavier recipe) to get there: a plain hostile mech with an inline
 * weapon (no `range` field, so {@link import("@lancer-vtt/rules").threatValue}'s empty-range
 * fallback gives it Threat 1) parked one cell from the mover's `from` anchor is sufficient for
 * `compileOverwatchOffers`'s eligibility gates (hostile via differing `base.allegiance`,
 * `isActor`, in threat range, `reactionAvailable`).
 *
 * ## The dice budget
 *
 * The whole proof only ever exercises DECLINE, which draws ZERO dice (no attack fires). `DICE` is
 * still generously slack-scripted, so a wrong path fails on a WRONG NUMBER, never a thrown
 * "fixture under-scripted its dice" error.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  GAME_LOGIN_PATH,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type GameLoginResponse,
} from "@lancer-vtt/shared";
import type { Cell, Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { runEncounterDrive, type DriveEvent, type DriveOp } from "../../cli/src/encounter-drive";

const compendium = loadCoreCompendium();

const ENC = "enc-drive-checkpoint";
const MOVER = "mover";
const WATCHER = "watcher";
const ORIGIN: Cell = { grid: "square", x: 0, y: 0 };
const DEST: Cell = { grid: "square", x: 3, y: 0 };
const WATCHER_POS: Cell = { grid: "square", x: 1, y: 0 }; // distance 1 from ORIGIN — inside the untagged weapon's default Threat 1.

/** No dice are ever drawn (only DECLINE fires) — scripted slack anyway, see the header. */
const DICE = [50, 50, 50, 50];

const WATCHER_RIFLE = {
  id: "mw_watcher_plain",
  name: "Watcher Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** The mover — a plain `pc` mech, deployed at {@link ORIGIN}. */
function moverCombatant(): Combatant {
  return {
    id: MOVER,
    kind: "mech",
    name: "Mover",
    pos: ORIGIN,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** The watcher — a hostile (`npc` allegiance) mech, armed, parked one cell from the mover's `from`. */
function watcherCombatant(): Combatant {
  return {
    id: WATCHER,
    kind: "mech",
    name: "Watcher",
    pos: WATCHER_POS,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "npc",
      weapons: [WATCHER_RIFLE],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore(): InMemoryWorldStore {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Encounter Drive Checkpoint Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player") },
      },
    },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let httpUrl: string;
let wsUrl: string;

beforeEach(async () => {
  // `moveCheckpointConsumers` deliberately UNSET — see the file header: this proof rides
  // `EncounterRoom`'s own production default (`MOVE_CHECKPOINT_CONSUMERS`), not a synthetic list.
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium, diceFor: () => scriptedDiceSource(DICE) });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);

  // Encounter-room ws handler — hello-gated: `encounter_join` must carry a token that verifies
  // to a slot before the room is resolved.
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
  httpUrl = `http://localhost:${server.port}`;
  wsUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterEach(() => {
  server.stop(true);
});

/** REST-login (the real `POST /api/game/login` route) as the GM. */
async function login(): Promise<string> {
  const res = await fetch(`${httpUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostKey: "gm" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as GameLoginResponse;
  return body.token;
}

/** Seed mover + watcher, then activate the mover's turn (`gatherMoveCheckpoint` only runs during
 *  sequenced combat, `turn.phase === "acting"`). */
function seedFixture(): void {
  const room = world.resolveEncounter(ENC);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: moverCombatant() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: watcherCombatant() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: MOVER } });
  room.leave(gmId);
}

/**
 * ── TO WITNESS THE RED (do this by hand, then revert — never commit it red) ──────────────────
 *
 * Inverting an assertion's expected constant (e.g. changing `toBe("prompt")` to
 * `toBe("applied")` below) is NOT a witness — it only proves the assertion executes, and it
 * would stay "red" whether or not the shipped code is even present, because it is just checking
 * a wrong literal against a value nothing here changed. A real witness has to remove the actual
 * shipped behavior and show THIS test is what catches its absence.
 *
 * The real edit: in `cli/src/encounter-drive.ts`, in the `case "encounter_move_paused_event"`
 * handler, delete the line `args.emit({ event: "paused", combatantId: msg.combatantId });`
 * (leaving the bare `break;`) — the frame then falls through `default: break` and is silently
 * dropped, never reaching a driving agent at all. The `paused`-event assertion below is what
 * fails, with `Received: undefined`.
 */
test("a move parked behind an Overwatch checkpoint reads through the drive session as a visible halt, and declining completes it", async () => {
  seedFixture();
  const gmToken = await login();

  const events: DriveEvent[] = [];
  let resolveReady: () => void = () => {};
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  // Resolved the instant the MOVE OP's own terminal event lands — carries the real promptId the
  // generator needs to build the `answer` op (never hand-derived/guessed).
  let resolveMoveTerminal: (e: Extract<DriveEvent, { event: "prompt" }>) => void = () => {};
  const moveTerminalPromise = new Promise<Extract<DriveEvent, { event: "prompt" }>>((resolve) => {
    resolveMoveTerminal = resolve;
  });

  // Captured SYNCHRONOUSLY, inside `emit`, the instant the move op's own terminal `prompt` event
  // fires — reading the AUTHORITATIVE room directly, not the drive session's own state, and not
  // deferred past `drivePromise` (which only resolves once BOTH ops — including the answer — have
  // already completed, which would make this witness vacuous: it must be read WHILE genuinely
  // halted, not after the whole session finished). A holder object for the same tsc-narrowing
  // reason `encounterDrivePushed.integration.test.ts` documents for its own witness.
  const witness: { posAtHaltTime: unknown } = { posAtHaltTime: null };

  async function* ops(): AsyncGenerator<string> {
    yield JSON.stringify({ op: "intent", id: "move1", intent: { type: "request_move", combatantId: MOVER, to: DEST } } satisfies DriveOp);
    const terminal = await moveTerminalPromise;
    yield JSON.stringify({ op: "answer", id: "ans1", promptId: terminal.prompt.promptId, optionId: "decline" } satisfies DriveOp);
  }

  const drivePromise = runEncounterDrive({
    url: wsUrl,
    encounterId: ENC,
    token: gmToken,
    actorId: "gm",
    ops: ops(),
    emit: (e) => {
      events.push(e);
      if (e.event === "ready") resolveReady();
      if (e.event === "prompt" && e.id === "move1") {
        witness.posAtHaltTime = world.resolveEncounter(ENC).state.combatants[MOVER]!.pos;
        resolveMoveTerminal(e);
      }
    },
  });

  await readyPromise;
  await drivePromise;

  // ── (1) The move op's OWN terminal event is `prompt`, carrying the op's id — never `applied`.
  // Asserted explicitly (the event TYPE), not inferred from an absence of an `applied` event.
  const moveTerminal = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt" && e.id === "move1");
  if (!moveTerminal) {
    throw new Error(
      "the move op's terminal event was never a `prompt` — either the checkpoint never fired at all (the Overwatch fixture premise is false) " +
        "or something applied it silently. STOP: this is a dissolved premise, not a test to force green. Events seen: " +
        JSON.stringify(events.map((e) => e.event)),
    );
  }
  expect(moveTerminal.event).toBe("prompt");
  expect(moveTerminal.id).toBe("move1");
  const promptId = moveTerminal.prompt.promptId;
  expect(promptId).toBe("move_checkpoint:overwatch:watcher");
  expect(moveTerminal.prompt.who).toBe(WATCHER);
  // Never `applied` for this op — the negative half of the same claim, stated explicitly.
  expect(events.some((e) => (e.event === "applied" || e.event === "resolved") && e.id === "move1")).toBe(false);

  // ── (2) A `paused` event named the mover — the table-wide halt notice, distinct from the prompt.
  const pausedHalt = events.find((e): e is Extract<DriveEvent, { event: "paused" }> => e.event === "paused" && e.combatantId === MOVER);
  expect(pausedHalt).toBeDefined();

  // ── (2a) Ordering, honestly: the `paused` push (unsolicited, no settle wait) landed BEFORE the
  // move op's own terminal `prompt` event (which waits out the quiet-settle window) — see the file
  // header comment in `encounter-drive.ts` for why the wire order is the opposite.
  const pausedIdx = events.indexOf(pausedHalt!);
  const moveTerminalIdx = events.indexOf(moveTerminal);
  expect(pausedIdx).toBeLessThan(moveTerminalIdx);

  // ── (3) THE POSITIVE WITNESS: the AUTHORITATIVE room state, read WHILE genuinely halted (never
  // an exit code, never "no error") — the mover is still at its EXACT origin cell.
  expect(witness.posAtHaltTime).toEqual({ grid: "square", x: 0, y: 0 });

  // ── (4) Declining completes the move: a `paused: null` clear arrives, and the mover reaches the
  // EXACT destination cell — proving the whole loop, not just the halt.
  const clearEvent = events.find((e): e is Extract<DriveEvent, { event: "paused" }> => e.event === "paused" && e.combatantId === null);
  expect(clearEvent).toBeDefined();

  const answerTerminal = events.find((e) => (e.event === "applied" || e.event === "resolved") && e.id === "ans1");
  if (!answerTerminal) {
    throw new Error(
      "declining the checkpoint did not complete the move (no applied/resolved terminal event for the answer op) — " +
        "if this is a genuine rules reject rather than a fixture bug, that is a FINDING, not something to force green. Events: " +
        JSON.stringify(events),
    );
  }

  const finalState = world.resolveEncounter(ENC).state;
  expect(finalState.combatants[MOVER]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
});

/**
 * A PLAYER driving her own mech past the NPC watcher while the GM is connected: the room routes
 * the Overwatch prompt to the GM only (`sendDecisionPrompt`'s cross-actor branch — the watcher has
 * no controlling slot), so alice's socket gets just the table-wide pause frame. That frame is the
 * room's whole answer; the move op must settle on it as `halted`, not hang to the hard timeout.
 *
 * Red witness: in `cli/src/encounter-drive.ts`'s `encounter_move_paused_event` case, delete the
 * `armInflight();` under `inflight.halted = …` — the op ends as `error` ("op timed out …").
 */
test("a player's move halted on a reaction the GM decides settles as `halted` (not a timeout), and the mover stays at its origin", async () => {
  const room = world.resolveEncounter(ENC);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: { ...moverCombatant(), controllerSlotId: "alice" } } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: watcherCombatant() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: MOVER } });
  // The GM stays joined: that is what makes the GM the prompt's only recipient.

  const res = await fetch(`${httpUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: "alice" }),
  });
  expect(res.status).toBe(200);
  const aliceToken = ((await res.json()) as GameLoginResponse).token;

  const events: DriveEvent[] = [];
  async function* ops(): AsyncGenerator<string> {
    yield JSON.stringify({ op: "intent", id: "move1", intent: { type: "request_move", combatantId: MOVER, to: DEST } } satisfies DriveOp);
  }
  await runEncounterDrive({ url: wsUrl, encounterId: ENC, token: aliceToken, actorId: "alice", ops: ops(), emit: (e) => events.push(e), opTimeoutMs: 2000 });

  const terminal = events.find((e) => "id" in e && e.id === "move1");
  expect(terminal).toMatchObject({ event: "halted", id: "move1", combatantId: MOVER });
  expect(events.some((e) => e.event === "prompt")).toBe(false);
  expect(room.state.combatants[MOVER]!.pos).toEqual(ORIGIN);
  room.leave(gmId);
});
