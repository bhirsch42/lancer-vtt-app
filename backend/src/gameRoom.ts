/**
 * The **Game room** — the durable-game login/identity gate,
 * served at `WS_GAME_PATH` (`/ws/game`). It is the fourth state domain's realtime
 * surface, but unlike the roster/encounter rooms (which hand every socket an
 * ephemeral `Pilot-N` id) this room *authenticates* a socket against the GM-defined
 * slots and binds it to a **stable slot id** — the `actorId` that socket then uses
 * on `/ws/roster` and `/ws/encounter`. Identity gets real here.
 *
 * The login is the Foundry/Minecraft handshake: a player picks a named
 * slot from the dropdown + an optional room password; the GM authenticates as the
 * operator with a host/admin key. Slots are **locked**: one live
 * connection per slot, reclaimed on reconnect via a **remembered token** the server
 * issues on first join (the client stores it in localStorage) and matches here on
 * reconnect — reclaiming the slot and **kicking any stale socket** still on it.
 *
 * Mirrors `RosterRoom`'s shape so the same machinery and test harness apply:
 *  - a minimal `RoomSocket` (just `send` + a `close` to evict a kicked socket), so
 *    the integration test drives it directly and the Bun ws handler wires real
 *    sockets into the same authoritative path;
 *  - **connection→actor binding is captured in the handler closure**, never a
 *    `WeakMap<WSContext>` (the CLAUDE.md convention — Hono's Bun adapter may hand a
 *    different `WSContext` per event). The handler closes over `let slotId`.
 *
 * The durable `GameState` lives in the injected `GameHistory`; the **live
 * connections** (slotId → socket) and the **remembered tokens** (slotId → token)
 * are this room's own transport state. Tokens persist through the optional
 * `persistTokens` hook so they survive a clean restart (the world folder).
 */
import {
  GameHistory,
  emptyViewState,
  encounterScene,
  NARRATIVE_SCENE,
  hasInverseOnlyGameCommand,
  sweptControlAssignments,
  type CapturedControlAssignment,
  type CapturedRoom,
  type CapturedWorld,
  type GameCommand,
  type GameEvent,
  type GameState,
  type PublicGameState,
  type ResolutionAbout,
  type Slot,
  type SlotViewState,
  projectGame,
} from "@lancer-vtt/domain";
import {
  PROTOCOL_VERSION,
  FEED_TAIL_CAP,
  MAX_CHAT_TEXT_LENGTH,
  MAX_ROLL_LABEL_LENGTH,
  encode,
  unwrap,
  ok,
  err,
  type Result,
  type GameClientMessage,
  type GameServerMessage,
  type GameRejectReason,
  type SlotListResponse,
  type DirectiveTarget,
  type GameSetViewMessage,
  type GameFxMessage,
  type GameCommandMessage,
  type GameSetPasswordMessage,
  type GameCheckPasswordMessage,
  type GameDeleteRoomMessage,
  type GameDecisionMessage,
  type GameDecisionResolvedMessage,
  type FeedEntry,
  type ChatFeedEntry,
  type SystemFeedEntry,
  type SystemFeedEvent,
  type RollFeedEntry,
  type EmoteFeedEntry,
} from "@lancer-vtt/shared";
import { randomDiceSource, type DiceSource } from "@lancer-vtt/rules";
import { parseDiceNotation, rollNotation } from "./diceNotation";

/**
 * The slot id the host-key bootstrap defines for a slot-less game. `"gm"` is the
 * conventional GM slot id throughout the codebase (tests, CLI scripts, the default host key), so a
 * bootstrapped game lines up with a hand-authored one.
 */
const GM_BOOTSTRAP_SLOT_ID = "gm";

/**
 * The nine `/ws/game` client message types `handle`'s switch (below) gates to the GM only.
 * Derived from the wire union itself via `Exclude`, not a hand-maintained parallel string list —
 * so a tenth gate added to `GameClientMessage` is
 * automatically demanded by {@link GM_ONLY_REFUSAL_VERB}'s `satisfies` below; forgetting to word
 * it is a build failure, not a silently-still-bare `return`. The three excluded members are the
 * non-gated ones: `"game_hello"` (pre-auth, handled at join), `"chat_post"` (any authenticated
 * slot may chat), and `"ping"` (a keepalive, not a gate).
 */
type GmOnlyMessageType = Exclude<GameClientMessage["type"], "game_hello" | "chat_post" | "ping">;

/**
 * Table-English refusal wording, one entry per {@link GmOnlyMessageType} — never the raw wire
 * name ("Refused — delete room is GM-only", not `game_delete_room`). `satisfies
 * Record<GmOnlyMessageType, string>` is what makes this **compile-time total**: adding a tenth
 * gate to the union above without an entry here fails
 * `bun run typecheck`. `game_command`'s entry is the generic fallback; `refuseNonGm`'s
 * `game_command` call site prefers the inner `GameCommand`'s own verb when it's cheaply
 * recognizable (`gameCommandVerb`, below), so a player rarely sees this exact string.
 */
const GM_ONLY_REFUSAL_VERB = {
  game_set_view: "set the view",
  game_fx: "trigger effects",
  game_command: "game administration",
  game_undo: "undo",
  game_redo: "redo",
  game_set_password: "set the room password",
  game_check_password: "check the room password",
  game_delete_room: "delete room",
  game_reset_world: "reset world",
} satisfies Record<GmOnlyMessageType, string>;

/**
 * A best-effort table-English name for a `game_command`'s inner {@link GameCommand} — a player
 * who tried `define_slot` reads "Refused —
 * define a slot is GM-only" rather than the generic `game_command` fallback. `command` is
 * `unknown` on the wire and never trusted before the GM gate runs, so this reads its `type`
 * field defensively only; an unrecognized or malformed payload falls back to the generic verb.
 * Not exhaustive over `GameCommand`: `applyWireCommand` rejects six types after the GM gate has
 * already passed, so they can't reach a refusal anyway — `delete_room`/`reset_world` because they
 * need the driver-side capture their dedicated messages perform, and the inverse-only
 * `restore_slot`/`restore_room`/`restore_world`/`restore_saved_rulings` because only undo/redo
 * applies them. That's a deliberate scope choice, not an oversight, so it stays a plain lookup
 * rather than a `satisfies`-total map.
 */
const GAME_COMMAND_VERB: Partial<Record<GameCommand["type"], string>> = {
  define_slot: "define a slot",
  set_slot_role: "change a slot's role",
  remove_slot: "remove a slot",
  set_slot_view: "set a slot's view",
  set_table_scene: "set the table scene",
  save_ruling: "save a GM ruling",
  delete_saved_ruling: "delete a saved ruling",
};

/** See {@link GAME_COMMAND_VERB}. Falls back to the generic `game_command` verb. */
function gameCommandVerb(command: unknown): string {
  if (typeof command === "object" && command !== null && "type" in command) {
    const type = (command as { type: unknown }).type;
    if (typeof type === "string" && type in GAME_COMMAND_VERB) {
      return GAME_COMMAND_VERB[type as GameCommand["type"]] ?? GM_ONLY_REFUSAL_VERB.game_command;
    }
  }
  return GM_ONLY_REFUSAL_VERB.game_command;
}

/** The minimal connection surface the Game room needs: broadcast + evict-on-kick. */
export type GameRoomSocket = {
  send(data: string): void;
  /** Close the underlying socket (used to evict a kicked stale connection). */
  close(): void;
}

/** Persist the slot→token map through to the world folder. Undefined ⇒ memory-only. */
export type TokensPersist = (tokens: Record<string, string>) => Promise<void>;

/** Mint a fresh, hard-to-guess reclaim token. Not security-grade; "it's just a game". */
function mintToken(): string {
  return crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
}

/**
 * The success payload of an authenticated `game_hello`: the slot the socket is now
 * bound to and its reclaim token. The handler in `index.ts` uses `slot.id` as the
 * connection's `actorId` for the lifetime of the socket.
 */
export type GameJoinResult = {
  slot: Slot;
  token: string;
};

/**
 * The outcome of a `game_hello`: the unified {@link Result} — `ok(GameJoinResult)` on a
 * successful bind, or `err(GameRejectReason)` carrying the typed rejection the client renders.
 */
export type GameJoinOutcome = Result<GameJoinResult, GameRejectReason>;

/**
 * The success payload of {@link GameRoom.authenticate}: the slot the credential
 * resolved to, its (minted-if-absent, persisted) reclaim token, and whether the
 * credential itself *reclaims* the slot. `reclaim` is `true` for a reclaim token or the
 * GM host key, `false` for a fresh player slot-pick. It is a descriptive flag on the
 * auth outcome (asserted in `gameRoom.test.ts`); it does NOT gate a lock — every
 * ws-open binds by **reclaim-by-eviction** regardless, so `bind` always evicts any incumbent.
 */
export type GameAuthResult = {
  slot: Slot;
  token: string;
  reclaim: boolean;
};

/** The outcome of {@link GameRoom.authenticate}: the resolved slot+token, or a typed reject reason. */
export type GameAuthOutcome = Result<GameAuthResult, GameRejectReason>;

/**
 * The **room-lifecycle I/O** the `delete_room`/`restore_room` Game commands need but a
 * pure reducer can't do itself: dropping/recreating an
 * in-memory `EncounterRoom` and its persisted `world/encounters/<id>.{json,log}` files.
 * `WorldRooms.boot` wires this in via {@link GameRoom.wireRoomLifecycle} *after*
 * constructing the encounter rooms + the encounter→feed bridge (which itself needs this
 * `GameRoom` instance) — a plain post-construction setter sidesteps that circular
 * construction order rather than a late-bound closure trick. Undefined (unwired) means
 * `game_delete_room` is a no-op rejection — every non-`WorldRooms.boot` test path
 * (memory-only `GameRoom` fixtures) simply has no encounter rooms to delete.
 */
