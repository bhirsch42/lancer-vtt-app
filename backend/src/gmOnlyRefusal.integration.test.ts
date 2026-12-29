/**
 * Every non-GM message the `/ws/game` room gates to the GM speaks a **private, ephemeral
 * refusal** (`event: "refused"`) rather than a bare `return` — which reads as a silent hang
 * from the refused client's point of view. Nine gates: `game_set_view`, `game_fx`,
 * `game_command`, `game_undo`, `game_redo`, `game_set_password`, `game_check_password`,
 * `game_delete_room`, `game_reset_world`.
 *
 * **Why this drives the wire directly, not the browser UI.** Two of the nine
 * (`game_fx`/`game_set_view`) are no-op'd client-side before they ever reach the wire
 * (`useGameSession.ts`'s `role === "gm"` guards), so a UI-driven proof would test nothing for
 * those. The other seven have NO client-side pre-check at all — `game_command` and
 * `game_set_password`'s own senders say so ("no local role pre-check, the server gate (isGm)
 * is the wall"), and five are CLI-only. So a real player-authenticated `/ws/game` socket
 * sending these directly is not a synthetic shortcut — for seven of the nine it IS the
 * production wire path (a desynced/stale client, or a hand-rolled client).
 *
 * **The genuine two-step login handshake, never a self-asserted id:** each client does `GET /api/game/slots` → `POST /api/game/login` (real HTTP `fetch`, not the
 * `authToken` no-HTTP shortcut other integration tests use) → a token-only `game_hello`. This
 * proves the refusal path works over the exact credential flow a browser uses, not just that
 * the room's internal `handle()` can be called directly.
 *
 * **Assertion order per gate (the vacuity trap):** a positive witness FIRST — the refused
 * client's own socket receives a `chat_appended` carrying `event: "refused"` and the expected
 * table-English verb (and NOT the raw wire message type) — only THEN the absences: the GM's
 * socket receives nothing for it, and the durable feed (a fresh join's `game_welcome.feed`)
 * never carries it. Every absence check sits inside the window the positive witness already
 * established (the refusal fired and settled), never a bare post-send read.
 *
 * **The discriminating control:** the GM sending the identical nine messages gets NO refusal
 * line — without this, "the player gets a `refused` line" would also be true of a server that
 * refused everybody, proving nothing about the GATE.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`),
 * mirroring `index.ts`'s real `/ws/game` handler + `GAME_SLOTS_PATH`/`GAME_LOGIN_PATH` REST
 * routes exactly, so it never collides with the other real-ws tests over the shared module.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  GAME_SLOTS_PATH,
  GAME_LOGIN_PATH,
  decode,
  encode,
  type GameClientMessage,
  type GameServerMessage,
  type SystemFeedEntry,
  type SlotListResponse,
  type GameLoginRequest,
  type GameLoginResponse,
} from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A fresh store: a GM slot + one player slot, no room password. */
function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Refusal Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), nomad: slot("nomad", "NOMAD", "player") },
      },
      tokens: {},
    },
  });
}

/** Stand up a Hono app serving the real `/ws/game` handler + BOTH REST login routes (mirrors index.ts). */
function serve(world: WorldRooms): { server: ReturnType<typeof Bun.serve>; wsUrl: string; httpUrl: string } {
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // GET /api/game/slots — the pre-connect dropdown-login payload (mirrors index.ts).
  app.get(GAME_SLOTS_PATH, (c) => c.json(world.game.slotList()));

  // POST /api/game/login — the credential→token REST endpoint (mirrors index.ts).
  app.post(GAME_LOGIN_PATH, async (c) => {
    let body: GameLoginRequest;
    try {
      body = (await c.req.json()) as GameLoginRequest;
    } catch {
      return c.json({ error: "login: malformed JSON body" }, 400);
    }
    const outcome = await world.game.authenticate({
      token: body?.token,
      hostKey: body?.hostKey,
      slotId: body?.slotId,
      password: body?.password,
    });
    if (!outcome.ok) return c.json({ reason: outcome.error }, 401);
    const payload: GameLoginResponse = {
      token: outcome.value.token,
      slotId: outcome.value.slot.id,
      role: outcome.value.slot.role,
    };
    return c.json(payload);
  });

  // The Game-room ws handler (token-only hello + the command channel) — mirrors index.ts.
  app.get(
    WS_GAME_PATH,
    upgradeWebSocket(() => {
      let slotId: string | undefined;
      let authenticating = false;
      let socket: { send: (d: string) => void; close: () => void } | undefined;
      return {
        async onMessage(evt, ws) {
          let msg: GameClientMessage;
          try {
            msg = decode<GameClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "game_hello") {
            if (slotId !== undefined || authenticating) return;
            authenticating = true;
            socket = { send: (d) => ws.send(d), close: () => ws.close() };
            try {
              const outcome = await world.game.hello(socket, msg);
              if (outcome.ok) slotId = outcome.value.slot.id;
              else {
                ws.send(encode({ type: "game_reject", reason: outcome.error }));
                ws.close();
              }
            } finally {
              authenticating = false;
            }
            return;
          }
          if (slotId === undefined) return;
          void Promise.resolve(world.game.handle(slotId, msg)).catch(() => {});
        },
        onClose() {
          if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket);
        },
      };
    }),
  );

  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  return { server, wsUrl: `ws://localhost:${server.port}`, httpUrl: `http://localhost:${server.port}` };
}

