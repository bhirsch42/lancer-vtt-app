/**
 * The thin websocket driver for `lvtt game` over a **running, authoritative server**. Like
 * `roster-session.ts` it is a **transport swap, not a logic rewrite**: the same `GameCommand`
 * `game-commands.ts` builds travels the wire here instead of being applied in-process.
 *
 * Unlike roster (whose commands ride a *separate* `/ws/roster` socket, so the driver
 * authenticates as the GM on `/ws/game` then opens a second socket), the durable
 * **Game** commands ride the SAME `/ws/game` socket the GM authenticates on — slot
 * admin is the Game room's own domain. So one connection does everything:
 *
 *   1. `POST /api/game/login` with the resolved credential → the reclaim token;
 *      open `/ws/game` → send `game_hello { token, tool: true }` (a tool connection: never evicts the GM's browser) → await `game_welcome`
 *      (grab `slotId` — the GM actor id — assert role "gm", grab the initial state).
 *   2. if mutating, send the one `game_command` / `game_undo` / `game_redo` /
 *      `game_set_password` / `game_delete_room` attributed to the GM slot → await the
 *      `game_change` broadcast (the new authoritative state) + the `game_undo_state`
 *      reply, then close.
 *   - `game_check_password` is a read-only verify: send it, await `game_password_check`.
 *
 * A read-only verb (`ls`/`show`/`show-slot-view`) sends nothing and reports the
 * welcome's state. The CLI never mutates Game state locally on this path; the server
 * owns the truth and the broadcast is the proof of application.
 *
 * **Password hashing is server-side.** `game_set_password` carries the **plaintext** (or null to
 * clear); the server hashes it (`backend/src/passwords.ts`). The CLI runs no argon2.
 *
 * **Rejection detection over ws.** A reducer-rejected `game_command` is a silent
 * server no-op — no `game_change` broadcast (`gameRoom.ts`'s `applyWireCommand`). The
 * driver keys on the authoritative state being **unchanged** after the round-trip
 * (the `game_change` carries the whole new state; no change ⇒ no broadcast ⇒ a
 * rejection), and surfaces that as a failure (exit 1), mirroring the roster ws driver.
 */
import {
  WS_GAME_PATH,
  decodeMessage,
  encode,
  type GameClientMessage,
  type GameLoginRequest,
  type GameServerMessage,
  errorMessage,
} from "@lancer-vtt/shared";
import type { GameCommand, GameUndoState, PublicGameState } from "@lancer-vtt/domain";
import { driveWsRoundTrip, resolveWsUrl } from "./wsRoundTrip";
import { restLogin } from "./gameLogin";

/**
 * The server-URL resolver and its defaults live in `wsRoundTrip.ts` — one home, shared
 * with `resolveWsUrl`, so `LVTT_SERVER` and `LVTT_URL` cannot drift apart on what a
 * scheme-less address means. Re-exported here so the game verb modules keep one import.
 */
export { DEFAULT_HOST_KEY, DEFAULT_SERVER_URL, resolveServerUrl } from "./wsRoundTrip";

export class GameSessionError extends Error {}

/** Append the `/ws/game` path to a resolved server base. */
function gameUrl(serverUrl: string): string {
  return resolveWsUrl({ flagUrl: serverUrl, env: {}, defaultUrl: serverUrl, wsPath: WS_GAME_PATH });
}

const EMPTY_UNDO: GameUndoState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

/** What one game round-trip observed from the authority. */
export type GameResult = {
  /** The GM slot id the commands were attributed to. */
  actorId: string;
  /** The authoritative (wire-projected) state after the operation settled. */
  state: PublicGameState;
  /**
   * True iff the authoritative state actually changed across the round-trip — the sound
   * "the command was applied" signal. NOT "a `game_change` arrived": the Game room
   * broadcasts `game_change` on every connect/leave (presence), so a bind/leave alone
   * would false-positive. A reducer rejection is a silent no-op (no state change), so
   * an unchanged state ⇒ the command was NOT applied. (Mirrors the roster ws driver's
   * zero-events check, adapted to the Game room's whole-state-broadcast shape.)
   */
  changed: boolean;
  /** Latest undo/redo availability after the operation. */
  undoState: GameUndoState;
  /** For `check-password`: the server's verify result, when one was requested. */
  passwordValid?: boolean;
  /**
   * For `delete-room` (or an `undo`/`redo` that re-deletes a room): whether the server
   * acked the deletion (`game_room_deleted`). NOT inferable from `changed` — deleting a
   * room that isn't on the table leaves `GameState` byte-identical, so this is
   * its own definitive success signal (see `GameRoomDeletedMessage`'s docstring in
   * `shared/`).
   */
  roomDeleted?: boolean;
  /** The mirror image, for an `undo`/`redo` that restores a room (`game_room_restored`). */
  roomRestored?: boolean;
  /**
   * For `reset-world` (or an `undo`/`redo` that re-applies a reset): whether the server
   * acked the reset (`game_world_reset`). NOT inferable from `changed` — a reset with no
   * non-GM slots and a narrative table leaves `GameState` byte-identical, so this is
   * its own definitive success signal (see `GameWorldResetMessage`'s docstring in `shared/`).
   */
  worldReset?: boolean;
  /** The mirror image, for an `undo`/`redo` that restores the world (`game_world_restored`). */
  worldRestored?: boolean;
}

