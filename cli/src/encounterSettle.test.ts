/**
 * The CLI's **settle discipline under real network latency** — the tier the rest of the
 * suite is structurally blind to.
 *
 * Every other `lvtt` ws test drives a backend on `localhost`, where frames arrive
 * sub-millisecond, so a driver that resolves on a blind quiet-timer looks identical to
 * one that waits for its own acknowledgement. Against a real deployment they are not
 * the same at all: with a measured 404 ms prod RTT a 60 ms blind timer
 * fires long before `encounter_change` lands, `runEncounterOnce` reports the *pre-command*
 * `encounter_welcome` state, and `encounter-cli.ts` prints `server rejected — combatant
 * absent in state` **for a command that applied perfectly**.
 *
 * These tests reproduce that by construction: a hermetic fake `/ws/encounter` that speaks
 * the minimum protocol and **delays its acknowledgement past the settle window**. The
 * latency is the fixture — nothing here is timing-flaky in the usual sense, because the
 * delay ({@link ACK_DELAY_MS}) is an order of magnitude larger than the settle window
 * ({@link TEST_SETTLE_MS}) it must not be swallowed by.
 *
 * A fake server rather than the real backend is deliberate: injecting latency into the
 * real `/ws/encounter` handler would mean either sleeping inside room code (a change to
 * production behaviour to serve a test) or a proxy hop that adds its own scheduling noise.
 * The unit under test is the CLI's *client-side* settle rule, and the fake pins exactly the
 * frames that rule keys on — `encounter_change` for an applied command,
 * `encounter_command_rejected` for a rejected one, `undo_state` for an undo — nothing more.
 *
 * The fake also keeps the real room's pong barrier (`EncounterRoom.inflight`): it pongs only once
 * its owed acknowledgement is out, and the driver waits for that pong as well as its answer.
 *
 * **What this does NOT pin.** The driver settles on the *first* answer of the right shape,
 * without correlating it to the command it sent. The wire does carry a per-socket
 * `watermark` for exactly that, and keying on it would additionally
 * reject a *sibling* client's broadcast arriving mid-round-trip — but that is a strictly
 * separate improvement, and it is blocked on a real gap: 18 hand-rolled backend test
 * harnesses call `room.handle(id, msg)` without the third `socket` argument the production
 * wiring passes (`backend/src/index.ts`'s `roomWebSocket`), so `touchWatermark` never runs
 * and every `encounter_change` those harnesses emit carries `watermark: 0`. The watermark is
 * therefore untested at the integration tier, and correlating here before fixing those
 * harnesses would hang all 18. Production is unaffected — its wiring passes the socket and
 * stamps correctly.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import {
  PROTOCOL_VERSION,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import { EncounterRoom } from "../../backend/src/encounterRoom";
import { runEncounterOnce } from "./encounter-session";
import { requestActivate, requestMove, setCombatantName } from "./encounter-commands";

/**
 * How long the fake authority sits on its acknowledgement. Chosen to be comfortably
 * larger than the real prod RTT that exposed the bug (404 ms measured) is *relative to*
 * the production settle window — the ratio is what matters, not the absolute value.
 */
const ACK_DELAY_MS = 300;

/**
 * The settle window these tests drive the CLI with. Deliberately passed explicitly rather
 * than inherited from the env: `bunfig.toml`'s test preload sets `LVTT_WS_SETTLE_MS=15`
 * for suite speed, so a test that relied on the default would be asserting against 15 ms,
 * not against anything resembling the shipped 60 ms. Pinning it here keeps the fixture's
 * delay:settle ratio (20:1) explicit and independent of the preload.
 */
const TEST_SETTLE_MS = 15;

const ROOM = "settle-room";
const TARGET = "c1";

/** The state the authority reports *before* the command — what a premature settle sees. */
const BEFORE: EncounterState = {
  ...emptyEncounter(ROOM, "settle fixture"),
  combatants: { [TARGET]: { id: TARGET, name: "BEFORE" } as never },
};

/** The state the authority reports *after* applying it — what a correct settle must see. */
const AFTER: EncounterState = {
  ...BEFORE,
  combatants: { [TARGET]: { id: TARGET, name: "AFTER" } as never },
};

const nameOf = (s: EncounterState): string | undefined => s.combatants[TARGET]?.name;

/**
 * How the fake should answer the next mutating message. Each test sets this before
 * driving, so one server serves every case without a per-test boot.
 */
let mode: "apply" | "reject" | "pause" | "stray" | "foreign-pong" = "apply";

/**
 * The fake's in-flight barrier, as the real room keeps one (`EncounterRoom.inflight`): the
 * delayed acknowledgement still owed. A `ping` pongs only once it has gone out.
 */
let owed: Promise<void> = Promise.resolve();

