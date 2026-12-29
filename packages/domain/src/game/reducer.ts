/**
 * The durable Game domain's authoritative reducer.
 *
 * Like the roster/encounter reducers, this is **where the Game rules live**: it
 * rejects every illegal command with a `CommandError` (a no-op at the caller) —
 * defining a duplicate slot id, mutating an unknown slot, a bad role. Each case
 * **builds its own inverse** where the "before" value is in scope; inverse
 * round-trips are a core validation (apply → invert → original state).
 *
 * It is a `LeafReducer<GameState, GameCommand, GameEvent>` bound to the generic
 * command bus via `applyWithReducer` (see {@link applyGame}): the bus owns
 * `batch` / inverse-composition / undo; this owns the per-command leaf cases. The
 * Game domain needs no reference data, so `ctx` is unused (present for bus
 * uniformity), exactly like the presence reducer.
 */

import {
  applyWithReducer,
  CommandError,
  err,
  ok,
  type ApplyResult,
  type LeafReducer,
  type Result,
} from "@lancer-vtt/shared";
import type { GameState, Slot, SlotRole } from "./types";
import type { CapturedRoom, CapturedWorld, GameCommand } from "./commands";
import type { CapturedControlAssignment } from "./controlAssignments";
import { NARRATIVE_SCENE, encounterScene, parseTableScene, tableSceneEncounterId } from "./tableScene";

// ── Events ───────────────────────────────────────────────────────────────────

/**
 * Fired by `delete_room` — the reducer can clear
 * the table scene (it's part of `GameState`), but the actual room-lifecycle I/O
 * (drop the in-memory `EncounterRoom` + its persisted files) lives outside the pure
 * reducer, in the Game room's injected room-lifecycle I/O. This event is how the
 * driver reacts when the deletion is applied via `undo`/`redo` (which don't hand the
 * caller the applied command directly, only its events) — the forward `game_delete_room`
 * wire path already does the drop itself before ever calling the reducer, so it doesn't
 * need this event, but a **redo** of a delete does (see `gameRoom.ts`).
 */
export type RoomDeletedEvent = {
  type: "room_deleted";
  encounterId: string;
}

/**
 * Fired by `restore_room` (the inverse of `delete_room`) — mirrors {@link RoomDeletedEvent}:
 * the driver reacts to this (on `undo`, the ordinary path a restore is reached) by
 * recreating the in-memory `EncounterRoom` and rewriting its persisted files from
 * `captured`. Carries the full captured payload so the driver never has to re-derive it.
 */
export type RoomRestoredEvent = {
  type: "room_restored";
  encounterId: string;
  captured: CapturedRoom;
}

/**
 * Fired by `reset_world` — mirrors {@link RoomDeletedEvent}
 * at world scale: the reducer can compute the `GameState`-shaped half (which slots
 * survive, `tableScene → narrative`), but the actual roster + every room's content
 * lives outside the pure reducer, in the Game room's injected world-lifecycle I/O. This
 * event is how the driver reacts when the wipe is applied via `undo`/`redo` (a
 * **redo** of a reset) — the forward `game_reset_world` wire path already does the
 * capture-and-wipe itself before ever calling the reducer, so it doesn't need this
 * event for that path (see `gameRoom.ts`).
 */
export type WorldResetEvent = {
  type: "world_was_reset";
  captured: CapturedWorld;
}

/**
 * Fired by `restore_world` (the inverse of `reset_world`) — mirrors
 * {@link RoomRestoredEvent}: the driver reacts to this (on `undo`, the ordinary path a
 * restore is reached) by recreating the whole captured roster + every captured room.
 * Carries the full captured payload so the driver never has to re-derive it.
 */
export type WorldRestoredEvent = {
  type: "world_restored";
  captured: CapturedWorld;
}

/**
 * Fired by `remove_slot` — the reducer can delete the
 * slot (it's part of `GameState`), but the **orphan sweep** that strips the departed slot
 * out of every combatant's `controllerSlotId`/`coControllerSlotIds`/`visibilityGrantSlotIds` lives outside the
 * pure reducer entirely (`GameState` has no combatants), in the Game room's injected
 * control-assignment I/O. This event is the driver's hook, and it draws the intent
 * boundary: it fires for `remove_slot` and for nothing else — a `reset_world` wipes
 * every non-GM slot without firing it, because a reset is not an eviction (the same line
 * `broadcastCauseOf` draws with `BroadcastCause` in `gameRoom.ts`).
 */
export type SlotRemovedEvent = {
  type: "slot_removed";
  slotId: string;
}

