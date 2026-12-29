import { onHit, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Marker Rifle (Scout, Main Rifle, Smart): "[rules text omitted]
 * ."
 *
 * The hit lands Lock On and the Marker Rifle Mark (`entries/statuses/marker-rifle-mark.ts`), whose
 * modifier is Shredded and Immunity to Invisible while the target keeps a Lock On; the Hide check
 * refuses a marked unit holding a Lock On. The Lock On lasts until removed; the mark is tied to it
 * (`{ kind: "while_status" }`) and the referee's status-tie sweep clears it with the Lock On. The carrier is
 * the frozen weapon (`base.weapons`); the compendium's `on_hit.add_status`/`add_special` are inert.
 */
export const MARKER_RIFLE_MARK = "Marker Rifle Mark";

export default {
  id: "npcf_marker_rifle_scout",
  effects: [onHit([status("Lock On").add("target", UNTIL_REMOVED), status(MARKER_RIFLE_MARK).add("target", { kind: "while_status", status: "Lock On" })])],
} satisfies OverlayEntry;
