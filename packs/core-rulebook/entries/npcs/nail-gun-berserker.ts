import { onHit, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Nail Gun (Berserker, Main CQB): "[rules text omitted]
 * ."
 *
 * One on-hit rider: an Agility save against the Berserker's Save Target, Immobilized on a fail. The
 * damage, range and to-hit freeze into the weapon profile at spawn; the compendium's structured
 * `on_hit.add_status` is inert display data. The carrier is the frozen weapon (`base.weapons`).
 */
export default {
  id: "npcf_nail_gun_berserker",
  effects: [onHit([{ op: "force_save", actor: "target", stat: "agility", on_fail: [status("Immobilized").add("target", turnEnd("target"))] }])],
} satisfies OverlayEntry;