export type RoomLifecycleIO = {
  /**
   * Capture one encounter room's full raw content (state + forward log) and drop it —
   * both the in-memory room and its persisted files. `null` when `encounterId` names no
   * room at all (nothing to delete — the driver rejects as a no-op, like an unknown-id
   * reducer rejection elsewhere).
   */
  captureAndDrop(encounterId: string): Promise<CapturedRoom | null>;
  /**
   * The mirror image: recreate + persist one encounter room verbatim from a previously
   * captured snapshot (a `delete_room` undo, or a `restore_room` redo of the same).
   */
  restore(encounterId: string, captured: CapturedRoom): Promise<void>;
}

/**
 * The **world-lifecycle I/O** the `reset_world`/`restore_world` Game commands need but a
 * pure reducer can't do itself — the world-scale sibling of
 * {@link RoomLifecycleIO}: wiping the whole roster + every encounter room (in-memory AND
 * persisted), and the mirror-image restore. Wired the same way as `RoomLifecycleIO`
 * (`WorldRooms.boot`, post-construction via {@link GameRoom.wireWorldLifecycle}).
 * Undefined (unwired) means `game_reset_world` is a no-op rejection — every
 * non-`WorldRooms.boot` test path (memory-only `GameRoom` fixtures) simply has no world
 * to reset.
 */
export type WorldLifecycleIO = {
  /**
   * Capture the world's CURRENT roster + every existing encounter room, then wipe them
   * (roster → empty; every room dropped in-memory + its persisted files removed).
   * Always succeeds — a "world" always exists (unlike a specific encounter id), so
   * there is no null/not-found case, unlike {@link RoomLifecycleIO.captureAndDrop}.
   */
  captureAndWipe(): Promise<CapturedWorld>;
  /**
   * The mirror image: restore the roster + every captured room verbatim from a
   * previously captured world snapshot (a `reset_world` undo, or a `restore_world`
   * redo of the same).
   */
  restore(captured: CapturedWorld): Promise<void>;
}

/**
 * The **control-assignment I/O** the `remove_slot` orphan sweep needs but a pure reducer
 * can't do itself: reading and rewriting the
 * `controllerSlotId`/`coControllerSlotIds`/`visibilityGrantSlotIds` fields that live on
 * combatants inside the
 * encounter rooms, which `GameState` cannot see at all. The third seam beside
 * {@link RoomLifecycleIO} and {@link WorldLifecycleIO}, wired the same way
 * (`WorldRooms.boot`, post-construction via {@link GameRoom.wireControlAssignments}) and
 * for the same structural reason — those two handle **one named room** and **the whole
 * world** respectively; this one is the per-combatant read/write across every room that
 * neither of them expresses.
 *
 * Undefined (unwired) means a removal sweeps nothing — every memory-only test fixture has
 * no encounter rooms to sweep in the first place.
 */
export type ControlAssignmentIO = {
  /**
   * Every control assignment naming `slotId`, across every encounter room. A **pure,
   * synchronous read that mutates nothing** — deliberately split from the write below so
   * the driver can capture BEFORE applying `remove_slot` (which the reducer may still
   * reject: an unknown slot, the last GM slot) and leave that rejection a clean no-op.
   * This is the split {@link RoomLifecycleIO.captureAndDrop} doesn't need, because a
   * `delete_room` has no reducer rejection to lose a race with.
   */
  capture(slotId: string): CapturedControlAssignment[];
  /**
   * Write these exact control assignments onto their combatants, persisting and
   * broadcasting each affected room. Both the sweep and its undo go through here — the
   * sweep writes `sweptControlAssignments(captured, slotId)`, the undo writes `captured`
   * verbatim. `actorId` is the GM slot that issued the removal (the forward-log byline).
   */
  write(actorId: string, assignments: readonly CapturedControlAssignment[]): Promise<void>;
}

/**
 * The two things a {@link GameRoom.broadcastChange} call can be caused by, as far as
 * `evictOrphanedConnections` is concerned: `"command"` (the default) is a slot-admin edit —
 * `remove_slot` chief among
 * them — where a slot vanishing from `state.slots` means "this person no longer belongs
 * in this seat," so the sweep evicts. `"world-reset"` is a `reset_world` (or an undo/redo
 * that re-applies one) — the reducer wipes every non-GM slot on purpose, and that is NOT
 * an ejection, so the sweep must not run. See `broadcastChange`'s own docstring for the
 * full "same absence, different intent" reasoning.
 */
type BroadcastCause = "command" | "world-reset";

/**
 * Derive a {@link BroadcastCause} from the events an `undo`/`redo` just produced — the natural
 * intent seam
 * `undoFor`/`redoFor` already have in hand via `applyLifecycleEvents`'s own `events`
 * argument. A `"world_was_reset"` event fires when a redo re-applies `reset_world`; a
 * `"world_restored"` event fires when an undo re-applies `reset_world`'s inverse
 * (`restore_world`) — either direction of a reset-class command is `"world-reset"`.
 * Every other undo/redo (including undo of `define_slot`, which produces no events, and
 * redo of `remove_slot`, which produces only `slot_removed`) stays `"command"`, so
 * they keep evicting exactly as before — this function does NOT blanket-disable
 * eviction on undo/redo, only on the reset-class subset of it.
 */
function broadcastCauseOf(events: GameEvent[]): BroadcastCause {
  const isResetClass = events.some((e) => e.type === "world_was_reset" || e.type === "world_restored");
  return isResetClass ? "world-reset" : "command";
}

export class GameRoom {
  private readonly history: GameHistory;
  /** Verify a plaintext room password against the stored hash (driver-side crypto). */
  private readonly verifyPassword: (plaintext: string, hash: string | null) => Promise<boolean>;
  /** Hash a plaintext room password (driver-side crypto; the reducer stays pure). */
  private readonly hashPassword: (plaintext: string) => Promise<string>;
  /** The GM operator/host key. A `game_hello` with a matching `hostKey` authenticates as GM. */
  private readonly hostKey: string;
  /** slotId → the live socket currently holding that slot (the lock; one each). */
  private readonly connections = new Map<string, GameRoomSocket>();
  /**
   * Tool sockets (`game_hello { tool: true }`, the CLI) → the slot each authenticated as. They ride
   * beside the slot's holder: never evict it, never count as presence, but receive everything the
   * slot does ({@link sendToSlot}, {@link sendToAll}).
   */
  private readonly tools = new Map<GameRoomSocket, string>();
  /** slotId → its remembered reclaim token. Persisted via `persistTokens`. */
  private readonly tokens = new Map<string, string>();
  /** Write-through hook for the token map; undefined ⇒ memory-only. */
  private readonly persistTokens?: TokensPersist;
  /** Flush the durable `GameState` after a view-state edit etc.; undefined ⇒ memory-only. */
  private readonly persistGame?: () => Promise<void>;
  /**
   * The in-memory bounded **feed tail** — the last
   * {@link FEED_TAIL_CAP} entries, oldest→newest, rehydrated from the world folder at boot.
   * Held here (not in `GameState`) so the feed never couples to/bloats game-state
   * serialization, and so a join's `game_welcome.feed` is a synchronous read. The full
   * history is on disk in `feed.jsonl`; this tail is the join payload + broadcast buffer.
   */
  private readonly feedTail: FeedEntry[];
  /** Write-through hook appending one entry to `feed.jsonl`; undefined ⇒ memory-only. */
  private readonly appendFeed?: (entry: FeedEntry) => Promise<void>;
  /**
   * The tail of the feed-append queue: {@link appendFeedEntry} runs one entry at a time, in call
   * order. Without it two appends race their persists, and whichever write finishes first is
   * broadcast first — see {@link appendFeedEntry} for what that cost.
   */
  private feedQueue: Promise<void> = Promise.resolve();
  /** Appends queued or in flight; `0` means {@link appendFeedEntry} may run the next one immediately. */
  private feedPending = 0;
  /** The largest `ts` stamped on the feed so far (rehydrated tail included) — see {@link appendFeedEntry}. */
  private lastFeedTs: number;
  /**
   * The dice source for `/roll`. Defaults to a live `randomDiceSource()`; tests inject
   * `scriptedDiceSource` for deterministic draws. Only **consumed** here — `dice.ts` is a shared
   * module, treated as read-only from this file.
   */
  private readonly diceSource: DiceSource;
  /** Room-lifecycle I/O for `delete_room`/`restore_room`; wired post-construction. */
  private roomIO?: RoomLifecycleIO;
  /** World-lifecycle I/O for `reset_world`/`restore_world`; wired post-construction. */
  private worldIO?: WorldLifecycleIO;
  /** Control-assignment I/O for `remove_slot`'s orphan sweep; wired post-construction. */
  private controlIO?: ControlAssignmentIO;
  /** See {@link wireDecisionReoffer}. */
  private outstandingCards?: (slotId: string) => Omit<GameDecisionMessage, "type">[];
  /**
   * The slot ids that existed **as of the last `broadcastChange()` call** — the delta the
   * eviction sweep keys on. A bare "is this connection's slot missing from state RIGHT NOW"
   * test is true forever after any slot-absence, including one an EARLIER `"world-reset"`-cause
   * broadcast deliberately left unswept; a later, unrelated `"command"`-cause broadcast
   * (e.g. `bind`/`leave`/`applySetPassword` — none of which touch `state.slots`) would
   * then re-run the sweep against that stale absence and evict a player the reset was
   * never supposed to touch. So: only evict a connection whose slot was **present in
   * this snapshot** and is **absent in the post-mutation state** — i.e. orphaned BY the
   * transition this broadcast is announcing, not by some earlier one. Updated to the
   * current slot id set at the end of *every* `broadcastChange()` call, regardless of
   * cause, so the snapshot never falls behind by more than one transition.
   */
  private lastSlotIds: Set<string>;

