/**
 * `CommandRoom<S, Cmd, Event, Hist>` — the server-authoritative ws-room base shared by
 * every command domain (roster, encounter, presence). It owns the *machinery* wrapped
 * around a domain `History`: the connected sockets, join/leave, the apply→flush→broadcast
 * loop, per-actor undo-state fan-out, the ping/pong liveness reply, the ownership gate
 * wrapper, and the `flushThen` persist combinator.
 *
 * It is the room-layer analogue of `History<S, Cmd, Event>` (`@lancer-vtt/domain`): where
 * `History` owns the per-actor undo/redo machinery, `CommandRoom` owns the per-room
 * transport machinery, and the room *holds* a `History` (typed as `Hist`).
 *
 * **What stays in the subclass (the genuine per-domain behavior, never flattened):**
 *   - the wire-message *shapes* differ per domain (`roster_welcome` vs
 *     `encounter_welcome`, `roster_change` vs `encounter_change`, …), so the three
 *     message constructors are `abstract`: `welcomeMessage` / `changeMessage` /
 *     `undoStateMessage`.
 *   - the ownership gate calls the domain's predicate (`canIssueRoster` vs
 *     `canIssueEncounter`), so `permits` is `abstract`.
 *   - genuine extra behavior — the encounter room's intent-resolution + the
 *     duration-bus/burn turn-hooks — stays as **overrides on the subclass**, exactly
 *     the same "explicit extension point, never flatten" posture `EncounterHistory`
 *     takes with `History.onApplied`. The base provides the seams those overrides
 *     call (`applyAndFlush`, `flushThen`, `broadcastChange`), not the behavior.
 *
 * **The persist hook** (`Persist<S>`) is optional write-through: `flushThen(after)` runs
 * `after` synchronously when no hook is wired (the in-memory rooms + every room test —
 * a void contract) and only goes async (await write → run `after`) with a store attached.
 * The encounter room overrides the *flush body* (snapshot + append-only log) but reuses
 * the same sync-when-unwired discipline (its own `EncounterPersist`).
 */
import type { History } from "@lancer-vtt/domain";
import { type ActorRole } from "@lancer-vtt/domain";
import { encode } from "@lancer-vtt/shared";

/** Anything `encode` accepts — the union of every domain's wire message. */
type Encodable = Parameters<typeof encode>[0];

/** The minimal broadcast surface a room needs from a connection. */
export type RoomSocket = {
  send(data: string): void;
}

/**
 * **Stamp a command's `actorId` from the socket's verified bound id.** Identity is
 * server-authoritative: the wire envelope carries no `actorId`, so before applying we
 * overwrite the command-object `actorId` (which the reducer + inverse + replay
 * single-source off) with the verified slot id. A `batch` recurses so every nested leaf
 * is stamped too — a forged inner `actorId` can never smuggle a different identity
 * through a batch.
 *
 * Generic over any command shape with a `type` (and an optional `actorId`): both
 * `RosterCommand` and `EncounterCommand` satisfy it. Returns a stamped copy (the
 * inbound command is opaque wire data; we never mutate it in place).
 */
export function stampActor<Cmd extends { type: string }>(command: Cmd, actorId: string): Cmd {
  if (command.type === "batch") {
    const batch = command as Cmd & { commands: Cmd[] };
    return { ...batch, actorId, commands: batch.commands.map((c) => stampActor(c, actorId)) };
  }
  return { ...command, actorId };
}

/**
 * The **role resolver** the ownership gate keys on: maps an `actorId` (a slot id) to its
 * slot role, or `undefined` when the actor has no slot. The boot layer
 * (`world/rooms.ts`) injects one reading the live `GameState.slots`; left undefined the
 * room is **un-gated** (direct room construction in unit tests — no game/slots, so no
 * ownership to enforce). A GM (`gm` role) may issue anything; a player only what it owns.
 */
export type RoleOf = (actorId: string) => ActorRole;

/**
 * The minimal shape `CommandRoom` needs from any per-actor history (every domain
 * history is a `History<S, Cmd, Event>`, but stated structurally so the encounter's
 * extending subclass type still satisfies it).
 */
type RoomHistory<S, Cmd extends { type: string }, Event> = Pick<
  History<S, Cmd, Event>,
  "state" | "applyCommand" | "undo" | "redo" | "undoState" | "scopeOf"
>;

