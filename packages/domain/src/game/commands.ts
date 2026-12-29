/**
 * Game command variants — the reified, serializable state mutations for the
 * durable Game domain.
 *
 * These follow the roster domain's pattern exactly: **fine-grained & semantic**
 * (`define_slot`, `set_slot_role`, …), never a coarse `update_game {patch}`. Each
 * is a plain, JSON-round-trippable object discriminated on `type`, carrying the
 * `actorId` that issued it (per-actor undo keys off it). Ids that name freshly
 * created objects (`slotId`) are **minted by the caller and carried in the
 * command**, not generated inside the reducer — the reducer must stay pure and
 * deterministic, and `define_slot`'s inverse (`remove_slot`) needs to name exactly
 * what was created.
 *
 * **Password hashing lives in the caller, not the reducer.** `set_room_password`
 * carries an already-computed `passwordHash` (or `null` to clear). Hashing is
 * async, salted, and non-deterministic (argon2id), so it cannot live inside a pure
 * reducer; the driver hashes the plaintext and passes the digest. The plaintext
 * password never enters the command, the reducer, or the durable state.
 */

import type { GameState, SavedRuling, SavedRulingId, Slot, SlotId, SlotRole, SlotViewState } from "./types";
import type { RosterState } from "../types";
import type { EncounterState } from "../encounter/types";
import type { ForwardLogEntry } from "../encounter/history";
import type { CapturedControlAssignment } from "./controlAssignments";
import type { TableScene } from "./tableScene";

/**
 * Define (create) a new slot. The `slotId` is caller-minted (so the inverse —
 * `remove_slot` — can name it, and replay is deterministic). A fresh slot starts
 * with an empty view-state.
 */
export type DefineSlotCommand = {
  type: "define_slot";
  actorId: string;
  slotId: string;
  name: string;
  role: SlotRole;
}

/** Change an existing slot's role (gm ⇄ player). Inverse restores the prior role. */
export type SetSlotRoleCommand = {
  type: "set_slot_role";
  actorId: string;
  slotId: string;
  role: SlotRole;
}

/**
 * Remove a slot. The inverse of `define_slot`; also reachable directly. Because a
 * slot may carry a non-default role and view-state, its inverse is the internal
 * `restore_slot` (which splices the captured slot back verbatim), not a bare
 * `define_slot` (which would lose the role/view-state).
 *
 * `capturedControl` carries the **orphan sweep**'s undo payload: removing a slot also
 * strips it out of every combatant's `controllerSlotId`/`coControllerSlotIds`/`visibilityGrantSlotIds`, and those live outside
 * `GameState` entirely, so the driver captures them and threads them through — the
 * same driver-captured shape (and for the same structural reason) as
 * {@link CapturedRoom}. See {@link CapturedControlAssignment}.
 */
export type RemoveSlotCommand = {
  type: "remove_slot";
  actorId: string;
  slotId: string;
  /**
   * The control assignments naming this slot at removal time, captured by the **driver**
   * before it applied this command. **Optional, and its absence is meaningful:** a
   * `remove_slot` the reducer itself built (as `define_slot`'s inverse) has no driver in
   * the loop to capture anything, and a `GameRoom` with no control-assignment I/O wired
   * (every memory-only test fixture) has no encounter rooms to sweep. Both cases carry
   * nothing, and the matching `restore_slot` then restores nothing.
   */
  capturedControl?: CapturedControlAssignment[];
}

/**
 * Set (or clear) the single room password. `passwordHash` is an opaque digest the
 * **caller** computed (or `null` to clear) — never plaintext (see the file
 * header). Inverse restores the prior hash.
 */
export type SetRoomPasswordCommand = {
  type: "set_room_password";
  actorId: string;
  /** The already-hashed password, or null to clear it (open join). */
  passwordHash: string | null;
}

/**
 * Set a slot's standing view-state (the screen the GM pinned it to + any standing
 * banner). The GM-directive subsystem is the primary driver. Inverse restores the
 * prior view-state.
 */
export type SetSlotViewCommand = {
  type: "set_slot_view";
  actorId: string;
  slotId: string;
  viewState: SlotViewState;
}

/**
 * Set the **table scene** — narrative, or an encounter (`decisions/0203` §2). GM-only
 * (enforced by the `game_command` channel, which is GM territory). Symmetric inverse: a
 * `set_table_scene` back to the prior scene (a plain overwrite, like `set_room_password`).
 * The reducer rejects a malformed `scene`; it cannot check that an encounter exists.
 */
export type SetTableSceneCommand = {
  type: "set_table_scene";
  actorId: string;
  scene: TableScene;
}

/**
 * Pin a codex entry as the table's **narrative backdrop**, or clear it (`entryId: null`).
 * GM-only (the `game_command` channel is GM territory). Symmetric inverse: a `set_backdrop`
 * back to the prior value, like `set_table_scene`.
 */
export type SetBackdropCommand = {
  type: "set_backdrop";
  actorId: string;
  entryId: string | null;
}