/**
 * The one operation a `build` callback returns to drive the Game room (or `null` for
 * a read-only verb). A `GameCommand` is sent as a `game_command`; the markers map to
 * `game_undo`/`game_redo`; the password ops are their own dedicated wire messages.
 */
export type GameDrive =
  | GameCommand
  | { type: "undo" }
  | { type: "redo" }
  | { type: "set_password"; password: string | null }
  | { type: "check_password"; password: string }
  | { type: "delete_room"; encounterId: string }
  | { type: "reset_world" };

export type RunGameOnceArgs = {
  serverUrl: string;
  credential: GameLoginRequest;
  /** Produce the one op to send given the GM actor id, or `null` for read-only. */
  build: ((actorId: string) => GameDrive) | null;
  settleMs?: number;
  timeoutMs?: number;
};

/**
 * Authenticate the resolved credential and drive the Game room once: await
 * `game_welcome` (the actor's slot id + the initial state), optionally send the
 * built op, await the `game_change` broadcast (+ `game_undo_state` /
 * `game_password_check`) as confirmation, and report the final authoritative
 * state. A read-only `build === null` reports the welcome's state. Settle mirrors
 * `runRosterOnce`: arm a quiet window after the relevant frame so a no-op still
 * resolves, capped by the hard timeout.
 *
 * **GM-only (D5, `projects/lvtt-player-credential.md`).** Game commands
 * (`define_slot`, `set_password`, `reset_world`, …) are GM gestures, so unlike
 * `runRosterOnce`/`runChatOnce` this keeps the explicit `role !== "gm"` refusal —
 * checked twice: right after REST login (cheapest, no socket opened yet) and again
 * off `game_welcome` (belt-and-suspenders against a future login path that skips
 * the first check). Both name the resolved role.
 */
