/**
 * The roster domain's server-authoritative ws room, a **thin subclass of {@link CommandRoom}**.
 * The base owns the transport machinery — sockets, join/leave, the apply→flush→broadcast loop,
 * per-actor undo-state fan-out, ping/pong, the `flushThen` persist combinator, and the
 * ownership-gate wrapper. This subclass supplies only the roster-specific pieces:
 *
 *  - the `History` it holds is a `RosterHistory` over `applyRoster` with a **server-side
 *    `Compendium` injected as `ctx.compendium`** — loaded locally via `loadCoreCompendium`, never
 *    on the wire; running the reducer server-side is what makes the room authoritative;
 *  - the three wire-message constructors (`roster_welcome` / `roster_change` /
 *    `undo_state`) and the ownership predicate (`canIssueRoster`);
 *  - the write-through flush body (`roster.json` via the `RosterPersist` hook).
 *
 * Reconciliation is last-write-wins: the room applies authoritatively and broadcasts
 * the whole new raw state; an optimistic client snaps to it. A stale inverse is
 * rejected as a no-op by `RosterHistory`, not rebased (the deferred-OT seam). The wire
 * carries the raw command/delta and the raw state, **never computed stats** — every client
 * recomputes locally from the raw state + its own compendium.
 */
import {
  RosterHistory,
  canIssueRoster,
  emptyRoster,
  hasInverseOnlyRosterCommand,
  type RosterState,
  type RosterUndoState,
  type RosterCommand,
  type RosterEvent,
} from "@lancer-vtt/domain";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  PROTOCOL_VERSION,
  type Participant,
  type PackRef,
  type RosterClientMessage,
  type RosterServerMessage,
} from "@lancer-vtt/shared";
import { CommandRoom, stampActor, type RoleOf, type RoomSocket } from "./commandRoom";

// Re-exported for the room's consumers/tests; the canonical decls live in `./commandRoom`.
export type { RoleOf, RoomSocket };

/** The pack set a roster room resolves against — the join-handshake advertise shape. */
export function rosterPacks(compendium: Compendium): PackRef[] {
  return compendium.packs.map((p) => ({ id: p.id, version: p.manifest.version }));
}

/**
 * The write-through persistence hook a room flushes its raw state through after a successful
 * apply, **before** it acks/broadcasts — ack-after-write, so a clean restart loses nothing. The
 * boot layer (`world/rooms.ts`) injects one that writes `roster.json`; left undefined the room is
 * memory-only.
 */
export type RosterPersist = (state: RosterState) => Promise<void>;

/** Named arguments for the {@link RosterRoom} constructor — all default (an empty `{}` is valid). */
export type RosterRoomArgs = {
  compendium?: Compendium;
  initial?: RosterState;
  persist?: RosterPersist;
  roleOf?: RoleOf;
}

/**
 * Room identity/hosting is deliberately minimal: a single room with an advertise-on-join
 * handshake, no membership management beyond join/leave.
 */
export class RosterRoom extends CommandRoom<
  RosterState,
  RosterCommand,
  RosterEvent,
  RosterHistory,
  Extract<RosterServerMessage, { type: "roster_welcome" }>,
  Extract<RosterServerMessage, { type: "roster_change" }>,
  Extract<RosterServerMessage, { type: "undo_state" }>
