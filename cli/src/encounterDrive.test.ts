/**
 * The transport tier for `encounter-drive.ts`'s held-socket loop — modelled closely on
 * `encounterSettle.test.ts` (read that file's header first; it's the direct precedent). Same
 * technique: a hermetic fake `/ws/encounter` that delays its acknowledgement past the settle
 * window, so a regression to arm-on-send is caught by construction, not by luck. This file adds
 * the shapes `encounterSettle.test.ts` doesn't need to cover, because a one-shot driver never
 * held the socket across more than one op: multiple ops on ONE connection, the prompt round-trip
 * (with `recordedDice` surviving byte-identical through an `answer`), an unsolicited cross-actor
 * prompt landing between ops, and a per-op timeout that doesn't take the whole session down with
 * it.
 *
 * A real-backend version of the `recordedDice` proof — the dice being the SAME dice the server
 * actually rolled, not merely round-tripped through this fake — is deliberately NOT here. This
 * file's job is the transport-level contract: the client sends what it received, unmodified
 * except for the answer merge.
 */
import { afterEach, beforeAll, beforeEach, afterAll, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  PROTOCOL_VERSION,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type PromptRequest,
  type RequestAttack,
} from "@lancer-vtt/shared";
import { runEncounterDrive, type DriveEvent, type DriveOp, type DriveOutcome, type StatePayload } from "./encounter-drive";
import { setCombatantName } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";

/** How long the fake authority sits on a command/intent ack — see `encounterSettle.test.ts`'s header for why this ratio (20:1 against {@link TEST_SETTLE_MS}) is the point, not an accident. */
const ACK_DELAY_MS = 300;

/** Deliberately explicit, not inherited from `LVTT_WS_SETTLE_MS` (`bunfig.toml`'s preload sets 15ms for suite speed already, but pinning it here keeps the delay:settle ratio meaningful independent of the preload — see `encounterSettle.test.ts`). */
const TEST_SETTLE_MS = 15;

const ROOM = "drive-room";
const TARGET = "c1";
/** A combatant id the fake server treats specially: a command targeting it gets NO response the first time — the fixture for the per-op hard-timeout test. */
const HANG_TARGET = "hang";

/**
 * A structurally complete `Combatant` differing only in `name` — the fixture's single moving part.
 * Completeness is load-bearing even though most tests here only read `.name` out of a JSON
 * payload: the `{"op":"board"}` op runs the REAL `renderEncounter` over this state, which reads
 * `current.hp` / `base.maxHp` / `statuses` / `pos` per unit, so a `{ id, name } as never` stub
 * would throw inside the digest rather than testing it.
 */
