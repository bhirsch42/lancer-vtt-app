/**
 * The **chat & activity feed** spine, end to end over the REAL `/ws/game` handler (mirrored
 * from `index.ts`) behind real Bun websockets, with no browser. `lvtt chat post` / `lvtt chat
 * tail` (`runChat`) drive the same server over ws.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`) so it
 * never collides with the other real-ws tests over the shared module / `process.env`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  FEED_TAIL_CAP,
  MAX_CHAT_TEXT_LENGTH,
  decode,
  encode,
  type GameClientMessage,
  type GameServerMessage,
  type FeedEntry,
  type ChatFeedEntry,
  type RollFeedEntry,
  type EmoteFeedEntry,
  type SystemFeedEntry,
} from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin, authToken } from "./testGameAuth";
import { parseArgs } from "../../cli/src/args";
import { runChat } from "../../cli/src/chat-cli";
import { EXIT } from "../../cli/src/report";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A fresh store with a GM + a player slot defined (no password). */
function freshStore(extra?: { feed?: FeedEntry[] }) {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Feed Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), nomad: slot("nomad", "NOMAD", "player") },
      },
      tokens: {},
    },
    feed: extra?.feed,
  });
}

/** Stand up a Hono app serving the real `/ws/game` handler + the REST login (mirrors index.ts). */
function serve(world: WorldRooms): { server: ReturnType<typeof Bun.serve>; baseUrl: string } {
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);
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
  return { server, baseUrl: `ws://localhost:${server.port}` };
}