export async function runGameOnce(args: RunGameOnceArgs): Promise<GameResult> {
  const { serverUrl, credential, build } = args;
  const url = gameUrl(serverUrl);

  // Authenticate over REST first: the credential is verified at
  // `POST /api/game/login`, which mints the reclaim token the token-only ws hello
  // then presents. A non-GM credential can't drive game commands. A bad credential
  // is a transport-level auth failure (exit 3) — rethrow as a `GameSessionError`.
  let token: string;
  try {
    const login = await restLogin(serverUrl, credential);
    if (login.role !== "gm") {
      throw new GameSessionError(`authenticated as "${login.role}", not gm — game commands are GM-only`);
    }
    token = login.token;
  } catch (err) {
    if (err instanceof GameSessionError) throw err;
    throw new GameSessionError(errorMessage(err));
  }

  let actorId: string | null = null;
  let state: PublicGameState | null = null;
  /** The welcome's state, frozen — `changed` compares the final state against this. */
  let welcomeState: string | null = null;
  let undoState: GameUndoState = EMPTY_UNDO;
  let passwordValid: boolean | undefined;
  let roomDeleted: boolean | undefined;
  let roomRestored: boolean | undefined;
  let worldReset: boolean | undefined;
  let worldRestored: boolean | undefined;
  let sent = false;

  const send = (ctl: { send(d: string): void }, msg: GameClientMessage) => ctl.send(encode(msg));

  return driveWsRoundTrip<GameResult>(url, {
    settleMs: args.settleMs,
    timeoutMs: args.timeoutMs,
    makeError: (m) => new GameSessionError(m),
    onOpen: (ctl) => {
      // Token-only ws hello: present the REST-minted token; the welcome carries the
      // slot id + state.
      send(ctl, { type: "game_hello", token, tool: true });
    },
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<GameServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      switch (msg.type) {
        case "game_reject": {
          ctl.finish(
            new GameSessionError(
              `GM login rejected: ${msg.reason} (is the host key correct, and a GM slot defined?)`,
            ),
          );
          return;
        }
        case "game_welcome": {
          if (msg.role !== "gm") {
            ctl.finish(new GameSessionError(`authenticated as "${msg.role}", not gm — game commands are GM-only`));
            return;
          }
          actorId = msg.slotId;
          state = msg.state as PublicGameState;
          welcomeState = JSON.stringify(state);
          if (build === null) {
            ctl.arm(); // read-only: the welcome carries the state
          } else {
            const drive = build(actorId);
            if (drive.type === "undo") {
              send(ctl, { type: "game_undo", actorId });
            } else if (drive.type === "redo") {
              send(ctl, { type: "game_redo", actorId });
            } else if (drive.type === "set_password") {
              send(ctl, { type: "game_set_password", password: drive.password });
            } else if (drive.type === "check_password") {
              send(ctl, { type: "game_check_password", actorId, password: drive.password });
            } else if (drive.type === "delete_room") {
              send(ctl, { type: "game_delete_room", encounterId: drive.encounterId });
            } else if (drive.type === "reset_world") {
              send(ctl, { type: "game_reset_world" });
            } else {
              send(ctl, { type: "game_command", actorId, command: drive });
            }
            sent = true;
            // Do NOT arm here. The server's *definitive* response to a mutating op is
            // the `game_undo_state` it always sends after the apply attempt (after the
            // `game_change`, or alone on a rejection), or the `game_password_check` for
            // a verify. Arming on welcome-send (or on a presence `game_change`) could
            // resolve before a slow apply lands — argon2 password hashing is the
            // outlier (~100ms, well past the settle window). The hard timeout backstops
            // a dead server.
          }
          break;
        }
        case "game_change": {
          // The whole authoritative state — but the room also broadcasts this on a
          // bind/leave (presence), so arrival alone is NOT "applied" (and must NOT arm
          // the settle window — a slow apply's broadcast may still be in flight).
          // `changed` is computed by comparing against the welcome state in `result()`.
          state = msg.state as PublicGameState;
          break;
        }
        case "game_undo_state": {
          // The definitive ack for a command/undo/redo/set-password round-trip.
          undoState = {
            canUndo: msg.canUndo,
            canRedo: msg.canRedo,
            undoLabel: msg.undoLabel,
            redoLabel: msg.redoLabel,
          };
          if (sent) ctl.arm();
          break;
        }
        case "game_password_check": {
          passwordValid = msg.valid;
          if (sent) ctl.arm();
          break;
        }
        case "game_room_deleted": {
          // The dedicated delete-room success ack — arrives ONLY on success (a
          // rejection sends no ack, just `game_undo_state`), so this alone would be
          // enough, but `game_undo_state` still lands right after and is what actually
          // arms the settle window (consistent with every other mutating op here). Also
          // fires on a `redo` that re-deletes a room (see the message's docstring).
          roomDeleted = true;
          break;
        }
        case "game_room_restored": {
          // The mirror-image ack, for an `undo` that restores a room.
          roomRestored = true;
          break;
        }
        case "game_world_reset": {
          // The dedicated reset-world success ack — same rationale as `game_room_deleted`.
          // Also fires on a `redo` that re-applies a reset (see the message's docstring).
          worldReset = true;
          break;
        }
        case "game_world_restored": {
          // The mirror-image ack, for an `undo` that restores the whole world.
          worldRestored = true;
          break;
        }
        case "pong":
          break;
      }
    },
    result: () => {
      if (actorId === null || state === null) {
        throw new GameSessionError(`game login at ${url} closed before welcome`);
      }
      // Applied iff the authoritative state actually changed (ignores presence noise).
      const changed = welcomeState !== null && JSON.stringify(state) !== welcomeState;
      return {
        actorId,
        state,
        changed,
        undoState,
        ...(passwordValid !== undefined ? { passwordValid } : {}),
        ...(roomDeleted !== undefined ? { roomDeleted } : {}),
        ...(roomRestored !== undefined ? { roomRestored } : {}),
        ...(worldReset !== undefined ? { worldReset } : {}),
        ...(worldRestored !== undefined ? { worldRestored } : {}),
      };
    },
  });
}
