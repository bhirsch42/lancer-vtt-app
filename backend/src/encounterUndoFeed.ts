/**
 * `UndoCardLedger` — which COMMS resolution cards each encounter undo unit bridged, so an
 * undo/redo can post a `"X undid <action>"` feed line naming them (`comms-undo-entry`).
 *
 * The undo stacks hold bare inverse commands and never learn a feed id, so the room keys this
 * side table on the command **objects** themselves (`WeakMap`, no extra lifetime): a referee walk
 * notes each card against its walk-local `inverses` array, `commitWalk` moves them onto the one
 * composite inverse `pushInverse` stores, and every undo/redo `carry`s them from the command it
 * walked to the command the stack now holds in the other direction. Memory-only, exactly like
 * the undo stacks it shadows (they reset on reboot too).
 */
import type { EncounterCommand } from "@lancer-vtt/domain";
import { commandLabel, type NameOf } from "./commandLabel";

/** The cards one undo unit bridged: their resolution ids, and a table-facing name for the first. */
export type UndoCards = { ids: string[]; label: string };

export class UndoCardLedger {
  private readonly byCommand = new WeakMap<EncounterCommand, UndoCards>();
  private readonly byWalk = new WeakMap<readonly EncounterCommand[], UndoCards>();

  /** Record a card bridged during the walk whose local inverse collection is `walk`. */
  noteWalkCard(walk: readonly EncounterCommand[], card: { id: string; label: string }): void {
    const cur = this.byWalk.get(walk);
    if (cur === undefined) this.byWalk.set(walk, { ids: [card.id], label: card.label });
    else cur.ids.push(card.id);
  }

  /** The walk finished and pushed `inverse` as its one undo unit: that unit now owns the walk's cards. */
  commitWalk(walk: readonly EncounterCommand[], inverse: EncounterCommand): void {
    const cards = this.byWalk.get(walk);
    if (cards !== undefined) this.byCommand.set(inverse, cards);
  }

  cardsOf(command: EncounterCommand): UndoCards | undefined {
    return this.byCommand.get(command);
  }

  /** An undo/redo walked `from` and pushed `to` onto the opposite stack: `to` keeps the same cards. */
  carry(from: EncounterCommand, to: EncounterCommand | undefined): void {
    const cards = this.byCommand.get(from);
    if (cards !== undefined && to !== undefined) this.byCommand.set(to, cards);
  }
}

/**
 * The line's `<action>` for an undo unit with no card: the forward command's own feed label. A
 * referee walk's forward is a `batch` that `commandLabel` would call "Batch · N changes", so it
 * names the walk's first leaf (its primary command) instead.
 */
export function undoActionLabel(forward: EncounterCommand, nameOf: NameOf): string {
  let cmd = forward;
  let { label, detail } = commandLabel(cmd, nameOf);
  while (cmd.type === "batch" && label === "Batch" && cmd.commands[0] !== undefined) {
    cmd = cmd.commands[0];
    ({ label, detail } = commandLabel(cmd, nameOf));
  }
  return detail ? `${label} — ${detail}` : label;
}