/** Send the acknowledgement after {@link ACK_DELAY_MS}, owing it until then. */
function later(ack: () => void): void {
  owed = new Promise((done) =>
    setTimeout(() => {
      ack();
      done();
    }, ACK_DELAY_MS),
  );
}

let server: ReturnType<typeof Bun.serve>;
let url: string;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req, { data: {} })) return undefined;
      return new Response("expected a websocket upgrade", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        let msg: EncounterClientMessage;
        try {
          msg = decode<EncounterClientMessage>(String(raw));
        } catch {
          return;
        }
        if (msg.type === "encounter_join") {
          // The handshake answers immediately — it is the *acknowledgement* that is slow,
          // exactly like a real server (the welcome is a cheap read; the command is a
          // durable write + broadcast).
          ws.send(
            encode({
              type: "encounter_welcome",
              protocol: PROTOCOL_VERSION,
              you: { id: "gm-slot", name: "GM" },
              encounterId: ROOM,
              state: BEFORE,
              packs: [],
            }),
          );
          // The real room's join burst: `commandRoom.ts`'s `join` sends the default-scope
          // `undo_state` straight after the welcome (pinned against the real room below). It lands
          // right after the CLI has sent its op, so it must not settle anything.
          ws.send(encode({ type: "undo_state", canUndo: false, undoLabel: null, canRedo: false, redoLabel: null }));
          // …then the chain holds' room state (`chained-resolution-sequence` 4.4), which settles nothing either.
          ws.send(encode({ type: "encounter_sequence_state", autoHold: true, holdNext: false, gmOnBoard: true }));
          return;
        }
        if (msg.type === "ping") {
          const { t } = msg;
          void owed.then(() => ws.send(encode({ type: "pong", t })));
          return;
        }
        if (msg.type === "encounter_intent") {
          if (mode === "foreign-pong") {
            // Another socket in the same slot pinged (a GM browser tab's keepalive, an earlier
            // CLI invocation's deferred pong): the room pongs to the whole slot, so this socket
            // hears a pong that is not an answer to its own ping.
            ws.send(encode({ type: "pong", t: -1 }));
          }
          if (mode === "stray" || mode === "foreign-pong") {
            // The PREVIOUS invocation's trailing frame (an `activate_unit` start-of-turn tail),
            // broadcast after this intent went out and before the room handled it: pre-intent
            // state, and no watermark, since intents carry none.
            ws.send(encode({ type: "encounter_change", state: BEFORE, events: [{ kind: "tail" }], watermark: 0 }));
          }
          later(() => {
            if (mode === "reject") {
              ws.send(encode({ type: "encounter_command_rejected", reason: "fixture rejection", category: "illegal", watermark: 0 }));
              return;
            }
            if (mode === "pause") {
              // A move held on another slot's reaction: the mover hears only the table-wide notice.
              ws.send(encode({ type: "encounter_move_paused_event", combatantId: TARGET }));
              return;
            }
            ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "activated" }], watermark: 0 }));
            ws.send(encode({ type: "undo_state", canUndo: true, undoLabel: "batch", canRedo: false, redoLabel: null }));
          });
          return;
        }
        if (msg.type === "encounter_command") {
          const { seq } = msg;
          later(() => {
            if (mode === "reject") {
              // A rejected command produces no `encounter_change` — the rejection frame is
              // the only carrier of the advanced watermark (see the wire type's own doc).
              ws.send(
                encode({
                  type: "encounter_command_rejected",
                  reason: "fixture rejection",
                  category: "illegal",
                  watermark: seq,
                }),
              );
              return;
            }
            ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "renamed" }], watermark: seq }));
            ws.send(encode({ type: "undo_state", canUndo: true, undoLabel: "rename", canRedo: false, redoLabel: null }));
          });
          return;
        }
        if (msg.type === "encounter_undo") {
          later(() => {
            ws.send(encode({ type: "encounter_change", state: BEFORE, events: [{ kind: "undone" }], watermark: 0 }));
            ws.send(encode({ type: "undo_state", canUndo: false, undoLabel: null, canRedo: true, redoLabel: "rename" }));
          });
        }
      },
    },
  } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

const drive = (): ReturnType<typeof runEncounterOnce> =>
  runEncounterOnce({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    settleMs: TEST_SETTLE_MS,
    timeoutMs: 5000,
    build: (actorId) => setCombatantName(actorId, TARGET, "AFTER"),
  });

test("a command whose ack lands AFTER the settle window still reports the applied state, not the welcome state", async () => {
  mode = "apply";
  const res = await drive();

  // The regression this file exists for: a driver that arms its quiet timer on *send*
  // resolves ~TEST_SETTLE_MS later holding `BEFORE`, and the CLI reports a
  // successful rename as `server rejected — combatant absent in state`.
  expect(nameOf(res.state)).toBe("AFTER");
  expect(nameOf(res.state)).not.toBe("BEFORE");
});

