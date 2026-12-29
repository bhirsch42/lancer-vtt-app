/**
 * The CLI's **REST login** helper — the one place a
 * `lvtt` ws driver turns a credential (the GM host key, a player slot+password, or a
 * remembered token) into a reclaim **token** by POSTing `POST /api/game/login`. The ws
 * rooms are token-only (`/ws/game` hello, and the roster/encounter hellos), so every
 * driver authenticates here first, then opens its socket with the issued token.
 * Credential auth is REST; the ws only ever verifies an already-minted token.
 */
import {
  GAME_LOGIN_PATH,
  httpOriginOf,
  type GameLoginRequest,
  type GameLoginResponse,
  type GameLoginErrorResponse,
} from "@lancer-vtt/shared";

/** A REST login failure (a bad credential → `401`, or the endpoint unreachable). */
export class GameLoginError extends Error {
  constructor(message: string, readonly reason?: string) {
    super(message);
  }
}

/**
 * POST a credential to `POST /api/game/login` and return the minted `{ token, slotId,
 * role }`. `serverUrl` may be a ws or http base/URL — the drivers carry a ws base
 * (`ws://host:3001`, possibly with a `/ws/...` path) and the login endpoint is plain
 * http(s) on the same host, so the origin comes from `httpOriginOf`. That helper used to
 * be a local `httpOriginFromWs` here and a byte-identical `httpOrigin` in the frontend's
 * `restLogin`; it now lives once in `shared/src/result.ts`. Throws {@link GameLoginError}
 * on a non-2xx (carrying the typed `reason`) or an unreachable endpoint.
 */
export async function restLogin(serverUrl: string, credential: GameLoginRequest): Promise<GameLoginResponse> {
  const endpoint = `${httpOriginOf(serverUrl)}${GAME_LOGIN_PATH}`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(credential),
    });
  } catch (err) {
    throw new GameLoginError(`could not reach login endpoint at ${endpoint}: ${String(err)} (is the backend running?)`);
  }
  if (!res.ok) {
    let reason: string | undefined;
    try {
      reason = ((await res.json()) as GameLoginErrorResponse).reason;
    } catch {
      /* non-JSON error body */
    }
    throw new GameLoginError(`login rejected (${res.status})${reason !== undefined ? `: ${reason}` : ""}`, reason);
  }
  return (await res.json()) as GameLoginResponse;
}
