/**
 * GAME LOGIN: the dropdown login and the slot lifecycle (Increment 3, planning Stories A and F),
 * driven with raw REST and `/ws/game` clients, not `lvtt`. Ported from `cli/scripts/game-login.sh`.
 *
 * A GM-authored `session.json` (hand-editable, Decision 8) seeds named slots and a room password.
 * A client fetches the slot list (the dropdown payload), then logs in: the wrong password is
 * refused, the right one mints a token, and a token-only `game_hello` binds the socket to the slot
 * and hands back the slot's standing view-state. A second connection presenting the slot's token
 * reclaims it and kicks the stale socket (Story A: one clear presence per slot). The GM logs in with
 * the host key; a wrong host key is refused.
 *
 * The script predates the token-only `/ws/game` hello: it sent slot+password and host-key hellos
 * over the socket, which the server now answers with `missing_credentials`, so every step printed a
 * reject and the script still exited 0 (it had no failing assertion). This port drives the same
 * stories through today's protocol: credentials to `POST /api/game/login`, the token to the socket.
 * The script's "a second client on a live slot is rejected" claim is gone from the design (the
 * server has no `slot_taken`: a second connection evicts, `gameRoom.ts` `hello`), so the port
 * asserts the eviction instead.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const HOST_KEY = "s3cret-gm";

let world: ProofWorld;
let http: string;

beforeEach(async () => {
  world = await ProofWorld.up({
    serverEnv: { LVTT_HOST_KEY: HOST_KEY },
    seed: async (dir) => {
      // The script's hand-authored session.json: GM-defined slots and an argon2id room password.
      const passwordHash = await Bun.password.hash("hunter2");
      const state = {
        schemaVersion: 1,
        id: "game",
        name: "Demo Table",
        slots: {
          gm: { id: "gm", name: "Game Master", role: "gm", viewState: { activeBanner: null } },
          alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: { text: "Ambush.", tone: "alert" } } },
          bob: { id: "bob", name: "Bob", role: "player", viewState: { activeBanner: null } },
        },
        passwordHash,
      };
      await writeFile(join(dir, "session.json"), `${JSON.stringify({ state, tokens: {} }, null, 2)}\n`);
    },
  });
  http = world.server.replace(/^ws:/, "http:");
});

afterEach(async () => {
  await world.down();
});

type SlotRow = { id: string; name: string; role: string; taken: boolean };

async function slotList(): Promise<{ gameName: string; slots: SlotRow[]; passwordRequired: boolean }> {
  const res = await fetch(`${http}/api/game/slots`);
  expect(res.status).toBe(200);
  return (await res.json()) as { gameName: string; slots: SlotRow[]; passwordRequired: boolean };
}

async function taken(slotId: string): Promise<boolean> {
  const row = (await slotList()).slots.find((s) => s.id === slotId);
  expect(row, `slot ${slotId} missing from the slot list`).toBeDefined();
  return row!.taken;
}

/** The reclaim tokens persisted in the world folder, by slot id. */
async function persistedTokens(): Promise<Record<string, string>> {
  const session = JSON.parse(await readFile(join(world.dir, "session.json"), "utf8")) as { tokens?: Record<string, string> };
  return session.tokens ?? {};
}

async function login(body: Record<string, string>): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${http}/api/game/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

/** An open `/ws/game` socket and every message it has received. */
type Client = { ws: WebSocket; messages: Record<string, any>[]; next: (type: string) => Promise<Record<string, any>> };

async function connect(): Promise<Client> {
  const ws = new WebSocket(`${world.server}/ws/game`);
  const messages: Record<string, any>[] = [];
  const waiters: { type: string; resolve: (m: Record<string, any>) => void }[] = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as Record<string, any>;
    messages.push(m);
    for (const w of waiters.filter((x) => x.type === m.type)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(m);
    }
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("ws open failed"));
  });
  const next = (type: string) => {
    const seen = messages.find((m) => m.type === type);
    if (seen !== undefined) return Promise.resolve(seen);
    return new Promise<Record<string, any>>((resolve, reject) => {
      waiters.push({ type, resolve });
      setTimeout(() => reject(new Error(`no ${type} within 3s; got ${JSON.stringify(messages.map((x) => x.type))}`)), 3000);
    });
  };
  return { ws, messages, next };
}

