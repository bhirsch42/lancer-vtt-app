/**
 * The presence room (`/ws`) — the *first* state domain's server-authoritative ws room,
 * a **thin subclass of {@link CommandRoom}** alongside the roster + encounter rooms.
 * Sitting on the same base is what lets the single `roomWebSocket(…)` helper wire all three.
 *
 * Presence is the one domain whose broadcast shape genuinely differs, so it overrides
 * three base seams (the same "explicit override, never flatten" posture):
 *
 *  - **join/leave mutate the authoritative state directly** and broadcast `presence`.
 *    A socket opening/closing is *connection lifecycle*, not a client command (it
 *    carries no inverse and never touches the reducer), so it mutates `participants`
 *    directly — the two deliberate non-commands the architecture calls out.
 *  - **`broadcastChange` broadcasts each reducer event verbatim** (a presence event IS
 *    a `presence` server message) rather than wrapping them in a single `*_change`
 *    envelope the way the roster/encounter rooms do — presence has no whole-state
 *    change message.
 *
 * Everything else — per-actor undo/redo, the undo-state fan-out, ping/pong — is the
 * shared base machinery. Presence is never ownership-gated (it has no slots), so the
 * gate seam (`permits`) is unreachable.
 */
import { PresenceHistory } from "./history";
import {
  PROTOCOL_VERSION,
  encode,
  type ClientMessage,
  type Participant,
  type PackRef,
  type PresenceEvent,
  type PresenceState,
  type Command,
  type WelcomeMessage,
  type UndoStateMessage,
} from "@lancer-vtt/shared";
import { CommandRoom, type RoomSocket } from "./commandRoom";

export type { RoomSocket };

/**
 * The single in-memory presence room. Owns the authoritative `PresenceHistory` (the
 * participant list + per-actor undo over the presence `apply`) via the base, and the
 * connection lifecycle that grows/shrinks the participant set.
 *
 * `packs` is empty today — the presence `PresenceState` declares no reference-dependent
 * rules, so no compendium is wired into the bus yet.
 */
export class PresenceRoom extends CommandRoom<
  PresenceState,
  Command,
  PresenceEvent,
  PresenceHistory,
  WelcomeMessage,
  // Presence has no whole-state `*_change` message; `broadcastChange` is overridden to
  // emit the reducer events directly, so the `Change` shape is just a presence event.
  PresenceEvent,
  UndoStateMessage
> {
  private readonly packs: PackRef[] = [];
  /**
   * Presence self-assigns an ephemeral id per connection (it has no slots and is
   * never ownership-gated — the dormant `lvtt` connect-and-rename room). The
   * roster/encounter rooms bind to a verified slot instead; presence keeps the
   * self-assigned id its `set_name` protocol expects.
   */
  private nextId = 1;

  constructor(initial: PresenceState = { participants: [] }) {
    super(new PresenceHistory(initial));
  }

  protected logPrefix(): string {
    return "presence";
  }

  /**
   * Register a freshly-connected socket. Unlike the base join, presence *also* adds a
   * `Participant` to the authoritative state (connection lifecycle, not a command) and
   * broadcasts the new participant list. Returns the assigned id (= the actor id).
   */
  override join(socket: RoomSocket): string {
    const id = super.join(socket, String(this.nextId++));
    const participant: Participant = { id, name: `Pilot-${id}` };
    this.history.state = {
      ...this.history.state,
      participants: [...this.history.state.participants, participant],
    };
    this.broadcast({ type: "presence", participants: this.history.state.participants });
    return id;
  }

  /** Drop the socket and remove the participant (connection lifecycle), then broadcast. */
  override leave(id: string, socket?: RoomSocket): void {
    super.leave(id, socket);
    this.history.state = {
      ...this.history.state,
      participants: this.history.state.participants.filter((p) => p.id !== id),
    };
    this.broadcast({ type: "presence", participants: this.history.state.participants });
  }

  protected welcomeMessage(id: string): WelcomeMessage {
    const participant: Participant = { id, name: `Pilot-${id}` };
    return {
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      you: participant,
      // The participant is added by `join` *after* `super.join` sends this welcome, so
      // include it here so the joining client sees itself in the initial list.
      participants: [...this.history.state.participants, participant],
      packs: this.packs,
    };
  }

  /**
   * Presence has no `*_change` envelope — a reducer event already IS a `presence`
   * server message — so `broadcastChange` is overridden to emit each event verbatim.
   * This constructor exists only to satisfy the abstract base; it is never called
   * because the override below replaces `broadcastChange`. Presence never carries a
   * `seq`/watermark (that machinery is scoped to roster/encounter),
   * so `_watermark` is unused — required only to satisfy the base's signature.
   */
  protected changeMessage(events: PresenceEvent[], _watermark: number): PresenceEvent {
    return events[events.length - 1]!;
  }

  protected undoStateMessage(actorId: string): UndoStateMessage {
    return { type: "undo_state", ...this.history.undoState(actorId) };
  }

  /** Presence is never ownership-gated (no slots); the base never calls this. */
  protected permits(): boolean {
    return true;
  }

  /**
   * Broadcast each reducer event verbatim (a presence event is itself a server
   * message), then each actor's own undo-state — the presence-shaped change broadcast.
   */
  protected override broadcastChange(events: PresenceEvent[]): void {
    for (const event of events) this.broadcast(event);
    this.broadcastUndoState();
  }

  /** Send a raw server message to every connected socket. */
  private broadcast(msg: PresenceEvent): void {
    this.sendAll(encode(msg));
  }

  /** The participant set (test/diagnostic read). */
  get participants(): Participant[] {
    return this.history.state.participants;
  }

  /**
   * Handle one decoded client message from connection `id`: a command/undo/redo runs
   * through the base's authoritative loop; a ping pongs. Presence is never gated.
   * `socket` (the `WiredRoom` interface parameter) is
   * threaded into {@link applyCommand} for interface consistency, but presence carries
   * no `seq` and never touches the watermark machinery (its `onRejected` is the base's
   * untouched no-op).
   */
  handle(id: string, msg: ClientMessage, socket?: RoomSocket): void | Promise<void> {
    switch (msg.type) {
      case "command":
        // The issuing actor is this connection (`id`): undo is keyed by who submitted
        // the command. Presence has no ownership gate, so `denyLabel` is unreachable.
        return this.applyCommand(msg.command, id, { denyLabel: "n/a", socket });
      case "undo":
        return this.undo(id);
      case "redo":
        return this.redo(id);
      case "ping":
        this.pong(id, msg.t);
        break;
    }
  }
}
