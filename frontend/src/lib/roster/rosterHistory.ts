/**
 * `RosterHistory` for the frontend roster store — the per-actor undo authority
 * over `applyRoster`, the seam `RemoteRosterController` reconciles into.
 *
 * The single authoritative copy lives in `@lancer-vtt/domain`, imported by the CLI,
 * this frontend store, and the backend ws roster room alike — one reducer + one undo
 * machinery, three drivers. This module re-exports it so `./rosterHistory` imports
 * resolve locally.
 */
export {
  RosterHistory,
  type RosterUndoState,
  type RosterActorStacks,
} from "@lancer-vtt/domain";