/** Send a token-only hello and wait for the welcome or the reject. */
async function hello(client: Client, token: string): Promise<Record<string, any>> {
  client.ws.send(JSON.stringify({ type: "game_hello", token }));
  return Promise.race([client.next("game_welcome"), client.next("game_reject")]);
}

test("the pre-connect slot list is the dropdown payload", async () => {
  const list = await slotList();
  expect(list.gameName).toBe("Demo Table");
  expect(list.passwordRequired).toBe(true);
  expect(list.slots).toEqual([
    { id: "alice", name: "Alice", role: "player", taken: false },
    { id: "bob", name: "Bob", role: "player", taken: false },
    { id: "gm", name: "Game Master", role: "gm", taken: false },
  ]);
  expect(JSON.stringify(list)).not.toContain("argon2");
});

test("Story F: a wrong password is refused, the right one connects with the slot's view-state", async () => {
  const wrong = await login({ slotId: "alice", password: "WRONG" });
  expect(wrong.status).toBe(401);
  expect(wrong.json.reason).toBe("bad_password");
  // The refusal minted nothing and bound nothing.
  expect(wrong.json.token).toBeUndefined();
  expect((await persistedTokens()).alice).toBeUndefined();
  expect(await taken("alice")).toBe(false);

  const right = await login({ slotId: "alice", password: "hunter2" });
  expect(right.status).toBe(200);
  expect(right.json).toMatchObject({ slotId: "alice", role: "player" });
  expect(typeof right.json.token).toBe("string");
  expect((await persistedTokens()).alice).toBe(right.json.token);

  const a = await connect();
  const welcome = await hello(a, right.json.token);
  expect(welcome.type).toBe("game_welcome");
  expect(welcome.slotId).toBe("alice");
  expect(welcome.role).toBe("player");
  expect(welcome.token).toBe(right.json.token);
  expect(welcome.viewState).toEqual({ activeBanner: { text: "Ambush.", tone: "alert" } });
  expect(await taken("alice")).toBe(true);
  a.ws.close();
});

test("Story A: the slot's token reclaims a live slot and kicks the stale socket", async () => {
  const { json } = await login({ slotId: "alice", password: "hunter2" });
  const a1 = await connect();
  expect((await hello(a1, json.token)).type).toBe("game_welcome");

  // A second login to the live slot gets the same one token, not a second identity.
  const again = await login({ slotId: "alice", password: "hunter2" });
  expect(again.status).toBe(200);
  expect(again.json.token).toBe(json.token);

  const a2 = await connect();
  const reclaimed = await hello(a2, json.token);
  expect(reclaimed.type).toBe("game_welcome");
  expect(reclaimed.slotId).toBe("alice");
  const kicked = await a1.next("game_kicked");
  expect(kicked.reason).toBe("evicted");
  expect(a2.messages.some((m) => m.type === "game_kicked")).toBe(false);
  expect(await taken("alice")).toBe(true);

  // An unknown token is refused and disturbs nobody: a2 still holds alice.
  const stranger = await connect();
  const rejected = await hello(stranger, "not-a-token");
  expect(rejected).toMatchObject({ type: "game_reject", reason: "bad_token" });
  await Bun.sleep(100);
  expect(a2.messages.some((m) => m.type === "game_kicked")).toBe(false);
  expect(await taken("alice")).toBe(true);
  a2.ws.close();
});

test("the GM operator path: the host key logs in as the GM slot, a wrong one is refused", async () => {
  const wrong = await login({ hostKey: "nope" });
  expect(wrong.status).toBe(401);
  expect(wrong.json.reason).toBe("bad_host_key");
  expect(wrong.json.token).toBeUndefined();
  expect((await persistedTokens()).gm).toBeUndefined();
  expect(await taken("gm")).toBe(false);

  const right = await login({ hostKey: HOST_KEY });
  expect(right.status).toBe(200);
  expect(right.json).toMatchObject({ slotId: "gm", role: "gm" });
  const g = await connect();
  const welcome = await hello(g, right.json.token);
  expect(welcome).toMatchObject({ type: "game_welcome", slotId: "gm", role: "gm" });
  expect(await taken("gm")).toBe(true);
  g.ws.close();
});