  constructor(opts: {
    history: GameHistory;
    hostKey: string;
    verifyPassword: (plaintext: string, hash: string | null) => Promise<boolean>;
    /** Hash a plaintext room password (driver-side; the `game_set_password` ws path). */
    hashPassword: (plaintext: string) => Promise<string>;
    tokens?: Record<string, string>;
    persistTokens?: TokensPersist;
    persistGame?: () => Promise<void>;
    /** The feed tail rehydrated from `feed.jsonl` at boot. */
    initialFeed?: FeedEntry[];
    /** Write-through: append one entry to `feed.jsonl`; undefined ⇒ memory-only. */
    appendFeed?: (entry: FeedEntry) => Promise<void>;
    /** Dice source for `/roll`; defaults to `randomDiceSource()`. Tests inject a scripted source. */
    diceSource?: DiceSource;
  }) {
    this.history = opts.history;
    this.hostKey = opts.hostKey;
    this.verifyPassword = opts.verifyPassword;
    this.hashPassword = opts.hashPassword;
    for (const [slotId, token] of Object.entries(opts.tokens ?? {})) {
      this.tokens.set(slotId, token);
    }
    this.persistTokens = opts.persistTokens;
    this.persistGame = opts.persistGame;
    // Keep only the bounded tail in memory (the boot read already bounds it, but trim
    // defensively so a hand-edited fixture with a long feed can't grow the broadcast buffer).
    this.feedTail = (opts.initialFeed ?? []).slice(-FEED_TAIL_CAP);
    this.lastFeedTs = this.feedTail.reduce((max, e) => Math.max(max, e.ts), 0);
    this.appendFeed = opts.appendFeed;
    this.diceSource = opts.diceSource ?? randomDiceSource();
    this.lastSlotIds = new Set(Object.keys(this.history.state.slots));
  }

  /** The current authoritative raw `GameState` (read for diagnostics + the slot list). */
  get state(): GameState {
    return this.history.state;
  }

  /**
   * The wire-safe projection of the current state (it strips the password hash). Both wire
   * emission sites — `bind()`'s `game_welcome` and `broadcastChange()`'s
   * `game_change` — go through this single helper so they cannot drift apart. Never send
   * `this.history.state` (or `this.state`) directly to a socket.
   */
  private publicState(): PublicGameState {
    return projectGame(this.history.state);
  }

  /**
   * Wire the room-lifecycle I/O `delete_room`/`restore_room`
   * need. Called once by `WorldRooms.boot` after the encounter rooms + feed bridge exist
   * (see {@link RoomLifecycleIO}'s docstring for why this is a post-construction setter,
   * not a constructor arg). Left unwired in every room built without a `WorldRooms` (the
   * memory-only test fixtures) — `game_delete_room` is then a clean no-op rejection.
   */
  wireRoomLifecycle(io: RoomLifecycleIO): void {
    this.roomIO = io;
  }

  /**
   * Wire the world-lifecycle I/O `reset_world`/`restore_world`
   * need. Called once by `WorldRooms.boot`, alongside {@link wireRoomLifecycle} (reuses the
   * same `RoomLifecycleIO` instance under the hood — see `world/rooms.ts`'s
   * `worldLifecycleIO`). Left unwired in every room built without a `WorldRooms` (the
   * memory-only test fixtures) — `game_reset_world` is then a clean no-op rejection.
   */
  wireWorldLifecycle(io: WorldLifecycleIO): void {
    this.worldIO = io;
  }

  /**
   * Wire the control-assignment I/O `remove_slot`'s orphan sweep needs. Called once by
   * `WorldRooms.boot` alongside the
   * other two lifecycle setters, for the same construction-order reason (see
   * {@link ControlAssignmentIO}). Left unwired in every room built without a
   * `WorldRooms` — a removal then sweeps nothing, which is correct: those fixtures have
   * no encounter rooms.
   */
  wireControlAssignments(io: ControlAssignmentIO): void {
    this.controlIO = io;
  }

  /**
   * Wire the read of every encounter room's outstanding decision cards for a slot, so a (re)bound
   * socket is re-sent the `game_decision` cards it lost with its old socket (`connection-grace`
   * 2.4). Post-construction for the same reason as the setters above: the encounter rooms are
   * built after this room. Left unwired in the memory-only fixtures, which then re-send nothing.
   */
  wireDecisionReoffer(read: (slotId: string) => Omit<GameDecisionMessage, "type">[]): void {
    this.outstandingCards = read;
  }

  /**
   * Stamp the driver-captured orphan-sweep payload onto every `remove_slot` in `command`,
   * recursing through `batch`. Runs **before** the
   * reducer sees the command, because the reducer's `restore_slot` inverse is built from
   * it — and a capture is a pure read, so a command the reducer then rejects has mutated
   * nothing.
   *
   * It **overwrites** rather than merges, which is the security half: `capturedControl`
   * rides a wire-reachable command, so a client-asserted payload must never survive to
   * the reducer (the same "never trust a smuggled `captured`" rule
   * {@link applyWireCommand} enforces for `delete_room` by rejecting outright — here the
   * command is legitimate on this channel, so the driver re-derives the payload instead).
   */
  private captureControlFor(command: GameCommand): GameCommand {
    if (command.type === "batch") {
      return { ...command, commands: command.commands.map((c) => this.captureControlFor(c)) };
    }
    if (command.type !== "remove_slot") return command;
    const captured = this.controlIO?.capture(command.slotId) ?? [];
    return { ...command, capturedControl: captured };
  }

  /**
   * Apply a durable Game command (slot admin: define/remove/role/view-state, room
   * password), flush, and broadcast the new state to every connected socket. This is the
   * trusted seam the world boot + tests use to populate the game's slots; the `flushGame`
   * hook persists the change. Mirrors the other rooms' authoritative-apply-then-broadcast.
   */
  async applyGameCommand(command: GameCommand, actorId: string): Promise<void> {
    // A trusted slot-admin apply (world boot / tests / GM directives) — a rejection
    // here would be a genuine bug, so `unwrap` (throw on the unexpected `err`).
    const events = unwrap(this.history.applyCommand(this.captureControlFor(command), actorId));
    // Before the broadcast, so the encounter rooms are already consistent by the time the
    // Game announces the slot is gone (and before the announcement evicts its socket).
    await this.applyLifecycleEvents(events, actorId);
    await this.flushGame();
    this.broadcastChange();
  }

  /**
   * The table follows a fight's end (`decisions/0203` point 2): an ended fight that is on the
   * table leaves it for Narrative, and a reopened one goes back on. Applied as the GM's own
   * `set_table_scene`, so it persists, broadcasts and undoes like the Director's scene pick.
   */
  async followCombatOver(c: { actorId: string; encounterId: string; over: boolean }): Promise<void> {
    const scene = this.history.state.tableScene;
    const onTable = scene.kind === "encounter" && scene.encounterId === c.encounterId;
    if (c.over === onTable) {
      await this.applyGameCommand({ type: "set_table_scene", actorId: c.actorId, scene: c.over ? NARRATIVE_SCENE : encounterScene(c.encounterId) }, c.actorId);
    }
  }

  /** The slot ids currently held by a live connection (the lock set). */
  connectedSlotIds(): string[] {
    return [...this.connections.keys()].sort();
  }

  // ── Chat & activity feed ───────────────────────────────────────────────────────

  /** Resolves once every feed append queued so far has persisted and broadcast (a test read). */
  feedSettled(): Promise<void> {
    return this.feedQueue;
  }

  /** The current bounded feed tail (oldest→newest) — the `game_welcome.feed` payload + a test read. */
  feedSnapshot(): FeedEntry[] {
    return [...this.feedTail];
  }

