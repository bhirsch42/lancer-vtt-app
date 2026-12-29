/**
 * `GameRoom` unit tests, driven directly through the room's minimal `GameRoomSocket` (no ws).
 * Credential verify + token issuance lives in {@link GameRoom.authenticate} (the shared
 * REST-login + ws path), so the **credential matrix** (password gate, host key, bootstrap,
 * unknown slot/token, missing creds) is asserted against `authenticate`, while the **ws bind**
 * is asserted against the **token-only** {@link GameRoom.hello} — fed a token minted by
 * `authenticate` (the two-step login: REST mints, ws presents). The real-ws round-trip lives in
 * `frontend/src/lib/game/remoteGame.integration.test.ts`.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { GameRegistry, emptyRoster, emptyViewState, type CapturedWorld } from "@lancer-vtt/domain";
import { scriptedDiceSource, type DiceSource } from "@lancer-vtt/rules";
import { decode, type GameServerMessage } from "@lancer-vtt/shared";
import { GameRoom, type WorldLifecycleIO } from "./gameRoom";
import { hashPassword, verifyPassword } from "./passwords";

/** A test socket that records what it was sent and whether it was closed (kicked). */
class FakeSocket {
  readonly messages: GameServerMessage[] = [];
  closed = false;
  send(data: string): void {
    this.messages.push(decode<GameServerMessage>(data));
  }
  close(): void {
    this.closed = true;
  }
  /** The last message of a given type (or undefined). */
  last<T extends GameServerMessage["type"]>(type: T): Extract<GameServerMessage, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i]!.type === type) return this.messages[i] as Extract<GameServerMessage, { type: T }>;
    }
    return undefined;
  }
}

/** Build a Game room with the given slots + optional password hash (+ optional scripted dice for `/roll`). */
function room(opts: { slots: Array<{ id: string; name: string; role: "gm" | "player" }>; passwordHash?: string | null; hostKey?: string; diceSource?: DiceSource }): GameRoom {
  const reg = GameRegistry.empty();
  const history = reg.the();
  for (const s of opts.slots) {
    history.applyCommand({ type: "define_slot", actorId: "setup", slotId: s.id, name: s.name, role: s.role }, "setup");
  }
  if (opts.passwordHash !== undefined && opts.passwordHash !== null) {
    history.applyCommand({ type: "set_room_password", actorId: "setup", passwordHash: opts.passwordHash }, "setup");
  }
  return new GameRoom({ history, hostKey: opts.hostKey ?? "gm", verifyPassword, hashPassword, diceSource: opts.diceSource });
}

/** The REST-login step: authenticate a credential and return the minted reclaim token. */
async function tokenFor(
  r: GameRoom,
  credential: { token?: string; hostKey?: string; slotId?: string; password?: string },
): Promise<string> {
  const auth = await r.authenticate(credential);
  if (!auth.ok) throw new Error(`tokenFor: authenticate failed: ${auth.error}`);
  return auth.value.token;
}

describe("GameRoom — slot list", () => {
  test("advertises slots, taken-ness, and password-required (never the hash)", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }], passwordHash: await hashPassword("hunter2") });
    let list = r.slotList();
    expect(list.passwordRequired).toBe(true);
    expect(list.slots.map((s) => s.id)).toEqual(["gm", "p1"]);
    expect(list.slots.every((s) => !s.taken)).toBe(true);
    expect(JSON.stringify(list)).not.toContain("hunter2");
    expect(JSON.stringify(list)).not.toContain("$argon");

    // After p1 joins (token-only ws hello), the list shows it taken.
    await r.hello(new FakeSocket(), { token: await tokenFor(r, { slotId: "p1", password: "hunter2" }) });
    list = r.slotList();
    expect(list.slots.find((s) => s.id === "p1")!.taken).toBe(true);
  });
});

describe("GameRoom.authenticate — password gate (Story F: wrong password rejected)", () => {
  test("rejects a wrong password; accepts the right one", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }], passwordHash: await hashPassword("hunter2") });

    expect(await r.authenticate({ slotId: "p1", password: "nope" })).toEqual({ ok: false, error: "bad_password" });
    expect((await r.authenticate({ slotId: "p1", password: "hunter2" })).ok).toBe(true);
  });

  test("a no-password room admits a slot pick with no password", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    expect((await r.authenticate({ slotId: "p1" })).ok).toBe(true);
  });
});

