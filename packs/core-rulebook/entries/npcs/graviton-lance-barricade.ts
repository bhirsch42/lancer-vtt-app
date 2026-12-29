import { onHit, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Graviton Lance (Barricade, Main Cannon): "[rules text omitted]
 * ."
 *
 * One on-hit rider, no save. The compendium's structured `on_hit.add_status` (`id: "slow"`) is
 * inert display data; the carrier is the frozen weapon (`base.weapons`).
 */
export default {
  id: "npcf_graviton_lance_barricade",
  effects: [onHit([status("Slowed").add("target", turnEnd("target"))])],
} satisfies OverlayEntry;