function fixtureCombatant(name: string): Combatant {
  return {
    id: TARGET,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const BEFORE: EncounterState = {
  ...emptyEncounter(ROOM, "drive fixture"),
  order: [TARGET],
  combatants: { [TARGET]: fixtureCombatant("BEFORE") },
};
const AFTER: EncounterState = {
  ...BEFORE,
  combatants: { [TARGET]: fixtureCombatant("AFTER") },
};

/**
 * Read TARGET's name out of a terminal event's state payload. That payload is a **delta** by
 * default, so this reads through the {@link StatePayload} union rather than assuming a whole
 * snapshot — and it works for both shapes here for a reason worth stating: TARGET's rename IS the
 * fixture's only change, so a delta necessarily names TARGET. A `"none"` payload carries no state
 * at all and correctly reads back `undefined`.
 */
function nameOf(payload: StatePayload): string | undefined {
  if (payload.stateMode === "none") return undefined;
  const c = payload.state.combatants?.[TARGET];
  return c === null || c === undefined ? undefined : c.name;
}

/** Narrow a collected `DriveEvent` array element by its `event` tag — `Array.prototype.find` doesn't narrow on its own. */
function isEvent<K extends DriveEvent["event"]>(kind: K) {
  return (e: DriveEvent): e is Extract<DriveEvent, { event: K }> => e.event === kind;
}

const PROMPT_ID = "brace-1";
/** The dice the fake authority "already rolled" before halting on the prompt — what a re-roll (the defect this whole project fixes) would fail to reproduce. */
const RECORDED_DICE = [7, 13, 2];

// ── fixture state (reset in `beforeEach`, exercised by whichever test opts in) ──────────────
let mode: "apply" | "reject" = "apply";
let joinCount = 0;
/** Set to a combatant id to make ONE command targeting it go unanswered (the timeout fixture). */
let hangTarget: string | null = null;
let hangConsumed = false;
/**
 * Set to a combatant id to make a command targeting it **close the socket** instead
 * of answering — a server that dies under a live, already-joined session. The one shape none of the
 * fixtures above could produce: `hangTarget` leaves the socket healthy and silent (the timeout
 * case), `joinBehavior` kills it before the welcome (the handshake case). This kills it *after*.
 */
let dropTarget: string | null = null;
/** When true, `encounter_intent` triggers the two-step prompt→answer dance instead of an ordinary ack. */
let promptRoundTripEnabled = false;
let promptAlreadyRaised = false;
/** What the fake server actually received as the ANSWER re-submit — the assertion target for the dice/choices proof. */
let lastAnswerIntent: unknown = null;
/** Set to schedule an unsolicited `encounter_prompt` push this many ms after the welcome, independent of any client op. */
let unsolicitedPromptDelayMs: number | null = null;
/**
 * Set to push a CROSS-ACTOR prompt (a different `resolutionSource` than whatever intent is sent)
 * partway through an `encounter_intent` op's own ack delay — the fixture for `promptBelongsTo`'s
 * positive witness. The real ack for the op that's actually in flight still lands at
 * `ACK_DELAY_MS`, unaffected.
 */
let foreignPromptDuringIntent: { delayMs: number; foreignActor: string } | null = null;
/**
 * Set to push a prompt (any resolutionSource — doesn't matter, premise 1 says a `command` op
 * can never raise one legitimately) partway through an `encounter_command` op's own ack delay.
 */
let foreignPromptDuringCommand: { delayMs: number } | null = null;
/**
 * When true, `encounter_intent` raises a NEW prompt (instead of resolving) up to `chainRounds`
 * times before finally resolving — each round echoes the SAME `type`/acting combatant as whatever
 * intent arrived that round, so every round should classify as ours (the chained-prompt case).
 */
let promptChainEnabled = false;
let promptChainRound = 0;
const PROMPT_CHAIN_ROUNDS = 2;
/**
 * How the fake server answers an `encounter_join` — the join-handshake fixture:
 * `"welcome"` is the ordinary path every other test in this file exercises; `"silent"`
 * accepts the ws upgrade but never answers the join at all (the `joinTimeoutMs` fixture — a
 * server that hangs, never sends `encounter_welcome`, never closes); `"reject"` sends
 * `encounter_reject` and closes (the bad-token fixture).
 */
let joinBehavior: "welcome" | "silent" | "reject" = "welcome";
/** Set to push a lone `undo_state` this many ms into an `encounter_command` op's ack delay. */
let coViewerUndoStateDuringCommandMs: number | null = null;
/** When true, `encounter_undo` has nothing to undo: the room answers with a lone `undo_state`, no change. */
let noopUndo = false;
/**
 * When true, an `encounter_intent` resolves to an empty referee plan: the room answers with a lone
 * `undo_state` (`encounterRoomCore.ts`'s empty-entries guard). Combined with
 * `promptRoundTripEnabled`, only the `answer` re-submit gets that answer; the first intent still
 * raises its prompt.
 */
let noopIntent = false;
/**
 * The fake always sends the real room's join burst (`encounter_welcome`, then `undo_state`; pinned
 * against the real room in `encounterSettle.test.ts`). Set this to send the `undo_state` that many
 * ms late instead, so it lands in a separate read after the first queued op is in flight: the
 * `area-brace` flake fixture.
 */
let joinUndoStateDelayMs: number | null = null;
/**
 * When true, a `request_move` intent is answered ONLY with the table-wide pause frame naming its
 * mover — what the real room sends the mover's socket when another slot decides the reaction
 * (`sendDecisionPrompt`'s cross-actor branch routes the prompt to the decider + GM only).
 */
let moveHaltsForOtherDecider = false;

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
          joinCount++;
          if (joinBehavior === "silent") {
            return; // accept the upgrade, never answer — the join-timeout fixture.
          }
          if (joinBehavior === "reject") {
            ws.send(encode({ type: "encounter_reject", reason: "bad_token" }));
            ws.close();
            return;
          }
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
          // The join burst, as `commandRoom.ts`'s `join` sends it: `undo_state` right behind the
          // welcome. It answers nothing, and an op queued before `ready` goes out ahead of it.
          const joinBurst = encode({ type: "undo_state", canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
          if (joinUndoStateDelayMs === null) ws.send(joinBurst);
          else setTimeout(() => ws.send(joinBurst), joinUndoStateDelayMs);
          if (unsolicitedPromptDelayMs !== null) {
            setTimeout(() => {
              const prompt: PromptRequest = {
                who: "sibling-actor",
                promptId: "unsolicited-1",
                prompt: "A sibling actor wants to Brace — you're copied as GM.",
                options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
                intent: { type: "request_overcharge", actor: "sibling-actor" },
              };
              ws.send(encode({ type: "encounter_prompt", prompt }));
            }, unsolicitedPromptDelayMs);
          }
          return;
        }

        if (msg.type === "encounter_command") {
          const cmd = msg.command as { combatantId?: string };
          const { seq } = msg;
          if (hangTarget !== null && cmd.combatantId === hangTarget && !hangConsumed) {
            hangConsumed = true;
            return; // never respond — this op must time out client-side
          }
          if (dropTarget !== null && cmd.combatantId === dropTarget) {
            ws.close(); // 3.5: the authority dies mid-op, on an already-joined session.
            return;
          }
          if (foreignPromptDuringCommand !== null) {
            const { delayMs } = foreignPromptDuringCommand;
            setTimeout(() => {
              // Premise 1's fixture: a `command` op is in flight, and a prompt arrives anyway.
              // Its resolutionSource (TARGET) doesn't matter — a command op has no sent intent
              // to compare against, so this must classify foreign unconditionally.
              const prompt: PromptRequest = {
                who: TARGET,
                promptId: "cmd-foreign-1",
                prompt: "A cross-actor decision, raised while a command op happens to be in flight.",
                options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
                intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 },
              };
              ws.send(encode({ type: "encounter_prompt", prompt }));
            }, delayMs);
          }
          // A hang scenario also drives a SECOND, ordinary command through the same session;
          // answer it fast (not ACK_DELAY_MS) so it settles comfortably inside that test's own
          // short opTimeoutMs, without changing what ACK_DELAY_MS proves for the other tests.
          if (coViewerUndoStateDuringCommandMs !== null) {
            // A same-slot co-viewer's no-op undo: `sendUndoState` reaches every socket of the
            // slot, alone, with no change in front of it.
            setTimeout(() => {
              ws.send(encode({ type: "undo_state", canUndo: true, canRedo: false, undoLabel: "rename", redoLabel: null }));
            }, coViewerUndoStateDuringCommandMs);
          }
          const delay = hangTarget !== null ? 0 : ACK_DELAY_MS;
          setTimeout(() => {
            if (mode === "reject") {
              ws.send(encode({ type: "encounter_command_rejected", reason: "fixture rejection", category: "illegal", watermark: seq }));
              return;
            }
            ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "renamed" }], watermark: seq }));
          }, delay);
          return;
        }

        if (msg.type === "encounter_undo" && noopUndo) {
          // Nothing to undo: `commandRoom.ts` answers with only `sendUndoState`, no change in front.
          setTimeout(() => {
            ws.send(encode({ type: "undo_state", canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }));
          }, ACK_DELAY_MS);
          return;
        }

        if (msg.type === "encounter_undo") {
          // A real undo: the change, then the undo-state chaser, as `broadcastChange` sends them.
          setTimeout(() => {
            ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "undone" }], watermark: 0 }));
            ws.send(encode({ type: "undo_state", canUndo: false, canRedo: true, undoLabel: null, redoLabel: "rename" }));
          }, ACK_DELAY_MS);
          return;
        }

        if (msg.type === "encounter_intent" && moveHaltsForOtherDecider && msg.intent.type === "request_move") {
          const mover = msg.intent.combatantId;
          setTimeout(() => ws.send(encode({ type: "encounter_move_paused_event", combatantId: mover })), ACK_DELAY_MS);
          return;
        }

        if (msg.type === "encounter_intent" && promptRoundTripEnabled) {
          setTimeout(() => {
            if (!promptAlreadyRaised) {
              // The ORIGINAL request: halt on a decision, echoing the intent back with the dice
              // already rolled attached — exactly `refereeIntent.ts`'s
              // `{ ...intent, recordedDice: recordingDice.log() }`.
              promptAlreadyRaised = true;
              // This fixture only ever drives `request_attack` intents through the prompt
              // round-trip, so the cast is a fixture simplification, not a production pattern —
              // the real `encounter-drive.ts` never assumes an intent shape, it echoes whatever
              // arrives.
              const attackIntent = msg.intent as RequestAttack;
              const prompt: PromptRequest = {
                who: TARGET,
                promptId: PROMPT_ID,
                prompt: "Brace against the incoming hit?",
                options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
                intent: { ...attackIntent, recordedDice: RECORDED_DICE },
              };
              ws.send(encode({ type: "encounter_prompt", prompt }));
            } else {
              // The ANSWER re-submit — capture exactly what arrived so the test can assert the
              // dice and the merged choice, then resolve normally.
              lastAnswerIntent = msg.intent;
              if (noopIntent) ws.send(encode({ type: "undo_state", canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }));
              else ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "resolved" }], watermark: 0 }));
            }
          }, ACK_DELAY_MS);
        }

        if (msg.type === "encounter_intent" && noopIntent && !promptRoundTripEnabled) {
          setTimeout(() => {
            ws.send(encode({ type: "undo_state", canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }));
          }, ACK_DELAY_MS);
        }

        if (msg.type === "encounter_intent" && foreignPromptDuringIntent !== null) {
          const { delayMs, foreignActor } = foreignPromptDuringIntent;
          // The genuinely foreign push: a DIFFERENT resolutionSource than the intent we're
          // actually resolving, landing partway through this op's own ack delay.
          setTimeout(() => {
            const prompt: PromptRequest = {
              who: foreignActor,
              promptId: "foreign-1",
              prompt: "A different actor's Brace — you're copied as GM.",
              options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
              intent: { type: "request_attack", attacker: foreignActor, target: { kind: "unit", id: "enemyX" }, accuracy: 0 },
            };
            ws.send(encode({ type: "encounter_prompt", prompt }));
          }, delayMs);
          // The real ack for the op actually in flight, unaffected by the foreign push above.
          setTimeout(() => {
            ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "resolved" }], watermark: 0 }));
          }, ACK_DELAY_MS);
        }

        if (msg.type === "encounter_intent" && promptChainEnabled) {
          setTimeout(() => {
            promptChainRound++;
            if (promptChainRound <= PROMPT_CHAIN_ROUNDS) {
              // Same `type`/acting combatant every round (the merged echoed intent never changes
              // its attacker) — every round should classify as OURS, proving the chain doesn't
              // get mistaken for a foreign prompt once an `answer` re-submit is in flight.
              const attackIntent = msg.intent as RequestAttack;
              const prompt: PromptRequest = {
                who: TARGET,
                promptId: `chain-${promptChainRound}`,
                prompt: `Chained decision #${promptChainRound}`,
                options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
                intent: { ...attackIntent, recordedDice: RECORDED_DICE },
              };
              ws.send(encode({ type: "encounter_prompt", prompt }));
            } else {
              ws.send(encode({ type: "encounter_change", state: AFTER, events: [{ kind: "resolved" }], watermark: 0 }));
            }
          }, ACK_DELAY_MS);
        }
      },
    },
  } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  mode = "apply";
  joinCount = 0;
  hangTarget = null;
  hangConsumed = false;
  dropTarget = null;
  promptRoundTripEnabled = false;
  promptAlreadyRaised = false;
  lastAnswerIntent = null;
  unsolicitedPromptDelayMs = null;
  joinBehavior = "welcome";
  joinUndoStateDelayMs = null;
  foreignPromptDuringIntent = null;
  foreignPromptDuringCommand = null;
  promptChainEnabled = false;
  promptChainRound = 0;
  coViewerUndoStateDuringCommandMs = null;
  noopUndo = false;
  noopIntent = false;
  moveHaltsForOtherDecider = false;
});