describe("GameRoom.authenticate — credential resolution", () => {
  test("a fresh player slot-pick resolves with reclaim:false (the ws bind owns presence, not a lock here)", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    const out = await r.authenticate({ slotId: "p1" });
    expect(out.ok).toBe(true);
    expect((out as { value: { reclaim: boolean } }).value.reclaim).toBe(false);
  });

  test("unknown slot / unknown token / missing creds are rejected", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    expect(await r.authenticate({ slotId: "ghost" })).toEqual({ ok: false, error: "unknown_slot" });
    expect(await r.authenticate({ token: "garbage" })).toEqual({ ok: false, error: "bad_token" });
    expect(await r.authenticate({})).toEqual({ ok: false, error: "missing_credentials" });
  });
});

describe("GameRoom.hello — token-only bind (Story A: reconnect reclaims + kicks stale)", () => {
  test("a token binds the slot; a second socket with it reclaims the slot and kicks the stale socket", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });

    // Mint the slot's token (REST-login), then bind a socket with the token-only hello.
    const token = await tokenFor(r, { slotId: "p1" });
    const sock1 = new FakeSocket();
    const join1 = await r.hello(sock1, { token });
    expect(join1.ok).toBe(true);
    expect((join1 as { value: { token: string } }).value.token).toBe(token);
    expect(sock1.last("game_welcome")!.token).toBe(token);
    expect(sock1.last("game_welcome")!.slotId).toBe("p1");

    // Reconnect on a new socket presenting the same token: reclaim, same slot + token.
    const sock2 = new FakeSocket();
    const join2 = await r.hello(sock2, { token });
    expect(join2.ok).toBe(true);
    expect((join2 as { value: { slot: { id: string } } }).value.slot.id).toBe("p1");
    expect((join2 as { value: { token: string } }).value.token).toBe(token); // same token echoed back
    expect(sock2.last("game_welcome")!.token).toBe(token);

    // The stale socket was kicked (sent game_kicked, then closed).
    expect(sock1.last("game_kicked")).toBeDefined();
    expect(sock1.closed).toBe(true);

    // Single clear presence: only one live connection holds the slot — the lock is a kick,
    // not a `slot_taken` reject, because the ws path is token-only.
    expect(r.connectedSlotIds()).toEqual(["p1"]);
  });

  test("a tool hello (the CLI) rides beside the slot's holder: no eviction, no presence, and it gets the slot's replies", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }] });
    const token = await tokenFor(r, { hostKey: "gm" });
    const browser = new FakeSocket();
    await r.hello(browser, { token });
    const cli = new FakeSocket();
    expect((await r.hello(cli, { token, tool: true })).ok).toBe(true);
    expect(cli.last("game_welcome")!.slotId).toBe("gm");
    // The holder keeps its slot.
    expect(browser.last("game_kicked")).toBeUndefined();
    expect(browser.closed).toBe(false);
    expect(r.connectedSlotIds()).toEqual(["gm"]);

    // A command from the tool reaches both (the broadcast), and the tool gets its undo state.
    const changesBefore = browser.messages.filter((m) => m.type === "game_change").length;
    await r.handle("gm", { type: "game_command", actorId: "gm", command: { type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: "e1" } } });
    expect(browser.messages.filter((m) => m.type === "game_change").length).toBe(changesBefore + 1);
    expect((cli.last("game_change")!.state as { tableScene: unknown }).tableScene).toEqual({ kind: "encounter", encounterId: "e1" });
    expect(cli.last("game_undo_state")!.canUndo).toBe(true);

    // The tool leaving changes no presence.
    r.leave("gm", cli);
    expect(r.connectedSlotIds()).toEqual(["gm"]);
  });

  test("an unknown token is rejected at the ws hello", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    expect(await r.hello(new FakeSocket(), { token: "garbage" })).toEqual({ ok: false, error: "bad_token" });
  });

  test("the slot's view-state is (re-)sent on join", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    // The GM banners p1's client — set directly here rather than through a directive.
    const reg = (r as unknown as { history: { applyCommand: (c: unknown, a: string) => void } }).history;
    reg.applyCommand({ type: "set_slot_view", actorId: "gm", slotId: "p1", viewState: { activeBanner: { text: "Hold.", tone: "narration" } } }, "gm");

    const sock = new FakeSocket();
    await r.hello(sock, { token: await tokenFor(r, { slotId: "p1" }) });
    expect(sock.last("game_welcome")!.viewState).toEqual({ activeBanner: { text: "Hold.", tone: "narration" } });
  });
});

