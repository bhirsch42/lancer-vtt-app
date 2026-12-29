/**
 * `PresenceHistory` — the per-actor undo/redo authority for the presence domain: a **thin
 * binding** of the generic `History<S, Cmd, Event>` (`@lancer-vtt/domain`) to the presence
 * `apply`. The presence reducer reads no reference data, so the binding threads no ctx. The class
 * exists only to bind the reducer and keep the `(state)` constructor + the re-exported
 * `UndoState` name its room uses.
 *
 * See `History`'s docstring for the per-actor / reject-stale-as-no-op semantics.
 */
import {
  apply,
  type Command,
  type PresenceEvent,
  type PresenceState,
} from "@lancer-vtt/shared";
import { History, type UndoState } from "@lancer-vtt/domain";

/** Undo/redo availability for one actor (the generic {@link UndoState}). */
export type { UndoState };

export class PresenceHistory extends History<PresenceState, Command, PresenceEvent> {
  constructor(state: PresenceState) {
    super((s, c) => apply(s, c), state);
  }
}