/** A raw `/ws/game` client that records the welcome feed + every `chat_appended` entry. */
class GameClient {
  readonly ws: WebSocket;
  welcomeFeed: FeedEntry[] | null = null;
  readonly appended: FeedEntry[] = [];
  slotId: string | null = null;
  constructor(baseUrl: string, readonly token: string) {
    this.ws = new WebSocket(baseUrl + WS_GAME_PATH);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<GameServerMessage>(String(ev.data));
      if (msg.type === "game_welcome") {
        this.welcomeFeed = msg.feed;
        this.slotId = msg.slotId;
      }
      if (msg.type === "chat_appended") this.appended.push(msg.entry);
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "game_hello", token: this.token }));
    await waitFor(() => this.welcomeFeed !== null);
  }
  post(text: string): void {
    this.ws.send(encode({ type: "chat_post", text }));
  }
  chats(): ChatFeedEntry[] {
    return this.appended.filter((e): e is ChatFeedEntry => e.kind === "chat");
  }
  rolls(): RollFeedEntry[] {
    return this.appended.filter((e): e is RollFeedEntry => e.kind === "roll");
  }
  emotes(): EmoteFeedEntry[] {
    return this.appended.filter((e): e is EmoteFeedEntry => e.kind === "emote");
  }
  system(): SystemFeedEntry[] {
    return this.appended.filter((e): e is SystemFeedEntry => e.kind === "system");
  }
  close(): void {
    this.ws.close();
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("chat-and-activity-log Phase 1 — feed spine over real ws", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("A posts a chat line → B receives it, server-stamped", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const tokenA = await authToken(world.game, { hostKey: "gm" });
    const tokenB = await authToken(world.game, { slotId: "nomad" });
    // Construct each client only when we open it: the `open` listener is attached
    // synchronously in `open()`, so the socket can't fire `open` before we're listening.
    const a = new GameClient(baseUrl, tokenA);
    await a.open();
    const b = new GameClient(baseUrl, tokenB);
    await b.open();

    a.post("moving up to cover");

    await waitFor(() => b.chats().some((e) => e.text === "moving up to cover"));
    const seen = b.chats().find((e) => e.text === "moving up to cover")!;
    // Identity is SERVER-STAMPED: the author is A's bound slot ("gm"), never a client claim.
    expect(seen.authorSlotId).toBe("gm");
    expect(seen.kind).toBe("chat");

    a.close();
    b.close();
  });

  test("a posted line persists in feed.jsonl and a fresh join loads it after a server restart", async () => {
    const store = freshStore();

    const world1 = await WorldRooms.boot(store, { hostKey: "gm" });
    const { server: s1, baseUrl: url1 } = serve(world1);
    servers.push(s1);
    const a = new GameClient(url1, await authToken(world1.game, { hostKey: "gm" }));
    await a.open();
    a.post("hold the line");
    await waitFor(() => a.chats().some((e) => e.text === "hold the line"));
    a.close();
    s1.stop(true);
    servers = [];

    // Reboot from the SAME store — the kill/restart.
    const world2 = await WorldRooms.boot(store, { hostKey: "gm" });
    const { server: s2, baseUrl: url2 } = serve(world2);
    servers.push(s2);
    const c = new GameClient(url2, await authToken(world2.game, { slotId: "nomad" }));
    await c.open();
    // The welcome tail carries the surviving chat line (plus any join/leave system noise).
    const chat = c.welcomeFeed!.filter((e) => e.kind === "chat") as ChatFeedEntry[];
    expect(chat.some((e) => e.text === "hold the line" && e.authorSlotId === "gm")).toBe(true);
    c.close();
  });

  test("the welcome feed is bounded to FEED_TAIL_CAP on a fresh join", async () => {
    const overflow: FeedEntry[] = Array.from({ length: FEED_TAIL_CAP + 25 }, (_, i) => ({
      kind: "chat" as const,
      id: `seed-${i}`,
      authorSlotId: "gm",
      ts: i,
      text: `line ${i}`,
    }));
    const world = await WorldRooms.boot(freshStore({ feed: overflow }), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const c = new GameClient(baseUrl, await authToken(world.game, { slotId: "nomad" }));
    await c.open();
    expect(c.welcomeFeed!.length).toBe(FEED_TAIL_CAP);
    // It's the NEWEST tail (the last seeded line is present; the oldest dropped).
    const texts = new Set(c.welcomeFeed!.map((e) => (e.kind === "chat" ? e.text : "")));
    expect(texts.has(`line ${FEED_TAIL_CAP + 24}`)).toBe(true);
    expect(texts.has("line 0")).toBe(false);
    c.close();
  });

  test("CLI-first: `lvtt chat post` lands and `lvtt chat tail` reads it back", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const post = await runChat(parseArgs(["chat", "post", "rolling initiative"]), true, {
      LVTT_SERVER: baseUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(post).toBe(0);

    const tail = await runChat(parseArgs(["chat", "tail"]), true, {
      LVTT_SERVER: baseUrl,
      LVTT_HOST_KEY: "gm",
    });
    expect(tail).toBe(0);

    const chat = world.game.feedSnapshot().filter((e) => e.kind === "chat") as ChatFeedEntry[];
    expect(chat.some((e) => e.text === "rolling initiative" && e.authorSlotId === "gm")).toBe(true);
  });
});

describe("chat-and-activity-log Phase 2 — /roll dice cards over real ws", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("A's /roll broadcasts the recorded draws to ALL clients (deterministic via scriptedDiceSource)", async () => {
    // Inject a SCRIPTED dice source through boot so the roll is reproducible: 4d6 → 5,2,6,4,
    // keep highest 3 (5,6,4 = 15), +1 = 16.
    const world = await WorldRooms.boot(freshStore(), {
      hostKey: "gm",
      gameDice: scriptedDiceSource([5, 2, 6, 4]),
    });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();
    const b = new GameClient(baseUrl, await authToken(world.game, { slotId: "nomad" }));
    await b.open();

    a.post("/roll 4d6kh3+1");

    await waitFor(() => b.rolls().length > 0);
    const card = b.rolls()[0]!;
    expect(card.authorSlotId).toBe("gm"); // server-stamped author
    expect(card.notation).toBe("4d6kh3+1");
    // One group per dice term; the flat `+1` is folded into `total`, not a group.
    expect(card.groups).toEqual([
      {
        sides: 6, // the pool die size, for the dice overlay's mesh choice
        draws: [5, 2, 6, 4], // the recorded draws, broadcast verbatim
        kept: [true, false, true, true],
        sign: 1,
      },
    ]);
    expect(card.total).toBe(16);

    // A saw the identical entry (same id) — one broadcast to every client.
    await waitFor(() => a.rolls().length > 0);
    expect(a.rolls()[0]!.id).toBe(card.id);

    a.close();
    b.close();
  });

  test("a COMPOUND /roll crosses the wire as one group per pool, mixed die sizes intact", async () => {
    // `1d20 + 2d6` over the real socket: the d20 draws first (14), then the d6 pool (3,5).
    // 14 + 3 + 5 = 22. The two pools have DIFFERENT die sizes — the thing a single scalar
    // `sides` could not express, and what the overlay needs to pick one d20 mesh + two d6 meshes.
    const world = await WorldRooms.boot(freshStore(), {
      hostKey: "gm",
      gameDice: scriptedDiceSource([14, 3, 5]),
    });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/roll 1d20 + 2d6");

    await waitFor(() => a.rolls().length > 0);
    const card = a.rolls()[0]!;
    expect(card.notation).toBe("1d20+2d6");
    expect(card.groups).toEqual([
      { sides: 20, draws: [14], kept: [true], sign: 1 },
      { sides: 6, draws: [3, 5], kept: [true, true], sign: 1 },
    ]);
    expect(card.total).toBe(22);

    a.close();
  });
});

