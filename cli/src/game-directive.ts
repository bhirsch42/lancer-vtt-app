/**
 * The thin websocket driver for `lvtt directive` — the GM→clients directive emitter.
 * Directives are a **server-broadcast** concern (the GM fires one and the server routes
 * it to the targeted clients), so — like `lvtt encounter` and unlike `lvtt game` — this
 * is the ws-client kind, NOT a local-file authority. It opens a throwaway `/ws/game`
 * connection, authenticates with the CLI's resolved credential, and asserts GM
 * (directives are GM-only — D5, `projects/lvtt-player-credential.md`: a player
 * credential is refused by name, never silently accepted), sends one directive, and
 * closes.
 *
 * The flow:
 *   REST-login with the resolved credential      (mints the token; refuses non-GM)
 *   open ws (`/ws/game`)
 *     → send `game_hello { token, tool: true }` (ride beside the GM slot's holder)
 *     → await `game_welcome`                    (we're now the GM)
 *     → send the one `game_set_view` (standing) or `game_fx` (ephemeral) directive
 *     → settle briefly, then close.
 *
 * A directive has no per-send acknowledgement (it's fire-and-forget for FX, and a
 * broadcast for view-state), so the driver just confirms the hello succeeded, sends,
 * and reports the targeted slots — the proof of delivery is the integration test /
 * the connected clients, not a round-trip ack.
 */
import {
  WS_GAME_PATH,
  decodeMessage,
  encode,
  type DirectiveBanner,
  type DirectiveTarget,
  type GameClientMessage,
  type GameLoginRequest,
  type GameServerMessage,
  errorMessage,
} from "@lancer-vtt/shared";
import { driveWsRoundTrip, resolveRoomUrl } from "./wsRoundTrip";
import { restLogin } from "./gameLogin";

/** Where the Game room lives by default (the dev backend's game path). */
export const DEFAULT_GAME_URL = `ws://localhost:3001${WS_GAME_PATH}`;

/** The default GM host key — one home in `wsRoundTrip.ts`; re-exported for `directive-cli.ts`. */
export { DEFAULT_HOST_KEY } from "./wsRoundTrip";

export class DirectiveSessionError extends Error {}

/**
 * Resolve the Game-room ws URL: explicit `--url` (path-less → `WS_GAME_PATH` appended) →
 * else the server base ({@link resolveRoomUrl}: `--server` → `LVTT_SERVER` → `LVTT_URL` →
 * default) plus `WS_GAME_PATH`. An `LVTT_URL` exported for the encounter socket
 * (`…/ws/encounter`) is path-stripped, never dialed verbatim.
 */
export function resolveGameUrl(
  flagUrl: string | undefined,
  env: Record<string, string | undefined>,
  flagServer?: string,
): string {
  return resolveRoomUrl({ flagUrl, flagServer, env, wsPath: WS_GAME_PATH });
}

/** The one directive to fire after authenticating as the GM. */
export type DirectiveDrive =
  | { type: "set_view"; target: DirectiveTarget; activeBanner?: DirectiveBanner | null }
  | { type: "fx"; target: DirectiveTarget; directive: { type: string; payload?: unknown } };

/**
 * Connect to `/ws/game`, authenticate with the resolved credential, assert GM, send
 * one directive, and settle. Resolves once the directive has been sent and the
 * socket has been quiet for `settleMs` (or rejects on a `game_reject`, e.g. a bad
 * credential, or a non-GM role).
 */
export type FireDirectiveArgs = {
  url: string;
  credential: GameLoginRequest;
  drive: DirectiveDrive;
  settleMs?: number;
  timeoutMs?: number;
};

/**
 * **GM-only (D5, `projects/lvtt-player-credential.md`).** Directives are a GM
 * gesture, so — like `runGameOnce` and unlike `runRosterOnce`/`runChatOnce` — this
 * keeps the explicit `role !== "gm"` refusal, checked right after REST login
 * (cheapest, before any socket opens) and named by the resolved role.
 */
export async function fireDirective(args: FireDirectiveArgs): Promise<void> {
  const { url, credential, drive } = args;
  const opts = { settleMs: args.settleMs, timeoutMs: args.timeoutMs };
  let authed = false;
  const send = (ctl: { send(d: string): void }, msg: GameClientMessage) => ctl.send(encode(msg));

  // Authenticate over REST first: the credential is verified at
  // `POST /api/game/login`, which mints the token the token-only ws hello
  // then presents. Directives are GM-only. A bad credential is a transport-level
  // failure — rethrow as a `DirectiveSessionError`.
  let token: string;
  try {
    const login = await restLogin(url, credential);
    if (login.role !== "gm") {
      throw new DirectiveSessionError(`authenticated as "${login.role}", not gm — directives are GM-only`);
    }
    token = login.token;
  } catch (err) {
    if (err instanceof DirectiveSessionError) throw err;
    throw new DirectiveSessionError(errorMessage(err));
  }

  // Directive is fire-and-forget (the result is `void`); the round-trip driver
  // owns the connect/settle/close, this just opens the token-only ws hello, fires one
  // directive, and arms the settle window once (no per-frame re-arm).
  await driveWsRoundTrip<void>(url, {
    settleMs: opts.settleMs ?? 80,
    timeoutMs: opts.timeoutMs,
    makeError: (m) => new DirectiveSessionError(m),
    onOpen: (ctl) => send(ctl, { type: "game_hello", token, tool: true }),
    onMessage: (data, ctl) => {
      const decoded = decodeMessage<GameServerMessage>(data);
      if (!decoded.ok) return; // decode-or-drop
      const msg = decoded.value;
      if (msg.type === "game_reject") {
        ctl.finish(new DirectiveSessionError(`directive rejected: ${msg.reason} (is the host key correct?)`));
        return;
      }
      if (msg.type === "game_welcome" && !authed) {
        authed = true;
        if (msg.role !== "gm") {
          ctl.finish(new DirectiveSessionError(`authenticated as "${msg.role}", not gm — directives are GM-only`));
          return;
        }
        // Fire the one directive, then settle and close.
        if (drive.type === "set_view") {
          send(ctl, {
            type: "game_set_view",
            target: drive.target,
            activeBanner: drive.activeBanner,
          });
        } else {
          send(ctl, { type: "game_fx", target: drive.target, directive: drive.directive });
        }
        ctl.arm();
      }
    },
    result: () => undefined,
  });
}