/**
 * The full raw content of one **encounter room**, captured for a lossless
 * `delete_room` round-trip — the encounter's `EncounterState`
 * (which already carries its own `id`/`name`/`gridMode`, `packages/domain/src/encounter/types.ts`)
 * plus its retained forward log (the replay/audit record, `EncounterHistory.resolvedLog()`).
 * Captured by the **driver** (`GameRoom`, via injected room-lifecycle I/O), never the
 * reducer — the encounter room's raw state lives outside `GameState` entirely, so a pure
 * reducer has nothing to read it from (mirrors `set_room_password`'s pre-hashed digest:
 * the caller precomputes what the reducer structurally can't, and threads it through the
 * command). Both `delete_room` and `restore_room` carry the SAME `captured` payload
 * end to end, so repeated undo/redo never drifts.
 */
export type CapturedRoom = {
  state: EncounterState;
  log: ForwardLogEntry[];
}

/**
 * Delete an encounter room — a **lifecycle** delete, distinct
 * from any gameplay command inside the room's own domain. An encounter room's per-room
 * command history dies with the room, so it can't host the undo of its own deletion; this
 * command (and its `restore_room` inverse) live at the Game/world authority instead,
 * riding the SAME per-actor `GameHistory` undo stack as slot admin — one `game undo`
 * brings a deleted room back exactly as it was.
 *
 * Drops the table scene to narrative when this room was on the table (the reducer, which DOES have
 * `GameState` in scope, computes that half; `captured` is only the pre-captured room
 * content it can't reach — see {@link CapturedRoom}).
 */
export type DeleteRoomCommand = {
  type: "delete_room";
  actorId: string;
  encounterId: string;
  /** The room's full content at the moment of deletion, captured by the driver. */
  captured: CapturedRoom;
}

/**
 * The full raw content of the pre-reset WORLD — the whole
 * roster snapshot plus every encounter room's {@link CapturedRoom}, keyed by encounter
 * id. Captured by the **driver** (`GameRoom`, via an injected `WorldLifecycleIO`),
 * never the reducer — the roster/room content lives outside `GameState` entirely, the
 * same reasoning as `CapturedRoom` (see that type's docstring).
 * Threaded through both `reset_world` and its `restore_world` inverse unchanged, so
 * repeated undo/redo of a reset never drifts.
 *
 * The pre-reset **slot map** and `tableScene` are deliberately NOT part of this
 * payload — those live inside `GameState`, which the reducer already has in scope, so
 * it captures them itself (see `reset_world`'s reducer case) exactly the way
 * `remove_slot`'s inverse captures its own `prev` slot with no driver help.
 */
export type CapturedWorld = {
  roster: RosterState;
  rooms: Record<string, CapturedRoom>;
}

/**
 * Wipe the whole world back to a fresh table in one step:
 * every pilot/mech (the roster), every encounter room, and every non-GM slot —
 * **preserving** the GM slot(s), the game name/password, and the loaded packs (packs
 * live entirely outside every domain this touches — under `<world>/packs/` on disk,
 * never read/written by any room — so there is structurally nothing here that could
 * disturb them). The reducer only computes the `GameState`-shaped half it legitimately
 * owns (which slots survive, `tableScene → narrative`); `captured` is the
 * driver-captured roster + room content it structurally can't reach (see
 * {@link CapturedWorld}).
 */
export type ResetWorldCommand = {
  type: "reset_world";
  actorId: string;
  captured: CapturedWorld;
}

/**
 * The inverse of `reset_world` — restores the ENTIRE pre-reset world in one step: every
 * slot (GM and non-GM, verbatim) + the table scene are restored by the
 * reducer directly; the driver reacts to the `world_restored` event this fires by
 * recreating the whole captured roster + every captured room. NOT user-facing; a driver
 * constructs it only as `reset_world`'s inverse. `slots`/`tableScene` are
 * **reducer-captured** (`GameState`-shaped, read off the state `reset_world` was
 * applied to); `captured` is the SAME driver-captured payload the forward command
 * carried, threaded through unchanged.
 */
export type RestoreWorldCommand = {
  type: "restore_world";
  actorId: string;
  captured: CapturedWorld;
  slots: Record<SlotId, Slot>;
  tableScene: TableScene;
}

/**
 * Mint **or overwrite** an entry in the GM's saved-ruling library.
 * GM-only, manual tier — it rides the `game_command` channel, which is GM territory
 * wholesale (see `gameRoom.ts`'s `handle`), alongside `define_slot`.
 *
 * **There is deliberately no separate `edit_saved_ruling` command.** A `save_ruling`
 * naming an id that already exists *is* the edit — which makes "save the one I just
 * built" and "fix the one I saved" one gesture with one inverse, instead of two
 * near-identical commands whose reducer cases would drift.
 *
 * The entry carries its own `id` ({@link SavedRuling}), so this command does **not**
 * repeat it alongside — two ids that can disagree is a silent-wrong shape, and the
 * house idiom for "carry a whole record" is already `restore_slot { slot }`, not
 * `restore_slot { slotId, slot }`.
 *
 * Inverse: {@link RestoreSavedRulingsCommand} carrying the whole pre-command map.
 */
