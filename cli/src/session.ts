/**
 * The thin websocket driver: connect to a running game, send one client
 * message, observe the authoritative response, report. The CLI is the thinnest
 * possible client — it never mutates state locally; the server is authoritative.
 * It opens a throwaway connection, drives one operation, and closes.
 *
 * Because the server broadcasts `presence` + `undo_state` after every change,
 * we can submit a command/undo/redo and then read back the authoritative result
 * to confirm what happened — no local prediction.
 */
import {
  WS_PATH,
  decodeMessage,
  encode,
  type ClientMessage,
  type Participant,
  type ServerMessage,
  type UndoStateMessage,
} from "@lancer-vtt/shared";
import { driveWsRoundTrip, resolveWsUrl } from "./wsRoundTrip";

/** Where the active game lives. See `resolveUrl`. */
export const DEFAULT_URL = "ws://localhost:3001/ws";

/**
 * Resolve the "active game" ws URL. Precedence: explicit `--url` flag → the
 * `LVTT_URL` env var → the dev backend default (`ws://localhost:3001/ws`).
 *
 * A game is deliberately just "a ws endpoint" — no `.lvtt` project file, no
 * service discovery; point the CLI at a URL and it's the active game. If the
 * URL omits a path, we append the protocol's `WS_PATH` so `--url
 * ws://host:3001` works. Thin wrapper over the shared {@link resolveWsUrl}.
 */
export function resolveUrl(flagUrl: string | undefined, env: Record<string, string | undefined>): string {
  return resolveWsUrl({ flagUrl, env, defaultUrl: DEFAULT_URL, wsPath: WS_PATH });
}

/** What a single command/undo/redo round-trip observed from the authority. */
export type OperationResult = {
  /** Our own identity in the session (from `welcome`). */
  you: Participant;
  /** Authoritative participant list after the operation settled. */
  participants: Participant[];
  /** Latest undo/redo availability after the operation. */
  undoState: Omit<UndoStateMessage, "type">;
}

export class SessionError extends Error {}

/**
 * Connect, wait for `welcome`, capture the initial state, then optionally run a
 * callback that returns the message to send. After sending we wait for the
 * server's broadcast to settle (one event loop of quiet) and report the final
 * authoritative state. If `send` is omitted we just read current state (used by
 * `lvtt ls` / `lvtt status`).
 *
 * The settle strategy is simple and robust for a single-op CLI: after sending,
 * resolve once we've seen at least one `presence`/`undo_state` *and* the socket
 * has been quiet for `settleMs`. The server always answers a real change with
 * both; a no-op (e.g. nothing to undo) answers with neither, so we also cap the
 * wait with `quietMs` of total silence to avoid hanging.
 */
export async function runOnce(
  url: string,
  build: ((you: Participant) => ClientMessage) | null,
  opts: { settleMs?: number; timeoutMs?: number } = {},
): Promise<OperationResult> {
  let you: Participant | null = null;
  let participants: Participant[] = [];
  let undoState: Omit<UndoStateMessage, "type"> = {
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
  };
  let sent = false;

  // The presence room joins implicitly on socket open — no handshake; we wait
  // for `welcome` to learn our identity, then drive the one op.
  return driveWsRoundTrip<OperationResult>(url, {
    settleMs: opts.settleMs,
    timeoutMs: opts.timeoutMs,
    makeError: (m) => new SessionError(m),
    onOpen: () => {},
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<ServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      switch (msg.type) {
        case "welcome": {
          you = msg.you;
          participants = msg.participants;
          if (build === null) {
            // Read-only: we have a snapshot; settle and report.
            ctl.arm();
          } else {
            ctl.send(encode(build(you)));
            sent = true;
            // Arm a settle window; if the op is a no-op we'll still resolve.
            ctl.arm();
          }
          break;
        }
        case "presence": {
          participants = msg.participants;
          if (sent || build === null) ctl.arm();
          break;
        }
        case "undo_state": {
          const { type: _t, ...rest } = msg;
          undoState = rest;
          if (sent || build === null) ctl.arm();
          break;
        }
        case "pong":
          break;
      }
    },
    result: () => ({ you: you!, participants, undoState }),
  });
}