> {
  private readonly packs: PackRef[];
  /** Write-through hook; undefined ⇒ memory-only. */
  private readonly persist?: RosterPersist;

  constructor(args: RosterRoomArgs = {}) {
    const {
      compendium = loadCoreCompendium(),
      initial = emptyRoster(),
      persist,
      roleOf,
    } = args;
    super(new RosterHistory(initial, compendium), roleOf);
    this.packs = rosterPacks(compendium);
    this.persist = persist;
  }

  protected logPrefix(): string {
    return "roster";
  }

  /**
   * The full raw roster snapshot — a plain, synchronous read; no I/O. The driver-captured half
   * of a `reset_world`'s `CapturedWorld` payload (`packages/domain/src/game/commands.ts`).
   */
  snapshotForReset(): RosterState {
    return this.history.state;
  }

  /**
   * Replace the whole roster wholesale, persist, and broadcast (`roster_change`) to
   * every connected `/ws/roster` socket — the world-reset apply/restore counterpart to
   * {@link snapshotForReset}. **Bypasses the roster's OWN per-actor undo entirely** — deliberate:
   * `reset_world`/`restore_world` ride the GAME domain's undo stack instead, so this is a
   * driver-invoked overwrite, never a `RosterCommand`, and never touches `RosterHistory`'s
   * undo/redo stacks.
   */
  async replaceForReset(state: RosterState): Promise<void> {
    this.history.state = state;
    await this.flushThen(() => this.broadcastChange([]));
  }

  protected welcomeMessage(id: string): Extract<RosterServerMessage, { type: "roster_welcome" }> {
    // `id` is the verified slot id this socket bound to — `you.id` carries it back so the
    // optimistic client attributes its local applies + stamps `create_pilot.owner` to the
    // verified identity.
    const you: Participant = { id, name: id };
    return {
      type: "roster_welcome",
      protocol: PROTOCOL_VERSION,
      you,
      // The full authoritative raw state — the client seeds its local history from
      // this and recomputes stats locally. Opaque on the wire.
      state: this.history.state,
      // The pack set the room's authority loaded, advertised so a client can confirm
      // it resolves the same compendium.
      packs: this.packs,
    };
  }

  protected changeMessage(
    events: RosterEvent[],
    watermark: number,
  ): Extract<RosterServerMessage, { type: "roster_change" }> {
    return { type: "roster_change", state: this.history.state, events, watermark };
  }

  /**
   * Relay a rejection to the originating socket — the roster analogue of `EncounterRoom`'s
   * `onRejected` override. The base's default is a no-op, which would leave a rejected
   * `roster_command` with NO wire signal at all: an optimistic client would have neither an ack
   * nor a reject to reconcile against, so a silently-denied command (the ownership gate, most
   * commonly) would wedge its unacked queue forever, waiting on a watermark that would never
   * arrive except by coincidence of later unrelated traffic. Routed through the base's
   * {@link CommandRoom.sendRejection} so the per-socket-not-per-slot watermark rule is enforced
   * in one place rather than re-derived here.
   */
  protected override onRejected(
    actorId: string,
    detail: { reason: string; category: "permission" | "illegal"; socket?: RoomSocket },
  ): void {
    const { reason, category, socket } = detail;
    this.sendRejection(actorId, socket, (watermark) => ({
      type: "roster_command_rejected",
      reason,
      category,
      watermark,
    }));
  }

  protected undoStateMessage(
    actorId: string,
    scope = "",
  ): Extract<RosterServerMessage, { type: "undo_state" }> {
    // Scoped availability: read the actor's stacks *for this scope* and stamp the scope onto
    // the message so the client keys its `Map<scope, UndoState>` correctly. A window reads only
    // its own subject.
    const u: RosterUndoState = this.history.undoState(actorId, scope);
    return { type: "undo_state", scope, ...u };
  }

  /**
   * The ownership gate: defers to the pure `canIssueRoster` predicate
   * over the actor's slot role + the live roster state (pilot ownership). Called by
   * the base only when a `roleOf` resolver is wired.
   */
  protected permits(command: RosterCommand, actorId: string): boolean {
    return canIssueRoster({ command, actorId, role: this.roleOf!(actorId), state: this.history.state });
  }

  /**
   * Run `after` once the write-through flush lands (ack-after-write). Memory-only (no
   * `persist`) ⇒ `after` runs synchronously (the base default). With a store wired the
   * flush is awaited and broadcast happens after it resolves.
   */
  protected override flushThen(after: () => void | Promise<void>): void | Promise<void> {
    if (this.persist === undefined) return after();
    return this.persist(this.history.state).then(after);
  }

  /**
   * Handle one decoded client message from connection `id`: a command/undo/redo runs
   * through the base's gated authoritative loop and broadcasts; a rejected command is a
   * logged no-op (relayed — see {@link onRejected}); a ping pongs back to just that
   * socket. `socket` is the ORIGINATING connection —
   * threaded into {@link CommandRoom.touchWatermark} at intake (advancing this socket's
   * watermark before the gate/reducer runs, so it advances on apply OR reject uniformly)
   * and into {@link applyCommand} so a reject relay stamps THIS socket's own watermark.
   * Optional only so the many unit tests calling `handle` directly (no real transport)
   * keep compiling — the live ws wiring (`index.ts`) always supplies one.
   */
  handle(id: string, msg: RosterClientMessage, socket?: RoomSocket): void | Promise<void> {
    switch (msg.type) {
      case "roster_command": {
        // Identity is server-authoritative: attribute to the socket's
        // bound slot id (`id`), NOT a client-asserted envelope id (there is none), and
        // **stamp `command.actorId` = the bound id** before applying so the gate,
        // reducer, and inverse all single-source off the verified identity. Opaque on
        // the wire; narrowed to the domain's RosterCommand here.
        if (socket !== undefined) this.touchWatermark(socket, msg.seq);
        const command = stampActor(msg.command as RosterCommand, id);
        // Owner-gating already keeps a player off another pilot's inverses; this closes the
        // wire to the unvalidated restores outright, including on the player's own pilots.
        if (hasInverseOnlyRosterCommand(command)) return this.refuseInverseOnly(command, id, socket);
        return this.applyCommand(command, id, { denyLabel: "not owner", socket });
      }
      case "roster_undo":
        // Scope selects which subject's stack to walk back; a client that omits it gets
        // `""`, the whole-actor stack.
        return this.undo(id, msg.scope ?? "");
      case "roster_redo":
        return this.redo(id, msg.scope ?? "");
      case "roster_hello":
        // The hello is verified + bound at the ws layer (index.ts) before this room
        // ever sees a message; a stray one here is a no-op.
        break;
      case "ping":
        this.pong(id, msg.t);
        break;
    }
  }
}
