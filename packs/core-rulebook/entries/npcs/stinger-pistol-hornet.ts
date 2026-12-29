import { onHit, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stinger Pistol (Hornet, Auxiliary CQB): "On Hit: [rules text omitted]
 * ."
 *
 * One on-hit rider, no save. The compendium's structured `on_hit.add_status` is inert display
 * data; the carrier is the frozen weapon (`base.weapons`).
 */
export default {
  id: "npcf_stinger_pistol_hornet",
  effects: [onHit([status("Impaired").add("target", turnEnd("target"))])],
} satisfies OverlayEntry;
