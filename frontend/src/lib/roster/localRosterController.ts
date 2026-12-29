/**
 * `LocalRosterController` — the **transient, in-memory** roster backing, the second
 * controller alongside {@link RemoteRosterController}. It drives the *same*
 * `RosterHistory` (the `applyRoster` reducer + per-actor undo/redo from
 * `@lancer-vtt/domain`) but has **no socket, no welcome handshake, no LWW
 * reconcile** — state lives only in this object's memory and dies on reload. It is a
 * transient editing session over the *same* `RosterCommand` → `applyRoster` path the
 * remote controller uses (never a forked draft vocabulary). Its live use is as the
 * **controller-agnostic kit driver in tests** (`kit.harness.test.ts` proves the
 * editor leaves behave identically over a local *and* a remote controller); it
 * remains available for any future cheap-to-abandon editing surface.
 *
 * **Transient is a controller property, not an editor property.** The editor *leaves*
 * are context-blind: they read `{ pilot/mech, computed, compendium }` and write via an
 * injected `dispatch(cmd)` + `actorId`, identical whether the controller behind that
 * `dispatch` is remote or local. So this class deliberately exposes the **same
 * {@link UseRoster} shape** the remote path does (`{ loading, state, computed, dispatch,
 * undo, redo, undoState }`) — the only differences are transport (none) and lifecycle
 * (ephemeral).
 *
 * **Why not subclass `RemoteController`?** That base is *all* transport — its
 * `dispatch` sends on the wire, `handle`/`onMessage` reconcile to a `*_change`
 * broadcast, `sendJoin` presents an identity token, `undo`/`redo` round-trip to the
 * server's authoritative stacks. A local controller has none of that surface; it
 * applies straight to `RosterHistory` and reads back. The part that must be identical
 * is the *reducer + history*, which is shared; the two controllers' *transport* stays
 * separate. The `subscribe`/`getSnapshot`/`computeAll` shape mirrors the remote
 * controller so a `useRoomController`-style React bridge over it is thin.
 *
 * Identity: a local session has a single fixed actor — there is no server to assign
 * a slot id. The constructor takes the `actorId` to stamp, so the captured log already
 * carries the real owner; a commit re-stamps it server-side regardless. Undo/redo are
 * local and synchronous (no round-trip), the natural read off `RosterHistory`.
 */
import {
  RosterHistory,
  emptyRoster,
  scopeOfRosterCommand,
  type RosterCommand,
  type RosterState,
  type UndoState,
} from "@lancer-vtt/domain";
import type { Compendium } from "@lancer-vtt/compendium";
import { compute, type ComputedPilot } from "@lancer-vtt/rules";
import { ok, err } from "@lancer-vtt/shared";
import type { DispatchResult, RemoteSnapshot } from "./remoteRosterController";

const EMPTY_UNDO: UndoState = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
};

export class LocalRosterController {
  private readonly compendium: Compendium;
  private readonly actorId: string;
  private history: RosterHistory;
  private snapshot: RemoteSnapshot<RosterState>;
  private readonly listeners = new Set<() => void>();

  /**
   * The forward command log, in apply order — the replay source for commit. Only
   * commands that applied cleanly are recorded (a rejected `dispatch` is a no-op and
   * adds nothing). Undo/redo rewrite the log so it always reflects the *current*
   * state: an undo pops the last applied command, a redo re-pushes it. The result is
   * a minimal, faithful sequence that reconstructs exactly the in-memory state when
   * replayed onto a fresh roster.
   */
  private log: RosterCommand[] = [];
  /** Commands lifted off {@link log} by undo, available for redo to push back. */
  private redoLog: RosterCommand[] = [];

  constructor(
    compendium: Compendium,
    actorId: string,
    initial: RosterState = emptyRoster(),
  ) {
    this.compendium = compendium;
    this.actorId = actorId;
    this.history = new RosterHistory(initial, compendium);
    this.snapshot = { state: this.history.state };
  }

  // ── Read surface (mirrors RemoteRosterController) ─────────────────────────────