describe("GameRoom.authenticate — GM host key (Decision 2: operator path)", () => {
  test("a matching host key resolves the gm slot; a wrong one is rejected", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }], hostKey: "s3cret" });

    expect(await r.authenticate({ hostKey: "wrong" })).toEqual({ ok: false, error: "bad_host_key" });

    const out = await r.authenticate({ hostKey: "s3cret" });
    expect(out.ok).toBe(true);
    expect((out as { value: { slot: { id: string; role: string } } }).value.slot).toMatchObject({ id: "gm", role: "gm" });
  });

  test("slot-less game: the GM host key bootstraps a gm slot (decisions/0011 carve-out, the no-world dev path)", async () => {
    // A fresh in-memory game (LVTT_WORLD unset) starts with zero slots. A hard
    // "no gm slot ⇒ reject" would brick the very first GM login; instead the host
    // key defines the canonical `gm` slot on the fly and resolves to it.
    const r = room({ slots: [], hostKey: "s3cret" });
    expect(r.slotList().slots).toEqual([]);

    const out = await r.authenticate({ hostKey: "s3cret" });
    expect(out.ok).toBe(true);
    expect((out as { value: { slot: { id: string; role: string } } }).value.slot).toMatchObject({ id: "gm", role: "gm" });
    // The bootstrap is durable: the gm slot now exists in the game's slot table.
    expect(r.slotList().slots.map((s) => s.id)).toEqual(["gm"]);

    // A wrong host key into a slot-less game is still rejected (no bootstrap).
    const r2 = room({ slots: [], hostKey: "s3cret" });
    expect(await r2.authenticate({ hostKey: "wrong" })).toEqual({ ok: false, error: "bad_host_key" });
    expect(r2.slotList().slots).toEqual([]);
  });

  test("the bootstrap fires only while slot-less: a game with non-gm slots but no gm slot still rejects the host key", async () => {
    // The carve-out engages only when the slot table is empty. A game that has defined slots
    // (but no `gm` one) does NOT get a gm slot invented — the host key resolves nothing and is
    // rejected.
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }], hostKey: "s3cret" });
    expect(await r.authenticate({ hostKey: "s3cret" })).toEqual({ ok: false, error: "unknown_slot" });
    expect(r.slotList().slots.map((s) => s.id)).toEqual(["p1"]);
  });
});

