/**
 * The server-backed roster client. There is one roster path: the editor connects to the
 * server's single global roster room over `/ws/roster` (optimistic apply +
 * last-write-wins reconcile).
 *
 *   useRemoteRoster / UseRoster         the React surface + the contract it satisfies
 *   RemoteRosterController              the optimistic-apply + LWW-reconcile client
 *   RosterHistory                       per-actor undo over `applyRoster` (shared w/ CLI)
 */
export { useRemoteRoster, openRosterConnection, rosterWsUrl } from "./useRemoteRoster";
export type {
  UseRoster,
  UseRemoteRoster,
  UseRemoteRosterOptions,
  RosterConnStatus,
} from "./useRemoteRoster";

export { RemoteRosterController } from "./remoteRosterController";
export type { RosterConnection } from "./remoteRosterController";

export { RosterHistory } from "./rosterHistory";
export type { RosterUndoState } from "./rosterHistory";
