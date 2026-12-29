/**
 * Game command construction — the pure heart of the CLI's `game` verbs. Mirrors
 * `roster-commands.ts`: each function turns parsed args into the exact same
 * `GameCommand` the webapp and the ws Game room build, fed to the one shared
 * `applyGame` reducer. Nothing here mutates state, touches the filesystem, or
 * hashes — `set_room_password` takes an already-computed hash (hashing is the
 * driver's async job).
 *
 * Every command shape is imported from `@lancer-vtt/domain` — never an inline JSON
 * object — so the CLI can't drift from the command contract.
 */
import type {
  DefineSlotCommand,
  DeleteSavedRulingCommand,
  RemoveSlotCommand,
  SaveRulingCommand,
  SavedRuling,
  SetTableSceneCommand,
  SetBackdropCommand, TableScene,
  SetRoomPasswordCommand,
  SetSlotRoleCommand,
  SetSlotViewCommand,
  SlotRole,
  SlotViewState,
} from "@lancer-vtt/domain";

/** The actor id the CLI issues Game commands as. */
export const CLI_ACTOR = "cli";

/** The slot roles the CLI accepts. */
export const SLOT_ROLES: readonly SlotRole[] = ["gm", "player"];

export function defineSlot(args: {
  slotId: string;
  name: string;
  role: SlotRole;
  actorId?: string;
}): DefineSlotCommand {
  return {
    type: "define_slot",
    actorId: args.actorId ?? CLI_ACTOR,
    slotId: args.slotId,
    name: args.name,
    role: args.role,
  };
}

export function setSlotRole(args: { slotId: string; role: SlotRole; actorId?: string }): SetSlotRoleCommand {
  return { type: "set_slot_role", actorId: args.actorId ?? CLI_ACTOR, slotId: args.slotId, role: args.role };
}

export function removeSlot(args: { slotId: string; actorId?: string }): RemoveSlotCommand {
  return { type: "remove_slot", actorId: args.actorId ?? CLI_ACTOR, slotId: args.slotId };
}

export function setRoomPassword(args: { passwordHash: string | null; actorId?: string }): SetRoomPasswordCommand {
  return { type: "set_room_password", actorId: args.actorId ?? CLI_ACTOR, passwordHash: args.passwordHash };
}

export function setSlotView(args: {
  slotId: string;
  viewState: SlotViewState;
  actorId?: string;
}): SetSlotViewCommand {
  return { type: "set_slot_view", actorId: args.actorId ?? CLI_ACTOR, slotId: args.slotId, viewState: args.viewState };
}

/** Pin a codex entry as the narrative backdrop, or clear it (`null`). */
export function setBackdrop(args: { entryId: string | null; actorId?: string }): SetBackdropCommand {
  return { type: "set_backdrop", actorId: args.actorId ?? CLI_ACTOR, entryId: args.entryId };
}

/** Set the table scene — narrative, or an encounter (the live fight players join). */
export function setTableScene(args: { scene: TableScene; actorId?: string }): SetTableSceneCommand {
  return { type: "set_table_scene", actorId: args.actorId ?? CLI_ACTOR, scene: args.scene };
}

/**
 * Mint or overwrite a saved GM ruling. A save onto an id that already exists IS the
 * edit — there is no separate edit command.
 */
export function saveRuling(args: { savedRuling: SavedRuling; actorId?: string }): SaveRulingCommand {
  return { type: "save_ruling", actorId: args.actorId ?? CLI_ACTOR, savedRuling: args.savedRuling };
}

/** Delete one entry from the saved-ruling library. */
export function deleteSavedRuling(args: { id: string; actorId?: string }): DeleteSavedRulingCommand {
  return { type: "delete_saved_ruling", actorId: args.actorId ?? CLI_ACTOR, id: args.id };
}