afterEach(() => {
  unsolicitedPromptDelayMs = null;
  foreignPromptDuringIntent = null;
  foreignPromptDuringCommand = null;
  promptChainEnabled = false;
});

type ScriptedOp = { op: DriveOp; delayMs?: number };

/**
 * The {@link DriveOutcome} of the most recent {@link driveSession}. Stashed rather than added to
 * the return type so the other tests keep reading as `const events = await …` — only the drop
 * tests care how the session ENDED, and only they reach for this.
 */
let lastOutcome: DriveOutcome | null = null;

/**
 * Drive one `runEncounterDrive` session over `script`'s ops (each optionally delayed before it's
 * yielded, to open a deliberate gap for the unsolicited-frame test), collecting every emitted
 * event. Resolves once every scripted op has settled and the op iterable ends (no explicit
 * `close` needed — see `encounter-drive.ts`'s loop: it drains the queue fully before exiting).
 */
async function driveSession(script: ScriptedOp[], opts?: { settleMs?: number; opTimeoutMs?: number; joinTimeoutMs?: number }): Promise<DriveEvent[]> {
  const events: DriveEvent[] = [];
  async function* lines(): AsyncGenerator<string> {
    for (const { op, delayMs } of script) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      yield JSON.stringify(op);
    }
  }
  lastOutcome = await runEncounterDrive({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    actorId: "gm-slot",
    ops: lines(),
    emit: (e) => events.push(e),
    settleMs: opts?.settleMs ?? TEST_SETTLE_MS,
    opTimeoutMs: opts?.opTimeoutMs,
    joinTimeoutMs: opts?.joinTimeoutMs,
  });
  return events;
}