  getSnapshot(): RemoteSnapshot<RosterState> {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A local controller is never "loading" — there is no welcome handshake. */
  get loading(): boolean {
    return false;
  }

  /**
   * Undo/redo availability, derived from the controller's own `log`/`redoLog`: the
   * underlying `RosterHistory` files each command's inverse in its `mech:`/`pilot:`
   * scope, so the unscoped default stack is empty. The local controller knows exactly
   * which command undo/redo would touch (the top of each log),
   * so it reads that command's scope. canUndo/undoLabel come from the last applied
   * command's scope; canRedo/redoLabel from the last undone command's scope.
   */
  undoState(): UndoState {
    const lastApplied = this.log[this.log.length - 1];
    const lastUndone = this.redoLog[this.redoLog.length - 1];
    const us = lastApplied
      ? this.history.undoState(this.actorId, scopeOfRosterCommand(lastApplied))
      : EMPTY_UNDO;
    const rs = lastUndone
      ? this.history.undoState(this.actorId, scopeOfRosterCommand(lastUndone))
      : EMPTY_UNDO;
    return {
      canUndo: us.canUndo,
      undoLabel: us.undoLabel,
      canRedo: rs.canRedo,
      redoLabel: rs.redoLabel,
    };
  }

  computePilot(pilotId: string): ComputedPilot | undefined {
    const pilot = this.history.state.pilots[pilotId];
    if (!pilot) return undefined;
    return compute(pilot, this.compendium).pilot;
  }

  computeAll(): Record<string, ComputedPilot> {
    const out: Record<string, ComputedPilot> = {};
    for (const pilot of Object.values(this.history.state.pilots)) {
      out[pilot.id] = compute(pilot, this.compendium).pilot;
    }
    return out;
  }

  // ── Write surface (same reducer path, no transport) ───────────────────────────

  /**
   * Apply `command` to the in-memory history under this session's fixed actor and
   * record it in the replay log. A reducer rejection is surfaced as
   * `err(message)` for the UI and changes nothing — not the state, not the log. On a
   * clean apply the redo log is cleared (a new edit forks the future, mirroring
   * `RosterHistory`'s own redo-discard) and listeners are notified.
   *
   * The `command.actorId` the leaves pass is honored as-is — this is the single
   * editing vocabulary; commit re-stamps the verified slot id server-side.
   */
  dispatch(command: RosterCommand): DispatchResult {
    const result = this.history.applyCommand(command, this.actorId);
    if (!result.ok) return err(result.error.message);
    this.log.push(command);
    this.redoLog.length = 0;
    this.publish();
    return ok(undefined);
  }

  /**
   * Undo this session's last command — synchronous, straight off the local history.
   * The scope is the last applied command's own scope: the history files its inverse
   * there, and the last log entry is necessarily the top of its scope's stack, so this
   * pops exactly that inverse.
   */
  undo(): boolean {
    const last = this.log[this.log.length - 1];
    if (last === undefined) return false;
    this.history.undo(this.actorId, scopeOfRosterCommand(last));
    this.log.pop();
    this.redoLog.push(last);
    this.publish();
    return true;
  }

  /** Redo this session's last undone command (scoped by that command, mirror of {@link undo}). */
  redo(): boolean {
    const redone = this.redoLog[this.redoLog.length - 1];
    if (redone === undefined) return false;
    this.history.redo(this.actorId, scopeOfRosterCommand(redone));
    this.redoLog.pop();
    this.log.push(redone);
    this.publish();
    return true;
  }

  // ── Replay (the commit seam) ──────────────────────────────────────────────────

  /**
   * The captured forward command log, in apply order — the exact sequence that
   * reconstructs the current in-memory roster when replayed onto an empty one. A commit
   * dispatches each of these through the live remote controller (which re-stamps the
   * verified `actorId` server-side), so a pilot built locally and committed is
   * byte-identical to one built straight on the remote editor. Returned as a copy so a
   * caller can't mutate the controller's log.
   */
  commandLog(): RosterCommand[] {
    return [...this.log];
  }

  // ── Internals ─────────────────────────────────────────────────────────────────

  private publish(): void {
    this.snapshot = { state: this.history.state };
    for (const l of this.listeners) l();
  }
}
