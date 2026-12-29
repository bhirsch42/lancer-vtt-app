/**
 * `GameRegistry` — the **registry-of-one** seam: one server = one game, with a thin internal
 * Game seam kept in case multi-game ever returns, but nothing built for it.
 *
 * The registry is the indirection that keeps the singleton from being hard-baked: callers ask
 * the registry for a Game by id (or for *the* game), rather than reaching a module-global. If
 * multi-game ever returns, the registry grows a real map without the call sites changing shape
 * — exactly the role `EncounterRegistry` plays for per-encounter rooms
 * (`backend/src/encounterRoom.ts`), but here there is structurally one.
 *
 * It holds the one {@link GameHistory} and hands it out; persistence
 * (boot-from-world-folder) wires in at construction.
 */
import { GameHistory } from "./history";
import { emptyGame, DEFAULT_GAME_ID } from "./migrate";
import type { GameState } from "./types";

/**
 * The registry of (one) game. Construct it with an initial `GameHistory` — the one
 * the server boots from its world folder, or a fresh empty game.
 */
export class GameRegistry {
  /** The single game, keyed by id. Structurally a map; in practice it holds one. */
  private readonly games = new Map<string, GameHistory>();
  /** The id of the one game this server hosts (what {@link the} returns). */
  readonly gameId: string;

  constructor(game: GameHistory) {
    this.gameId = game.state.id;
    this.games.set(this.gameId, game);
  }

  /** Build a registry around a fresh empty game (no world folder yet). */
  static empty(id: string = DEFAULT_GAME_ID, name?: string): GameRegistry {
    return new GameRegistry(new GameHistory(emptyGame(id, name)));
  }

  /** Build a registry around an existing raw `GameState` (e.g. loaded from disk). */
  static fromState(state: GameState): GameRegistry {
    return new GameRegistry(new GameHistory(state));
  }

  /** **The** game this server hosts (the registry-of-one shortcut). */
  the(): GameHistory {
    return this.games.get(this.gameId)!;
  }

  /** Look a game up by id. Returns `undefined` for any id but {@link gameId} today. */
  get(id: string): GameHistory | undefined {
    return this.games.get(id);
  }
}