test("a command whose ack lands AFTER the settle window still emits `applied` with the POST-command state (a1b742a0, now on a held socket)", async () => {
  const events = await driveSession([{ op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } }]);

  expect(events.find(isEvent("ready"))).toBeDefined();
  const applied = events.find(isEvent("applied"));
  expect(applied).toBeDefined();
  expect(applied?.id).toBe("op1");
  expect(nameOf(applied!)).toBe("AFTER");
});

test("the join burst's `undo_state` does not settle an undo queued before `ready` — the undo reports its post-apply state", async () => {
  const events = await driveSession([{ op: { op: "undo", id: "u1", state: "full" } }]);

  const applied = events.find(isEvent("applied"));
  expect(applied?.id).toBe("u1");
  expect(applied?.events).toEqual([{ kind: "undone" }]);
  expect(nameOf(applied!)).toBe("AFTER");
  expect(applied?.undoState.canRedo).toBe(true);
});

test("an undo with nothing to undo (a lone `undo_state` answer) settles as `applied` with no events, queued before `ready` or sent after it", async () => {
  noopUndo = true;
  const events = await driveSession(
    [
      { op: { op: "undo", id: "u-queued" } },
      { op: { op: "undo", id: "u-after" }, delayMs: 100 },
    ],
    { opTimeoutMs: 2000 },
  );

  expect(events.find(isEvent("error"))).toBeUndefined();
  const applied = events.filter(isEvent("applied"));
  expect(applied.map((e) => e.id)).toEqual(["u-queued", "u-after"]);
  for (const e of applied) expect(e.events).toEqual([]);
});

test("an intent resolving to an empty plan (a lone `undo_state` answer) settles as `applied` with no events, sent after `ready` or queued before it", async () => {
  noopIntent = true;
  const intent = { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } as const;
  const events = await driveSession(
    [
      { op: { op: "intent", id: "i-queued", intent } },
      { op: { op: "intent", id: "i-after", intent }, delayMs: 100 },
    ],
    { opTimeoutMs: 2000 },
  );

  expect(events.find(isEvent("error")), JSON.stringify(events)).toBeUndefined();
  const applied = events.filter(isEvent("applied"));
  expect(applied.map((e) => e.id)).toEqual(["i-queued", "i-after"]);
  for (const e of applied) expect(e.events).toEqual([]);
});

test("an `answer` re-submit the room resolves to an empty plan settles as `applied` with no events", async () => {
  promptRoundTripEnabled = true;
  noopIntent = true;
  const events = await driveSession(
    [
      { op: { op: "intent", id: "atk", intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } } },
      { op: { op: "answer", id: "ans", promptId: PROMPT_ID, optionId: "brace" } },
    ],
    { opTimeoutMs: 2000 },
  );

  expect(events.find(isEvent("error")), JSON.stringify(events)).toBeUndefined();
  const ans = events.find((e) => "id" in e && e.id === "ans");
  expect(ans?.event).toBe("applied");
  expect((ans as Extract<DriveEvent, { event: "applied" }>).events).toEqual([]);
});

test("a lone `undo_state` (a same-slot co-viewer's no-op undo) mid-command does not settle the command on pre-apply state", async () => {
  coViewerUndoStateDuringCommandMs = 50;
  const events = await driveSession([{ op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } }]);

  const applied = events.find(isEvent("applied"));
  expect(applied?.id).toBe("op1");
  expect(applied?.events).toEqual([{ kind: "renamed" }]);
  expect(nameOf(applied!)).toBe("AFTER");
});

test("a delayed rejection emits `rejected`, not a stale-state `applied`", async () => {
  mode = "reject";
  const events = await driveSession([{ op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } }]);

  const rejected = events.find(isEvent("rejected"));
  expect(rejected).toBeDefined();
  expect(rejected?.reason).toBe("fixture rejection");
  expect(events.some((e) => e.event === "applied")).toBe(false);
});

