/**
 * The roster-verb **driver seam** — the one surface the `lvtt roster` verb
 * handlers (`roster-cli.ts`) talk to. There is a single transport:
 *
 *  - {@link WsRosterDriver} — the **ws-client** mode: a thin client of a running,
 *    authoritative server. It authenticates with the CLI's resolved credential
 *    (the GM host key, or a player's `--as`/`LVTT_AS` slot — `resolveCredential`,
 *    `projects/lvtt-player-credential.md`), then drives `/ws/roster`, sending each
 *    command as an intent and awaiting the `roster_change` broadcast as
 *    confirmation (see `roster-session.ts`). The server owns the truth; the CLI
 *    never mutates roster state locally, and there is no local-authority file
 *    mode. A player credential is not asserted GM here — `canIssueRoster`'s
 *    ownership gate is the wall (D5): a non-owning command comes back as a
 *    `roster_command_rejected` (category `"permission"`), reported through
 *    `apply`'s `Result`, never a CLI-side throw.
 *
 * The seam is deliberately small — exactly what the verbs use: a snapshot of the
 * authoritative `state` + `compendium` (read at construction), an async `apply` /
 * `undo` / `redo`, and `undoState`. Keeping it tiny is what lets the verb handlers
 * stay a transport-agnostic "construct a command, apply it" — the project's core
 * "everything is a command" rule (the command travels whether applied locally or
 * over the wire).
 *
 * **Rejection detection over ws.** A successful command returns a
 * `roster_change`; a denial returns a targeted `roster_command_rejected`. The
 * driver waits for its own watermark-bearing acknowledgement before judging either
 * outcome, so a slow durable write cannot turn a real apply into a false failure.
 */
import type { Compendium } from "@lancer-vtt/compendium";
import type { RosterCommand, RosterState, RosterUndoState } from "@lancer-vtt/domain";
import { type GameLoginRequest, type Result, ok, err } from "@lancer-vtt/shared";
import { runRosterOnce, type RosterDrive } from "./roster-session";

/**
 * The transport-agnostic surface a roster verb handler drives. `state` and
 * `compendium` are a snapshot taken at construction (the authoritative state the
 * verb resolves pilot refs against); a mutating call commits authoritatively
 * (locally, or on the server) and returns the outcome.
 */
export type RosterDriver = {
  /** The authoritative roster state snapshot the verb reads (pilot lookup, listing). */
  readonly state: RosterState;
  /** The compendium the verb recomputes stats / lists packs against. */
  readonly compendium: Compendium;
  /** Apply one roster command. Resolves `err(message)` on a rejection (exit-1 worthy). */
  apply(command: RosterCommand): Promise<Result<void, string>>;
  /** Undo this CLI actor's last command in `scope` (`pilotScope`/`mechScope`). `noop` ⇒ nothing was undone. */
  undo(scope: string): Promise<{ noop: boolean }>;
  /** Redo this CLI actor's last undone command in `scope`. `noop` ⇒ nothing was redone. */
  redo(scope: string): Promise<{ noop: boolean }>;
  /** This actor's undo/redo availability after the last op (for the JSON output). */
  undoState(): RosterUndoState;
}

// ── ws-client driver (the only transport) ────────────────────────────────────────

/**
 * Drives the roster verbs as a ws client of a running server. Construction does the
 * read round-trip (GM auth + `roster_welcome`) so `state`/`compendium`-less reads
 * are available synchronously; each mutating call is its own GM-authenticated
 * round-trip that awaits the `roster_change` broadcast. A CLI invocation runs
 * exactly one mutating verb, so that's exactly one mutation round-trip.
 *
 * The compendium is loaded **locally** — every participant resolves the same packs
 * for determinism, so the ws path never carries compendium content; the wire only
 * advertises the room's `packs` (not yet asserted to match on construction).
 */
export class WsRosterDriver implements RosterDriver {
  private readonly serverUrl: string;
  private readonly credential: GameLoginRequest;
  readonly compendium: Compendium;
  private _state: RosterState;
  private _undoState: RosterUndoState;

  private constructor(args: {
    serverUrl: string;
    credential: GameLoginRequest;
    compendium: Compendium;
    state: RosterState;
    undoState: RosterUndoState;
  }) {
    this.serverUrl = args.serverUrl;
    this.credential = args.credential;
    this.compendium = args.compendium;
    this._state = args.state;
    this._undoState = args.undoState;
  }

  /** Connect, authenticate with the resolved credential, and snapshot the authoritative state. */
  static async connect(args: {
    serverUrl: string;
    credential: GameLoginRequest;
    compendium: Compendium;
  }): Promise<WsRosterDriver> {
    const result = await runRosterOnce({ serverUrl: args.serverUrl, credential: args.credential, build: null });
    return new WsRosterDriver({
      serverUrl: args.serverUrl,
      credential: args.credential,
      compendium: args.compendium,
      state: result.state,
      undoState: result.undoState,
    });
  }

  get state(): RosterState {
    return this._state;
  }

  async apply(command: RosterCommand): Promise<Result<void, string>> {
    const result = await runRosterOnce({
      serverUrl: this.serverUrl,
      credential: this.credential,
      build: () => command,
    });
    this._state = result.state;
    this._undoState = result.undoState;
    if (result.rejection !== null) return err(result.rejection.reason);
    // Every roster command emits at least one event (a pilot's `roster_changed`, or a
    // roster-level `roster_ledger_changed`); an event-less ack means nothing applied.
    if (result.events.length === 0) {
      return err("the server acknowledged the command without applying it");
    }
    return ok(undefined);
  }

  private async drive(drive: RosterDrive): Promise<{ noop: boolean }> {
    const result = await runRosterOnce({ serverUrl: this.serverUrl, credential: this.credential, build: () => drive });
    this._state = result.state;
    this._undoState = result.undoState;
    return { noop: result.events.length === 0 };
  }

  undo(scope: string): Promise<{ noop: boolean }> {
    return this.drive({ type: "undo", scope });
  }

  redo(scope: string): Promise<{ noop: boolean }> {
    return this.drive({ type: "redo", scope });
  }

  undoState(): RosterUndoState {
    return this._undoState;
  }
}
