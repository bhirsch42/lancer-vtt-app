/**
 * The thin websocket driver for `lvtt roster` over a **running, authoritative
 * server**. There is no local-authority file mode: the same `RosterCommand`
 * `roster-commands.ts` builds travels the wire here rather than being applied
 * in-process.
 *
 * Roster is server-authoritative AND gated on the issuing actor's slot role
 * (ownership) — a roster command must be attributed to a real
 * slot id. So unlike the encounter driver (which accepts any connection's
 * `you.id`), this driver first **authenticates the resolved credential over REST**
 * to obtain its bound slot id + reclaim token, then uses THAT as the `actorId` on
 * the roster socket. The flow mirrors `game-directive.ts`'s auth +
 * `encounter-session.ts`'s await-the-broadcast, chained:
 *
 *   1. `POST /api/game/login` with the resolved credential (`{ hostKey }` or
 *      `{ slotId, password? }`) → the reclaim token + bound `slotId` + `role`.
 *   2. open `/ws/roster` → await `roster_welcome` (the initial authoritative state)
 *      → if mutating, send the one `roster_command`/`roster_undo`/`roster_redo`
 *      attributed to the bound actor id → await the `roster_change` broadcast as the
 *      confirmation (LWW authoritative state), then close.
 *
 * A read-only verb (`ls`/`show`/`packs`) sends nothing on the roster socket and
 * reports the welcome's state. The CLI never mutates roster state locally on this
 * path; the server owns the truth and the broadcast is the proof of application.
 *
 * **`runRosterOnce` takes the full `GameLoginRequest`** (`--as`/`LVTT_AS` a player
 * slot, or `--host-key`/`LVTT_HOST_KEY` the GM — `resolveCredential`,
 * `projects/lvtt-player-credential.md` D1-D4) and passes it straight to
 * {@link authenticateCli}. There is deliberately **no GM assertion here** (D5): a
 * roster command from a player credential reaches the server and is judged by
 * `canIssueRoster`'s real ownership gate ("a player may edit its own pilots at any
 * time, even mid-encounter"), not a CLI-side guess.
 */
import {
  WS_ROSTER_PATH,
  decodeMessage,
  encode,
  type GameLoginRequest,
  type PackRef,
  type Participant,
  type RosterClientMessage,
  type RosterServerMessage,
  type UndoStateMessage,
  errorMessage,
} from "@lancer-vtt/shared";
import type { RosterCommand, RosterState } from "@lancer-vtt/domain";
import { driveWsRoundTrip, resolveWsUrl } from "./wsRoundTrip";
import { restLogin } from "./gameLogin";

/**
 * The server-URL resolver and its defaults live in `wsRoundTrip.ts` — one home, shared
 * with `resolveWsUrl`, so `LVTT_SERVER` and `LVTT_URL` cannot drift apart on what a
 * scheme-less address means. Re-exported here so the roster verb modules keep one import.
 */
export { DEFAULT_HOST_KEY, DEFAULT_SERVER_URL, resolveServerUrl } from "./wsRoundTrip";

export class RosterSessionError extends Error {}

/** Append a ws room path to a resolved server base (`resolveWsUrl` handles the path-less case). */
function roomUrl(serverUrl: string, wsPath: string): string {
  return resolveWsUrl({ flagUrl: serverUrl, env: {}, defaultUrl: serverUrl, wsPath });
}

// ── Step 1: authenticate over REST, returning the bound slot id + token + role ───

/** The credential's resolved identity from `POST /api/game/login`: the bound slot id,
 * the reclaim token, and the slot's role ("gm" | "player"). */
export type CliAuth = { slotId: string; token: string; role: string };