describe("GameRoom — GM directives (Increment 6, Decision 7)", () => {
  /** Join the gm + two player slots (two-step: mint token, then token-only hello). */
  async function joined() {
    const r = room({ slots: [
      { id: "gm", name: "GM", role: "gm" },
      { id: "alice", name: "Alice", role: "player" },
      { id: "bob", name: "Bob", role: "player" },
    ] });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const bob = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(alice, { token: await tokenFor(r, { slotId: "alice" }) });
    await r.hello(bob, { token: await tokenFor(r, { slotId: "bob" }) });
    return { r, gm, alice, bob };
  }

  test("GM-only gate: a PLAYER's directive is refused privately, not applied, not routed to anyone else (player-refusal-feedback Phase 2)", async () => {
    const { r, alice, bob } = await joined();
    const bobBefore = bob.messages.length;
    // Alice (a player) tries to fire both a standing and an ephemeral directive.
    await r.handle("alice", { type: "game_set_view", target: "all", activeBanner: { text: "hijacked" } });
    r.handle("alice", { type: "game_fx", target: "all", directive: { type: "glitch" } });
    // Nothing was applied (view-state unchanged) and nothing routed to Bob (a different slot).
    expect(r.state.slots["bob"]!.viewState.activeBanner).toBeNull();
    expect(bob.messages.length).toBe(bobBefore);
    // Alice herself gets a private refused line per gate — table English, never the raw wire name.
    const refusals = alice.messages
      .filter((m): m is Extract<GameServerMessage, { type: "chat_appended" }> => m.type === "chat_appended")
      .map((m) => m.entry)
      .filter((e): e is Extract<typeof e, { kind: "system" }> => e.kind === "system" && e.event === "refused");
    expect(refusals.map((e) => e.text)).toEqual([
      "Refused — set the view is GM-only",
      "Refused — trigger effects is GM-only",
    ]);
  });

  test("banner (standing): persists the banner and its tone, live-pushes to targets, re-sends on rejoin (Story E core)", async () => {
    const { r, alice, bob } = await joined();
    const banner = { text: "Reactor breach.", tone: "alert" as const };
    // GM banners ALL players with an ALERT.
    await r.handle("gm", { type: "game_set_view", target: "all", activeBanner: banner });

    // Persisted into the durable GameState for every slot, tone included.
    expect(r.state.slots["alice"]!.viewState.activeBanner).toEqual(banner);
    expect(r.state.slots["bob"]!.viewState.activeBanner).toEqual(banner);
    // Live-pushed to the connected targets.
    expect(alice.last("game_view")!.viewState).toEqual({ activeBanner: banner });
    expect(bob.last("game_view")!.viewState).toEqual({ activeBanner: banner });

    // RE-SENT ON RECONNECT: a fresh socket reclaiming alice's slot via her token gets the
    // same banner in the same tone (the durable half of the directive split).
    const token = r.tokenSnapshot()["alice"]!;
    const rejoin = new FakeSocket();
    await r.hello(rejoin, { token });
    expect(rejoin.last("game_welcome")!.viewState).toEqual({ activeBanner: banner });
  });

  test("banner (standing): a single-slot target pins only that slot's banner", async () => {
    const { r, alice, bob } = await joined();
    await r.handle("gm", { type: "game_set_view", target: { slotIds: ["alice"] }, activeBanner: { text: "The vault opens." } });
    // Only alice's banner is set.
    expect(r.state.slots["alice"]!.viewState.activeBanner).toEqual({ text: "The vault opens." });
    expect(r.state.slots["bob"]!.viewState.activeBanner).toBeNull();
    expect(alice.last("game_view")!.viewState).toEqual({ activeBanner: { text: "The vault opens." } });
    // Bob got no game_view push (not targeted).
    expect(bob.last("game_view")).toBeUndefined();
  });

  test("glitch (ephemeral): routes to targets, is NOT persisted, and is NOT replayed on rejoin", async () => {
    const { r, alice, bob } = await joined();
    // Target only alice.
    r.handle("gm", { type: "game_fx", target: { slotIds: ["alice"] }, directive: { type: "glitch" } });
    // Alice got the fx; bob did not (targeting).
    expect(alice.last("game_fx_event")!.directive).toEqual({ type: "glitch" });
    expect(bob.last("game_fx_event")).toBeUndefined();
    // NOT persisted — no view-state change anywhere.
    expect(r.state.slots["alice"]!.viewState).toEqual({ activeBanner: null });

    // NOT replayed: a fresh socket reclaiming alice's slot receives a welcome with
    // NO fx event (the ephemeral channel leaves no durable trace).
    const token = r.tokenSnapshot()["alice"]!;
    const rejoin = new FakeSocket();
    await r.hello(rejoin, { token });
    expect(rejoin.last("game_fx_event")).toBeUndefined();
    expect(rejoin.last("game_welcome")!.viewState).toEqual({ activeBanner: null });
  });

  test("fx target all reaches every connected client; a generic type rides through unchanged", async () => {
    const { r, gm, alice, bob } = await joined();
    r.handle("gm", { type: "game_fx", target: "all", directive: { type: "shake", payload: { intensity: 3 } } });
    // Every connected socket (incl. the GM) receives the generic envelope verbatim.
    for (const s of [gm, alice, bob]) {
      expect(s.last("game_fx_event")!.directive).toEqual({ type: "shake", payload: { intensity: 3 } });
    }
  });
});

describe("GameRoom — leave releases the slot", () => {
  test("after leave, the slot is free to claim again", async () => {
    const r = room({ slots: [{ id: "p1", name: "Alice", role: "player" }] });
    const token = await tokenFor(r, { slotId: "p1" });
    const sock = new FakeSocket();
    await r.hello(sock, { token });
    expect(r.connectedSlotIds()).toEqual(["p1"]);

    r.leave("p1", sock);
    expect(r.connectedSlotIds()).toEqual([]);
    // Free again — the same token reclaims it cleanly.
    expect((await r.hello(new FakeSocket(), { token })).ok).toBe(true);
  });
});