  /**
   * Post a chat line into the game feed, **stamping the socket-bound slot id** as the
   * author (never a client-asserted author — the wire-`actorId` rule). The text is trimmed
   * and an empty post is a silent no-op (no entry, no broadcast). Builds the
   * {@link ChatFeedEntry}, appends it (persist + tail), and broadcasts `chat_appended`.
   *
   * **Length is capped at {@link MAX_CHAT_TEXT_LENGTH}, checked on the trimmed text (what
   * would actually be persisted), before the `/roll`/`/kiss` routing** — so one check covers
   * plain chat and both slash commands uniformly. An over-length post is **rejected, not
   * truncated**: truncation would silently corrupt the player's own words with no signal,
   * whereas the client already enforces this same cap on its `<input>` (`CommsApp.tsx`), so a
   * rejection here can only ever fire for a buggy client of ours or a non-browser client — it
   * never costs a real player anything. The refusal is private and ephemeral (mirrors
   * `postRoll`'s `roll_error` below): not persisted, not broadcast, sent to the author's socket
   * alone as a `"refused"` system entry so the player sees why the post didn't land.
   */
  async postChat(slotId: string, text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === "") return; // drop empty posts — no entry, no broadcast
    if (trimmed.length > MAX_CHAT_TEXT_LENGTH) {
      const refusedEntry: SystemFeedEntry = {
        kind: "system",
        id: crypto.randomUUID(),
        authorSlotId: slotId,
        ts: Date.now(),
        event: "refused",
        text: `Message too long (${trimmed.length} characters; the limit is ${MAX_CHAT_TEXT_LENGTH}).`,
      };
      // Private to the author: NOT appended to the durable feed, NOT broadcast.
      this.sendToSlot(slotId, encode({ type: "chat_appended", entry: refusedEntry }));
      return;
    }
    // `/roll <notation>` (alias `/r`) is a dice card, not a chat line. The
    // command word is matched case-insensitively and must be followed by whitespace or
    // end-of-string, so a chat line like "/roller coaster" stays plain chat.
    const rollMatch = /^\/(?:roll|r)(?:\s+(.*))?$/i.exec(trimmed);
    if (rollMatch !== null) return this.postRoll(slotId, rollMatch[1] ?? "");
    // `/kiss [target]` — same word-boundary discipline as `/roll` above,
    // so a chat line like "/kisses nobody" stays plain chat rather than tripping the emote.
    const kissMatch = /^\/kiss(?:\s+(.*))?$/i.exec(trimmed);
    if (kissMatch !== null) return this.postEmote(slotId, kissMatch[1] ?? "");
    const entry: ChatFeedEntry = {
      kind: "chat",
      id: crypto.randomUUID(),
      authorSlotId: slotId,
      ts: Date.now(),
      text: trimmed,
    };
    await this.appendFeedEntry(entry);
  }

  /**
   * Roll a `/roll` notation string and append a **public** {@link RollFeedEntry}. A `# <label>`
   * suffix names the roll (`/roll 1d20+1 # AGILITY`) and rides on the entry as `label`.
   * The notation is parsed (`parseDiceNotation`) and rolled through the
   * injected dice source (`rollNotation` → `dice.ts`'s `roll`, recording every draw), and
   * the resulting card — notation + one recorded group per dice term (`1d20 + 2d6` is two,
   * each with its own die size, draws and kept flags) + the one total — is appended +
   * broadcast to everyone like any other feed entry. Identity is the **socket-bound slot
   * id**, never client-asserted (mirrors `postChat`).
   *
   * On malformed notation the room sends a **private, ephemeral** system line (`event:
   * "roll_error"`) to the author only — not persisted, not broadcast — so a typo gives
   * feedback without spamming the shared feed. The client (`commsFilter.ts#feedVisibility`)
   * renders this class of event unconditionally, never behind a filter chip a player could
   * toggle off — a private error a reader can accidentally filter away is the same bug in a
   * new costume.
   */
  async postRoll(slotId: string, text: string): Promise<void> {
    // `<notation> # <label>`: everything after the first `#` names the roll, never parsed as dice.
    const hash = text.indexOf("#");
    const notation = hash === -1 ? text : text.slice(0, hash);
    const label = hash === -1 ? "" : text.slice(hash + 1).trim().slice(0, MAX_ROLL_LABEL_LENGTH);
    const parsed = parseDiceNotation(notation);
    if (!parsed.ok) {
      const errEntry: SystemFeedEntry = {
        kind: "system",
        id: crypto.randomUUID(),
        authorSlotId: slotId,
        ts: Date.now(),
        event: "roll_error",
        text: `Bad roll — ${parsed.error}`,
      };
      // Private to the author: NOT appended to the durable feed, NOT broadcast.
      this.sendToSlot(slotId, encode({ type: "chat_appended", entry: errEntry }));
      return;
    }
    const rolled = rollNotation(parsed.value, this.diceSource);
    const entry: RollFeedEntry = {
      kind: "roll",
      id: crypto.randomUUID(),
      authorSlotId: slotId,
      ts: Date.now(),
      notation: parsed.value.canonical,
      groups: rolled.groups,
      total: rolled.total,
      ...(label === "" ? {} : { label }),
    };
    await this.appendFeedEntry(entry);
  }

  /**
   * Post a `/kiss [target]` emote line. Unlike `postRoll`'s malformed-
   * notation branch above, there is no failure mode to speak of here — `/kiss` always parses —
   * so this deliberately does NOT copy `postRoll`'s private/ephemeral `roll_error` precedent: an
   * emote goes through the SAME public path as chat, persisted + broadcast to every connected
   * socket. The target is trimmed and capped at 80 chars; empty/whitespace-only omits `target`
   * entirely (the "blew a kiss" no-target form), rather than falling into `postChat`'s empty-post
   * drop — this method is only reached once `postChat` has already matched the `/kiss` command
   * word, so an argument-less `/kiss` still produces an entry.
   */
  private async postEmote(slotId: string, rawTarget: string): Promise<void> {
    const trimmedTarget = rawTarget.trim().slice(0, 80);
    const entry: EmoteFeedEntry = {
      kind: "emote",
      id: crypto.randomUUID(),
      authorSlotId: slotId,
      ts: Date.now(),
      emote: "kiss",
      ...(trimmedTarget === "" ? {} : { target: trimmedTarget }),
    };
    await this.appendFeedEntry(entry);
  }

  /**
   * Emit a **system event** into the feed (a join/leave, a login/reconnect, later a combat
   * resolution). `slotId` is the slot the event concerns (`""` when none). Same append path
   * as chat — persisted + broadcast to all. Fire-and-forget at the lifecycle call sites
   * (`bind`/`leave`), which are sync; a rejected persist is logged, never thrown.
   */
  async emitSystemEvent(opts: { event: SystemFeedEvent; text: string; slotId?: string }): Promise<void> {
    const entry: SystemFeedEntry = {
      kind: "system",
      id: crypto.randomUUID(),
      authorSlotId: opts.slotId ?? "",
      ts: Date.now(),
      event: opts.event,
      text: opts.text,
    };
    await this.appendFeedEntry(entry);
  }

  // ── Combat bridge (encounter room → game feed) ──────────────────────────────────
  //
  // The encounter resolution + command-activity surfaces live on `/ws/encounter`, but the
  // durable shared feed lives here on `/ws/game`. `WorldRooms.boot` injects these two methods
  // into every encounter room as an emit callback, threading a server-side path between the
  // rooms (the bridge locus is server-side, for client + persistence consistency — see
  // ARCHITECTURE.md "The chat & activity feed"). Both stamp the **server-side** actor slot id
  // the encounter room verified, never a client-asserted author.

  /**
   * Bridge a **combat resolution** into the feed: a `system` entry (`event:
   * "resolution"`) carrying the recorded `ResolvedStep[]` + a combatant-id→name map so COMMS.app
   * renders it with the same `ResultCard` the retired RESOLUTION-LOG window used. `text` is the
   * plain fallback line. `actorId` is the resolution's server-bound slot id.
   */
  async emitResolution(opts: {
    actorId: string;
    /** The encounter room's stamp for this resolution — the correlation key the client's reveal
     *  gate matches against the same id on the encounter socket. */
    resolutionId: string;
    steps: unknown[];
    kind?: string;
    names: Record<string, string>;
    text: string;
    warnings?: string[];
    /** The narrator's breadcrumb (`resolution-narration` 1.1) — passed through unchanged from
     *  the encounter room's already-redacted `about` (see `EncounterRoom.broadcastResolution`).
     *  This bridge does no redaction of its own; `SystemFeedEntry.resolution.about` is `shared/`'s
     *  structural mirror of this same domain type (`shared/` can't import `@lancer-vtt/domain`). */
    about?: ResolutionAbout;
  }): Promise<void> {
    const entry: SystemFeedEntry = {
      kind: "system",
      id: crypto.randomUUID(),
      authorSlotId: opts.actorId,
      ts: Date.now(),
      event: "resolution",
      text: opts.text,
      resolution: {
        id: opts.resolutionId,
        steps: opts.steps,
        kind: opts.kind,
        names: opts.names,
        ...(opts.warnings && opts.warnings.length > 0 ? { warnings: opts.warnings } : {}),
        ...(opts.about !== undefined ? { about: opts.about } : {}),
      },
    };
    await this.appendFeedEntry(entry);
  }

  /**
   * Bridge a **command-activity** line into the feed: a `system` entry (`event:
   * "command"`) prettified server-side from an applied encounter command, prefixed with the
   * acting slot's display name so the shared feed reads as *who did what* for everyone.
   */
  async emitCommandActivity(opts: { actorId: string; label: string; detail?: string }): Promise<void> {
    const who = this.history.state.slots[opts.actorId]?.name ?? opts.actorId;
    const text = opts.detail ? `${who}: ${opts.label} — ${opts.detail}` : `${who}: ${opts.label}`;
    await this.emitSystemEvent({ event: "command", text, slotId: opts.actorId });
  }

  /**
   * Bridge an encounter **undo/redo** into the feed (`comms-undo-entry`): a `system` entry
   * (`event: "undo"`/`"redo"`) reading `<who> undid: <label>`, carrying the resolution ids whose
   * cards the client strikes. Append-only (`decisions/0040`): the undone card itself is never edited.
   */
  async emitUndo(opts: { actorId: string; direction: "undo" | "redo"; label: string; resolutionIds: string[] }): Promise<void> {
    const who = this.history.state.slots[opts.actorId]?.name ?? opts.actorId;
    const entry: SystemFeedEntry = {
      kind: "system",
      id: crypto.randomUUID(),
      authorSlotId: opts.actorId,
      ts: Date.now(),
      event: opts.direction,
      text: `${who} ${opts.direction === "undo" ? "undid" : "redid"}: ${opts.label}`,
      ...(opts.resolutionIds.length > 0 ? { undoneResolutionIds: opts.resolutionIds } : {}),
    };
    await this.appendFeedEntry(entry);
  }

  /**
   * Bridge a cross-actor **decision card** onto `/ws/game` — the ephemeral COMMS.app twin of
   * the `/ws/encounter` prompt window the decider
   * already received. Fire-and-forget, routed generically to `target`'s matched live sockets
   * exactly like {@link fireFx}'s `game_fx_event` — **NOT persisted, NOT part of the feed**. A
   * client that reconnects while the decision is still open is re-sent it by {@link bind}, from
   * the encounter room's ledger ({@link wireDecisionReoffer}). The
   * encounter room resolves `target` before calling: `"all"` normally, or the decider+GM
   * slot set alone when the triggering resolution is fog-suppressed.
   */
  broadcastDecision(payload: Omit<GameDecisionMessage, "type">, target: DirectiveTarget): void {
    const event = encode({ type: "game_decision", ...payload } satisfies GameDecisionMessage);
    for (const [, socket] of this.targetSockets(target)) socket.send(event);
  }

  /**
   * Bridge the decision's **teardown** signal onto `/ws/game` — every client
   * clears/unpins the `game_decision` card named by `promptId`. Ephemeral, same routing
   * shape as {@link broadcastDecision}; `target` should be the SAME recipient set the
   * matching `game_decision` was sent to (fog-suppressed or not) so the teardown reaches
   * exactly whoever saw the card.
   */
  broadcastDecisionResolved(promptId: string, target: DirectiveTarget): void {
    const event = encode({ type: "game_decision_resolved", promptId } satisfies GameDecisionResolvedMessage);
    for (const [, socket] of this.targetSockets(target)) socket.send(event);
  }

  /**
   * The one append path for the feed: persist the entry through to `feed.jsonl`
   * (ack-after-write — append BEFORE broadcasting, mirroring the rooms' write-through),
   * push it onto the bounded in-memory tail, and broadcast `chat_appended` to every
   * connected socket. Append-only — there is no edit/delete here.
   *
   * **Serialized, and `ts` strictly increasing in broadcast order.** Clients judge a live entry
   * fresh iff `ts > ` the highest `ts` they have seen (`emoteFreshness.ts`, `feedFreshness.ts`,
   * `useFeedHold.ts`) — that is what keeps a `game_welcome` backfill silent. Two things broke that
   * contract for LIVE entries, so a `/kiss` or `/roll` rendered but never sounded/tumbled:
   *  - unserialized appends broadcast in persist-completion order, so an earlier-stamped entry
   *    whose write finished second arrived after a later-stamped one and read as already-seen
   *    (the fs store's read-modify-write also lost one of the two lines on disk);
   *  - two entries stamped in the same millisecond, where the second reads as already-seen.
   * The queue fixes the first; bumping a non-increasing `ts` to `lastFeedTs + 1` fixes the second
   * (and a wall clock stepping backwards). A failed persist rejects this call only — the queue
   * carries on.
   */
  private appendFeedEntry(entry: FeedEntry): Promise<void> {
    // An idle queue runs the append straight away, so a memory-only room still pushes and
    // broadcasts synchronously (the lifecycle call sites and their tests rely on that).
    const idle = this.feedPending === 0;
    this.feedPending += 1;
    const run = idle ? this.writeFeedEntry(entry) : this.feedQueue.then(() => this.writeFeedEntry(entry));
    this.feedQueue = run.catch(() => {});
    return run;
  }

  /** One queued step of {@link appendFeedEntry}: stamp, persist, push onto the tail, broadcast. */
  private async writeFeedEntry(entry: FeedEntry): Promise<void> {
    const stamped = entry.ts > this.lastFeedTs ? entry : { ...entry, ts: this.lastFeedTs + 1 };
    this.lastFeedTs = stamped.ts;
    if (this.appendFeed !== undefined) {
      await this.appendFeed(stamped).catch((err: unknown) => {
        this.feedPending -= 1; // a failed persist still frees its place in the queue
        throw err;
      });
    }
    this.feedTail.push(stamped);
    if (this.feedTail.length > FEED_TAIL_CAP) this.feedTail.splice(0, this.feedTail.length - FEED_TAIL_CAP);
    const raw = encode({ type: "chat_appended", entry: stamped });
    this.sendToAll(raw);
    this.feedPending -= 1; // synchronously, so a memory-only room is idle again the moment this returns
  }

  /** Snapshot of the remembered tokens (test/diagnostic read). */
  tokenSnapshot(): Record<string, string> {
    return Object.fromEntries(this.tokens);
  }

  /**
   * The public **slot-list** payload for the pre-connect REST endpoint
   * (`GAME_SLOTS_PATH`). Advertises the game name, every slot (with `taken` = held
   * by a live connection), and whether a password is required — never the hash or a
   * token.
   */
  slotList(): SlotListResponse {
    const state = this.history.state;
    const slots = Object.values(state.slots)
      .map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        taken: this.connections.has(s.id),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return {
      gameName: state.name,
      slots,
      passwordRequired: state.passwordHash !== null,
    };
  }

  /**
   * **The shared credential→token verifier** — the
   * single source of truth both the `/ws/game` {@link hello} and the REST
   * `POST /api/game/login` endpoint call. It runs the credential checks (token
   * lookup, host-key compare, argon2 room-password verify) in priority order
   * (token → hostKey → slot+password), resolves the slot, and
   * **mints/reclaims its reclaim token** from the one persisted `tokens` map — but it
   * **does not bind** anything. Presence is settled at ws-open by reclaim-by-eviction
   * (see {@link hello} / {@link bind}); `authenticate` never rejects on occupancy.
   *
   * Returns `ok({ slot, token, reclaim })` — `reclaim` flags whether the credential
   * reclaims the slot (token / GM host key) vs. a fresh player slot-pick — or
   * `err(GameRejectReason)` for the caller to surface (`game_reject` / a `401`).
   */
  async authenticate(msg: { token?: string; hostKey?: string; slotId?: string; password?: string }): Promise<GameAuthOutcome> {
    // ── Token reclaim: the token IS the credential ─────────────────────────────
    if (msg.token !== undefined && msg.token !== "") {
      const slotId = this.slotForToken(msg.token);
      if (slotId === undefined) return err("bad_token");
      const slot = this.history.state.slots[slotId];
      if (slot === undefined) return err("bad_token");
      return ok({ slot, token: this.tokens.get(slotId)!, reclaim: true });
    }

    // ── GM operator (host key) ─────────────────────────────────────────────────
    if (msg.hostKey !== undefined && msg.hostKey !== "") {
      if (msg.hostKey !== this.hostKey) return err("bad_host_key");
      const gmSlot = await this.resolveOrBootstrapGmSlot();
      if (gmSlot === undefined) return err("unknown_slot");
      // The GM reclaims its slot from a stale connection too (same lock model).
      return ok({ slot: gmSlot, token: await this.issueToken(gmSlot), reclaim: true });
    }

    // ── Player slot + optional password ───────────────────────────────────────
    if (msg.slotId !== undefined && msg.slotId !== "") {
      const slot = this.history.state.slots[msg.slotId];
      if (slot === undefined) return err("unknown_slot");
      // Password gate: a set room password must be supplied + correct.
      if (this.history.state.passwordHash !== null) {
        const passwordOk = await this.verifyPassword(msg.password ?? "", this.history.state.passwordHash);
        if (!passwordOk) return err("bad_password");
      }
      return ok({ slot, token: await this.issueToken(slot), reclaim: false });
    }

    return err("missing_credentials");
  }

  /**
   * Verify a **token-only** `game_hello` and, on success, bind the socket to the
   * token's slot — kicking any stale socket on that slot. Returns the outcome; the
   * caller (`index.ts`) sends `game_welcome` / `game_reject` and tracks the bound slot
   * id as the connection's actor id.
   *
   * The ws path is **token-only**: the credential
   * verify (token / GM host key / player slot+password) lives at `POST /api/game/login`
   * via the shared {@link authenticate}, which mints the token presented here. This
   * delegates to that same {@link authenticate} with a token-only credential so token
   * lookup stays single-sourced (no duplicate `slotForToken`/issuance), then adds the
   * **bind** (ws-only). Binding is **reclaim-by-eviction**: it kicks any stale socket on
   * the slot — single clear presence per slot, last-connection-wins. There is no
   * `slot_taken` reject: every login mints a token, so a second connection always presents
   * one and evicts rather than being rejected (the same token model `/ws/roster` and
   * `/ws/encounter` use).
   */
  async hello(socket: GameRoomSocket, msg: { token: string; tool?: boolean }): Promise<GameJoinOutcome> {
    const auth = await this.authenticate({ token: msg.token });
    if (!auth.ok) return auth;
    const { slot, token } = auth.value;
    return ok(msg.tool === true ? this.bindTool(socket, slot, token) : this.bind(socket, slot, token));
  }

  /**
   * Bind a **tool** socket (the CLI) beside the slot's holder: no eviction, no presence change, no
   * feed line, just the welcome. A CLI verb run as the GM must never log the GM's browser out.
   */
  private bindTool(socket: GameRoomSocket, slot: Slot, token: string): GameJoinResult {
    this.tools.set(socket, slot.id);
    socket.send(
      encode({
        type: "game_welcome",
        protocol: PROTOCOL_VERSION,
        slotId: slot.id,
        role: slot.role,
        token,
        state: this.publicState(),
        viewState: slot.viewState ?? emptyViewState(),
        feed: this.feedSnapshot(),
      }),
    );
    return { slot, token };
  }

  /** Send to the slot's holder and every tool socket bound to it (a reply to whoever asked). */
  private sendToSlot(slotId: string, raw: string): void {
    this.connections.get(slotId)?.send(raw);
    for (const [socket, id] of this.tools) if (id === slotId) socket.send(raw);
  }

  /** Send to every holder and every tool socket. */
  private sendToAll(raw: string): void {
    for (const ws of this.connections.values()) ws.send(raw);
    for (const socket of this.tools.keys()) socket.send(raw);
  }

  /** Issue (mint-if-absent) + persist the slot's reclaim token; the one token source of truth. */
  private async issueToken(slot: Slot): Promise<string> {
    let token = this.tokens.get(slot.id);
    if (token === undefined) {
      token = mintToken();
      this.tokens.set(slot.id, token);
      await this.flushTokens();
    }
    return token;
  }

  /**
   * Bind a socket to a slot: kick any stale connection holding it,
   * register this socket as the live holder, broadcast the new connected set, and
   * return the welcome payload. The standing `viewState` is re-sent here so a
   * reconnecting player lands where the GM put them.
   */
  private bind(socket: GameRoomSocket, slot: Slot, token: string): GameJoinResult {
    const stale = this.connections.get(slot.id);
    if (stale !== undefined && stale !== socket) {
      // Evict the stale socket — single clear presence per slot.
      stale.send(encode({ type: "game_kicked", reason: "evicted" }));
      stale.close();
    }
    this.connections.set(slot.id, socket);
    socket.send(
      encode({
        type: "game_welcome",
        protocol: PROTOCOL_VERSION,
        slotId: slot.id,
        role: slot.role,
        token,
        state: this.publicState(),
        // Re-send the slot's standing view-state on every (re)join.
        viewState: slot.viewState ?? emptyViewState(),
        // The bounded feed tail so a joining client sees recent chat/system history with
        // no separate fetch.
        feed: this.feedSnapshot(),
      }),
    );
    // Re-offer the decision cards this slot was sent and has not seen resolved. The client resets
    // its card map on `game_welcome`, so these land on a clean slate right behind it.
    for (const card of this.outstandingCards?.(slot.id) ?? []) {
      socket.send(encode({ type: "game_decision", ...card } satisfies GameDecisionMessage));
    }
    this.broadcastChange();
    // A join is a system event in the feed (fire-and-forget — `bind` is sync). The just-bound
    // socket already has the prior tail via `game_welcome`; it then sees this as a live append,
    // alongside every other connected client.
    void this.emitSystemEvent({ event: "join", slotId: slot.id, text: `${slot.name} linked to OMNINET` }).catch(
      (e) => console.warn("game: feed join-event failed", e),
    );
    return { slot, token };
  }

  /**
   * Drop a connection by its bound slot id (only if that socket is the live holder —
   * a kicked-then-replaced socket's later close must not evict the new holder).
   */
  leave(slotId: string, socket: GameRoomSocket): void {
    if (this.tools.delete(socket)) return; // a tool was never presence
    if (this.connections.get(slotId) === socket) {
      this.connections.delete(slotId);
      this.broadcastChange();
      const name = this.history.state.slots[slotId]?.name ?? slotId;
      void this.emitSystemEvent({ event: "leave", slotId, text: `${name} dropped from OMNINET` }).catch((e) =>
        console.warn("game: feed leave-event failed", e),
      );
    }
  }

  /**
   * Handle a (post-hello) client message. `hello` is handled at join. The GM
   * directive + slot-admin + room-lifecycle messages are **GM-only** — a non-`gm`
   * slot hitting one of those nine gates gets a **private, ephemeral refusal**
   * (`refuseNonGm`, `event: "refused"`) on its own socket alone, never a silent
   * no-op — uniform, all nine speak.
   * Returns a promise only for the persisting `game_set_view` path; `ping`/`game_fx`
   * stay synchronous.
   */
  handle(slotId: string, msg: GameClientMessage): void | Promise<void> {
    switch (msg.type) {
      case "ping":
        this.sendToSlot(slotId, encode({ type: "pong", t: msg.t }));
        return;
      // ── Chat feed — NOT GM-gated ─────────────────────────────────────────────
      // Any authenticated slot may post. The author is the socket-bound slot id —
      // NEVER a client-asserted author (the wire-`actorId` rule). NOT a Command:
      // no reducer, no inverse, no undo — it's an append-only event stream.
      case "chat_post":
        return this.postChat(slotId, msg.text);
      // ── GM directives — GM-only ─────────────────────────────────────────────
      case "game_set_view":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type); // gate: only the GM may drive directives
        return this.applySetView(slotId, msg);
      case "game_fx":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type); // gate
        this.fireFx(msg);
        return;
      // ── Durable Game command channel (CLI-as-ws-client) — GM-only ───────────
      case "game_command":
        // gate: slot admin is GM territory — name the INNER command when it's cheaply
        // recognizable (`define_slot` → "define a slot"), else the generic fallback.
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type, gameCommandVerb(msg.command));
        return this.applyWireCommand(slotId, msg);
      case "game_undo":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type);
        return this.undoFor(slotId);
      case "game_redo":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type);
        return this.redoFor(slotId);
      case "game_set_password":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type);
        return this.applySetPassword(slotId, msg);
      case "game_check_password":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type);
        return this.checkPassword(slotId, msg);
      case "game_delete_room":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type); // gate: room lifecycle is GM territory
        return this.deleteRoom(slotId, msg);
      case "game_reset_world":
        if (!this.isGm(slotId)) return this.refuseNonGm(slotId, msg.type); // gate: world reset is GM territory
        return this.resetWorld(slotId);
    }
  }

  /**
   * Apply a wire `game_command` (define/remove slot, role, view-state) attributed to
   * the issuing GM slot, flush, broadcast `game_change`, and reply `game_undo_state`.
   * A reducer rejection is a logged no-op that broadcasts nothing — the CLI surfaces a
   * zero-event/unchanged-state round-trip as a failure (mirrors the roster ws driver).
   */
  private async applyWireCommand(slotId: string, msg: GameCommandMessage): Promise<void> {
    const command = msg.command as GameCommand;
    // Two reasons a GM's command is refused here. `delete_room`/`reset_world` need the
    // driver-side capture only `game_delete_room`/`game_reset_world` (and undo/redo of them)
    // perform — never trust a client-asserted `captured` payload smuggled through the
    // generic envelope (mirrors `set_room_password` excluding itself from this channel for
    // the same "needs server-side work first" reason). And no client issues an inverse-only
    // command (`restore_slot`/`restore_room`/`restore_world`/`restore_saved_rulings`, batched
    // or not): only this room's own undo/redo applies those, and a wire `restore_slot`'s
    // `capturedControl` would otherwise be written into the encounter rooms as sent.
    if (command.type === "delete_room" || command.type === "reset_world") {
      console.warn(
        `game: command rejected: ${command.type} is not valid on the generic game_command channel (use game_delete_room/game_reset_world)`,
      );
      this.sendUndoState(slotId);
      return;
    }
    if (hasInverseOnlyGameCommand(command)) {
      console.warn(`game: command rejected: inverse-only commands are applied by undo/redo, never sent`);
      this.sendUndoState(slotId);
      return;
    }
    // Stamp the orphan-sweep payload — a pure read,
    // so a command the reducer rejects below has still mutated nothing. Also overwrites
    // any client-asserted `capturedControl`, which is never trusted (see
    // `captureControlFor`).
    const result = this.history.applyCommand(this.captureControlFor(command), slotId);
    if (!result.ok) {
      // An expected reducer rejection: drop it silently, like the
      // command rooms — no broadcast, no state change. The undo_state still goes back
      // so the CLI's round-trip settles (and its state-unchanged check surfaces it).
      console.warn(`game: command rejected: ${result.error.message}`);
      this.sendUndoState(slotId);
      return;
    }
    // Before the broadcast, so the encounter rooms are already swept by the time this
    // change (and the eviction it triggers) reaches the sockets.
    await this.applyLifecycleEvents(result.value, slotId);
    await this.flushGame();
    this.broadcastChange();
    this.sendUndoState(slotId);
  }

  /**
   * Undo this slot's last durable Game command, flush + broadcast if anything changed.
   * "Changed" is events OR a new state: most Game commands (`set_slot_role`,
   * `define_slot`, view-state…) emit no events, and `History.undo` returns `ok([])` for
   * both "applied, event-less" and "nothing to undo / stale" — only the state identity
   * tells them apart (game-undo-eventless-flush).
   */
  private async undoFor(slotId: string): Promise<void> {
    const before = this.history.state;
    const r = this.history.undo(slotId);
    if (r.ok && (r.value.length > 0 || this.history.state !== before)) {
      await this.applyLifecycleEvents(r.value, slotId);
      await this.flushGame();
      // The cause the events themselves declare (see `broadcastCauseOf`) — undo of
      // `define_slot` re-applies a `remove_slot` inverse (a plain "command" cause, no
      // world-reset event), so it still evicts; undo of `reset_world` re-applies
      // `restore_world` (a "world-reset" cause), which must not.
      this.broadcastChange(broadcastCauseOf(r.value));
    }
    this.sendUndoState(slotId);
  }

  /** Redo this slot's last undone durable Game command, flush + broadcast if anything changed. */
  private async redoFor(slotId: string): Promise<void> {
    const before = this.history.state;
    const r = this.history.redo(slotId);
    if (r.ok && (r.value.length > 0 || this.history.state !== before)) {
      await this.applyLifecycleEvents(r.value, slotId);
      await this.flushGame();
      // Same cause-from-events rule as `undoFor`: redo of `remove_slot` re-fires a plain
      // "command" cause (still evicts, the re-admit/redo pin); redo of `reset_world`
      // re-fires a "world-reset" cause (must not).
      this.broadcastChange(broadcastCauseOf(r.value));
    }
    this.sendUndoState(slotId);
  }

  /**
   * Set/clear the room password (the `game_set_password` ws path). The plaintext is
   * **hashed here, server-side** (argon2id) — never in the CLI — then applied through
   * `set_room_password`. `null` clears it. Flush + broadcast + reply undo_state.
   */
  private async applySetPassword(slotId: string, msg: GameSetPasswordMessage): Promise<void> {
    const passwordHash = msg.password === null ? null : await this.hashPassword(msg.password);
    unwrap(this.history.applyCommand({ type: "set_room_password", actorId: slotId, passwordHash }, slotId));
    await this.flushGame();
    this.broadcastChange();
    this.sendUndoState(slotId);
  }

  /** Verify a plaintext against the stored hash (server-side) and reply `game_password_check`. */
  private async checkPassword(slotId: string, msg: GameCheckPasswordMessage): Promise<void> {
    const valid = await this.verifyPassword(msg.password, this.history.state.passwordHash);
    this.sendToSlot(slotId, encode({ type: "game_password_check", valid }));
  }

  /**
   * Delete an encounter room (the `game_delete_room` ws path): capture its full content
   * + drop it (in-memory room + persisted files) via the
   * injected {@link RoomLifecycleIO} **before** building the command — the reducer can't
   * do that capture itself (the room's raw state lives outside `GameState`; see
   * `CapturedRoom`'s docstring). An unknown `encounterId` (or no `roomIO` wired at all —
   * every memory-only test fixture) is a clean no-op rejection: logged, no broadcast, an
   * unchanged `undo_state` reply — the CLI reads that as exit 1, same as a reducer
   * rejection elsewhere.
   */
  private async deleteRoom(slotId: string, msg: GameDeleteRoomMessage): Promise<void> {
    if (this.roomIO === undefined) {
      console.warn("game: delete_room rejected — no room-lifecycle I/O wired (not booted from a world folder)");
      this.sendUndoState(slotId);
      return;
    }
    const captured = await this.roomIO.captureAndDrop(msg.encounterId);
    if (captured === null) {
      console.warn(`game: delete_room: unknown encounter ${msg.encounterId}`);
      this.sendUndoState(slotId);
      return;
    }
    const command: GameCommand = {
      type: "delete_room",
      actorId: slotId,
      encounterId: msg.encounterId,
      captured,
    };
    // The room content is already dropped; the reducer's half (dropping
    // the table to narrative if this room was on it) never rejects — `unwrap` is safe here,
    // mirroring `applySetPassword`'s trusted apply.
    unwrap(this.history.applyCommand(command, slotId));
    await this.flushGame();
    this.broadcastChange();
    // The dedicated success ack (see `GameRoomDeletedMessage`'s docstring) — deleting a
    // non-active room leaves `GameState` byte-identical, so the driver can't infer
    // success from the `game_change` it just broadcast; this is the definitive signal.
    this.sendToSlot(slotId, encode({ type: "game_room_deleted", encounterId: msg.encounterId }));
    this.sendUndoState(slotId);
  }

  /**
   * Reset the whole world (the `game_reset_world` ws path):
   * capture + wipe the roster and every encounter room (in-memory + persisted) via the
   * injected {@link WorldLifecycleIO} **before** building the command — the reducer
   * can't do that capture itself (the roster/room content lives outside `GameState`;
   * see `CapturedWorld`'s docstring). No `worldIO` wired at all (every memory-only test
   * fixture) is a clean no-op rejection: logged, no broadcast, an unchanged `undo_state`
   * reply — the CLI reads that as exit 1, same as a reducer rejection elsewhere.
   */
  private async resetWorld(slotId: string): Promise<void> {
    if (this.worldIO === undefined) {
      console.warn("game: reset_world rejected — no world-lifecycle I/O wired (not booted from a world folder)");
      this.sendUndoState(slotId);
      return;
    }
    const captured = await this.worldIO.captureAndWipe();
    const command: GameCommand = { type: "reset_world", actorId: slotId, captured };
    const result = this.history.applyCommand(command, slotId);
    if (!result.ok) {
      // Unreachable on the live wire path (see `reset_world`'s reducer-case docstring):
      // this handler only runs when `isGm(slotId)` already proved a GM slot exists in
      // the CURRENT state. Logged defensively; the roster/rooms are already wiped by
      // the capture above, but `GameState` itself was never touched, so nothing is left
      // half-mutated — a retry (once a GM slot exists again) would simply re-wipe.
      console.warn(`game: reset_world rejected: ${result.error.message}`);
      this.sendUndoState(slotId);
      return;
    }
    await this.flushGame();
    // "world-reset" cause: a reset wipes every non-GM slot from `state.slots` by
    // construction (the reducer keeps only `gmSlots`), so every connected player's slot
    // is now "absent" — the SAME observable condition `remove_slot` produces, but from a
    // different intent (see `broadcastChange`'s docstring). The GM is rebuilding the
    // world, not ejecting anyone; players stay attached and watch it repopulate live.
    this.broadcastChange("world-reset");
    // The dedicated success ack (see `GameWorldResetMessage`'s docstring) — a reset with
    // no non-GM slots and a narrative table leaves `GameState` byte-identical, so the
    // driver can't infer success from the `game_change` it just broadcast alone.
    this.sendToSlot(slotId, encode({ type: "game_world_reset" }));
    this.sendUndoState(slotId);
  }

  /**
   * React to the room/world-lifecycle events `delete_room`/`restore_room`/`reset_world`/
   * `restore_world` fire, on `undo`/`redo`. Those two
   * entry points apply whatever inverse/forward command is on top of the actor's stack
   * **internally** (`History.undo`/`redo` never hand the caller the command object
   * itself, only its events) — so the driver's only way to know "a room/the world needs
   * to come back" or "needs to go away again" is these events. The forward
   * `deleteRoom`/`resetWorld` wire paths above do their own drop/wipe directly and never
   * reach here (nothing on the stack to redo into yet). Each branch is a no-op when its
   * own I/O isn't wired (every memory-only test fixture never produces these events in
   * the first place, since the forward wire path itself no-ops without it — this stays
   * defensive regardless).
   *
   * Also sends the acting socket the matching ack ({@link GameRoomRestoredMessage} /
   * {@link GameRoomDeletedMessage} / {@link GameWorldRestoredMessage} /
   * {@link GameWorldResetMessage}). Without it, `game_undo`/`game_redo`'s caller has no
   * way to tell "restored/re-applied" from "nothing to undo/redo" when the change is
   * invisible in `GameState` — the same reasoning {@link deleteRoom}'s own ack exists
   * for, just reached from the undo/redo entry points instead.
   */
  private async applyLifecycleEvents(events: GameEvent[], slotId: string): Promise<void> {
    for (const e of events) {
      if (e.type === "room_restored") {
        if (this.roomIO === undefined) continue;
        await this.roomIO.restore(e.encounterId, e.captured);
        this.sendToSlot(slotId, encode({ type: "game_room_restored", encounterId: e.encounterId }));
      } else if (e.type === "room_deleted") {
        if (this.roomIO === undefined) continue;
        await this.roomIO.captureAndDrop(e.encounterId);
        this.sendToSlot(slotId, encode({ type: "game_room_deleted", encounterId: e.encounterId }));
      } else if (e.type === "world_restored") {
        if (this.worldIO === undefined) continue;
        await this.worldIO.restore(e.captured);
        this.sendToSlot(slotId, encode({ type: "game_world_restored" }));
      } else if (e.type === "world_was_reset") {
        if (this.worldIO === undefined) continue;
        // Re-wipe on redo — the current (just-restored) roster/rooms are what must go;
        // the fresh capture this returns is discarded (the redone command's own
        // `captured`, already applied by the reducer above, is the source of truth),
        // mirroring `room_deleted`'s redo re-drop.
        await this.worldIO.captureAndWipe();
        this.sendToSlot(slotId, encode({ type: "game_world_reset" }));
      } else if (e.type === "slot_removed") {
        if (this.controlIO === undefined) continue;
        // The orphan sweep. Re-reads the CURRENT
        // assignments rather than reusing the payload the command carries: that payload
        // exists to make the `restore_slot` inverse lossless, while what gets WRITTEN
        // here has to be derived from the state as it stands now (a redo re-sweeps
        // whatever the intervening undo restored). The sweep is idempotent, so the
        // forward path re-capturing what `captureControlFor` already read is harmless.
        await this.controlIO.write(slotId, sweptControlAssignments(this.controlIO.capture(e.slotId), e.slotId));
      } else if (e.type === "slot_restored") {
        if (this.controlIO === undefined || e.captured === undefined) continue;
        // The undo of a sweep — write the captured originals back verbatim. NOT the
        // forbidden re-inheritance: this is the inverse of one specific
        // removal, not a fresh same-name slot picking up a dead one's units (see
        // `RestoreSlotCommand`'s docstring).
        await this.controlIO.write(slotId, e.captured);
      }
    }
  }

  /** Send this actor's undo/redo availability to its socket (mirrors the command rooms). */
  private sendUndoState(slotId: string): void {
    const u = this.history.undoState(slotId);
    this.sendToSlot(slotId, 
      encode({
        type: "game_undo_state",
        canUndo: u.canUndo,
        canRedo: u.canRedo,
        undoLabel: u.undoLabel,
        redoLabel: u.redoLabel,
      }),
    );
  }

  /** True iff the slot is the GM (the directive gate). */
  private isGm(slotId: string): boolean {
    return this.history.state.slots[slotId]?.role === "gm";
  }

  /**
   * Speak a **private, ephemeral** refusal to `slotId` when it hits one of the nine GM-only
   * `/ws/game` gates — uniform, all nine speak, on the same private channel `roll_error` uses.
   * Modeled exactly on
   * `postRoll`'s existing private send (above): a `SystemFeedEntry` (`event: "refused"`) sent to
   * the refused socket alone via the `chat_appended` envelope — never `appendFeedEntry`, never
   * broadcast, never persisted, no second private-send mechanism. `verb` defaults to
   * {@link GM_ONLY_REFUSAL_VERB}'s entry for `msgType`; the `game_command` call site overrides it
   * with the inner command's own verb when cheaply available (`gameCommandVerb`).
   */
  private refuseNonGm(slotId: string, msgType: GmOnlyMessageType, verb: string = GM_ONLY_REFUSAL_VERB[msgType]): void {
    const entry: SystemFeedEntry = {
      kind: "system",
      id: crypto.randomUUID(),
      authorSlotId: slotId,
      ts: Date.now(),
      event: "refused",
      text: `Refused — ${verb} is GM-only`,
    };
    this.sendToSlot(slotId, encode({ type: "chat_appended", entry }));
  }

  /** Resolve a directive `target` to the live sockets that should receive it. */
  private targetSockets(target: DirectiveTarget): Array<[string, GameRoomSocket]> {
    if (target === "all") return [...this.connections.entries()];
    const set = new Set(target.slotIds);
    return [...this.connections.entries()].filter(([id]) => set.has(id));
  }

  /** The slot ids a directive targets, whether or not currently connected. */
  private targetSlotIds(target: DirectiveTarget): string[] {
    if (target === "all") return Object.keys(this.history.state.slots);
    return target.slotIds.filter((id) => this.history.state.slots[id] !== undefined);
  }

  /**
   * Standing view-state directive (the durable half of the GM directive split). For each
   * targeted slot: patch its `viewState` via a `set_slot_view` command (persisted), then push
   * a live `game_view` to that slot if it's connected. The persisted view-state is
   * re-sent on the next reconnect via `game_welcome.viewState` — so a dropped/late player
   * still lands where the GM put them.
   */
  private async applySetView(actorId: string, msg: GameSetViewMessage): Promise<void> {
    const ids = this.targetSlotIds(msg.target);
    for (const id of ids) {
      const slot = this.history.state.slots[id];
      if (slot === undefined) continue;
      const next: SlotViewState = {
        activeBanner:
          msg.activeBanner === undefined ? slot.viewState.activeBanner : msg.activeBanner ?? null,
      };
      unwrap(this.history.applyCommand({ type: "set_slot_view", actorId, slotId: id, viewState: next }, actorId));
      // Live push to the targeted slot if it's connected (the durable half re-sends on reconnect).
      this.connections.get(id)?.send(encode({ type: "game_view", slotId: id, viewState: next }));
    }
    await this.flushGame();
    this.broadcastChange();
  }

  /**
   * Ephemeral FX directive (the fire-and-forget half of the GM directive split). Route the generic
   * directive envelope to every matched live socket as a `game_fx_event`. NOT
   * persisted, NOT replayed — a client that reconnects after this fired never sees it.
   *
   * Caller: the GM's own `game_fx` wire message (DIRECTOR.app / `lvtt directive`). Takes
   * the whole {@link GameFxMessage} rather than a bare directive so a server-originated
   * FX (should one ever exist again) would target its audience by exactly the same field
   * a GM-originated one does.
   */
  private fireFx(msg: GameFxMessage): void {
    const event = encode({ type: "game_fx_event", directive: msg.directive });
    for (const [, socket] of this.targetSockets(msg.target)) socket.send(event);
  }

  /**
   * Broadcast the whole authoritative state + the live connected set to every socket.
   * This is the ONE state-change chokepoint every mutation path (the wire `remove_slot`
   * command, a trusted `applyGameCommand`, undo of `define_slot`, redo of `remove_slot`,
   * `reset_world` and undo/redo of it, and the `bind`/`leave` lifecycle) already funnels
   * through — which is exactly why {@link evictOrphanedConnections} lives here rather
   * than being hooked into each path individually.
   *
   * `cause` is the ONE thing a caller must supply that the state itself can't reveal:
   * `"command"` (the default —
   * a slot admin edit, e.g. `remove_slot`) evicts every bound connection whose slot was
   * present in {@link lastSlotIds} and is no longer in `state.slots` — i.e. orphaned BY
   * *this* transition (see the delta note below); `"world-reset"` (a `reset_world`, or
   * an undo/redo that re-applies one) evicts nobody, ever. Both causes can leave
   * `state.slots` in the exact same shape — a `reset_world` wipes every non-GM slot (the
   * reducer keeps only `gmSlots`), which is observably identical to every one of those
   * players having been individually `remove_slot`'d — but they are different
   * **intents**: `remove_slot` means "this person no longer belongs in this seat" (an
   * access-control action); `reset_world` means "the GM is wiping and
   * rebuilding the table," not ejecting anyone. Eviction has to key on that intent, not
   * on the absence it happens to produce, or a routine "reset and reseed" boots the whole
   * table to `/login` and revokes every player's reclaim token along with it
   * (`frontend/e2e/live-world-reset.e2e.ts`'s whole point is that a reset does NOT do
   * that). `broadcastCauseOf` derives this same cause from an undo/redo's own event list,
   * so the undo/redo callers don't have to duplicate the reset-vs-command judgment by
   * hand.
   *
   * **The delta rule:** the `cause` exemption alone would only
   * protect the reset's OWN broadcast. A `reset_world` leaves every evicted player's
   * slot permanently absent from `state.slots`; any LATER `"command"`-cause broadcast —
   * `bind`/`leave` (a GM's CLI process disconnecting, say), `applySetPassword`, anything
   * — would re-run a blanket "is this connection's slot missing right now" sweep and
   * retroactively evict that same player, who should never have been touched at all.
   * So `evictOrphanedConnections` only evicts a connection whose slot was in
   * {@link lastSlotIds} (a snapshot as of the END of the PREVIOUS `broadcastChange` call)
   * and is missing from the CURRENT state — i.e. newly orphaned by the transition this
   * very call is announcing. A reset's own broadcast still updates the snapshot to the
   * post-reset (GM-only) slot set even though it skips the sweep, so the very next
   * `"command"`-cause broadcast sees an EMPTY delta for those already-gone slots and
   * evicts nobody. The two mechanisms compose: `cause` suppresses the sweep for the
   * reset's own transition; the delta stops every transition after it from re-sweeping
   * the same stale absence.
   */
  private broadcastChange(cause: BroadcastCause = "command"): void {
    const currentSlotIds = new Set(Object.keys(this.history.state.slots));
    // MUST run before the send loop below (ordering is load-bearing): a socket the
    // sweep evicts must leave `connections` before this broadcast's own send loop, so
    // its last frames are kick-then-close, never one more `game_change` for a slot that
    // no longer exists. Skipped entirely for a "world-reset" cause — see this method's
    // own docstring and `evictOrphanedConnections`'s.
    if (cause === "command") {
      const newlyOrphaned = [...this.lastSlotIds].filter((id) => !currentSlotIds.has(id));
      if (newlyOrphaned.length > 0) this.evictOrphanedConnections(newlyOrphaned);
    }
    // Snapshot for the NEXT call's delta, regardless of this call's cause — a
    // "world-reset" broadcast still moves the baseline forward so a later unrelated
    // "command" broadcast never sees the reset's own absences as "newly" orphaned.
    this.lastSlotIds = currentSlotIds;
    const change: GameServerMessage = {
      type: "game_change",
      state: this.publicState(),
      connected: this.connectedSlotIds(),
    };
    const raw = encode(change);
    this.sendToAll(raw);
  }

  /**
   * Kick every connection bound to one of `orphanedSlotIds` (the slots
   * {@link broadcastChange}'s delta just determined vanished from `state.slots` BETWEEN
   * the last broadcast and this one): send `game_kicked { reason: "removed" }`, close
   * the socket, drop it from `connections`, and revoke its reclaim token. A listed slot
   * id with no bound connection (never connected, or already gone) is a no-op — this is
   * a set of CANDIDATES, not a guarantee every one of them is live.
   *
   * Only ever called for a `"command"`-cause {@link broadcastChange} with a non-empty
   * delta — never for a `"world-reset"` one. See `broadcastChange`'s docstring for the
   * full cause + delta rationale.
   *
   * **Revoking the token is load-bearing, not incidental.** `issueToken` reuses any
   * stored token per slot id, and slot ids are deterministic slugs of the typed name
   * (`mintSlotId`) — so if a removed slot's token were left standing, a later slot
   * redefined with the same id (e.g. the GM re-typing the same player name) would let
   * the OLD holder back in via the token-only `hello` path, which never checks the room
   * password. Revoking here is what closes that bypass (see the "re-admit pin" test).
   * Scoped to `remove_slot`-class removal by the same "command"-cause gate above.
   *
   * **Ordering within the loop**: delete from `connections` BEFORE `send`/`close`. Two
   * reasons: (1) it's what {@link broadcastChange}'s caller-side comment above depends
   * on — the evicted slot must already be gone from `connections` by the time the send
   * loop runs; (2) it's what guards against reentrancy. `socket.close()` can, on a real
   * transport, eventually drive the room's own `leave(slotId, socket)` (wired as the ws
   * handler's `onClose`) — and `leave`'s guard (`this.connections.get(slotId) ===
   * socket`) only no-ops correctly if the map entry is already gone (or already
   * reclaimed by someone else) by the time it runs. Verified empirically (not assumed):
   * a real `ws.close()` fires `onClose` asynchronously — never synchronously inside this
   * loop — so `leave()` can only ever observe the map post-delete here, and its guard
   * makes that a clean no-op (no nested `broadcastChange()`) either way.
   */
  private evictOrphanedConnections(orphanedSlotIds: string[]): void {
    let revokedAny = false;
    for (const slotId of orphanedSlotIds) {
      const socket = this.connections.get(slotId);
      if (socket === undefined) continue; // nothing bound to this slot — nothing to evict
      this.connections.delete(slotId);
      socket.send(encode({ type: "game_kicked", reason: "removed" }));
      socket.close();
      if (this.tokens.delete(slotId)) revokedAny = true;
    }
    // One persist for the whole sweep, not one per evicted socket. `broadcastChange` has
    // many sync callers and must stay sync itself, so this is fire-and-forget — the
    // codebase's standing `void …catch(…)` idiom (mirrors `bind`/`leave`'s
    // `emitSystemEvent` calls just below).
    if (revokedAny) {
      void this.flushTokens().catch((e) => console.warn("game: evictOrphanedConnections token revoke persist failed", e));
    }
  }

  /**
   * Verify a reclaim token and resolve the slot id it belongs to, or `undefined`
   * when it matches no live slot. **Public**:
   * the roster + encounter rooms inject a `verifyToken` pointing here so a separate
   * `/ws/roster` / `/ws/encounter` socket can bind to the same verified slot the
   * `/ws/game` login issued — identity propagates across the rooms without merging
   * the transports. Used internally by the token-reclaim `hello` path too.
   */
  slotForToken(token: string): string | undefined {
    for (const [slotId, t] of this.tokens) if (t === token) return slotId;
    return undefined;
  }

  private firstGmSlot(): Slot | undefined {
    return Object.values(this.history.state.slots).find((s) => s.role === "gm");
  }

  /**
   * Resolve the GM slot the host key binds to, **bootstrapping one when the game has
   * no slots at all**. A brand-new in-memory game (`LVTT_WORLD` unset) or a fresh world
   * folder starts with `slots: {}`, so a hard "no gm slot ⇒ reject" would brick the
   * very first GM login and lock everyone out of an empty world. Instead, the *first*
   * GM-host-key login into a slot-less game **defines** the canonical `gm` slot on the
   * fly and binds to it, so the no-world dev loop and a fresh world both "just work."
   *
   * **This is what lets the ownership gate stay carve-out-free.** The bootstrap actor is a
   * *real* `gm` slot (defined here), bound to a verified token — so the gate's `roleOf` keys
   * on a real slot rather than needing an exemption for an un-slotted bootstrap actor.
   * The bootstrap fires **only while the slot table is empty**; once any slot exists this
   * falls through to the real lookup — a host key with a defined-but-non-`gm`-slot game
   * still resolves the existing `gm` slot (and a game with slots but no `gm` slot is
   * `undefined` → rejected, unchanged — this shouldn't happen once a game has any slots
   * at all, since `remove_slot` and `set_slot_role` both guard against dropping the last
   * `gm` slot in `packages/domain/src/game/reducer.ts`, but this path has no way to
   * repair it if it ever did). It is safe because a slot-less game has no players (the
   * player dropdown requires an existing slot), so the only actor that can reach this
   * path during bootstrap is the GM presenting the host key.
   */
  private async resolveOrBootstrapGmSlot(): Promise<Slot | undefined> {
    const existing = this.firstGmSlot();
    if (existing !== undefined) return existing;
    // Only bootstrap on a truly slot-less game; never invent a gm slot for a game
    // that already has a defined roster of slots.
    if (Object.keys(this.history.state.slots).length > 0) return undefined;
    await this.applyGameCommand(
      { type: "define_slot", actorId: GM_BOOTSTRAP_SLOT_ID, slotId: GM_BOOTSTRAP_SLOT_ID, name: "GM", role: "gm" },
      GM_BOOTSTRAP_SLOT_ID,
    );
    return this.history.state.slots[GM_BOOTSTRAP_SLOT_ID];
  }

  private async flushTokens(): Promise<void> {
    if (this.persistTokens === undefined) return;
    await this.persistTokens(this.tokenSnapshot());
  }

  /** Expose the durable-game flush (for callers that mutate view-state etc.). */
  async flushGame(): Promise<void> {
    if (this.persistGame !== undefined) await this.persistGame();
  }
}
