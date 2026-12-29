/**
 * Test helpers for the **two-step login**: the ws rooms are token-only, so a test that
 * drives a real socket first needs a reclaim token.
 *
 *  - {@link mountGameLogin} mounts the real `POST /api/game/login` route on a
 *    self-contained test `Hono` app (the same handler `index.ts` serves), so a CLI driver
 *    or a raw client can REST-login against it exactly as it would in production.
 *  - {@link authToken} mints a token straight off the room (no HTTP) for a raw-ws test
 *    client that just needs *a* token to present in its token-only hello — equivalent to
 *    a REST login, without standing up the route.
 *
 * Lives in `src` (like `testWorldEnv.ts`) so both backend and frontend integration suites
 * can import it.
 */
import type { Hono } from "hono";
import {
  GAME_LOGIN_PATH,
  type GameLoginRequest,
  type GameLoginResponse,
  type GameLoginErrorResponse,
} from "@lancer-vtt/shared";
import type { GameRoom } from "./gameRoom";
import { readJsonBody } from "./httpBody";

/** Mount the real `POST /api/game/login` route (mirrors `index.ts`) on a test app. */
export function mountGameLogin(app: Hono, room: GameRoom): void {
  app.post(GAME_LOGIN_PATH, async (c) => {
    const parsed = await readJsonBody<GameLoginRequest>(c);
    if (!parsed.ok) return c.json({ error: "login: malformed JSON body" }, 400);
    const body = parsed.value;
    const outcome = await room.authenticate({
      token: body?.token,
      hostKey: body?.hostKey,
      slotId: body?.slotId,
      password: body?.password,
    });
    if (!outcome.ok) {
      const payload: GameLoginErrorResponse = { reason: outcome.error };
      return c.json(payload, 401);
    }
    const payload: GameLoginResponse = {
      token: outcome.value.token,
      slotId: outcome.value.slot.id,
      role: outcome.value.slot.role,
    };
    return c.json(payload);
  });
}

/** Mint a reclaim token for a credential straight off the room (no HTTP) — for raw-ws test clients. */
export async function authToken(room: GameRoom, credential: GameLoginRequest): Promise<string> {
  const outcome = await room.authenticate(credential);
  if (!outcome.ok) throw new Error(`test auth failed: ${outcome.error}`);
  return outcome.value.token;
}