/**
 * Authenticate via `POST /api/game/login` and capture the bound slot id + **reclaim
 * token** + role. The token is the credential the roster/encounter socket presents in
 * its hello so the server binds it to the verified slot — credential verify is REST,
 * the ws rooms are token-only.
 *
 * **No GM assertion here (D5, `projects/lvtt-player-credential.md`).** The old
 * `authenticateGm` unconditionally rejected a non-GM login; that assertion is now
 * explicit at the two call sites where it's semantically true (`runGameOnce`,
 * `fireDirective` — Phase 2) and deliberately absent here and at `runChatOnce`. A
 * roster command from a non-GM credential reaches the server and is judged by
 * `canIssueRoster`'s real ownership gate, not a CLI-side guess — see the module
 * header's "Important consequence" note for why that's still safe in Phase 1
 * despite `runRosterOnce` itself staying host-key-only for now.
 */
export async function authenticateCli(serverUrl: string, credential: GameLoginRequest): Promise<CliAuth> {
  // A bad credential is a transport-level auth failure (exit 3) — rethrow the REST
  // login's error as a `RosterSessionError` so the CLI maps it to the transport exit code.
  try {
    const login = await restLogin(serverUrl, credential);
    return { slotId: login.slotId, token: login.token, role: login.role };
  } catch (err) {
    throw new RosterSessionError(errorMessage(err));
  }
}

// ── Step 2: drive the roster room as the GM actor ───────────────────────────────

/** What one roster command/undo/redo/read round-trip observed from the authority. */
export type RosterResult = {
  /** Our server-assigned roster-room participant (diagnostic; commands are attributed to the GM slot). */
  you: Participant;
  /** The GM slot id the commands were attributed to. */
  actorId: string;
  /** The authoritative `RosterState` after the operation settled. */
  state: RosterState;
  /** The roster reducer's events from the last change (empty for a read-only op / no-op). */
  events: unknown[];
  /** The room's advertised pack set (from `roster_welcome`). */
  packs: PackRef[];
  /** Latest undo/redo availability after the operation. */
  undoState: Omit<UndoStateMessage, "type">;
  /** The authoritative rejection for this command, if the server denied it. */
  rejection: { reason: string; category: "permission" | "illegal" } | null;
}

/**
 * The one operation a `build` callback returns to drive the roster room (or `null`
 * for a read-only verb). A `RosterCommand` is sent as a `roster_command`; the two
 * markers map to `roster_undo`/`roster_redo` carrying their `scope` — the room files
 * every inverse under `pilot:<id>` or `mech:<id>` (`scopeOfRosterCommand`), so an
 * unscoped undo walks the always-empty `""` stack.
 */
export type RosterDrive = RosterCommand | { type: "undo"; scope: string } | { type: "redo"; scope: string };

export type RunRosterOnceArgs = {
  serverUrl: string;
  credential: GameLoginRequest;
  /** Produce the one op to send given the actor id + the current authoritative state, or `null` for read-only. */
  build: ((actorId: string, state: RosterState) => RosterDrive) | null;
  settleMs?: number;
  timeoutMs?: number;
};

/**
 * Authenticate with the resolved credential, then drive the roster room once: await
 * `roster_welcome` (the initial state), optionally send the built op, await the
 * `roster_change` broadcast as confirmation, and report the final authoritative
 * state. A read-only `build === null` reports the welcome's state. Settle strategy
 * mirrors `encounter-session.runEncounterOnce`: arm a quiet window after the
 * relevant frame so a no-op (e.g. nothing to undo, answered only by `undo_state`)
 * still resolves, capped by the hard timeout.
 */
