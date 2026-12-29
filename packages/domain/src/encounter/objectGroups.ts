/**
 * Object-group command construction — the group-delete half of "the authoring surface
 * places/deletes the group as one thing." {@link objectGroupMembers} (`./types`) is the read;
 * {@link removeObjectGroupCommand} is the write: build the single {@link EncounterCommand} that
 * removes every section of an authored multi-section object atomically — one undo entry reverses
 * the whole group, exactly like any other batch in this engine.
 *
 * Lives in its own file (not `types.ts`, which already declares {@link objectGroupMembers}) purely
 * to avoid a `types.ts` ⇄ `commands.ts` type import cycle — `commands.ts` already imports types
 * from `./types`.
 */
import { objectGroupMembers, type EncounterState } from "./types";
import type { EncounterCommand, RemoveCombatantCommand } from "./commands";
import { ok, err, type Result } from "@lancer-vtt/shared";

/**
 * Build the command that removes every combatant in object group `groupId` —
 * a single `remove_combatant` when the group has exactly one member, otherwise
 * a `batch` of them (undone/replayed as one unit). Rejects when the group is
 * empty (an unknown `groupId`, or one whose members were already removed) —
 * there is nothing to build a no-op batch for.
 */
export function removeObjectGroupCommand(
  state: EncounterState,
  actorId: string,
  groupId: string,
): Result<EncounterCommand> {
  const members = objectGroupMembers(state, groupId);
  if (members.length === 0) {
    return err(`removeObjectGroupCommand: no combatants in object group "${groupId}"`);
  }
  const removes: RemoveCombatantCommand[] = members.map((c) => ({
    type: "remove_combatant",
    actorId,
    combatantId: c.id,
  }));
  return ok(removes.length === 1 ? removes[0]! : { type: "batch", commands: removes });
}
