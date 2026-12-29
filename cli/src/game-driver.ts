/**
 * The game-verb **driver seam** — the one surface the `lvtt game` verb handlers
 * (`game-cli.ts`) talk to. There is a single transport:
 *
 *  - {@link WsGameDriver} — the **ws-client** mode: a thin client of a running,
 *    authoritative server. It authenticates with the CLI's resolved credential over
 *    `/ws/game` (`resolveCredential` — GM host key, or a player's `--as`/`LVTT_AS`
 *    slot) and drives the durable Game commands on that same socket, awaiting the
 *    `game_change` broadcast as confirmation (see `game-session.ts`). Game commands
 *    are GM-only — `runGameOnce` asserts the resolved role, so a player credential
 *    reaching this driver is refused before any command is sent, never silently
 *    accepted. The server owns the truth and **hashes the room password
 *    server-side** — the CLI runs no argon2.
 *
 * The CLI is a ws client of the authoritative server, never a local state store — do
 * not add a file-backed authority mode back.
 *
 * The seam mirrors `RosterDriver`: a `state` snapshot read at construction, an async
 * `apply` / `undo` / `redo`, `undoState`, plus the two password ops (`setPassword` /
 * `checkPassword`) the Game CLI needs (server-side crypto). Keeping it small is what
 * lets the verb handlers stay a transport-agnostic "build a command, apply it" — the
 * "everything is a command" rule.
 *
 * **Rejection detection over ws.** A reducer-rejected `game_command` broadcasts no
 * `game_change` (`gameRoom.ts`), so the round-trip reports the authoritative state
 * unchanged; {@link WsGameDriver.apply} keys on `!result.changed` and returns `err`,
 * so a rejection over ws is exit-1, not a silent exit-0 (mirrors the roster ws driver).
 */
import type { GameCommand, GameUndoState, PublicGameState } from "@lancer-vtt/domain";
import { type GameLoginRequest, type Result, ok, err } from "@lancer-vtt/shared";
import { runGameOnce } from "./game-session";

/**
 * The transport-agnostic surface a game verb handler drives. `state` is a snapshot
 * read at construction (the authoritative state the verb resolves slot refs against);
 * a mutating call commits authoritatively on the server.
 */
export type GameDriver = {
  /** The authoritative Game state snapshot the verb reads (slot lookup, listing). */
  readonly state: PublicGameState;
  /** Apply one Game command (NOT `set_room_password`/`delete_room` — use their own methods). `err` on rejection. */
  apply(command: GameCommand): Promise<Result<void, string>>;
  /** Set/clear the room password. Plaintext is hashed server-side over ws. */
  setPassword(plaintext: string | null): Promise<Result<void, string>>;
  /**
   * Delete an encounter room — a **lifecycle** delete riding the same undoable Game
   * command bus as slot admin (`game undo` reverses it),
   * NOT an `/ws/encounter` command. The server captures the room's full content
   * server-side before dropping it; the CLI never sees or sends that payload. `err` on
   * rejection (unknown `encounterId`, or no room-lifecycle I/O wired — a memory-only server).
   */
  deleteRoom(encounterId: string): Promise<Result<void, string>>;
  /**
   * Wipe the whole world back to a fresh table in one step — a **lifecycle** command
   * riding the same undoable Game command bus as slot admin
   * (`game undo` reverses it) and `delete-room`, NOT `/ws/roster`/`/ws/encounter`. The
   * server captures + wipes the whole roster and every encounter room server-side; the
   * CLI never sees or sends that payload. Preserves the GM slot(s), the game
   * name/password, and the loaded packs. `err` on rejection (no world-lifecycle I/O
   * wired — a memory-only server).
   */
  resetWorld(): Promise<Result<void, string>>;
  /** Verify a plaintext against the stored password (server-side over ws). */
  checkPassword(plaintext: string): Promise<boolean>;
  /** Undo this actor's last command. `noop` ⇒ nothing was undone. */
  undo(): Promise<{ noop: boolean }>;
  /** Redo this actor's last undone command. `noop` ⇒ nothing was redone. */
  redo(): Promise<{ noop: boolean }>;
  /** This actor's undo/redo availability after the last op (for the JSON output). */
  undoState(): GameUndoState;
}

// ── ws-client driver (the only transport) ────────────────────────────────────────

/**
 * Drives the game verbs as a ws client of a running server. Construction does the
 * read round-trip (GM auth + `game_welcome`) so reads are available synchronously;
 * each mutating call is its own GM-authenticated round-trip that awaits the
 * `game_change` broadcast. A CLI invocation runs exactly one mutating verb, so that's
 * exactly one mutation round-trip. Password hashing happens **server-side** here.
 */