/**
 * Fired by `restore_slot` (the inverse of `remove_slot`) — mirrors {@link SlotRemovedEvent}:
 * the driver reacts by writing every captured control assignment back verbatim. Carries
 * the full captured payload so the driver never has to re-derive it (it structurally
 * couldn't — the pre-removal values are gone from the encounter rooms by then). Absent
 * `captured` means the removal being undone captured nothing; the restore is then a no-op.
 */
export type SlotRestoredEvent = {
  type: "slot_restored";
  slotId: string;
  captured?: CapturedControlAssignment[];
}

/**
 * The Game reducer's events. They are in-process driver hooks that never cross the
 * wire: `GameChangeMessage` carries `state` + `connected` only (unlike
 * `roster_change`/`encounter_change`, which carry `events`). Each tag exists because
 * `applyLifecycleEvents` in `gameRoom.ts` reads it to run I/O the pure reducer can't;
 * a command with nothing for the driver to do emits no events, since every apply
 * broadcasts the new state regardless. Add a tag when a driver or client needs one.
 */
export type GameEvent =
  | RoomDeletedEvent
  | RoomRestoredEvent
  | WorldResetEvent
  | WorldRestoredEvent
  | SlotRemovedEvent
  | SlotRestoredEvent;

/** The Game domain's concrete `ApplyResult`. */
export type GameApplyResult = ApplyResult<GameState, GameCommand, GameEvent>;

const VALID_ROLES: readonly SlotRole[] = ["gm", "player"];

function requireSlot(
  state: GameState,
  slotId: string,
  verb: string,
): Result<Slot, CommandError> {
  const slot = state.slots[slotId];
  if (slot === undefined) {
    return err(new CommandError(`${verb}: unknown slot ${slotId}`));
  }
  return ok(slot);
}

/**
 * The Game domain's leaf reducer — applies one non-batch Game command. The generic
 * `applyWithReducer` handles `batch`; this owns every leaf. Pure and deterministic;
 * it builds each command's inverse here where the "before" is in scope. It returns
 * `err(new CommandError(...))` for an expected rejection (never throws for one).
 */
