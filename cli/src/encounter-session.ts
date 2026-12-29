/**
 * The thin websocket driver for `lvtt encounter` — the encounter analogue of
 * `session.ts`'s `runOnce` (the presence `ls`/`set-name`/`undo`/`redo` family).
 * It opens a throwaway connection to a **server-authoritative** encounter room,
 * drives one operation, reads back the authoritative result, and closes. The CLI
 * never mutates encounter state locally; the server owns the truth.
 *
 * The handshake differs from the presence room's: a presence client joins the
 * single global room implicitly on socket open. An encounter room is **resolved
 * from the client's first message** — an explicit `encounter_join {encounterId}`
 * — because the server can't know which per-encounter room to join until the
 * client names one (the per-room seam; the backend ws handler has no `onOpen`).
 * So the flow is:
 *
 *   open ws
 *     → send `encounter_join {encounterId}`
 *     → await `encounter_welcome`        (grab `you.id` as the actor id + initial state)
 *     → send the one `encounter_command` / `encounter_undo` / `encounter_redo`
 *     → await the resulting `encounter_change` (+ `undo_state`)
 *     → report the authoritative state, close.
 *
 * A read-only op (`ls`/`show`) sends only the join and reports the welcome's
 * state. The build callback receives `(actorId, state)` so a command that targets
 * the *current authoritative state* (e.g. building an `order_combatants` list)
 * has it without a second round-trip.
 *
 * **Actor attribution (load-bearing for undo across invocations).** The server
 * assigns each *connection* a fresh `you.id` in `encounter_welcome`, but the
 * `actorId` that the server keys per-actor undo by is the one carried in the
 * *command message* — chosen by the client. A `lvtt encounter` invocation is a
 * fresh short-lived connection, so if it attributed commands to the per-connection
 * `you.id`, every invocation would be a different actor and undo across
 * invocations could never find the prior command's inverse. So the driver lets
 * the caller pass a **stable `actorId`** (the CLI defaults to `"cli"`, mirroring
 * the roster CLI's fixed actor) and attributes commands/undo/redo to it — the
 * room's in-memory per-actor stack then accumulates this actor's commands across
 * connections (within one backend run), so a later `lvtt encounter undo` undoes a
 * prior invocation's command. The server-assigned `you.id` is still reported.
 */