test("the delayed change's events are captured, not dropped by a premature settle", async () => {
  mode = "apply";
  const res = await drive();

  // A premature settle doesn't merely report stale state — it reports *zero* events, which
  // is what several CLI verbs read as "nothing happened" (the `ok:false` no-op path).
  expect(res.events.length).toBeGreaterThan(0);
});

test("a delayed REJECTION is still surfaced as a rejection (not a silent stale-state success)", async () => {
  mode = "reject";
  const res = await drive();

  // The mirror case, and the one a naive "just wait for encounter_change" fix would break:
  // a rejected command broadcasts no change at all, so the driver must settle on the
  // rejection frame too, or it would hang all the way to the hard timeout.
  expect(res.rejection?.reason).toBe("fixture rejection");
  expect(nameOf(res.state)).toBe("BEFORE");
});

test("a delayed undo is awaited too — undo/redo carry no seq, so undo_state is their ack", async () => {
  mode = "apply";
  const res = await runEncounterOnce({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    settleMs: TEST_SETTLE_MS,
    timeoutMs: 5000,
    build: () => ({ type: "undo" }),
  });

  // `encounter_undo` carries no `seq` to correlate on, so the watermark rule can't cover it;
  // the room's terminal signal for an undo/redo attempt is `undo_state` (sent alone on a
  // no-op, alongside the change on a real undo). Arming on send instead loses both.
  expect(res.undoState.canRedo).toBe(true);
  expect(res.events.length).toBeGreaterThan(0);
});

test("the fake's join burst matches the real room's: welcome, undo_state, then the hold state", () => {
  const room = new EncounterRoom({ encounterId: "settle-burst", initial: emptyEncounter("settle-burst", "burst") });
  const received: EncounterServerMessage["type"][] = [];
  room.join({ send: (data: string) => received.push(decode<EncounterServerMessage>(data).type) }, "gm");
  expect(received).toEqual(["encounter_welcome", "undo_state", "encounter_sequence_state"]);
});

const driveIntent = (): ReturnType<typeof runEncounterOnce> =>
  runEncounterOnce({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    settleMs: TEST_SETTLE_MS,
    timeoutMs: 5000,
    build: () => ({ type: "intent", intent: requestActivate({ actor: TARGET, action: "everest_hyperspec_fuel_injector" }) }),
  });

test("a delayed intent REJECTION is surfaced, not settled away by the join burst's undo_state", async () => {
  // Game night 2026-09-23: an off-turn `lvtt encounter activate` of a Protocol against the live
  // server printed `ok:true, events:[]` and exited 0. The room had rejected it, but the join
  // burst's `undo_state` armed the settle window and it expired before the rejection crossed
  // the network.
  mode = "reject";
  const res = await driveIntent();
  expect(res.rejection?.reason).toBe("fixture rejection");
});

test("a delayed intent that applies reports the applied state and its events", async () => {
  mode = "apply";
  const res = await driveIntent();
  expect(nameOf(res.state)).toBe("AFTER");
  expect(res.events.length).toBeGreaterThan(0);
});

test("an intent does not settle on a previous invocation's trailing change: it waits for the pong barrier", async () => {
  // `prove-npc-features` §12d under load: `activate-unit` settled on its first change and
  // exited while the room was still walking its start-of-turn tail; the next invocation's
  // `activate` intent took that tail's pre-intent `encounter_change` as its answer, and the
  // proof read the old Sniper's Mark off disk.
  mode = "stray";
  const res = await driveIntent();
  expect(nameOf(res.state)).toBe("AFTER");
  expect(res.events).toContainEqual({ kind: "activated" });
});

test("an intent does not take another socket's pong as its barrier", async () => {
  // The room's `pong` goes to every socket in the slot, so the GM's own browser tab keepalive
  // can land between the stray trailing change and the real answer.
  mode = "foreign-pong";
  const res = await driveIntent();
  expect(nameOf(res.state)).toBe("AFTER");
  expect(res.events).toContainEqual({ kind: "activated" });
});

test("a move held on another player's reaction settles on the paused notice and says so", async () => {
  // Before the join burst stopped settling the intent lane, this case resolved by accident on
  // that burst and reported success; now the room's own answer has to settle it.
  mode = "pause";
  const res = await runEncounterOnce({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    settleMs: TEST_SETTLE_MS,
    timeoutMs: 5000,
    build: () => ({ type: "intent", intent: requestMove(TARGET, { grid: "square", x: 1, y: 0 }) }),
  });
  expect(res.paused).toBe(true);
  expect(res.rejection).toBeUndefined();
});