export async function runRosterOnce(args: RunRosterOnceArgs): Promise<RosterResult> {
  const { serverUrl, credential, build } = args;
  const { slotId: actorId, token } = await authenticateCli(serverUrl, credential);
  const rosterUrl = roomUrl(serverUrl, WS_ROSTER_PATH);

  let you: Participant | null = null;
  let state: RosterState | null = null;
  let packs: PackRef[] = [];
  let lastEvents: unknown[] = [];
  let rejection: RosterResult["rejection"] = null;
  let undoState: Omit<UndoStateMessage, "type"> = {
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
  };
  let sent = false;
  // A mutating command must wait for its own watermark-bearing acknowledgement.
  // The welcome arrives before a durable write + broadcast can complete; arming the
  // generic quiet timer from it can report a real apply as a false rejection.
  let awaitingCommandAck = false;
  let sentSeq = 0;
  // An undo/redo is answered by `roster_change` (it reverted something) or by an
  // `undo_state` for the requested scope (nothing to undo). The room's join burst also
  // sends an unscoped `undo_state` right after the welcome, so the first one is
  // skipped: settling on it, or arming the quiet timer at send, reported a slow real
  // undo as a no-op.
  let awaitingUndoScope: string | null = null;
  let joinBurstSeen = false;
  // Per-connection monotonic send counter — this driver opens one socket and sends at
  // most one `roster_command` per invocation, but the counter is kept general (rather than a
  // literal `1`) so it stays correct if a future verb sends more than one.
  let seq = 0;

  const send = (ctl: { send(d: string): void }, msg: RosterClientMessage) => ctl.send(encode(msg));

  return driveWsRoundTrip<RosterResult>(rosterUrl, {
    settleMs: args.settleMs,
    timeoutMs: args.timeoutMs,
    makeError: (m) => new RosterSessionError(m),
    onOpen: (ctl) => {
      // The roster room is hello-gated: the
      // socket must present its reclaim token first; the server verifies it, binds the
      // socket to the GM slot, and replies `roster_welcome`. No tokenless join.
      send(ctl, { type: "roster_hello", token });
    },
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<RosterServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      switch (msg.type) {
        case "roster_welcome": {
          you = msg.you;
          state = msg.state as RosterState;
          packs = msg.packs;
          if (build === null) {
            // Read-only: the welcome carries the state; settle and report.
            ctl.arm();
          } else {
            const drive = build(actorId, state);
            if (drive.type === "undo" || drive.type === "redo") {
              awaitingUndoScope = drive.scope;
              send(ctl, { type: drive.type === "undo" ? "roster_undo" : "roster_redo", scope: drive.scope });
            } else {
              // Identity is server-authoritative: no `actorId` on the
              // wire — the server attributes to the bound GM slot + stamps the command.
              sentSeq = ++seq;
              awaitingCommandAck = true;
              send(ctl, { type: "roster_command", command: drive, seq: sentSeq });
            }
            // Nothing arms here: the settle window starts on the server's answer.
            sent = true;
          }
          break;
        }
        case "roster_change": {
          state = msg.state as RosterState;
          // A different live client may write while this CLI socket is open. Only
          // this socket's advanced watermark acknowledges our submitted command.
          const acknowledgesCommand = !awaitingCommandAck || msg.watermark >= sentSeq;
          if (acknowledgesCommand && Array.isArray(msg.events) && msg.events.length > 0) {
            lastEvents = [...lastEvents, ...msg.events];
          }
          if (sent && acknowledgesCommand) ctl.arm();
          break;
        }
        case "roster_command_rejected": {
          if (awaitingCommandAck && msg.watermark >= sentSeq) {
            rejection = { reason: msg.reason, category: msg.category };
            ctl.arm();
          }
          break;
        }
        case "undo_state": {
          const { type: _t, ...rest } = msg;
          const isJoinBurst = !joinBurstSeen;
          joinBurstSeen = true;
          if (awaitingUndoScope !== null) {
            if (isJoinBurst || (rest.scope ?? "") !== awaitingUndoScope) break;
            undoState = rest;
            ctl.arm();
            break;
          }
          undoState = rest;
          if (build === null) ctl.arm();
          break;
        }
        case "pong":
          break;
      }
    },
    result: () => {
      if (you === null || state === null) {
        throw new RosterSessionError(`connection to ${rosterUrl} closed before welcome`);
      }
      return { you, actorId, state, events: lastEvents, packs, undoState, rejection };
    },
  });
}