const gameReducer: LeafReducer<GameState, GameCommand, GameEvent> = (
  state,
  command,
  _ctx,
): Result<GameApplyResult, CommandError> => {
  switch (command.type) {
    case "define_slot": {
      if (state.slots[command.slotId] !== undefined) {
        return err(new CommandError(`define_slot: slot ${command.slotId} already exists`));
      }
      if (!VALID_ROLES.includes(command.role)) {
        return err(new CommandError(`define_slot: invalid role "${command.role}"`));
      }
      const slot: Slot = {
        id: command.slotId,
        name: command.name,
        role: command.role,
        viewState: { activeBanner: null },
      };
      return ok({
        state: { ...state, slots: { ...state.slots, [slot.id]: slot } },
        inverse: { type: "remove_slot", actorId: command.actorId, slotId: slot.id },
        events: [],
      });
    }

    case "set_slot_role": {
      const prevR = requireSlot(state, command.slotId, "set_slot_role");
      if (!prevR.ok) return prevR;
      const prev = prevR.value;
      if (!VALID_ROLES.includes(command.role)) {
        return err(new CommandError(`set_slot_role: invalid role "${command.role}"`));
      }
      if (prev.role === "gm" && command.role !== "gm") {
        const gmCount = Object.values(state.slots).filter((s) => s.role === "gm").length;
        if (gmCount <= 1) {
          return err(
            new CommandError(
              `set_slot_role: cannot demote slot ${command.slotId} — it is the last GM slot (boot requires a GM credential)`,
            ),
          );
        }
      }
      const next: Slot = { ...prev, role: command.role };
      return ok({
        state: { ...state, slots: { ...state.slots, [next.id]: next } },
        inverse: {
          type: "set_slot_role",
          actorId: command.actorId,
          slotId: command.slotId,
          role: prev.role,
        },
        events: [],
      });
    }

    case "remove_slot": {
      const prevR = requireSlot(state, command.slotId, "remove_slot");
      if (!prevR.ok) return prevR;
      const prev = prevR.value;
      if (prev.role === "gm") {
        const gmCount = Object.values(state.slots).filter((s) => s.role === "gm").length;
        if (gmCount <= 1) {
          return err(
            new CommandError(
              `remove_slot: cannot remove slot ${command.slotId} — it is the last GM slot (boot requires a GM credential)`,
            ),
          );
        }
      }
      const slots = { ...state.slots };
      delete slots[command.slotId];
      return ok({
        state: { ...state, slots },
        // Lossless inverse: splice the captured slot back verbatim (role +
        // view-state preserved), not a bare define_slot. `capturedControl` is the
        // driver-captured half the reducer can't reach (the orphan sweep) —
        // threaded through unchanged so repeated undo/redo never drifts, exactly as
        // `delete_room`/`restore_room` thread `CapturedRoom`.
        inverse: {
          type: "restore_slot",
          actorId: command.actorId,
          slot: prev,
          ...(command.capturedControl !== undefined ? { capturedControl: command.capturedControl } : {}),
        },
        events: [{ type: "slot_removed", slotId: command.slotId }],
      });
    }

    case "restore_slot": {
      if (state.slots[command.slot.id] !== undefined) {
        return err(new CommandError(`restore_slot: slot ${command.slot.id} already exists`));
      }
      return ok({
        state: { ...state, slots: { ...state.slots, [command.slot.id]: command.slot } },
        inverse: {
          type: "remove_slot",
          actorId: command.actorId,
          slotId: command.slot.id,
          ...(command.capturedControl !== undefined ? { capturedControl: command.capturedControl } : {}),
        },
        events: [
          {
            type: "slot_restored",
            slotId: command.slot.id,
            ...(command.capturedControl !== undefined ? { captured: command.capturedControl } : {}),
          },
        ],
      });
    }

    case "set_room_password": {
      const prev = state.passwordHash;
      return ok({
        state: { ...state, passwordHash: command.passwordHash },
        inverse: { type: "set_room_password", actorId: command.actorId, passwordHash: prev },
        events: [],
      });
    }

    case "set_slot_view": {
      const prevR = requireSlot(state, command.slotId, "set_slot_view");
      if (!prevR.ok) return prevR;
      const prev = prevR.value;
      const next: Slot = { ...prev, viewState: command.viewState };
      return ok({
        state: { ...state, slots: { ...state.slots, [next.id]: next } },
        inverse: {
          type: "set_slot_view",
          actorId: command.actorId,
          slotId: command.slotId,
          viewState: prev.viewState,
        },
        events: [],
      });
    }

    case "delete_room": {
      // The reducer only owns the GameState-shaped half (dropping the table to narrative
      // when this room was on it) — the room's actual content lives outside
      // GameState entirely, so `command.captured` (pre-captured by the driver) is what
      // makes the `restore_room` inverse lossless. See CapturedRoom's docstring.
      const wasActive = tableSceneEncounterId(state.tableScene) === command.encounterId;
      return ok({
        state: wasActive ? { ...state, tableScene: NARRATIVE_SCENE } : state,
        inverse: {
          type: "restore_room",
          actorId: command.actorId,
          encounterId: command.encounterId,
          captured: command.captured,
          reactivate: wasActive,
        },
        events: [{ type: "room_deleted", encounterId: command.encounterId }],
      });
    }

    case "restore_room": {
      return ok({
        state: command.reactivate ? { ...state, tableScene: encounterScene(command.encounterId) } : state,
        inverse: {
          type: "delete_room",
          actorId: command.actorId,
          encounterId: command.encounterId,
          captured: command.captured,
        },
        events: [{ type: "room_restored", encounterId: command.encounterId, captured: command.captured }],
      });
    }

    case "reset_world": {
      // The reducer only owns the GameState-shaped half (which slots survive, dropping
      // the table to narrative) — the roster + every room's content lives outside
      // GameState entirely, so `command.captured` (pre-captured by the driver) is what
      // makes the `restore_world` inverse lossless. See CapturedWorld's docstring.
      const gmSlots: Record<string, Slot> = {};
      for (const [id, slot] of Object.entries(state.slots)) {
        if (slot.role === "gm") gmSlots[id] = slot;
      }
      if (Object.keys(gmSlots).length === 0) {
        // Defensive reducer wall, not a live-reachable rejection: `game_reset_world` is
        // GM-gated at the wire (only reachable when a GM slot already exists in the
        // CURRENT state), and `remove_slot` and `set_slot_role`'s own last-GM guards
        // together mean a live GameState can never drop below one GM slot in the first
        // place (removal and demotion are the only two ways a GM slot stops being one).
        // Kept explicit so a hand-corrupted/fixture state can never be reset into a
        // GM-credential-less, un-loggable-into world — the same "can't lose the GM
        // credential" wall `remove_slot`/`set_slot_role` enforce from the other direction.
        return err(new CommandError("reset_world: world has no GM slot to preserve — refusing to reset"));
      }
      return ok({
        state: { ...state, slots: gmSlots, tableScene: NARRATIVE_SCENE },
        inverse: {
          type: "restore_world",
          actorId: command.actorId,
          captured: command.captured,
          slots: state.slots,
          tableScene: state.tableScene,
        },
        events: [{ type: "world_was_reset", captured: command.captured }],
      });
    }

    case "restore_world": {
      return ok({
        state: { ...state, slots: command.slots, tableScene: command.tableScene },
        inverse: {
          type: "reset_world",
          actorId: command.actorId,
          captured: command.captured,
        },
        events: [{ type: "world_restored", captured: command.captured }],
      });
    }

    case "set_table_scene": {
      const scene = parseTableScene(command.scene);
      if (scene === null) {
        return err(new CommandError(`set_table_scene: malformed scene ${JSON.stringify(command.scene)}`));
      }
      return ok({
        state: { ...state, tableScene: scene },
        // Symmetric inverse: a plain overwrite back to the prior scene (mirrors
        // set_room_password) — no internal inverse-only command needed.
        inverse: { type: "set_table_scene", actorId: command.actorId, scene: state.tableScene },
        events: [],
      });
    }

    case "set_backdrop": {
      if (command.entryId !== null && command.entryId.trim() === "") {
        return err(new CommandError("set_backdrop: a backdrop needs a codex entry id, or null to clear"));
      }
      return ok({
        state: { ...state, backdrop: command.entryId },
        inverse: { type: "set_backdrop", actorId: command.actorId, entryId: state.backdrop },
        events: [],
      });
    }

    // ── The GM's saved-ruling library ─────────────────────────────────────────
    //
    // All three share ONE inverse shape: `restore_saved_rulings` carrying the whole
    // pre-command map — a wholesale snapshot has no facet list to keep in sync, so it
    // cannot rot when `RulingSpec` grows a field.

    case "save_ruling": {
      // Mint OR overwrite: a save onto an existing id IS the edit, so there is
      // deliberately no existence check here — unlike `define_slot`, which rejects a
      // duplicate id because re-defining a slot is a mistake rather than a gesture.
      const entry = command.savedRuling;
      if (entry.id.trim() === "") {
        return err(new CommandError("save_ruling: a saved ruling needs a non-empty id"));
      }
      if (entry.label.trim() === "") {
        return err(new CommandError(`save_ruling: saved ruling ${entry.id} needs a non-empty label — it is the palette row's face`));
      }
      if (entry.status.trim() === "") {
        return err(new CommandError(`save_ruling: saved ruling ${entry.id} needs a non-empty status name`));
      }
      const prior = state.savedRulings;
      return ok({
        state: { ...state, savedRulings: { ...prior, [entry.id]: entry } },
        inverse: { type: "restore_saved_rulings", actorId: command.actorId, savedRulings: prior },
        events: [],
      });
    }

    case "delete_saved_ruling": {
      const prior = state.savedRulings;
      if (prior[command.id] === undefined) {
        return err(new CommandError(`delete_saved_ruling: unknown saved ruling ${command.id}`));
      }
      const savedRulings = { ...prior };
      delete savedRulings[command.id];
      return ok({
        state: { ...state, savedRulings },
        inverse: { type: "restore_saved_rulings", actorId: command.actorId, savedRulings: prior },
        events: [],
      });
    }

    case "restore_saved_rulings": {
      const prior = state.savedRulings;
      return ok({
        state: { ...state, savedRulings: command.savedRulings },
        // Symmetric: the inverse of a wholesale restore is another wholesale restore
        // back to what was there, so repeated undo/redo round-trips both directions.
        inverse: { type: "restore_saved_rulings", actorId: command.actorId, savedRulings: prior },
        events: [],
      });
    }

    default:
      return err(
        new CommandError(
          `unknown game command type: ${(command as { type?: unknown }).type}`,
        ),
      );
  }
};

/**
 * The Game reducer — the single mutation chokepoint for durable Game state. A thin
 * wrapper over the generic {@link applyWithReducer} bound to the Game leaf reducer,
 * so it gets atomic `batch` and generic undo for free. Pure and deterministic; the
 * `ctx` is unused (the Game domain needs no reference data) but kept for bus
 * uniformity.
 */
export function applyGame(
  state: GameState,
  command: GameCommand,
): Result<GameApplyResult, CommandError> {
  return applyWithReducer({ reducer: gameReducer, state, command, ctx: {} });
}