describe("GameRoom — chat & activity feed (chat-and-activity-log, Decision 0040)", () => {
  test("a chat_post is server-stamped with the bound slot, appended, and broadcast to all", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }] });
    const gm = new FakeSocket();
    const p1 = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(p1, { token: await tokenFor(r, { slotId: "p1" }) });

    await r.handle("p1", { type: "chat_post", text: "  hello lance  " });

    // The author is the BOUND slot (p1), never client-asserted; text is trimmed.
    const appended = p1.last("chat_appended")!;
    expect(appended.entry.kind).toBe("chat");
    expect(appended.entry.authorSlotId).toBe("p1");
    if (appended.entry.kind === "chat") expect(appended.entry.text).toBe("hello lance");
    // It broadcast to every connection (the GM saw it too).
    expect(gm.last("chat_appended")!.entry.id).toBe(appended.entry.id);
    // And it landed in the persisted tail.
    expect(r.feedSnapshot().some((e) => e.kind === "chat" && e.text === "hello lance")).toBe(true);
  });

  test("an empty / whitespace-only post is a silent no-op (no entry, no broadcast)", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }] });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    const beforeFeed = r.feedSnapshot().length;
    const beforeBroadcasts = gm.messages.filter((m) => m.type === "chat_appended").length;
    await r.handle("gm", { type: "chat_post", text: "   " });
    expect(r.feedSnapshot().length).toBe(beforeFeed); // no entry appended
    // No new broadcast (the only prior chat_appended is the GM's own join system event).
    expect(gm.messages.filter((m) => m.type === "chat_appended").length).toBe(beforeBroadcasts);
  });

  test("join + leave emit system events into the feed", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }] });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    const p1Socket = new FakeSocket();
    await r.hello(p1Socket, { token: await tokenFor(r, { slotId: "p1" }) });
    r.leave("p1", p1Socket);

    const sys = r.feedSnapshot().filter((e) => e.kind === "system");
    expect(sys.some((e) => e.kind === "system" && e.event === "join" && e.authorSlotId === "p1")).toBe(true);
    expect(sys.some((e) => e.kind === "system" && e.event === "leave" && e.authorSlotId === "p1")).toBe(true);
  });

  test("the welcome carries the bounded feed tail seeded from the world folder", async () => {
    const reg = GameRegistry.empty();
    const history = reg.the();
    history.applyCommand({ type: "define_slot", actorId: "s", slotId: "gm", name: "GM", role: "gm" }, "s");
    const seeded = new GameRoom({
      history,
      hostKey: "gm",
      verifyPassword,
      hashPassword,
      initialFeed: [{ kind: "chat", id: "x", authorSlotId: "gm", ts: 1, text: "earlier" }],
    });
    const gm = new FakeSocket();
    await seeded.hello(gm, { token: await tokenFor(seeded, { hostKey: "gm" }) });
    expect(gm.last("game_welcome")!.feed.some((e) => e.kind === "chat" && e.text === "earlier")).toBe(true);
  });
});

/**
 * Clients judge a live feed entry fresh iff its `ts` is strictly greater than the highest `ts` they
 * have already seen — that is what keeps a `game_welcome` backfill silent (`emoteFreshness.ts`,
 * `dice/feedFreshness.ts`). So the room must broadcast entries in strictly increasing `ts` order,
 * or a live `/kiss` renders on every client and sounds on none.
 */
describe("GameRoom — feed broadcast order (client-mid-session-rewelcome)", () => {
  afterEach(() => {
    // Undo any `Date.now` pin from a test below.
    (Date.now as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  /** A persist hook whose writes finish only when the test says so, in whatever order it picks. */
  function gatedPersist() {
    const pending: Array<{ entry: import("@lancer-vtt/shared").FeedEntry; finish: () => void }> = [];
    const hook = (entry: import("@lancer-vtt/shared").FeedEntry) =>
      new Promise<void>((resolve) => {
        pending.push({ entry, finish: resolve });
      });
    return { pending, hook };
  }

  const broadcastEntries = (s: FakeSocket) =>
    s.messages.filter((m): m is Extract<GameServerMessage, { type: "chat_appended" }> => m.type === "chat_appended").map((m) => m.entry);

  test("a /kiss whose persist finishes after a later entry's still broadcasts first, and fresh", async () => {
    const reg = GameRegistry.empty();
    const history = reg.the();
    history.applyCommand({ type: "define_slot", actorId: "s", slotId: "gm", name: "GM", role: "gm" }, "s");
    history.applyCommand({ type: "define_slot", actorId: "s", slotId: "p1", name: "Alice", role: "player" }, "s");
    const persist = gatedPersist();
    const r = new GameRoom({ history, hostKey: "gm", verifyPassword, hashPassword, appendFeed: persist.hook });
    const gm = new FakeSocket();
    const p1 = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(p1, { token: await tokenFor(r, { slotId: "p1" }) });
    // Drain the two join events so the race below starts from a quiet feed.
    while (persist.pending.length > 0) {
      persist.pending.shift()!.finish();
      await Bun.sleep(0);
    }
    const before = broadcastEntries(gm).length;

    const kiss = r.handle("p1", { type: "chat_post", text: "/kiss Sam" });
    await Bun.sleep(2); // a later wall-clock stamp for the next entry
    const system = r.emitSystemEvent({ event: "leave", text: "someone dropped" });
    await Bun.sleep(0);
    // The later entry's write finishes first (a slower disk write for the kiss).
    persist.pending.at(-1)!.finish();
    await Bun.sleep(0);
    for (const p of persist.pending) p.finish();
    await Promise.all([kiss, system]);
    await Bun.sleep(0);

    const live = broadcastEntries(gm).slice(before);
    expect(live.map((e) => e.kind)).toEqual(["emote", "system"]);
    // What the client's freshness rule sees: every live entry newer than the one before it.
    for (let i = 1; i < live.length; i++) expect(live[i]!.ts).toBeGreaterThan(live[i - 1]!.ts);
    // And the disk saw the same order, one write at a time.
    expect(persist.pending.map((p) => p.entry.kind)).toEqual(["emote", "system"]);
  });

  test("entries stamped in the same millisecond still broadcast with strictly increasing ts", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }] });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(new FakeSocket(), { token: await tokenFor(r, { slotId: "p1" }) });
    spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    const before = broadcastEntries(gm).length;

    await r.handle("gm", { type: "chat_post", text: "incoming" });
    await r.handle("p1", { type: "chat_post", text: "/kiss Sam" });

    const [chat, kiss] = broadcastEntries(gm).slice(before);
    expect(kiss!.kind).toBe("emote");
    expect(kiss!.ts).toBeGreaterThan(chat!.ts);
  });
});

