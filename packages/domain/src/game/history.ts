/**
 * `GameHistory` — the per-actor undo/redo authority for the durable Game domain: a **thin
 * binding** of the generic `History<S, Cmd, Event>` (`../commandHistory.ts`) to `applyGame`.
 * The Game reducer reads no reference data, so the binding threads no ctx.
 *
 * It is I/O-free (no filesystem, no websocket): the generic holds the raw `GameState` +
 * per-actor undo/redo stacks and routes every change through the pure `applyGame` reducer.
 * Persistence (the `WorldStore` / `session.json` write-through) lives one layer up in the
 * driver; the per-actor history serializes via the inherited `historySnapshot()` so a driver
 * can persist it.
 *
 * See `../commandHistory.ts` for the per-actor / reject-stale-as-no-op semantics.
 */
import { applyGame, type GameEvent } from "./reducer";
import type { GameCommand } from "./commands";
import type { GameState } from "./types";
import { History, type ActorStacks, type UndoState } from "../commandHistory";

/** Undo/redo availability for one actor (the generic {@link UndoState}). */
export type GameUndoState = UndoState;

/** One actor's undo + redo stacks of game commands. */
export type GameActorStacks = ActorStacks<GameCommand>;

/**
 * In-memory Game authority: a thin {@link History} binding `applyGame`. All the
 * undo/redo/snapshot machinery is inherited; this class exists only to bind the
 * reducer and hold the `(state, history)` constructor signature.
 */
export class GameHistory extends History<GameState, GameCommand, GameEvent> {
  constructor(state: GameState, history: Record<string, GameActorStacks> = {}) {
    super((s, c) => applyGame(s, c), state, history);
  }
}