export type SaveRulingCommand = {
  type: "save_ruling";
  actorId: string;
  savedRuling: SavedRuling;
}

/**
 * Delete one entry from the saved-ruling library. Rejects an
 * unknown id (the reducer is the wall). Inverse: {@link RestoreSavedRulingsCommand}.
 *
 * **Deleting an entry never touches a live status.** Firing a saved ruling copies the
 * spec inline onto the `StatusInstance` — no `StatusInstance` references a library
 * entry — so a status granted from this entry keeps meaning exactly what it meant when
 * it was granted, mid-encounter, after the entry is gone.
 */
export type DeleteSavedRulingCommand = {
  type: "delete_saved_ruling";
  actorId: string;
  id: SavedRulingId;
}

/**
 * Replace the **whole** saved-ruling map — the internal inverse of both `save_ruling`
 * and `delete_saved_ruling`, in the house `restore_*` idiom (`restore_slot`/
 * `restore_room`/`restore_world`). NOT user-facing; a driver constructs it only as an
 * inverse. Its own inverse is another `restore_saved_rulings` carrying the pre-restore
 * map, so undo/redo round-trips in both directions.
 *
 * **The wholesale map snapshot is deliberate, not laziness.** A
 * snapshot has **no facet list to keep in sync**, so it cannot rot the day `RulingSpec`
 * grows a field — which is exactly the failure mode a per-entry restore carrying named
 * fields would reintroduce. It costs a few hundred bytes per undo entry for a library
 * that holds single-digit rows.
 */
export type RestoreSavedRulingsCommand = {
  type: "restore_saved_rulings";
  actorId: string;
  savedRulings: Record<SavedRulingId, SavedRuling>;
}

// ── Internal inverse-only commands ─────────────────────────────────────────────
//
// NOT user-facing; the inverse of `remove_slot`, which can't be losslessly undone
// by a public command (re-defining a slot would lose its role + view-state). It
// carries a captured raw slot so undo/redo of a removal round-trips exactly. A driver
// constructs it only as an inverse, and the game room refuses one sent over the wire.
// `restore_saved_rulings` and `restore_world`, above, are inverse-only too: the
// membership list is `inverseOnly.ts`, not this banner.

/**
 * Splice a captured raw slot back in. The inverse of `remove_slot` — and, via
 * `capturedControl`, the inverse of that removal's orphan sweep too: a driver seeing the
 * `slot_restored` event this fires writes every captured control assignment back
 * verbatim.
 *
 * **This is NOT the forbidden re-inheritance.** That rule is about a *new* slot that
 * merely happens to slugify to the same id as a departed one — that slot still inherits
 * nothing, and nothing here changes it. Only the explicit inverse of the *same removal*
 * restores assignments, which is undo, not inheritance.
 */
export type RestoreSlotCommand = {
  type: "restore_slot";
  actorId: string;
  slot: Slot;
  /**
   * The control assignments the removal this reverses swept, threaded through unchanged
   * from `remove_slot`'s own payload (so repeated undo/redo never drifts). Absent when
   * the removal captured nothing — see {@link RemoveSlotCommand.capturedControl}.
   */
  capturedControl?: CapturedControlAssignment[];
}

/**
 * Splice a captured encounter room back in. The inverse of `delete_room` — a driver
 * seeing this applied (or the `room_restored` event it fires) recreates the in-memory
 * `EncounterRoom` and rewrites its persisted snapshot + log from `captured`, verbatim.
 * `reactivate` says whether the delete this reverses took this encounter off the table
 * (so this restore should put its scene back).
 */
export type RestoreRoomCommand = {
  type: "restore_room";
  actorId: string;
  encounterId: string;
  captured: CapturedRoom;
  reactivate: boolean;
}

/**
 * Apply a list of game commands atomically. The generic batch machinery
 * (`applyWithReducer` in `shared/`) owns the apply/inverse/event composition.
 */
export type GameBatchCommand = {
  type: "batch";
  commands: GameCommand[];
}

/** Every reified Game state mutation. */
export type GameCommand =
  | DefineSlotCommand
  | SetSlotRoleCommand
  | RemoveSlotCommand
  | SetRoomPasswordCommand
  | SetSlotViewCommand
  | SetTableSceneCommand
  | SetBackdropCommand
  | SaveRulingCommand
  | DeleteSavedRulingCommand
  | RestoreSavedRulingsCommand
  | DeleteRoomCommand
  | ResetWorldCommand
  | RestoreSlotCommand
  | RestoreRoomCommand
  | RestoreWorldCommand
  | GameBatchCommand;

/** A game command minus the batch wrapper — what the leaf reducer handles. */
export type GameLeafCommand = Exclude<GameCommand, GameBatchCommand>;

// Re-export the state type for convenience at the reducer/driver boundary.
export type { GameState };