test("the join burst's undo_state landing while an intent is in flight does not settle it: the op still ends on its prompt (area-brace flake)", async () => {
  promptRoundTripEnabled = true;
  joinUndoStateDelayMs = 5; // well inside ACK_DELAY_MS, and after the queued intent is sent
  const events = await driveSession([
    { op: { op: "intent", id: "atk", intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } } },
    { op: { op: "answer", id: "ans", promptId: PROMPT_ID, optionId: "brace" } },
  ]);

  const atk = events.find((e) => "id" in e && e.id === "atk");
  expect(atk?.event, `the intent settled on the join's undo_state:\n${JSON.stringify(events)}`).toBe("prompt");
  const ans = events.find((e) => "id" in e && e.id === "ans");
  expect(ans?.event, "the answer found its held prompt").toBe("applied");
  expect(nameOf(ans as Extract<DriveEvent, { event: "applied" }>)).toBe("AFTER");
});

test("two ops in sequence over ONE socket — the fake server sees exactly one encounter_join (held, not reconnecting)", async () => {
  const events = await driveSession([
    { op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "command", id: "op2", command: setCombatantName("gm-slot", TARGET, "AFTER-2") } },
  ]);

  // The positive witness (not merely "no error"): the same handshake counter that increments on
  // every `encounter_join` the fake server receives stayed at 1 across two settled ops.
  expect(joinCount).toBe(1);
  expect(events.filter((e) => e.event === "applied")).toHaveLength(2);
});

test("`encounter_prompt` emits `prompt` with the echoed intent's recordedDice, and `answer` re-submits it byte-identical alongside the merged choice", async () => {
  promptRoundTripEnabled = true;
  const events = await driveSession([
    { op: { op: "intent", id: "atk", intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } } },
    { op: { op: "answer", id: "ans", promptId: PROMPT_ID, optionId: "brace" } },
  ]);

  const promptEvent = events.find(isEvent("prompt"));
  expect(promptEvent).toBeDefined();
  expect(promptEvent?.id).toBe("atk");
  const echoedIntent = promptEvent!.prompt.intent as { recordedDice?: number[] };
  expect(echoedIntent.recordedDice).toEqual(RECORDED_DICE);

  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "ans");
  expect(applied).toBeDefined();

  // The load-bearing assertion: what the AUTHORITY actually received on the re-submit — the
  // SAME recorded dice, not re-rolled, plus the merged choice keyed on the prompt id.
  expect(lastAnswerIntent).not.toBeNull();
  const answered = lastAnswerIntent as { recordedDice?: number[]; choices?: Record<string, string> };
  expect(answered.recordedDice).toEqual(RECORDED_DICE);
  expect(answered.choices?.[PROMPT_ID]).toBe("brace");
});

test("an unsolicited encounter_prompt (no op in flight) emits `prompt` with no id, and a following op still settles correctly", async () => {
  unsolicitedPromptDelayMs = 30;
  // The scripted op is delayed well past the unsolicited push, so there is a real window with
  // nothing in flight for the push to land in (not a race against the first op's own send).
  const events = await driveSession([{ op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") }, delayMs: 150 }]);

  const promptEvent = events.find(isEvent("prompt"));
  expect(promptEvent).toBeDefined();
  expect(promptEvent?.id).toBeUndefined();

  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "op1");
  expect(applied).toBeDefined();
  expect(nameOf(applied!)).toBe("AFTER");
});

test("a cross-actor prompt with a DIFFERENT resolutionSource arriving while an INTENT op is in flight is foreign — it doesn't hijack the op's own terminal event (2.1, the discriminator's positive witness)", async () => {
  foreignPromptDuringIntent = { delayMs: 50, foreignActor: "sibling-actor" };
  const events = await driveSession([
    { op: { op: "intent", id: "atk", intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } } },
  ]);

  // The foreign prompt is surfaced, but with NO id — never attributed to "atk".
  const promptEvent = events.find(isEvent("prompt"));
  expect(promptEvent).toBeDefined();
  expect(promptEvent?.id).toBeUndefined();
  expect(promptEvent?.prompt.promptId).toBe("foreign-1");

  // "atk" keeps waiting on its OWN answer and settles on it, with its OWN id and the real
  // post-op state — it must NOT have settled early on the foreign prompt.
  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "atk");
  expect(applied).toBeDefined();
  expect(nameOf(applied!)).toBe("AFTER");
});

test("a prompt arriving while a COMMAND op is in flight is foreign, unconditionally (premise 1 — commands never raise prompts) — the command still settles on its own encounter_change", async () => {
  foreignPromptDuringCommand = { delayMs: 50 };
  const events = await driveSession([{ op: { op: "command", id: "cmd1", command: setCombatantName("gm-slot", TARGET, "AFTER") } }]);

  const promptEvent = events.find(isEvent("prompt"));
  expect(promptEvent).toBeDefined();
  expect(promptEvent?.id).toBeUndefined();

  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "cmd1");
  expect(applied).toBeDefined();
  expect(nameOf(applied!)).toBe("AFTER");
});

test("a SECOND prompt raised on the same resolution after answering the first still classifies as ours (chained prompts stay attributed to the same op)", async () => {
  promptChainEnabled = true;
  const events = await driveSession([
    { op: { op: "intent", id: "atk", intent: { type: "request_attack", attacker: TARGET, target: { kind: "unit", id: "enemy1" }, accuracy: 0 } } },
    { op: { op: "answer", id: "ans1", promptId: "chain-1", optionId: "brace" } },
  ]);

  const firstPrompt = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt" && e.id === "atk");
  expect(firstPrompt).toBeDefined();
  expect(firstPrompt?.prompt.promptId).toBe("chain-1");

  // The `answer` op re-submits the merged intent (same attacker), the fake authority raises a
  // SECOND prompt on it rather than resolving, and that second prompt must still terminate the
  // `answer` op itself — not get discarded as foreign.
  const secondPrompt = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt" && e.id === "ans1");
  expect(secondPrompt).toBeDefined();
  expect(secondPrompt?.prompt.promptId).toBe("chain-2");
});