/**
 * A real player/GM client: `GET /api/game/slots` → `POST /api/game/login` (real HTTP
 * `fetch`, never a self-asserted id) → token-only `game_hello` over a real `WebSocket`.
 * Records every `chat_appended` entry it receives and its own welcome feed tail.
 */
class RealLoginClient {
  ws!: WebSocket;
  slotId: string | null = null;
  welcomeFeed: SystemFeedEntry[] | null = null;
  readonly appended: SystemFeedEntry[] = [];
  /**
   * How many `game_undo_state` replies this client has received. `undoFor` sends one
   * **unconditionally** (`gameRoom.ts`: `this.sendUndoState(slotId)` runs whether or not there
   * was anything to undo), so it is a deterministic witness that a `game_undo` actually reached
   * and was processed by `handle()` — which is what makes the GM control's "no refusal arrived"
   * a measurement rather than a hollow negative.
   */
  undoStates = 0;

  constructor(private readonly httpUrl: string, private readonly wsUrl: string) {}

  /** Log in as a named player slot (no password — `freshStore` sets none). */
  async loginAsPlayer(slotId: string): Promise<void> {
    // GET the slot list first — the real pre-connect step, proving the slot is actually
    // advertised before we claim it (not just asserting an id the server never offered).
    const listRes = await fetch(this.httpUrl + GAME_SLOTS_PATH);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as SlotListResponse;
    expect(list.slots.some((s) => s.id === slotId)).toBe(true);

    const loginRes = await fetch(this.httpUrl + GAME_LOGIN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slotId } satisfies GameLoginRequest),
    });
    expect(loginRes.status).toBe(200);
    const login = (await loginRes.json()) as GameLoginResponse;
    expect(login.slotId).toBe(slotId);
    expect(login.role).toBe("player");
    await this.helloWithToken(login.token);
  }

  /** Log in as the GM via the host key. */
  async loginAsGm(hostKey: string): Promise<void> {
    const loginRes = await fetch(this.httpUrl + GAME_LOGIN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hostKey } satisfies GameLoginRequest),
    });
    expect(loginRes.status).toBe(200);
    const login = (await loginRes.json()) as GameLoginResponse;
    expect(login.role).toBe("gm");
    await this.helloWithToken(login.token);
  }

  private async helloWithToken(token: string): Promise<void> {
    this.ws = new WebSocket(this.wsUrl + WS_GAME_PATH);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<GameServerMessage>(String(ev.data));
      if (msg.type === "game_welcome") {
        this.slotId = msg.slotId;
        this.welcomeFeed = msg.feed.filter((e): e is SystemFeedEntry => e.kind === "system");
      }
      if (msg.type === "chat_appended" && msg.entry.kind === "system") this.appended.push(msg.entry);
      if (msg.type === "game_undo_state") this.undoStates += 1;
    });
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "game_hello", token }));
    await waitFor(() => this.welcomeFeed !== null, "game_welcome after hello");
  }

  send(msg: GameClientMessage): void {
    this.ws.send(encode(msg));
  }

  refusals(): SystemFeedEntry[] {
    return this.appended.filter((e) => e.event === "refused");
  }

  close(): void {
    this.ws.close();
  }
}