/**
 * The base for a server-authoritative ws room over one command domain.
 *
 * - `S` / `Cmd` / `Event` mirror the domain's `History` generics.
 * - `Hist` is the concrete history class the room holds (`RosterHistory`,
 *   `EncounterHistory`, `PresenceHistory`) — generic so `this.history` keeps its
 *   precise type for the subclass's overrides.
 * - `Welcome` / `Change` / `Undo` are the domain's wire server-message shapes the
 *   three abstract constructors build (each carries its own `type` discriminant).
 */
export abstract class CommandRoom<
  S,
  Cmd extends { type: string },
  Event,
  Hist extends RoomHistory<S, Cmd, Event>,
  Welcome extends Encodable = Encodable,
  Change extends Encodable = Encodable,
  Undo extends Encodable = Encodable,
> {
  protected readonly history: Hist;
  /**
   * slot id → the set of its **live sockets**, for broadcasting. A slot is NOT a single
   * connection: a GM driving from the `lvtt` CLI while *also* watching in a browser binds
   * **two** sockets to the same `gm` slot, and a co-op pair could share a player slot.
   * Both must receive every broadcast, so each slot fans out to a `Set` of sockets rather
   * than a single "latest wins" entry (which would evict the watcher the moment the CLI's
   * short-lived connection rebound the slot). Attribution is still by slot id — every
   * command is stamped with it regardless of which of the slot's sockets issued it.
   */
  protected readonly sockets = new Map<string, Set<RoomSocket>>();
  /** Ownership-gate role resolver; undefined ⇒ un-gated. */
  protected readonly roleOf?: RoleOf;
  /**
   * **Per-socket "highest seq processed" watermark** — keyed on the connection object
   * itself, NOT the slot id. A slot can hold SEVERAL live sockets (a GM on the `lvtt`
   * CLI *and* watching in a browser, both bound to `gm`); each connection runs its OWN
   * independent client-side `seq` counter, so stamping one socket's watermark onto a
   * broadcast bound for a *different* socket on the same slot would corrupt that
   * socket's own unacked-queue drop math. {@link touchWatermark} advances an entry;
   * {@link watermarkFor} reads one (defaulting to 0 for a socket that has never sent a
   * seq-carrying command). Entries are cleaned up in {@link leave}.
   */
  protected readonly watermarks = new Map<RoomSocket, number>();

  protected constructor(history: Hist, roleOf?: RoleOf) {
    this.history = history;
    this.roleOf = roleOf;
  }

  /** The current authoritative raw state (test/diagnostic read). */
  get state(): S {
    return this.history.state;
  }

  /** Number of connected sockets across every slot (test/diagnostic read). */
  get size(): number {
    let n = 0;
    for (const set of this.sockets.values()) n += set.size;
    return n;
  }

  // ── socket fan-out helpers (one slot may hold several live sockets) ────────────────

  /** Send a pre-encoded frame to every live socket across all slots. */
  protected sendAll(raw: string): void {
    for (const set of this.sockets.values()) for (const ws of set) ws.send(raw);
  }

  /** Send a pre-encoded frame to every live socket bound to one actor's slot. */
  protected sendActor(actorId: string, raw: string): void {
    const set = this.sockets.get(actorId);
    if (set === undefined) return;
    for (const ws of set) ws.send(raw);
  }

  /** Send a pre-encoded frame to every live socket EXCEPT those bound to slot `by`. */
  protected sendAllExcept(by: string, raw: string): void {
    for (const [slotId, set] of this.sockets) {
      if (slotId === by) continue;
      for (const ws of set) ws.send(raw);
    }
  }

  // ── per-domain seams (the genuine differences) ──────────────────────────────────

  /** Build the `*_welcome` message sent to a freshly-joined connection `id`. */
  protected abstract welcomeMessage(id: string): Welcome;

  /**
   * Build the `*_change` broadcast carrying the new raw state + reducer events, stamped
   * with the RECIPIENT socket's own `watermark` (see {@link RosterChangeMessage.watermark}'s
   * doc). The concrete subclass embeds `watermark` directly into its literal return (like
   * `state`/`events`) so the wire type's required field stays honestly typed end to end.
   */
  protected abstract changeMessage(events: Event[], watermark: number): Change;

  /**
   * Build the **per-socket** `*_change` message for `slotId` — the fog-of-war seam. Default
   * is the same shared blob for every socket ({@link changeMessage}), which is what the
   * roster room (never overrides this) sends. {@link EncounterRoom} overrides it to project
   * `state` per viewer and filter `events` for concealed combatants
   * (`projectEncounterFor`/`visibleTo`, `@lancer-vtt/domain`).
   *
   * `before` is the state immediately BEFORE the command that produced `events` was applied —
   * needed only by a subclass that must classify an event's PRE-apply visibility (a
   * `remove_combatant`'s combatant is already gone from the POST-apply state a pure filter
   * would otherwise have nothing left to check against). Defaults to the live (post-apply)
   * state for every call site with no meaningful "before" to offer (undo/redo's own lifecycle
   * hooks, and every `EncounterRoom`-internal follow-up resolution — none of which ever removes
   * a combatant) — passing the same state for both is harmless (there is no discrepancy to
   * resolve).
   *
   * `watermark` is **per-socket, not per-slot** ({@link broadcastChange} now calls this ONCE
   * PER SOCKET, not once per slot, precisely so this can differ within one slot's fan-out) —
   * defaults to `0` only for the rare direct call with nothing better to offer.
   *
   * `ctx.before`/`ctx.watermark` are bundled into one options object (rather than two more
   * positional params) to stay under the repo's `max-params-3` gate (`CODE_STYLE.md`).
   */
  protected changeMessageFor(_slotId: string, events: Event[], ctx: { before?: S; watermark?: number } = {}): Change {
    const { before: _before = this.history.state, watermark = 0 } = ctx;
    return this.changeMessage(events, watermark);
  }

  /**
   * Build one actor's `undo_state` message from its stacks, for the given `scope`
   * (default `""`, the single scope every unscoped room keeps). The roster room reads
   * `undoState(actorId, scope)` and stamps the scope onto the message; encounter/presence
   * ignore the param.
   */
  protected abstract undoStateMessage(actorId: string, scope: string): Undo;

  /**
   * The ownership gate: is `actorId` permitted to issue `command`? The subclass
   * defers to its domain predicate (`canIssueRoster` / `canIssueEncounter`). Called
   * only when a `roleOf` resolver is wired — {@link allowed} short-circuits to `true`
   * otherwise (the un-gated path).
   */
  protected abstract permits(command: Cmd, actorId: string): boolean;

  /**
   * The `History`-partition-key argument {@link applyCommand} passes to the
   * underlying `history.applyCommand` — deliberately a SEPARATE concept from
   * `actorId` itself, which stays the real issuing identity used for the gate
   * ({@link allowed}) and the post-apply hook ({@link onApplied}, e.g. the feed
   * bridge). Default: identity (`actorId` unchanged) — every domain except the
   * encounter room keeps per-actor undo, so its stack key is exactly the issuing actor.
   *
   * `EncounterRoom` overrides this to collapse every GAMEPLAY command onto ONE shared
   * constant key regardless of which slot issued it, while an annotation command (its
   * own per-author `scopeOf` sub-partition) keeps the real actor. Only the History
   * partition changes — `command.actorId` (stamped separately, `stampActor`) still
   * carries the real actor for the reducer/gate/feed/forward-log, untouched by this seam.
   */
  protected historyActorId(_command: Cmd, actorId: string): string {
    return actorId;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────────

  /**
   * Register a freshly-connected socket **bound to a verified slot id**. The room is
   * authoritative over the connection→actor binding: `slotId` is the verified login slot
   * (from the `roster_hello` / `encounter_join` token handshake), and it IS the actor id
   * every command from this socket is attributed to — never a self-assigned `Pilot-N`.
   * Sends the domain `*_welcome` (with `you.id` = the bound id) + its initial undo-state.
   * Returns the bound id.
   *
   * Slots are locked to one live `/ws/game` connection each (the Game room kicks the
   * incumbent on reconnect), but a roster/encounter socket is a *separate* connection and
   * a slot may hold **several at once** — a GM with the `lvtt` CLI open while also watching
   * in a browser, both bound to `gm`. Every one of them is **added** to the slot's socket
   * set so it receives every broadcast.
   */
  join(socket: RoomSocket, slotId: string): string {
    const id = slotId;
    let set = this.sockets.get(id);
    if (set === undefined) {
      set = new Set<RoomSocket>();
      this.sockets.set(id, set);
    }
    set.add(socket);
    socket.send(encode(this.welcomeMessage(id)));
    // The default-scope availability on connect (empty for a fresh actor). A scoped
    // client's per-window scopes stay empty until its first edit pushes a scoped
    // `undo_state`.
    socket.send(encode(this.undoStateMessage(id, "")));
    return id;
  }

  /**
   * Drop a disconnected socket from its slot's set; the slot key is removed once its last
   * socket leaves. Pass the **specific** `socket` so a co-viewer on the same slot survives
   * (the production `onClose` always does — it is how the CLI's short-lived connection
   * departs without taking the browser's down with it). Omitting `socket` drops the whole
   * slot, a convenience for the one-socket-per-slot unit tests. The actor's undo stacks
   * persist in `history` either way.
   */
  leave(id: string, socket?: RoomSocket): void {
    if (socket === undefined) {
      const whole = this.sockets.get(id);
      if (whole !== undefined) for (const ws of whole) this.watermarks.delete(ws);
      this.sockets.delete(id);
      return;
    }
    const set = this.sockets.get(id);
    if (set === undefined) return;
    set.delete(socket);
    this.watermarks.delete(socket);
    if (set.size === 0) this.sockets.delete(id);
  }

  // ── seq-watermark tracking ────────────────────────────────────────────────────

  /**
   * Advance `socket`'s watermark to `seq` (a no-op if `seq` isn't higher than the
   * current value — the counter never goes backwards). Call this at message
   * INTAKE, before the gate/reducer runs, for every seq-carrying message
   * (`roster_command`/`encounter_command`) — bumping unconditionally up front is
   * what makes "advances on both apply AND reject" trivially true regardless of
   * which downstream apply path (the plain gated loop, or a room's own
   * referee-hooked/bespoke path) ends up processing the command; neither needs to
   * know about `seq` at all.
   */
  protected touchWatermark(socket: RoomSocket, seq: number): void {
    const current = this.watermarks.get(socket) ?? 0;
    if (seq > current) this.watermarks.set(socket, seq);
  }

  /** Read `socket`'s current watermark (0 if it has never sent a seq-carrying command). */
  protected watermarkFor(socket: RoomSocket): number {
    return this.watermarks.get(socket) ?? 0;
  }

  /**
   * Send a rejection payload, correctly per-socket — a rejection MUST carry a watermark
   * or the client's unacked queue never drains. `build` receives a watermark value and
   * returns the room's own rejection message shape.
   *
   *  - When the ORIGINATING `socket` is known (every `roster_command`/
   *    `encounter_command` reject path threads it) — send ONLY to that socket,
   *    stamped with ITS OWN watermark. This is the load-bearing case: sending to
   *    every socket on the actor's slot would hand a browser tab the CLI
   *    connection's watermark (or vice versa), corrupting whichever one didn't
   *    issue this command.
   *  - When `socket` is `undefined` (a non-seq path — e.g. the encounter room's
   *    `encounter_intent` pre-dice rejections, which carry no `seq` at all) — fall
   *    back to fanning out to every socket on `actorId`'s slot, but STILL stamping
   *    each one with its OWN watermark (never one shared value) rather than
   *    guessing which specific socket issued the intent.
   */
  protected sendRejection(
    actorId: string,
    socket: RoomSocket | undefined,
    build: (watermark: number) => Encodable,
  ): void {
    if (socket !== undefined) {
      socket.send(encode(build(this.watermarkFor(socket))));
      return;
    }
    const set = this.sockets.get(actorId);
    if (set === undefined) return;
    for (const ws of set) ws.send(encode(build(this.watermarkFor(ws))));
  }

  // ── the gate ─────────────────────────────────────────────────────────────────────

  /**
   * Is `actorId` permitted to issue `command`? Un-gated (always `true`) when no
   * `roleOf` resolver is wired; otherwise defers to the subclass's domain predicate via
   * {@link permits}. Keyed on the issuing actor.
   */
  protected allowed(command: Cmd, actorId: string): boolean {
    if (this.roleOf === undefined) return true;
    return this.permits(command, actorId);
  }

  // ── apply / undo / redo (the shared loop) ─────────────────────────────────────────

  /**
   * Refuse a wire command that is, or batches, an inverse-only type (`@lancer-vtt/domain`'s
   * `hasInverseOnly*Command`) — the undo plumbing only this room's own undo/redo applies. Called
   * at wire intake only, before any gate or referee hook: every internal `restore_*` is
   * unvalidated by design, so the wire is the one path where one could write a shape forward
   * validation would reject. Relayed like a permission denial so the sender sees why.
   */
  protected refuseInverseOnly(command: Cmd, actorId: string, socket?: RoomSocket): void {
    console.warn(`${this.logPrefix()}: refused inverse-only command ${command.type} from ${actorId}`);
    this.onRejected(actorId, {
      reason: `${command.type} denied (inverse-only: applied by undo, never sent)`,
      category: "permission",
      socket,
    });
  }


  /**
   * Apply a gated command on behalf of `actorId`, then flush+broadcast. A denied
   * command is a logged no-op (no apply, no broadcast); a `CommandError` from the
   * reducer is a logged no-op too. `denyLabel` names the gate ("not owner" /
   * "not controller") for the diagnostic log. Returns the `flushThen` chain.
   *
   * `socket` is the ORIGINATING connection, when this apply is driven by a seq-carrying
   * `roster_command`/`encounter_command` — threaded through to {@link onRejected} so a
   * reject relay stamps THAT socket's own watermark (never approximated across the whole
   * slot). The caller is expected to have already bumped that socket's watermark via
   * {@link touchWatermark} at intake (before this runs), so the successful-apply branch
   * needs no further seq handling here — {@link broadcastChange} reads each socket's own
   * tracked value directly.
   * `undefined` for every non-seq caller (presence, and any bespoke room path that
   * doesn't carry a seq) — `onRejected`'s default no-op ignores it either way.
   *
   * `opts.denyLabel`/`opts.socket` are bundled into one options object (rather than
   * two more positional params) to stay under the repo's `max-params-3` gate
   * (`CODE_STYLE.md`).
   */
  protected applyCommand(
    command: Cmd,
    actorId: string,
    opts: { denyLabel: string; socket?: RoomSocket },
  ): void | Promise<void> {
    const { denyLabel, socket } = opts;
    if (!this.allowed(command, actorId)) {
      console.warn(
        `${this.logPrefix()}: denied command ${command.type} from ${actorId} (${denyLabel})`,
      );
      this.onRejected(actorId, { reason: `${command.type} denied (${denyLabel})`, category: "permission", socket });
      return;
    }
    const before = this.history.state;
    const result = this.history.applyCommand(command, this.historyActorId(command, actorId));
    if (!result.ok) {
      // An *expected* reducer rejection — a logged no-op (no apply, no broadcast). A
      // genuine bug still throws out of the reducer and propagates past here.
      console.warn(`${this.logPrefix()}: rejected command from ${actorId}: ${result.error.message}`);
      this.onRejected(actorId, { reason: result.error.message, category: "illegal", socket });
      return;
    }
    // The undo-state push must name the **affected scope** so a scoped client updates
    // only that subject's availability. The history owns the scope rule; we read it
    // back here. Unscoped rooms get `""`.
    const scope = this.history.scopeOf(command);
    this.onApplied(command, actorId, before);
    return this.flushThen(() => this.broadcastChange(result.value, scope, before));
  }

  /**
   * Hook fired **after a command is successfully applied** (post-gate, post-reducer,
   * before broadcast). Default no-op; {@link EncounterRoom} overrides it to bridge the
   * command into the shared game feed as a `system` activity line, gated by fog-of-war
   * feed suppression. Not fired for a denied/rejected command (it returns earlier).
   * `before` is the state immediately prior to this command (see {@link changeMessageFor}'s
   * doc for why a subclass needs it — a `remove_combatant`'s concealment can only be
   * classified against the pre-apply state).
   */
  protected onApplied(_command: Cmd, _actorId: string, _before: S): void {
    /* default: no feed bridge */
  }

  /**
   * Hook fired when a command was **rejected** before it could change state — either
   * the ownership gate denied it (`"permission"`) or the reducer hard-rejected it
   * (`"illegal"`). Default no-op (the rejection is still logged either way); a
   * subclass overrides it to relay the reason to the originating socket so a CLI/UI
   * can report it honestly instead of guessing (see {@link EncounterRoom}, {@link
   * RosterRoom}). Only the two categories the *shared* loop can produce are passed
   * here; the encounter room raises the finer pre-dice intent categories
   * (`economy`/`range`/`unresolvable`) from its own resolve path.
   *
   * `detail.socket` is the ORIGINATING connection when known ({@link applyCommand}
   * threads it for `roster_command`/`encounter_command`); `undefined` for a non-seq
   * reject path (e.g. the encounter's
   * `encounter_intent` pre-dice gates). An overriding subclass should route both
   * through {@link sendRejection} rather than re-deriving the per-socket-vs-per-slot
   * fanout itself. `reason`/`category`/`socket` are bundled into one options object
   * (rather than three more positional params) to stay under the repo's
   * `max-params-3` gate (`CODE_STYLE.md`).
   */
  protected onRejected(_actorId: string, _detail: { reason: string; category: "permission" | "illegal"; socket?: RoomSocket }): void {
    /* default: rejection is logged, not relayed */
  }

  /**
   * Undo `actorId`'s last command in `scope` (default `""`) and flush+broadcast, or
   * — on a no-op (nothing to undo, or a stale inverse rejected) — just re-send that
   * actor's undo-state for that scope.
   */
  protected undo(actorId: string, scope = ""): void | Promise<void> {
    // undo/redo never return `err` (a stale inverse is `ok([])`, the no-op-discard
    // seam); a non-empty event list means something changed.
    const before = this.history.state;
    const result = this.history.undo(actorId, scope);
    const events = result.ok ? result.value : [];
    if (events.length > 0) return this.flushThen(() => this.broadcastChange(events, scope, before));
    this.sendUndoState(actorId, scope);
  }

  /** Redo `actorId`'s last undone command in `scope` (default `""`). Mirror of {@link undo}. */
  protected redo(actorId: string, scope = ""): void | Promise<void> {
    const before = this.history.state;
    const result = this.history.redo(actorId, scope);
    const events = result.ok ? result.value : [];
    if (events.length > 0) return this.flushThen(() => this.broadcastChange(events, scope, before));
    this.sendUndoState(actorId, scope);
  }

  /** Reply to a `ping` with a `pong` carrying its timestamp, to the pinging slot's sockets. */
  protected pong(id: string, t: number): void {
    this.sendActor(id, encode({ type: "pong", t }));
  }

  // ── persistence combinator ────────────────────────────────────────────────────────

  /**
   * Run `after` once the write-through flush lands (ack-after-write). The base is
   * **memory-only by default** — there is nothing to await, so `after` runs
   * **synchronously** and `handle` returns `void`, keeping the synchronous broadcast
   * contract for every un-persisted room + test. A subclass with a store overrides this
   * to `await` its write before running `after`.
   */
  protected flushThen(after: () => void | Promise<void>): void | Promise<void> {
    return after();
  }

  // ── broadcast ─────────────────────────────────────────────────────────────────────

  /** A human label for diagnostic logs (e.g. `roster`, `encounter <id>`). */
  protected abstract logPrefix(): string;

  protected sendUndoState(actorId: string, scope = ""): void {
    this.sendActor(actorId, encode(this.undoStateMessage(actorId, scope)));
  }

  /** Send each connected actor *their own* undo/redo availability for `scope` (default `""`). */
  protected broadcastUndoState(scope = ""): void {
    for (const [actorId, set] of this.sockets) {
      const raw = encode(this.undoStateMessage(actorId, scope));
      for (const ws of set) ws.send(raw);
    }
  }

  /**
   * Broadcast the new authoritative raw state + the reducer events to every socket, then
   * each actor's own undo-state **for the affected `scope`** (default `""` for an unscoped
   * room). Clients recompute any derived view from the raw state locally.
   *
   * **Per-socket, not a single shared blob**: {@link changeMessageFor} is called ONCE PER
   * SOCKET (not once per slot) — a room that projects per-viewer (`EncounterRoom`) needs a
   * different `state`/`events` per SLOT, and every socket ALSO needs its own `watermark` (a
   * slot can hold several sockets — CLI + browser — each with an independent seq counter, so
   * a value correct for one would corrupt another's unacked-queue math). Re-encoding per
   * socket rather than per slot costs a little more, an accepted tradeoff at table scale.
   */
  protected broadcastChange(events: Event[], scope = "", before: S = this.history.state): void {
    for (const [slotId, set] of this.sockets) {
      for (const ws of set) {
        ws.send(encode(this.changeMessageFor(slotId, events, { before, watermark: this.watermarkFor(ws) })));
      }
    }
    this.broadcastUndoState(scope);
  }
}