test("a move halted on a reaction another slot decides (only the pause frame reaches us) settles as `halted`, not a timeout `error`", async () => {
  moveHaltsForOtherDecider = true;
  const events = await driveSession([{ op: { op: "intent", id: "mv", intent: { type: "request_move", combatantId: TARGET, to: { grid: "square", x: 3, y: 0 } } } }], { opTimeoutMs: 2000 });

  expect(events.find(isEvent("error"))).toBeUndefined();
  const halted = events.find(isEvent("halted"));
  expect(halted).toMatchObject({ event: "halted", id: "mv", combatantId: TARGET });
  // The table-wide push still goes out, id-less, ahead of the terminal event.
  const pausedIdx = events.findIndex((e) => e.event === "paused" && e.combatantId === TARGET);
  expect(pausedIdx).toBeGreaterThanOrEqual(0);
  expect(pausedIdx).toBeLessThan(events.indexOf(halted!));
});

test("an op that times out emits `error`, and the session still processes the NEXT op (session survival)", async () => {
  hangTarget = HANG_TARGET;
  const events = await driveSession(
    [
      { op: { op: "command", id: "hang-op", command: setCombatantName("gm-slot", HANG_TARGET, "never-arrives") } },
      { op: { op: "command", id: "ok-op", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    ],
    { opTimeoutMs: 40 },
  );

  const errorEvent = events.find(isEvent("error"));
  expect(errorEvent).toBeDefined();
  expect(errorEvent?.id).toBe("hang-op");

  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "ok-op");
  expect(applied).toBeDefined();
  expect(nameOf(applied!)).toBe("AFTER");
});

test("a blank or whitespace-only op line is silently skipped — no spurious `error` event", async () => {
  // Bypasses `driveSession`'s `ScriptedOp[]` shape (every entry there is a real `DriveOp`,
  // JSON-stringified) so this test can push raw, non-JSON, whitespace-only lines exactly the
  // way an agent's stray newline would arrive on stdin.
  async function* lines(): AsyncGenerator<string> {
    yield "";
    yield "   ";
    yield "\n".trim(); // a trailing-newline artifact, trimmed to empty — same case, different source
    yield JSON.stringify({ op: "state", id: "after-blanks" } satisfies DriveOp);
  }
  const events: DriveEvent[] = [];
  await runEncounterDrive({
    url,
    encounterId: ROOM,
    token: "fixture-token",
    actorId: "gm-slot",
    ops: lines(),
    emit: (e) => events.push(e),
    settleMs: TEST_SETTLE_MS,
  });

  // No `error` event for any of the three blank lines — the only defect this test guards against.
  expect(events.filter((e) => e.event === "error")).toEqual([]);
  // The real op after the blanks still processed normally — the blanks didn't wedge the queue.
  const applied = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "after-blanks");
  expect(applied).toBeDefined();
});

test("a server that accepts the upgrade but never answers the join times out with a descriptive error naming the URL (never hangs forever)", async () => {
  joinBehavior = "silent";
  let caught: unknown;
  try {
    await driveSession([], { joinTimeoutMs: 40 });
  } catch (e) {
    caught = e;
  }
  // The load-bearing assertion: the SPECIFIC join-timeout error, not merely "it threw" — an
  // agent piping stdout/stderr from a background process needs the message itself to say what
  // hung and where, since there is no other signal (no partial output, no exit trace) to go on.
  expect(caught).toBeInstanceOf(EncounterSessionError);
  const message = (caught as Error).message;
  expect(message).toContain(url);
  expect(message).toContain("40ms");
  expect(message).toContain("encounter_welcome");
});

test("`encounter_reject` surfaces the server's OWN reason, not the generic 'closed unexpectedly'", async () => {
  joinBehavior = "reject";
  let caught: unknown;
  try {
    await driveSession([]);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EncounterSessionError);
  const message = (caught as Error).message;
  // The fake server's fixed reason (`joinBehavior === "reject"` branch above) — the whole point
  // is that THIS string reaches the caller, not the socket's own post-reject `onclose` firing a
  // moment later with a content-free "closed unexpectedly" that discards it.
  expect(message).toContain("bad_token");
  expect(message).not.toContain("closed unexpectedly");
});

// ── the state payload — delta by default, and the baseline rule that makes it coherent ─────────
//
// The motivating measurement: 98.1% of a real round's 824,933 B was the repeated snapshot. These
// tests own the *contract*: what the delta contains, what it omits, and — the half a consumer
// cannot recover from if we get it wrong — what the delta is computed AGAINST and when that
// baseline moves.

/** Narrow a collected `applied` to its state payload; `expect`-friendly and used by every test below. */
function payloadOf(events: DriveEvent[], id: string): StatePayload {
  const e = events.find((x): x is Extract<DriveEvent, { event: "applied" }> => x.event === "applied" && x.id === id);
  if (e === undefined) throw new Error(`no applied event with id "${id}" — events: ${events.map((x) => x.event).join(",")}`);
  return e;
}

test("3.2: a terminal event carries a DELTA by default — naming the combatant that changed, and OMITTING every top-level key that didn't", async () => {
  const events = await driveSession([{ op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } }]);

  const payload = payloadOf(events, "op1");
  expect(payload.stateMode).toBe("delta");
  // The POSITIVE half — the change is genuinely there, so the absence assertion below is measuring
  // a real window rather than an empty object (the `frontend/e2e` "hollow negative" rule).
  expect(nameOf(payload)).toBe("AFTER");
  // The ABSENCE half: `BEFORE`→`AFTER` differs ONLY in `combatants`, so a correct shallow delta
  // has exactly one key. `id`/`order`/`terrain`/`activation`/`mapRadius`/… are all unchanged and
  // must not be re-sent — that is the 98.1% this item exists to stop paying.
  expect(Object.keys(payload.stateMode === "none" ? {} : payload.state).sort()).toEqual(["combatants"]);
});