export class WsGameDriver implements GameDriver {
  private readonly serverUrl: string;
  private readonly credential: GameLoginRequest;
  private _state: PublicGameState;
  private _undoState: GameUndoState;

  private constructor(args: { serverUrl: string; credential: GameLoginRequest; state: PublicGameState; undoState: GameUndoState }) {
    this.serverUrl = args.serverUrl;
    this.credential = args.credential;
    this._state = args.state;
    this._undoState = args.undoState;
  }

  /** Connect, authenticate with the resolved credential, and snapshot the authoritative state. */
  static async connect(args: { serverUrl: string; credential: GameLoginRequest }): Promise<WsGameDriver> {
    const result = await runGameOnce({ serverUrl: args.serverUrl, credential: args.credential, build: null });
    return new WsGameDriver({
      serverUrl: args.serverUrl,
      credential: args.credential,
      state: result.state,
      undoState: result.undoState,
    });
  }

  get state(): PublicGameState {
    return this._state;
  }

  async apply(command: GameCommand): Promise<Result<void, string>> {
    const result = await runGameOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => command,
    });
    this._state = result.state;
    this._undoState = result.undoState;
    // No `game_change` broadcast ⇒ the server did not apply the command (a reducer
    // rejection is a silent no-op; `gameRoom.ts`). Surface it as a failure — exit 1,
    // not a false exit-0. The exact reducer message can't be reported: there is no
    // server→client error frame for `game_command` yet.
    if (!result.changed) {
      return err("the server did not apply the command (rejected by the reducer)");
    }
    return ok(undefined);
  }

  async setPassword(plaintext: string | null): Promise<Result<void, string>> {
    const result = await runGameOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => ({ type: "set_password", password: plaintext }),
    });
    this._state = result.state;
    this._undoState = result.undoState;
    if (!result.changed) {
      return err("the server did not set the password (rejected by the reducer)");
    }
    return ok(undefined);
  }

  async deleteRoom(encounterId: string): Promise<Result<void, string>> {
    const result = await runGameOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => ({ type: "delete_room", encounterId }),
    });
    this._state = result.state;
    this._undoState = result.undoState;
    // `roomDeleted` (the dedicated ack), NOT `changed` — deleting a room that isn't on
    // the table leaves GameState byte-identical, so a state diff can't tell
    // success from a silent rejection here (see `GameRoomDeletedMessage`'s docstring).
    if (result.roomDeleted !== true) {
      return err(`the server did not delete encounter "${encounterId}" (unknown id, or rejected)`);
    }
    return ok(undefined);
  }

  async resetWorld(): Promise<Result<void, string>> {
    const result = await runGameOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => ({ type: "reset_world" }),
    });
    this._state = result.state;
    this._undoState = result.undoState;
    // `worldReset` (the dedicated ack), NOT `changed` — a reset with no non-GM slots and
    // a narrative table leaves GameState byte-identical, so a state diff can't tell
    // success from a silent rejection here (see `GameWorldResetMessage`'s docstring).
    if (result.worldReset !== true) {
      return err("the server did not reset the world (rejected, or no world-lifecycle I/O wired)");
    }
    return ok(undefined);
  }

  async checkPassword(plaintext: string): Promise<boolean> {
    const result = await runGameOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => ({ type: "check_password", password: plaintext }),
    });
    return result.passwordValid ?? false;
  }

  private async drive(drive: { type: "undo" } | { type: "redo" }): Promise<{ noop: boolean }> {
    const result = await runGameOnce({ serverUrl: this.serverUrl, credential: this.credential, build: () => drive });
    this._state = result.state;
    this._undoState = result.undoState;
    // `changed` alone under-reports: undoing/redoing a `delete_room`/`restore_room` (or a
    // `reset_world`/`restore_world`) whose GameState-visible effect happens to be empty
    // leaves GameState byte-identical even though a real room/world was restored/re-applied
    // — the dedicated acks are the definitive signal for that case (see
    // `GameRoomDeletedMessage`/`GameWorldResetMessage`'s docstrings).
    const lifecycleFired =
      result.roomDeleted === true ||
      result.roomRestored === true ||
      result.worldReset === true ||
      result.worldRestored === true;
    return { noop: !(result.changed || lifecycleFired) };
  }

  undo(): Promise<{ noop: boolean }> {
    return this.drive({ type: "undo" });
  }

  redo(): Promise<{ noop: boolean }> {
    return this.drive({ type: "redo" });
  }

  undoState(): GameUndoState {
    return this._undoState;
  }
}
