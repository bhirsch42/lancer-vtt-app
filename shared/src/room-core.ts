/** The wire primitives every room shares — identity, pack advertisement, liveness, undo availability. */

/** A connected participant in the presence room. */
export type Participant = {
  id: string;
  name: string;
}

/** Liveness check; server replies with `pong`. Not a state mutation, so not a
 * command — it carries no inverse and never touches the reducer. */
export type PingMessage = {
  type: "ping";
  /** Client clock for naive round-trip timing. */
  t: number;
}

/**
 * A content pack the room is built on, identified by id + version. Advertised in
 * `welcome` so a joining client can confirm it has loaded the same packs the
 * server validated commands against. The pack *content* never travels the wire —
 * only this lightweight reference; each participant loads the packs locally (see
 * `ApplyCtx.compendium`). That every participant resolves the same `(id,
 * version)` set is what keeps reference-dependent rules deterministic.
 */
export type PackRef = {
  /** The pack's stable identifier (e.g. an LCP id). */
  id: string;
  /** The pack's content version, so a client can detect a stale local copy. */
  version: string;
}

export type PongMessage = {
  type: "pong";
  /** Echoed client clock from the ping. */
  t: number;
}

/**
 * Undo/redo availability for this room, broadcast whenever the stacks change
 * (after any command, undo, or redo) and sent once on connect. Lets a UI/CLI
 * enable/disable its undo & redo affordances without tracking the stacks itself.
 * The optional labels describe what the next undo/redo would do (the `type` of
 * the command at the top of each stack), for surfacing in a UI.
 */
export type UndoStateMessage = {
  type: "undo_state";
  canUndo: boolean;
  canRedo: boolean;
  /** What the next undo would reverse (top-of-stack command type), if any. */
  undoLabel: string | null;
  /** What the next redo would re-apply (top-of-stack command type), if any. */
  redoLabel: string | null;
  /**
   * The **scope** this availability pertains to (roster-scoped-undo). The roster
   * room stamps it (`mech:<id>` / `pilot:<id>`) so a client can track a
   * `Map<scope, UndoState>` and a window reads only its own subject's availability.
   * Absent/`""` is the single default scope every other room (encounter/game) keeps
   * untouched — they never set it, preserving their byte-for-byte wire shape.
   */
  scope?: string;
}