describe("GameRoom — /roll dice cards (chat-and-activity-log, Phase 2)", () => {
  test("/roll parses, rolls via the injected dice source, and broadcasts a roll card to ALL clients", async () => {
    // Scripted draws make the card deterministic: 4d6 → 1,6,4,3, keep highest 3 = 13, +2 = 15.
    const r = room({
      slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }],
      diceSource: scriptedDiceSource([1, 6, 4, 3]),
    });
    const gm = new FakeSocket();
    const p1 = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(p1, { token: await tokenFor(r, { slotId: "p1" }) });

    await r.handle("p1", { type: "chat_post", text: "/roll 4d6kh3+2" });

    const card = p1.last("chat_appended")!.entry;
    expect(card.kind).toBe("roll");
    if (card.kind !== "roll") return;
    // Identity is the bound slot, never client-asserted.
    expect(card.authorSlotId).toBe("p1");
    expect(card.notation).toBe("4d6kh3+2");
    // The RECORDED draws are exactly the scripted faces, broadcast to every client.
    expect(card.groups).toEqual([{ sides: 6, draws: [1, 6, 4, 3], kept: [false, true, true, true], sign: 1 }]);
    expect(card.total).toBe(15);
    // Broadcast to all: the GM saw the identical entry.
    expect(gm.last("chat_appended")!.entry.id).toBe(card.id);
    // And it landed in the durable tail.
    expect(r.feedSnapshot().some((e) => e.kind === "roll" && e.id === card.id)).toBe(true);
  });

  test("a `# <label>` suffix names the roll; without one the card carries no label", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }], diceSource: scriptedDiceSource([12, 9]) });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.handle("gm", { type: "chat_post", text: "/roll 1d20+1 #  AGILITY " });
    const labelled = gm.last("chat_appended")!.entry;
    if (labelled.kind !== "roll") throw new Error(`expected a roll card, got ${labelled.kind}`);
    expect(labelled.notation).toBe("1d20+1");
    expect(labelled.total).toBe(13);
    expect(labelled.label).toBe("AGILITY");
    await r.handle("gm", { type: "chat_post", text: "/roll 1d20" });
    const bare = gm.last("chat_appended")!.entry;
    if (bare.kind !== "roll") throw new Error(`expected a roll card, got ${bare.kind}`);
    expect("label" in bare).toBe(false);
  });

  test("the `/r` alias works", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }], diceSource: scriptedDiceSource([20]) });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.handle("gm", { type: "chat_post", text: "/r 1d20+5" });
    const card = gm.last("chat_appended")!.entry;
    expect(card.kind).toBe("roll");
    if (card.kind !== "roll") return;
    expect(card.notation).toBe("1d20+5");
    expect(card.total).toBe(25);
  });

  test("malformed /roll sends a private ephemeral error to the author only — no durable entry, no broadcast to others", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }] });
    const gm = new FakeSocket();
    const p1 = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.hello(p1, { token: await tokenFor(r, { slotId: "p1" }) });
    const beforeFeed = r.feedSnapshot().length;
    const gmBefore = gm.messages.filter((m) => m.type === "chat_appended").length;

    await r.handle("p1", { type: "chat_post", text: "/roll garbage" });

    // The author got a private system error...
    const errEntry = p1.last("chat_appended")!.entry;
    expect(errEntry.kind).toBe("system");
    if (errEntry.kind === "system") expect(errEntry.event).toBe("roll_error");
    // ...but nothing was persisted and nobody else received it.
    expect(r.feedSnapshot().length).toBe(beforeFeed);
    expect(gm.messages.filter((m) => m.type === "chat_appended").length).toBe(gmBefore);
  });

  test("a chat line that merely starts with `/roll...` (no boundary) stays plain chat", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }] });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.handle("gm", { type: "chat_post", text: "/roller coaster" });
    const entry = gm.last("chat_appended")!.entry;
    expect(entry.kind).toBe("chat");
    if (entry.kind === "chat") expect(entry.text).toBe("/roller coaster");
  });
});

