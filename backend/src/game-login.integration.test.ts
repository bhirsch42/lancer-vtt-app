/**
 * Acceptance for `POST /api/game/login`, the credential→token REST endpoint, end to end over
 * real HTTP. The REST analogue of the `/ws/game` login half of `remoteGame.integration.test.ts`:
 * it proves a client can authenticate with the *same* three credentials a `game_hello` carries
 * (a reclaim token, the GM host key, or a player slot + room password) and receive a reclaim
 * token — running the *same* checks (argon2 password verify, host-key compare, token lookup)
 * via the shared `GameRoom.authenticate` helper the ws hello also calls.
 *
 * Self-contained (its own `WorldRooms` from an `InMemoryWorldStore` + own Hono app) so it never
 * touches the shared singleton or the default world folder. The route handler mirrors
 * `index.ts` — what's under test is the shared `authenticate` + the REST contract (status +
 * body shape).
 *
 * Load-bearing invariants proven here:
 *   - valid host-key / valid player slot+password / a reclaim token → `200 { token, slotId, role }`;
 *   - bad password / bad host key / bad token / missing credentials → `401 { reason }`;
 *   - a token issued by one login round-trips back through a token login (same slot, same token);
 *   - **login does NOT lock** — two logins for the same player slot both succeed and the room
 *     registers NO live connection (presence is settled at ws-open by reclaim-by-eviction).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  GAME_LOGIN_PATH,
  type GameLoginResponse,
  type GameLoginErrorResponse,
} from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { hashPassword } from "./passwords";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Login REST Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), alice: slot("alice", "Alice", "player") },
      },
      tokens: {},
    },
  });
}

let world: WorldRooms;
let app: Hono;

/** POST a login body and return the status + parsed JSON (mirrors how a client would call it). */
async function login(body: unknown): Promise<{ status: number; json: unknown }> {
  const res = await app.request(GAME_LOGIN_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
  // A room password so the player-slot path exercises the argon2 verify (server-side).
  await world.game.applyGameCommand(
    { type: "set_room_password", actorId: "setup", passwordHash: await hashPassword("hunter2") },
    "setup",
  );

  // The route under test — mirrors index.ts's `POST /api/game/login` against this
  // suite's own `world.game` (the same shared `authenticate` the ws hello calls).
  app = new Hono();
  app.post(GAME_LOGIN_PATH, async (c) => {
    let parsed: { token?: string; hostKey?: string; slotId?: string; password?: string };
    try {
      parsed = (await c.req.json()) as typeof parsed;
    } catch {
      return c.json({ error: "login: malformed JSON body" }, 400);
    }
    const outcome = await world.game.authenticate({
      token: parsed?.token,
      hostKey: parsed?.hostKey,
      slotId: parsed?.slotId,
      password: parsed?.password,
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
});

afterEach(() => {
  // No server/socket to tear down — `app.request` drives the handler directly.
});

describe("rest-login-handshake Phase 1 — POST /api/game/login", () => {
  test("the GM host key authenticates → 200 with a token and the gm role", async () => {
    const { status, json } = await login({ hostKey: "gm" });
    expect(status).toBe(200);
    const body = json as GameLoginResponse;
    expect(body.slotId).toBe("gm");
    expect(body.role).toBe("gm");
    expect(body.token.length).toBeGreaterThan(0);
    // The token is the one source of truth — it landed in the room's persisted map.
    expect(world.game.tokenSnapshot()["gm"]).toBe(body.token);
  });

  test("a player slot + correct room password → 200 with a token and the player role", async () => {
    const { status, json } = await login({ slotId: "alice", password: "hunter2" });
    expect(status).toBe(200);
    const body = json as GameLoginResponse;
    expect(body.slotId).toBe("alice");
    expect(body.role).toBe("player");
    expect(body.token.length).toBeGreaterThan(0);
  });

  test("a reclaim token round-trips: a token from one login logs back in to the same slot", async () => {
    const first = (await login({ slotId: "alice", password: "hunter2" })).json as GameLoginResponse;
    const { status, json } = await login({ token: first.token });
    expect(status).toBe(200);
    const body = json as GameLoginResponse;
    expect(body.slotId).toBe("alice");
    expect(body.role).toBe("player");
    // The token is stable (no churn) — the reclaim returns the same token, not a new mint.
    expect(body.token).toBe(first.token);
  });

  test("a wrong room password → 401 bad_password", async () => {
    const { status, json } = await login({ slotId: "alice", password: "wrong" });
    expect(status).toBe(401);
    expect((json as GameLoginErrorResponse).reason).toBe("bad_password");
  });

  test("a wrong host key → 401 bad_host_key", async () => {
    const { status, json } = await login({ hostKey: "nope" });
    expect(status).toBe(401);
    expect((json as GameLoginErrorResponse).reason).toBe("bad_host_key");
  });

  test("an unknown reclaim token → 401 bad_token", async () => {
    const { status, json } = await login({ token: "deadbeef-not-a-real-token" });
    expect(status).toBe(401);
    expect((json as GameLoginErrorResponse).reason).toBe("bad_token");
  });

  test("an unknown slot → 401 unknown_slot", async () => {
    const { status, json } = await login({ slotId: "ghost", password: "hunter2" });
    expect(status).toBe(401);
    expect((json as GameLoginErrorResponse).reason).toBe("unknown_slot");
  });

  test("no credentials → 401 missing_credentials", async () => {
    const { status, json } = await login({});
    expect(status).toBe(401);
    expect((json as GameLoginErrorResponse).reason).toBe("missing_credentials");
  });

  test("a malformed JSON body → 400", async () => {
    const res = await app.request(GAME_LOGIN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ not json",
    });
    expect(res.status).toBe(400);
  });

  test("login does NOT lock the slot: two logins both succeed and no connection is registered", async () => {
    const a = (await login({ slotId: "alice", password: "hunter2" })).json as GameLoginResponse;
    const b = await login({ slotId: "alice", password: "hunter2" });
    // Both succeed — login never rejects on occupancy (presence is settled at ws-open by
    // reclaim-by-eviction). The token is stable.
    expect(b.status).toBe(200);
    expect((b.json as GameLoginResponse).token).toBe(a.token);
    // And login never registered a live connection — the lock set is still empty.
    expect(world.game.connectedSlotIds()).toEqual([]);
  });
});
