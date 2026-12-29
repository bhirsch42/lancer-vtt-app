/** The presence domain: its state, its commands, its reducer, and the `/ws` room protocol. */

import type { PROTOCOL_VERSION } from "./endpoints";
import { err, ok, type Result } from "./result";
import { type ApplyCtx, type ApplyResult, applyWithReducer, type Batch, CommandError, type LeafReducer } from "./command-bus";
import type { PackRef, Participant, PingMessage, PongMessage, UndoStateMessage } from "./room-core";

// ── Authoritative presence state ─────────────────────────────────────────────

/**
 * The authoritative presence state a reducer mutates — the connected
 * participants in the global `/ws` room. The reducer treats it as immutable
 * input and returns a new value — same state + same command → same result
 * (determinism). The richer tactical state (tokens, HP, conditions, turn order)
 * lives in the per-encounter domain, not here.
 */
export type PresenceState = {
  participants: Participant[];
}

// ── Commands (client → server intents that mutate state) ─────────────────────

/**
 * Rename a participant. `actorId` is who is being renamed — carried in the
 * command (not implied by the socket) so the command is self-describing and
 * replayable: the same command applied to the same state always renames the
 * same participant. The reducer captures the prior name to build the inverse.
 */
export type SetNameCommand = {
  type: "set_name";
  actorId: string;
  name: string;
}

/** The presence domain's batch — child commands are presence `Command`s. */
export type BatchCommand = Batch<Command>;

/** Every reified, serializable state mutation. Commands ARE the ws intents. */
export type Command = SetNameCommand | BatchCommand;

// ── Presence domain reducer ──────────────────────────────────────────────────

/** What the presence reducer broadcasts to every client after a command. */
export type PresenceEvent = PresenceMessage;

/** The presence domain's concrete `ApplyResult`. */
export type PresenceApplyResult = ApplyResult<PresenceState, Command, PresenceEvent>;

/**
 * The presence domain's leaf reducer — applies one non-batch presence command.
 * The generic `applyWithReducer` handles `batch`; this owns `set_name` (and any
 * future presence leaf). Pure and deterministic, and it builds each command's
 * inverse here where the "before" is in scope (e.g. `set_name`'s inverse is a
 * `set_name` back to the name we just overwrote). `ctx` is unused — presence
 * needs no reference data — but is part of the signature so the bus is
 * uniform across domains.
 *
 * An unknown leaf type is rejected with `err(new CommandError(...))` (a no-op at
 * the caller) rather than falling through and crashing the ws handler with a
 * `TypeError`.
 */
const presenceReducer: LeafReducer<PresenceState, Command, PresenceEvent> = (
  state,
  command,
  _ctx,
) => {
  switch (command.type) {
    case "set_name": {
      const idx = state.participants.findIndex((p) => p.id === command.actorId);
      if (idx === -1) {
        return err(new CommandError(`set_name: unknown participant ${command.actorId}`));
      }
      const prev = state.participants[idx]!;
      const next = command.name.slice(0, 40) || prev.name;
      const participants = state.participants.map((p, i) =>
        i === idx ? { ...p, name: next } : p,
      );
      return ok({
        state: { ...state, participants },
        inverse: { type: "set_name", actorId: command.actorId, name: prev.name },
        events: [{ type: "presence", participants }],
      });
    }

    default:
      return err(
        new CommandError(
          `unknown command type: ${(command as { type?: unknown }).type}`,
        ),
      );
  }
};

/**
 * The presence reducer — the single mutation chokepoint for presence state. A
 * thin wrapper over the generic {@link applyWithReducer} bound to the presence
 * domain's leaf reducer, so it gets atomic `batch` and generic undo for free.
 * Pure and deterministic: same `(state, command)` → same `{ state, inverse,
 * events }`. The optional `ctx` carries read-only reference data (the
 * compendium) for rules that need it; presence rules don't, so callers may omit
 * it. The server owns *running* it (and broadcasting the events); the function
 * is shared so the CLI and tests exercise the exact same semantics.
 */
export function apply(
  state: PresenceState,
  command: Command,
  ctx: ApplyCtx = {},
): Result<PresenceApplyResult, CommandError> {
  return applyWithReducer({ reducer: presenceReducer, state, command, ctx });
}

// ── Client → Server messages ─────────────────────────────────────────────────

/**
 * Submit a command to the bus for the server to apply authoritatively. The
 * command's `actorId` is filled in by the client from its own identity (the
 * `welcome.you.id`); the server validates and runs it through `apply()`.
 */
export type CommandMessage = {
  type: "command";
  command: Command;
}

/**
 * Undo the last applied command in this room. Not a command itself: its
 * effect depends on the per-room undo stack, which lives on the authoritative
 * server (not in the pure reducer). The server pops the last inverse and runs it
 * through the same `apply()` path, broadcasting like any other change. The
 * inverse-of-the-inverse `apply()` hands back is the original forward command —
 * the server pushes that onto the redo stack so `redo` re-applies it.
 */
export type UndoMessage = {
  type: "undo";
}

/** Redo the last undone command. Re-applies the forward command the matching
 * `undo` set aside; pushes its inverse back onto the undo stack. */
export type RedoMessage = {
  type: "redo";
}

export type ClientMessage = CommandMessage | UndoMessage | RedoMessage | PingMessage;

// ── Server → Client messages ─────────────────────────────────────────────────

/**
 * Sent once on connect: who you are, the current room state, and the room's
 * **pack set** — the compendium packs the server validates commands against.
 * The handshake is deliberately minimal (per the project's Open Questions): it
 * *advertises* the pack set so a client missing a pack (or holding a stale
 * version) routes through the compendium's existing missing-content path; it
 * does not yet manage room membership or pack negotiation/upload. An empty
 * `packs` means the room declares no reference dependency (today's default).
 */
export type WelcomeMessage = {
  type: "welcome";
  protocol: typeof PROTOCOL_VERSION;
  you: Participant;
  participants: Participant[];
  /** The content packs this room's authority loaded; advertised, not sent. */
  packs: PackRef[];
}

/** Broadcast whenever the participant set changes (join/leave/rename). */
export type PresenceMessage = {
  type: "presence";
  participants: Participant[];
}

export type ServerMessage =
  | WelcomeMessage
  | PresenceMessage
  | PongMessage
  | UndoStateMessage;