describe("GameRoom — reset_world (live-world-reset Phase 2)", () => {
  /** A fake `WorldLifecycleIO` that records calls instead of touching a real world. */
  function fakeWorldIO(): WorldLifecycleIO & { captureCalls: number; restoreCalls: CapturedWorld[] } {
    const captured: CapturedWorld = { roster: emptyRoster(), rooms: {} };
    const io = {
      captureCalls: 0,
      restoreCalls: [] as CapturedWorld[],
      async captureAndWipe() {
        io.captureCalls++;
        return captured;
      },
      async restore(c: CapturedWorld) {
        io.restoreCalls.push(c);
      },
    };
    return io;
  }

  async function joined() {
    const r = room({
      slots: [
        { id: "gm", name: "GM", role: "gm" },
        { id: "alice", name: "Alice", role: "player" },
      ],
    });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    return { r, gm };
  }

  test("no worldIO wired: game_reset_world is a clean no-op rejection (no ack, slots untouched)", async () => {
    const { r, gm } = await joined();
    await r.handle("gm", { type: "game_reset_world" });
    expect(r.state.slots["alice"]).toBeDefined();
    expect(gm.last("game_world_reset")).toBeUndefined();
    expect(gm.last("game_undo_state")).toBeDefined(); // still replies, just unchanged
  });

  test("a PLAYER's game_reset_world is refused (GM-only gate, player-refusal-feedback Phase 2) — nothing applied", async () => {
    const r = room({
      slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Alice", role: "player" }],
    });
    const io = fakeWorldIO();
    r.wireWorldLifecycle(io);
    const p1 = new FakeSocket();
    await r.hello(p1, { token: await tokenFor(r, { slotId: "p1" }) });
    await r.handle("p1", { type: "game_reset_world" });
    expect(io.captureCalls).toBe(0);
    expect(r.state.slots["p1"]).toBeDefined();
    const refusal = p1.messages
      .filter((m): m is Extract<GameServerMessage, { type: "chat_appended" }> => m.type === "chat_appended")
      .map((m) => m.entry)
      .find((e): e is Extract<typeof e, { kind: "system" }> => e.kind === "system" && e.event === "refused");
    expect(refusal?.text).toBe("Refused — reset world is GM-only");
  });

  test("wipes every non-GM slot, preserves the GM slot + name/password, and acks game_world_reset", async () => {
    const { r, gm } = await joined();
    const io = fakeWorldIO();
    r.wireWorldLifecycle(io);

    await r.handle("gm", { type: "game_reset_world" });

    expect(io.captureCalls).toBe(1);
    expect(Object.keys(r.state.slots)).toEqual(["gm"]);
    expect(gm.last("game_world_reset")).toEqual({ type: "game_world_reset" });
    expect(gm.last("game_undo_state")!.canUndo).toBe(true);
  });

  test("game undo restores the world (world_restored ack + worldIO.restore called) and re-adds alice", async () => {
    const { r, gm } = await joined();
    const io = fakeWorldIO();
    r.wireWorldLifecycle(io);
    await r.handle("gm", { type: "game_reset_world" });
    expect(Object.keys(r.state.slots)).toEqual(["gm"]);

    await r.handle("gm", { type: "game_undo", actorId: "gm" });

    expect(Object.keys(r.state.slots).sort()).toEqual(["alice", "gm"]);
    expect(gm.last("game_world_restored")).toEqual({ type: "game_world_restored" });
    expect(io.restoreCalls.length).toBe(1);
  });

  test("game redo re-wipes the world (game_world_reset ack + a second captureAndWipe call)", async () => {
    const { r, gm } = await joined();
    const io = fakeWorldIO();
    r.wireWorldLifecycle(io);
    await r.handle("gm", { type: "game_reset_world" });
    await r.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(io.captureCalls).toBe(1);

    await r.handle("gm", { type: "game_redo", actorId: "gm" });

    expect(Object.keys(r.state.slots)).toEqual(["gm"]);
    expect(gm.last("game_world_reset")).toEqual({ type: "game_world_reset" });
    expect(io.captureCalls).toBe(2); // the forward apply + the redo's re-wipe
  });

  test("reset_world/restore_world are rejected on the generic game_command channel (must use game_reset_world)", async () => {
    const { r, gm } = await joined();
    const io = fakeWorldIO();
    r.wireWorldLifecycle(io);
    const before = gm.messages.length;
    await r.handle("gm", {
      type: "game_command",
      actorId: "gm",
      command: { type: "reset_world", actorId: "gm", captured: { roster: emptyRoster(), rooms: {} } },
    });
    expect(io.captureCalls).toBe(0);
    expect(r.state.slots["alice"]).toBeDefined();
    // Only the (unchanged) undo_state reply — no game_change, no game_world_reset ack.
    expect(gm.messages.length).toBe(before + 1);
    expect(gm.last("game_world_reset")).toBeUndefined();
  });

  // Inverse-only game commands are applied by the room's own undo/redo, never sent: a wire
  // `restore_slot`'s `capturedControl` would reach the encounter rooms exactly as sent.
  const carol = {
    id: "carol",
    name: "Carol",
    role: "player" as const,
    viewState: emptyViewState(),
  };
  const inverseOnly = {
    restore_slot: { type: "restore_slot", actorId: "gm", slot: carol, capturedControl: [] },
    "batched restore_slot": {
      type: "batch",
      commands: [{ type: "restore_slot", actorId: "gm", slot: carol }],
    },
    restore_saved_rulings: { type: "restore_saved_rulings", actorId: "gm", savedRulings: {} },
    restore_room: {
      type: "restore_room",
      actorId: "gm",
      encounterId: "e1",
      captured: { state: {}, log: [] },
      reactivate: false,
    },
    restore_world: {
      type: "restore_world",
      actorId: "gm",
      captured: { roster: emptyRoster(), rooms: {} },
      slots: {},
      tableScene: { kind: "narrative" },
    },
  };
  for (const [name, command] of Object.entries(inverseOnly)) {
    test(`inverse-only ${name} is rejected on the generic game_command channel`, async () => {
      const { r, gm } = await joined();
      const io = fakeWorldIO();
      r.wireWorldLifecycle(io);
      const stateBefore = JSON.stringify(r.state);
      const before = gm.messages.length;
      await r.handle("gm", { type: "game_command", actorId: "gm", command });
      expect(JSON.stringify(r.state)).toBe(stateBefore);
      expect(io.restoreCalls.length).toBe(0);
      // Only the (unchanged) undo_state reply — no game_change broadcast.
      expect(gm.messages.length).toBe(before + 1);
      expect(gm.last("game_undo_state")).toBeDefined();
    });
  }
});

describe("GameRoom — encounter undo line (comms-undo-entry)", () => {
  test("emitUndo appends a durable 'X undid: <action>' system line carrying the struck card ids", async () => {
    const r = room({ slots: [{ id: "gm", name: "GM", role: "gm" }] });
    const gm = new FakeSocket();
    await r.hello(gm, { token: await tokenFor(r, { hostKey: "gm" }) });
    await r.emitUndo({ actorId: "gm", direction: "undo", label: "Carapace's Rifle", resolutionIds: ["res-1"] });
    await r.emitUndo({ actorId: "gm", direction: "redo", label: "Set HP — Drone → 5", resolutionIds: [] });
    const lines = gm.messages.flatMap((m) => (m.type === "chat_appended" && m.entry.kind === "system" && (m.entry.event === "undo" || m.entry.event === "redo") ? [m.entry] : []));
    expect(lines.map((e) => ({ event: e.event, text: e.text, ids: e.undoneResolutionIds, author: e.authorSlotId }))).toEqual([
      { event: "undo", text: "GM undid: Carapace's Rifle", ids: ["res-1"], author: "gm" },
      { event: "redo", text: "GM redid: Set HP — Drone → 5", ids: undefined, author: "gm" },
    ]);
  });
});