describe("kiss-emote Phase 1 — /kiss dispatch over real ws", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("/kiss <target> appends one emote entry with target set, server-stamped author", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/kiss Sam");

    await waitFor(() => a.emotes().length > 0);
    const entry = a.emotes()[0]!;
    expect(entry.kind).toBe("emote");
    expect(entry.emote).toBe("kiss");
    expect(entry.target).toBe("Sam");
    expect(entry.authorSlotId).toBe("gm"); // the socket-bound slot, not client-asserted
    expect(a.chats().length).toBe(0); // never falls through to a plain chat line

    a.close();
  });

  test("/kiss with no argument appends the no-target form (target undefined)", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/kiss");

    await waitFor(() => a.emotes().length > 0);
    expect(a.emotes()[0]!.target).toBeUndefined();

    a.close();
  });

  test("/kiss followed by ONLY whitespace is the no-target form, not dropped (postChat's empty-post silent drop must not swallow it)", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/kiss    ");

    await waitFor(() => a.emotes().length > 0);
    expect(a.emotes()[0]!.target).toBeUndefined();

    a.close();
  });

  test("/KISS sam — case-insensitive, matching /roll's discipline", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/KISS sam");

    await waitFor(() => a.emotes().length > 0);
    expect(a.emotes()[0]!.target).toBe("sam");

    a.close();
  });

  test("/kisses nobody stays plain chat — the word-boundary case a loose regex would break", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    a.post("/kisses nobody");

    // Positive witness: a chat entry with the literal text actually arrives — not merely
    // "no emote appeared" (which would also be true if the post silently vanished).
    await waitFor(() => a.chats().some((e) => e.text === "/kisses nobody"));
    expect(a.emotes().length).toBe(0);

    a.close();
  });

  test("a target over 80 chars is truncated to 80", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    const longTarget = "x".repeat(100);
    a.post(`/kiss ${longTarget}`);

    await waitFor(() => a.emotes().length > 0);
    const entry = a.emotes()[0]!;
    expect(entry.target).toBe("x".repeat(80));
    expect(entry.target!.length).toBe(80);

    a.close();
  });

  test("everyone connected receives the broadcast, persisted like chat (not the private roll_error path)", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();
    const b = new GameClient(baseUrl, await authToken(world.game, { slotId: "nomad" }));
    await b.open();

    a.post("/kiss Sam");

    await waitFor(() => b.emotes().length > 0); // broadcast to every connected socket, not author-only
    expect(b.emotes()[0]!.target).toBe("Sam");
    expect(world.game.feedSnapshot().some((e) => e.kind === "emote")).toBe(true); // persisted

    a.close();
    b.close();
  });
});