test("3.2: `\"state\":\"full\"` opts back into the whole snapshot", async () => {
  const events = await driveSession([
    { op: { op: "command", id: "op1", state: "full", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  const payload = payloadOf(events, "op1");
  expect(payload.stateMode).toBe("full");
  expect(nameOf(payload)).toBe("AFTER");
  // Keys a delta would have omitted are present — the discriminator against "full is just a
  // relabelled delta".
  const keys = Object.keys(payload.stateMode === "none" ? {} : payload.state);
  expect(keys).toContain("order");
  expect(keys).toContain("terrain");
  expect(keys).toContain("activation");
});

test("3.2: the delta baseline advances on every delivered payload — a second op that changes nothing new yields an EMPTY delta", async () => {
  // Both ops rename TARGET to the same "AFTER" the fake authority always broadcasts, so the second
  // ack moves nothing. If the baseline were (say) always the `ready` snapshot, the second delta
  // would repeat the combatant forever and the whole item would buy nothing across a long fight.
  const events = await driveSession([
    { op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "command", id: "op2", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  expect(nameOf(payloadOf(events, "op1"))).toBe("AFTER"); // the window: op1 genuinely delivered the change.
  const second = payloadOf(events, "op2");
  expect(second.stateMode).toBe("delta");
  expect(Object.keys(second.stateMode === "none" ? {} : second.state)).toEqual([]);
});

test("3.2: `\"state\":\"none\"` emits no state AND does not advance the baseline — the next delta still carries what was skipped", async () => {
  const events = await driveSession([
    { op: { op: "command", id: "quiet", state: "none", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "command", id: "loud", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  const quiet = payloadOf(events, "quiet");
  expect(quiet.stateMode).toBe("none");
  expect(quiet.state).toBeUndefined();

  // THE LOAD-BEARING ONE: the rename happened during the `none` op, and the `delta` op that follows
  // still reports it. A baseline that advanced on a payload nobody received would emit `{}` here
  // and the consumer would never learn about the rename at all — a silent desync.
  const loud = payloadOf(events, "loud");
  expect(loud.stateMode).toBe("delta");
  expect(nameOf(loud)).toBe("AFTER");
});

test("3.2: `{\"op\":\"state\"}` always answers FULL and resets the baseline — the documented re-sync gesture", async () => {
  const events = await driveSession([
    { op: { op: "command", id: "op1", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "state", id: "resync" } },
    { op: { op: "command", id: "op2", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  const resync = payloadOf(events, "resync");
  expect(resync.stateMode).toBe("full"); // never a delta, regardless of what came before it.
  expect(nameOf(resync)).toBe("AFTER");
  // …and the baseline moved with it: the following op's delta is computed against the snapshot the
  // consumer just received, not against the older one.
  const after = payloadOf(events, "op2");
  expect(Object.keys(after.stateMode === "none" ? {} : after.state)).toEqual([]);
});

// ── the `{"op":"board"}` digest — the cheap glance, and the baseline it must NOT move ──────────

test("3.4: `{\"op\":\"board\"}` emits a `board` event carrying the rendered readout of the CURRENT held state", async () => {
  const events = await driveSession([
    { op: { op: "command", id: "rename", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "board", id: "look" } },
  ]);

  const board = events.find((e): e is Extract<DriveEvent, { event: "board" }> => e.event === "board" && e.id === "look");
  expect(board).toBeDefined();
  // It is `renderEncounter`'s output over `heldState`, so it must reflect the rename the op before
  // it landed — not the `ready` snapshot, and not a placeholder. `combatantSummary` prints
  // `id<TAB>name (kind) — …`, so both halves are present on one line.
  expect(board!.board).toContain("AFTER");
  expect(board!.board).toContain(TARGET);
  expect(board!.board).not.toContain("BEFORE");
  // The digest is the ONLY terminal event with no state payload at all — asserting the field is
  // absent (rather than merely that `board` is a string) is what pins the "not a state payload"
  // half of the design; a future `board` that started carrying `state` would silently re-open the
  // baseline question the test below settles.
  expect((board as unknown as { state?: unknown }).state).toBeUndefined();
  expect((board as unknown as { stateMode?: unknown }).stateMode).toBeUndefined();
});

test("3.4: a `board` read does NOT advance the delta baseline — the next delta still carries everything a skipped payload held back", async () => {
  // The shape is the `"none"` test above with a `board` read wedged into the gap. `quiet` renames
  // TARGET but delivers no payload, so the consumer has not seen the rename; `look` then reads the
  // board; `loud` must STILL report the rename in its delta.
  //
  // ── TO WITNESS THE RED (do this by hand, then revert) ──────────────────────────────────────
  // Add `emittedState = heldState;` to the `case "board":` arm of `processOp` in
  // `cli/src/encounter-drive.ts` — i.e. treat the digest like `{"op":"state"}`, the
  // plausible-but-wrong reading this test exists to forbid. `nameOf(loud)` then comes back
  // `undefined` because the delta is `{}`: the baseline was advanced by a payload the consumer
  // never received, so the rename is lost from the stream forever — a silent desync.
  const events = await driveSession([
    { op: { op: "command", id: "quiet", state: "none", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
    { op: { op: "board", id: "look" } },
    { op: { op: "command", id: "loud", command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  // The window (positive): the board read genuinely saw the rename, so this is not a test of a
  // digest that happened to be empty.
  const board = events.find((e): e is Extract<DriveEvent, { event: "board" }> => e.event === "board" && e.id === "look");
  expect(board?.board).toContain("AFTER");

  const loud = payloadOf(events, "loud");
  expect(loud.stateMode).toBe("delta");
  expect(nameOf(loud)).toBe("AFTER");
});

test("3.2: a malformed `state` mode is a loud `error`, never a silent fallback to the default", async () => {
  const events = await driveSession([
    // `"fully"` — the typo an agent actually makes. Silently treating it as the default would give
    // back a delta while the caller believed it had asked for a full snapshot.
    { op: { op: "command", id: "typo", state: "fully" as never, command: setCombatantName("gm-slot", TARGET, "AFTER") } },
  ]);

  const errorEvent = events.find(isEvent("error"));
  expect(errorEvent).toBeDefined();
  expect(errorEvent?.id).toBe("typo");
  expect(errorEvent?.message).toContain("fully");
  expect(events.some((e) => e.event === "applied" && e.id === "typo")).toBe(false);
});

// ── a dropped socket is loud and terminal ───────────────────────────────────────────────────────
//
// The failure mode being guarded: killing the backend under a live session can emit NOTHING —
// `ws.onclose` calls `finishInflight`, which returns immediately when `inflight` is null, and
// `rejectReady` is already spent once `ready` landed. A following `{"op":"state"}` then answers
// normally out of the stale `heldState`, which is the part that actually hurts: a confidently
// wrong answer about a board this session stopped tracking.
//
// These two tests own the contract at the transport tier, where the drop's timing is exact. The
// REAL-backend positive witness — a genuine server killed under a genuine held socket — is the
// second test in `backend/src/encounterDrive.integration.test.ts`, and the exit code the drop
// produces through the actual `lvtt encounter drive` binary is `cli/scripts/encounter-drive.sh`'s
// final leg.
//
// ── TO WITNESS THE RED (do this by hand, then revert — never commit it red) ─────────────────────
// Delete the `if (dropped !== null) { … }` refusal guard at the top of `processOp` in
// `cli/src/encounter-drive.ts`.

test("3.5: a socket that dies mid-op emits a distinct `closed` event NAMING the cause, plus the in-flight op's own error", async () => {
  dropTarget = "doomed";
  const events = await driveSession([
    { op: { op: "command", id: "doomed-op", command: setCombatantName("gm-slot", "doomed", "never") } },
  ]);

  const closed = events.find(isEvent("closed"));
  expect(closed).toBeDefined();
  // "Naming the cause" is the whole point of the event — a bare "closed" would leave a driving
  // agent unable to tell a dead backend from a room the server shut down on purpose. So: the URL
  // that died, and the ws close code.
  expect(closed!.reason).toContain(url);
  expect(typeof closed!.code).toBe("number");
  // `closed` carries no correlation id — it answers no op. It is the standalone bookend to `ready`.
  expect((closed as unknown as { id?: string }).id).toBeUndefined();

  // The op that was in flight when the socket died still gets exactly one terminal event, and it
  // is an honest error rather than the generic 5s "the authority is slow" timeout the pre-fix code
  // would eventually have produced.
  const opError = events.find((e): e is Extract<DriveEvent, { event: "error" }> => e.event === "error" && e.id === "doomed-op");
  expect(opError).toBeDefined();
  expect(opError!.message).toContain("closed unexpectedly");
  expect(opError!.message).not.toContain("timed out");

  // And the drop is reported to the CALLER, which is the only channel by which it can become a
  // non-zero process exit (`encounter-cli.ts`'s `vDrive`). `runEncounterDrive` itself must NOT
  // throw here — the session did real work before the drop, and a rejection carries no close code.
  expect(lastOutcome?.dropped).not.toBeNull();
  expect(lastOutcome?.dropped?.reason).toContain(url);
});

test("3.5: after a drop, `state` and `board` REFUSE rather than answering from the stale snapshot", async () => {
  dropTarget = "doomed";
  // All three lines are queued before the first one settles (the ops iterable is drained eagerly
  // into the internal queue — see `encounter-drive.ts`'s "Serialization"), so the two reads are
  // guaranteed to be processed AFTER the drop with no polling and no race.
  const events = await driveSession([
    { op: { op: "command", id: "doomed-op", command: setCombatantName("gm-slot", "doomed", "never") } },
    { op: { op: "state", id: "after-drop" } },
    { op: { op: "board", id: "look-after-drop" } },
  ]);

  // The window (positive): the session genuinely joined and genuinely dropped, so the absences
  // below are being measured inside a real drop rather than against a session that never worked.
  expect(events.find(isEvent("ready"))).toBeDefined();
  expect(events.find(isEvent("closed"))).toBeDefined();

  for (const id of ["after-drop", "look-after-drop"]) {
    const refusal = events.find((e): e is Extract<DriveEvent, { event: "error" }> => e.event === "error" && e.id === id);
    expect(refusal).toBeDefined();
    expect(refusal!.message).toContain("session closed");
    expect(refusal!.message).toContain("stale");
  }
  // THE LOAD-BEARING ABSENCES, each aimed at the exact wrong answer the pre-fix code gave: a
  // `state` read that comes back as a perfectly ordinary `applied` carrying a full snapshot of a
  // board nobody is tracking any more, and a `board` digest rendered off that same corpse.
  expect(events.some((e) => e.event === "applied" && e.id === "after-drop")).toBe(false);
  expect(events.some((e) => e.event === "board")).toBe(false);
});