async function waitFor(pred: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Give the server a beat to (not) broadcast something we expect stays silent. */
async function settle(ms = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** One of the nine GM-only gates: the wire message to send, its expected table-English verb,
 * and the raw wire name that must NOT appear in the refusal text. */
type Gate = {
  build: (actorId: string) => GameClientMessage;
  verb: string;
  wireName: string;
};

const GATES: Gate[] = [
  { build: () => ({ type: "game_set_view", target: "all", activeBanner: { text: "hijacked" } }), verb: "set the view", wireName: "game_set_view" },
  { build: () => ({ type: "game_fx", target: "all", directive: { type: "flash" } }), verb: "trigger effects", wireName: "game_fx" },
  {
    // The inner GameCommand's own verb ("define a slot") should be named, not the generic
    // "game administration" fallback — proves `gameCommandVerb` reaches the wire payload.
    build: (actorId) => ({
      type: "game_command",
      actorId,
      command: { type: "define_slot", actorId, slotId: "probe", name: "Probe", role: "player" },
    }),
    verb: "define a slot",
    wireName: "game_command",
  },
  { build: (actorId) => ({ type: "game_undo", actorId }), verb: "undo", wireName: "game_undo" },
  { build: (actorId) => ({ type: "game_redo", actorId }), verb: "redo", wireName: "game_redo" },
  { build: () => ({ type: "game_set_password", password: "hunter2" }), verb: "set the room password", wireName: "game_set_password" },
  { build: (actorId) => ({ type: "game_check_password", actorId, password: "hunter2" }), verb: "check the room password", wireName: "game_check_password" },
  { build: () => ({ type: "game_delete_room", encounterId: "fake" }), verb: "delete room", wireName: "game_delete_room" },
  { build: () => ({ type: "game_reset_world" }), verb: "reset world", wireName: "game_reset_world" },
];

describe("player-refusal-feedback Phase 2 — the nine GM-only gates speak instead of silently swallowing", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("each of the nine: a player's message earns a private 'refused' line, table-English wording, never the raw wire name", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, wsUrl, httpUrl } = serve(world);
    servers.push(server);

    const player = new RealLoginClient(httpUrl, wsUrl);
    await player.loginAsPlayer("nomad");
    const gm = new RealLoginClient(httpUrl, wsUrl);
    await gm.loginAsGm("gm");

    for (const gate of GATES) {
      const before = player.refusals().length;
      const gmBefore = gm.appended.length;

      player.send(gate.build(player.slotId!));

      // ── POSITIVE WITNESS FIRST ────────────────────────────────────────────────
      await waitFor(() => player.refusals().length > before, `refusal for ${gate.wireName}`);
      const refusal = player.refusals().at(-1)!;
      expect(refusal.authorSlotId).toBe("nomad");
      expect(refusal.text).toContain(gate.verb);
      expect(refusal.text).toContain("GM-only");
      // Table English, never the raw wire name.
      expect(refusal.text).not.toContain(gate.wireName);

      // ── ABSENCES, now that the positive witness has established the window ────
      // The GM's own socket receives nothing for this gate (not even a beat later).
      await settle();
      expect(gm.appended.length).toBe(gmBefore);
    }

    // The durable feed never carries a "refused" entry — a fresh join's welcome tail is
    // the read-back (mirrors chatFeed.integration.test.ts's persistence-check pattern).
    const fresh = new RealLoginClient(httpUrl, wsUrl);
    await fresh.loginAsGm("gm");
    expect(fresh.welcomeFeed!.some((e) => e.event === "refused")).toBe(false);
    fresh.close();

    player.close();
    gm.close();
  });

  test("THE DISCRIMINATING CONTROL: the GM sending the identical nine messages gets NO refusal — proves the GATE, not blanket refusal", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, wsUrl, httpUrl } = serve(world);
    servers.push(server);

    const gm = new RealLoginClient(httpUrl, wsUrl);
    await gm.loginAsGm("gm");

    for (const gate of GATES) {
      gm.send(gate.build(gm.slotId!));
      // Give the (legitimate, GM-authored) apply a beat to do whatever it does — no
      // refusal should ever land, at any point, for any gate.
      await settle();
      expect(gm.refusals().length).toBe(0);
    }

    // ── THE WITNESS THAT MAKES THE ABSENCE ABOVE MEAN SOMETHING ─────────────────
    // Every assertion in the loop is a NEGATIVE ("no refusal arrived"), which would also hold
    // for a wedged socket, a failed hello, or a server that never processed a single one of
    // those nine sends. So prove the GM's traffic is genuinely reaching `handle()`: `game_undo`
    // replies `game_undo_state` unconditionally (`undoFor` sends it whether or not anything was
    // undone), so a received reply is a deterministic witness of processing. Without this the
    // control is a hollow negative — the exact class that cannot flake red and silently stops
    // catching its regression.
    await waitFor(() => gm.undoStates > 0, "game_undo_state reply proving the GM's sends reached handle()");
    // And the discrimination itself: the same socket, over the same wire path, that just proved
    // it is being processed has still collected zero refusals — whereas the player's identical
    // nine sends earned nine (test above). That contrast is what proves the GATE rather than
    // "nobody is ever refused."
    expect(gm.refusals()).toEqual([]);

    gm.close();
  });
});