describe("wire-bounds-caps — MAX_CHAT_TEXT_LENGTH over real ws", () => {
  let servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(() => {
    for (const s of servers) s.stop(true);
    servers = [];
  });

  test("POSITIVE CONTROL: a post at exactly MAX_CHAT_TEXT_LENGTH is broadcast and persisted", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();

    const atCap = "x".repeat(MAX_CHAT_TEXT_LENGTH);
    a.post(atCap);

    await waitFor(() => a.chats().some((e) => e.text === atCap));
    expect(world.game.feedSnapshot().some((e) => e.kind === "chat" && e.text === atCap)).toBe(true);
    expect(a.system().some((e) => e.event === "refused")).toBe(false); // no refusal — the cap must not bite a legitimate post

    a.close();
  });

  test("a post at MAX_CHAT_TEXT_LENGTH + 1 is refused: no chat entry broadcast or persisted, and the author alone is told why", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const a = new GameClient(baseUrl, await authToken(world.game, { hostKey: "gm" }));
    await a.open();
    const b = new GameClient(baseUrl, await authToken(world.game, { slotId: "nomad" }));
    await b.open();

    const overCap = "x".repeat(MAX_CHAT_TEXT_LENGTH + 1);
    a.post(overCap);

    // The author is told why, on the private refusal channel.
    await waitFor(() => a.system().some((e) => e.event === "refused"));
    const refusal = a.system().find((e) => e.event === "refused")!;
    expect(refusal.text).toContain(String(MAX_CHAT_TEXT_LENGTH));

    // No chat entry ever arrives, broadcast or persisted — give the (non-)event a moment to
    // have shown up, since a `waitFor` can't observe an absence directly.
    await new Promise((r) => setTimeout(r, 50));
    expect(a.chats().length).toBe(0);
    expect(world.game.feedSnapshot().some((e) => e.kind === "chat")).toBe(false);

    // The refusal is PRIVATE: a second connected client never receives it.
    expect(b.system().some((e) => e.event === "refused")).toBe(false);
    expect(b.chats().length).toBe(0);

    a.close();
    b.close();
  });

  test("CLI: `lvtt chat post` over the cap surfaces the server's own refusal text, not a timeout", async () => {
    // The regression: the CLI's `chat_appended` matcher only recognized a confirmed chat entry,
    // so a private "refused" system entry matched nothing, burned the full 5s hard timeout, and
    // surfaced a misleading "server did not confirm" instead of the server's real explanation.
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm" });
    const { server, baseUrl } = serve(world);
    servers.push(server);

    const overCap = "x".repeat(MAX_CHAT_TEXT_LENGTH + 1);

    let err = "";
    const origErr = console.error;
    console.error = (...a: unknown[]) => {
      err += a.join(" ") + "\n";
    };
    let code: number;
    try {
      code = await runChat(parseArgs(["chat", "post", overCap]), true, {
        LVTT_SERVER: baseUrl,
        LVTT_HOST_KEY: "gm",
      });
    } finally {
      console.error = origErr;
    }

    // A refusal IS a failure (never exit 0) — but it must be reported as the server's own
    // refusal, distinctly from BOTH the generic "did not confirm" no-op message and a genuine
    // transport timeout (a real "no response at all" still has to report as a timeout).
    expect(code).toBe(EXIT.failed);
    expect(err).toContain(String(MAX_CHAT_TEXT_LENGTH));
    expect(err).not.toContain("did not confirm");
    expect(err).not.toContain("timed out");

    // Nothing was appended to the durable feed — the refusal is a rejection, not a truncation.
    expect(world.game.feedSnapshot().some((e) => e.kind === "chat")).toBe(false);
  });
});

// player-credential Phase 2.1/2.4: `resolveCredential` runs before `runChatOnce` opens
// anything, so a malformed --as/--host-key combination is a usage error even against an
// unreachable server (no live backend needed for this test).
describe("runChat — a malformed --as/--host-key combination is a usage error, never a transport error", () => {
  test("--as and --host-key together -> EXIT.usage (2), before any connection is attempted", async () => {
    const code = await runChat(
      parseArgs(["chat", "tail", "--as", "alice", "--host-key", "gm", "--server", "ws://localhost:1"]),
      true,
      {},
    );
    expect(code).toBe(EXIT.usage);
  });
});