import {
  WS_ENCOUNTER_PATH,
  decodeMessage,
  encode,
  type EncounterClientMessage,
  type EncounterIntent,
  type EncounterServerMessage,
  type Participant,
  type PromptRequest,
  type UndoStateMessage,
} from "@lancer-vtt/shared";
import type { EncounterCommand, EncounterState, ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";
import { driveWsRoundTrip, resolveRoomUrl } from "./wsRoundTrip";
import { checkpointMoverId } from "@lancer-vtt/rules";

/** Where an encounter room lives by default (the dev backend's encounter path). */
export const DEFAULT_ENCOUNTER_URL = `ws://localhost:3001${WS_ENCOUNTER_PATH}`;

/**
 * Resolve the encounter-room ws URL: explicit `--url` (path-less → `WS_ENCOUNTER_PATH`
 * appended) → else the server base ({@link resolveRoomUrl}: `--server` → `LVTT_SERVER` →
 * `LVTT_URL` → default) plus `WS_ENCOUNTER_PATH`. The same base the verb's GM login and
 * roster reads use, so the encounter socket can't land in a different world.
 */
export function resolveEncounterUrl(
  flagUrl: string | undefined,
  env: Record<string, string | undefined>,
  flagServer?: string,
): string {
  return resolveRoomUrl({ flagUrl, flagServer, env, wsPath: WS_ENCOUNTER_PATH });
}

/** What one command/undo/redo/read round-trip observed from the authority. */
export type EncounterResult = {
  /** Our server-assigned identity (the actor id our commands are attributed to). */
  you: Participant;
  /** The id of the room actually joined. */
  encounterId: string;
  /** The authoritative encounter state after the operation settled. */
  state: EncounterState;
  /** Latest undo/redo availability after the operation. */
  undoState: Omit<UndoStateMessage, "type">;
  /**
   * The reducer events from the last authoritative change observed (empty for a
   * read-only op or a no-op). The `attack` verb reads the encounter-changed
   * event's resolved steps from here to print the to-hit / damage play-by-play.
   */
  events: unknown[];
  /**
   * The recorded {@link ResolvedStep}s from the last `encounter_change` that carried a
   * `resolution` (an attack / activation / table check). Accumulated across the changes
   * one intent may broadcast (the attack, then a follow-on tick). The `attack` verb reads
   * the `to_hit` result + damage off these — authoritative, unlike inferring hit/miss from
   * a net HP delta (an A3 structure cascade resets HP to full, so the net delta lies).
   * Empty for a manual command / read-only op.
   */
  resolutionSteps: ResolvedStep[];
  /**
   * Advisory resolver warnings (IMMUNE/no-effect, Invisible miss-chance, area-LoS
   * exclusion, …) accumulated the same way as {@link resolutionSteps} — across every
   * `encounter_change` the intent broadcasts. Presentation-only strings explaining why
   * a target silently took no effect; empty when the resolution raised none.
   */
  warnings: string[];
  /**
   * **The narrator's breadcrumb** (`resolution-narration` 1.1/1.5) — who acted, with what, at
   * whom, off the FIRST `encounter_change` that carried one. Unlike {@link resolutionSteps}/
   * {@link warnings} this is not accumulated across changes: a follow-on broadcast the same
   * intent triggers (a burn tick, …) rides one of the four rider builders that don't populate
   * `about` yet, so the attack's own `about` — set on the first, real resolution — is what a
   * caller wants. Absent for any non-weapon-attack resolution and for a manual command / read.
   */
  about?: ResolutionAbout;
  /**
   * Set when the intent hit an unanswered `choose` and the authority returned a
   * prompt instead of resolving. The CLI is a
   * one-shot driver — it does not do the interactive modal round-trip — so it
   * surfaces the prompt here for the caller to re-run with `--choice <promptId>=<opt>`.
   * The interactive round-trip is the browser's (`/map`, `/encounter`).
   */
  prompt?: PromptRequest;
  /**
   * Set when the command/intent was **rejected** before it could change state — the
   * server relayed the precise reason (`encounter_command_rejected`) instead of
   * dropping it silently. The caller reports it honestly (and exits non-zero) rather
   * than inferring success from an unchanged state. Mutually exclusive with
   * `resolutionSteps` (a rejected intent draws no dice).
   */
  rejection?: { reason: string; category: string };
  /**
   * Set when our `request_move` halted on a reaction another slot decides: the room answers the
   * mover with only the table-wide `encounter_move_paused_event`, and nothing applied.
   */
  paused?: true;
  /** The room's outstanding cross-actor decisions, set by a `list_decisions` drive. */
  decisions?: PromptRequest[];
}

export class EncounterSessionError extends Error {}

/**
 * The message a `build` callback returns to drive the room (or `null` for
 * read-only). A `{ type: "intent", intent }` wrapper sends a **resolution intent**
 * (`encounter_intent`) — the client never resolves it; the authority runs `resolve`
 * and broadcasts the resulting `apply_resolved`. All other variants
 * map to the existing command / undo / redo envelopes.
 */
export type EncounterDrive =
  | EncounterCommand
  | { type: "undo" }
  | { type: "redo" }
  | { type: "intent"; intent: EncounterIntent }
  /** GM: list the room's outstanding decisions (`encounter_list_decisions`). */
  | { type: "list_decisions" }
  /** GM: answer an outstanding decision on its absent decider's behalf (`encounter_force_decision`). */
  | { type: "force_decision"; promptId: string; optionId?: string };

/**
 * Connect, send the join, await `encounter_welcome` (capturing our actor id +
 * the initial authoritative state), then optionally run `build(actorId, state)`
 * to produce the one operation to send. After sending we wait for the server's
 * broadcast to settle (one quiet window) and report the final authoritative
 * state. If `build` is `null` we just read the welcome's state (`ls`/`show`).
 *
 * The settle strategy matches `session.runOnce`: after sending, resolve once
 * we've seen a change/undo_state *and* the socket has been quiet for `settleMs`;
 * a no-op (e.g. nothing to undo) answers with only an `undo_state`, so we cap the
 * wait with the hard timeout to avoid hanging on a malformed server.
 */
export type RunEncounterOnceArgs = {
  url: string;
  encounterId: string;
  build: ((actorId: string, state: EncounterState) => EncounterDrive) | null;
  settleMs?: number;
  timeoutMs?: number;
  actorId?: string;
  /**
   * The reclaim token to present in `encounter_join`: the room verifies it and binds
   * this socket to the verified slot. The
   * caller (`encounter-cli.ts`) authenticates as the GM over `/ws/game` to obtain it.
   * Identity on the wire is this token, not a client-asserted `actorId` — the
   * server attributes + stamps every command to the bound slot. (`actorId` is still
   * passed to `build` so command-object construction has it; the server re-stamps.)
   */
  token: string;
};

export async function runEncounterOnce(args: RunEncounterOnceArgs): Promise<EncounterResult> {
  const { url, encounterId, build } = args;
  const opts = { settleMs: args.settleMs, timeoutMs: args.timeoutMs, actorId: args.actorId };
  // Stable attribution actor (defaults to the server-assigned `you.id` if absent;
  // the CLI passes a fixed id so undo works across invocations — see the header).
  const actorOverride = opts.actorId;

  let you: Participant | null = null;
  let roomId = encounterId;
  let state: EncounterState | null = null;
  let lastEvents: unknown[] = [];
  let resolutionSteps: ResolvedStep[] = [];
  let warnings: string[] = [];
  let about: ResolutionAbout | undefined;
  let undoState: Omit<UndoStateMessage, "type"> = {
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
  };
  let prompt: PromptRequest | undefined;
  let rejection: { reason: string; category: string } | undefined;
  let sent = false;
  let joinBurstSeen = false;
  let paused = false;
  let decisions: PromptRequest[] | undefined;
  // The combatant our `request_move` names, so its halt notice can settle us.
  let mover: string | undefined;
  // A mutating command must wait for its own watermark-bearing acknowledgement, exactly
  // as `roster-session.ts` does. Arming the generic quiet timer on *any* answer settles
  // the round-trip on a frame that need not be this command's echo — under load the
  // window then expires before the real echo lands and the caller reads pre-command
  // state (measured under load: 4/12 runs red, every failure in this family, each
  // failing in 33-125ms against bounds that were never reached).
  // Only the command lane sets this: `encounter_intent` carries no `seq`, and undo/redo
  // settle on `undo_state`, so both keep their existing terminal signals.
  let awaitingCommandAck = false;
  let sentSeq = 0;
  // Per-connection monotonic send counter — this driver opens one socket and sends at
  // most one `encounter_command` per invocation, but kept general rather than a literal `1`.
  // `encounter_intent` deliberately carries no `seq` (non-optimistic, stays off the
  // rebase queue).
  let seq = 0;
  // The barrier: a `ping` follows the operation, and the room pongs only once every dispatch it
  // received before that ping has finished (`EncounterRoom.inflight`). Without it an intent,
  // which carries no watermark, settles on ANY `encounter_change`, including the trailing frame
  // of the PREVIOUS invocation's plan (an `activate_unit` start-of-turn tail) that lands after
  // our intent went out but before the room handled it. Under load that returned pre-intent
  // state (`prove-npc-features` §12d read the old Sniper's Mark). A lane's answer arms the
  // settle window only once the pong is in as well; an older server pongs at once, which
  // degrades to the old behavior rather than hanging.
  let answered = false;
  let barrierPassed = false;
  // The room pongs to every socket in the slot, so a GM browser tab's keepalive or another
  // CLI invocation's deferred pong also lands here. Only our own ping's pong is the barrier.
  const pingT = Date.now() + Math.random();
  const settle = (ctl: { arm(): void }): void => {
    answered = true;
    if (barrierPassed) ctl.arm();
  };

  const send = (ctl: { send(d: string): void }, msg: EncounterClientMessage) => ctl.send(encode(msg));

  return driveWsRoundTrip<EncounterResult>(url, {
    settleMs: opts.settleMs,
    timeoutMs: opts.timeoutMs,
    makeError: (m) => new EncounterSessionError(m),
    onOpen: (ctl) => {
      // The handshake: name the room + present the reclaim token. The
      // server verifies the token, binds the socket to the verified slot, resolves/
      // creates the room, and replies `encounter_welcome`. An absent/invalid token →
      // `encounter_reject` + close. Nothing we send before the join is acted on.
      send(ctl, { type: "encounter_join", encounterId, token: args.token });
    },
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<EncounterServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      switch (msg.type) {
        case "encounter_welcome": {
          you = msg.you;
          roomId = msg.encounterId;
          state = msg.state as EncounterState;
          // Attribute commands/undo/redo to the stable actor (or the connection's
          // own id if no override) — see the header note on cross-invocation undo.
          const actorId = actorOverride ?? you.id;
          if (build === null) {
            // Read-only: the welcome carries the state; settle and report.
            ctl.arm();
          } else {
            const drive = build(actorId, state);
            // Identity is server-authoritative: no `actorId` on the
            // wire — the server attributes to the bound slot + stamps the command.
            if (drive.type === "undo") {
              send(ctl, { type: "encounter_undo" });
            } else if (drive.type === "redo") {
              send(ctl, { type: "encounter_redo" });
            } else if (drive.type === "list_decisions") {
              send(ctl, { type: "encounter_list_decisions" });
            } else if (drive.type === "force_decision") {
              // Settles like an intent: on the resolution's `encounter_change`, a further
              // `encounter_prompt`, or `encounter_command_rejected`.
              send(ctl, { type: "encounter_force_decision", promptId: drive.promptId, ...(drive.optionId !== undefined ? { optionId: drive.optionId } : {}) });
            } else if (drive.type === "intent") {
              mover = checkpointMoverId(drive.intent);
              // A resolution intent — the authority resolves it (rolls the dice)
              // and broadcasts the resolved `apply_resolved`; we never resolve it.
              send(ctl, { type: "encounter_intent", intent: drive.intent });
            } else {
              sentSeq = ++seq;
              awaitingCommandAck = true;
              send(ctl, { type: "encounter_command", command: drive, seq: sentSeq });
            }
            sent = true;
            send(ctl, { type: "ping", t: pingT });
            // **Do NOT arm the settle window here.** This is the whole fix: arming on *send*
            // starts a quiet timer during the very silence that means "the server hasn't
            // answered yet," so the round-trip resolves before the authority has said
            // anything. On localhost that is invisible (frames land sub-millisecond); against
            // a real deployment (RTT measured at 404ms, 2026-08-08) the 60ms window expired
            // first, `runEncounterOnce` returned the pre-command `encounter_welcome` state,
            // and `encounter-cli.ts` reported a command that applied perfectly as
            // `server rejected — combatant absent in state`. Every mutating verb, every
            // remote server. `game-session.ts` already carries exactly this rule (see its
            // "Do NOT arm here" note on the same problem with argon2's slow apply).
            //
            // Instead each of the three lanes settles on the authority's own answer, all of
            // which already arm where they're handled below: a command or intent on
            // `encounter_change` / `encounter_command_rejected`, an intent additionally on
            // `encounter_prompt`, and undo/redo on `undo_state` (the room's terminal signal
            // for an undo attempt — sent alone on a no-op, alongside the change on a real
            // undo). The hard timeout is what bounds a dead or silent server.
            //
            // The quiet window still runs after that first answer, now doing the job it is
            // actually right for: sweeping up trailing frames (a follow-on burn tick, the
            // `undo_state` chaser) rather than bounding the server's entire response.
          }
          break;
        }
        case "encounter_change": {
          state = msg.state as EncounterState;
          // Only this socket's advanced watermark acknowledges our submitted command; a
          // change broadcast that predates it (another client's write, a trailing frame
          // from an earlier round-trip) must not settle us. Intents and undo/redo never
          // set `awaitingCommandAck`, so this is a no-op for those lanes.
          const acknowledgesCommand = !awaitingCommandAck || msg.watermark >= sentSeq;
          if (!acknowledgesCommand) break;
          // Capture the events (the resolved steps live here) for the attack
          // play-by-play. An intent may broadcast more than one change (the attack,
          // then e.g. a follow-on burn tick); accumulate so none is lost.
          if (Array.isArray(msg.events) && msg.events.length > 0) {
            lastEvents = [...lastEvents, ...msg.events];
          }
          // Capture the recorded resolution steps (the to_hit/damage/table_check witness)
          // so the play-by-play reads hit/miss + damage authoritatively, not from a net
          // HP delta (an A3 structure cascade resets HP, making the delta misleading).
          if (msg.resolution && Array.isArray(msg.resolution.steps)) {
            resolutionSteps = [...resolutionSteps, ...(msg.resolution.steps as ResolvedStep[])];
          }
          // Central accumulation — every resolution-producing verb
          // (attack, barrage, activate, tech) gets warnings for free from this one site.
          if (msg.resolution && Array.isArray(msg.resolution.warnings)) {
            warnings = [...warnings, ...(msg.resolution.warnings as string[])];
          }
          // The narrator's breadcrumb (resolution-narration 1.1/1.5) — take the FIRST one seen,
          // never overwrite it: a follow-on change the same intent broadcasts (a burn tick, …)
          // rides a rider builder that doesn't populate `about` yet, so a later undefined must
          // not clobber the attack's own.
          if (about === undefined && msg.resolution?.about) {
            about = msg.resolution.about as ResolutionAbout;
          }
          if (sent) settle(ctl);
          break;
        }
        case "encounter_prompt": {
          // A still-open prompt re-sent because this socket joined is not the answer to our op
          // (`EncounterPromptMessage.reoffer`); `lvtt encounter decisions` lists those.
          if (msg.reoffer === true) break;
          // The intent needs a `choose` the CLI didn't pre-record. The CLI is a
          // one-shot driver (no interactive modal) — capture the prompt and settle so
          // the caller can re-run with `--choice <promptId>=<option>` rather than hang.
          prompt = msg.prompt;
          settle(ctl);
          break;
        }
        case "encounter_command_rejected": {
          // The command/intent was rejected before any state change — the server told
          // us why instead of dropping it silently. Capture + settle; the caller reports
          // the reason and exits non-zero rather than printing an optimistic success line.
          // Same watermark gate as `encounter_change`: only our own command's rejection
          // settles the command lane. Intents/undo/redo don't await an ack, so their
          // rejections still settle immediately.
          if (awaitingCommandAck && msg.watermark < sentSeq) break;
          rejection = { reason: msg.reason, category: msg.category };
          settle(ctl);
          break;
        }
        case "undo_state": {
          const { type: _t, ...rest } = msg;
          undoState = rest;
          // The first `undo_state` is the join burst (`commandRoom.ts`'s `join` sends it right
          // after the welcome), not an answer to anything we sent. It lands just after the op
          // goes out, so arming on it settles every lane before a remote server replies: an
          // off-turn Protocol `activate` against the live box reported `ok:true, events:[]`
          // while the room had rejected it (game night 2026-09-23).
          if (!joinBurstSeen) {
            joinBurstSeen = true;
            break;
          }
          // The undo/redo lane's definitive ack (mirroring `game-session.ts`'s
          // `game_undo_state`): the room sends this after every apply attempt, so it settles
          // an undo that legitimately changed nothing and never broadcast a change.
          // **Not a terminal signal for the command lane.** The room sends `undo_state`
          // after every apply attempt, so for a command it can arrive BEFORE that
          // command's own `encounter_change`; arming on it here settles the round-trip on
          // the wrong frame and returns pre-command state. A command settles on its
          // watermark-matched change/rejection above (`roster-session.ts:248` gates the
          // same way).
          if (awaitingCommandAck) break;
          if (sent) settle(ctl);
          else if (build === null) ctl.arm();
          break;
        }
        case "encounter_move_paused_event": {
          // A move halted on someone else's reaction: the decider gets the prompt, the mover
          // only this notice. It is the room's whole answer, so it settles the intent lane.
          if (msg.reoffer === true || !sent || mover === undefined || msg.combatantId !== mover) break;
          paused = true;
          settle(ctl);
          break;
        }
        case "encounter_decisions": {
          decisions = msg.prompts;
          settle(ctl);
          break;
        }
        case "pong":
          if (msg.t !== pingT) break;
          barrierPassed = true;
          if (answered) ctl.arm();
          break;
      }
    },
    result: () => {
      if (you === null || state === null) {
        throw new EncounterSessionError(`connection to ${url} closed before welcome`);
      }
      return { you, encounterId: roomId, state, undoState, events: lastEvents, resolutionSteps, warnings, ...(about ? { about } : {}), ...(prompt ? { prompt } : {}), ...(rejection ? { rejection } : {}), ...(paused ? { paused: true as const } : {}), ...(decisions ? { decisions } : {}) };
    },
  });
}
