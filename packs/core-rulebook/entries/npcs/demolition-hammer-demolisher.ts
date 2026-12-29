import { onHit, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Demolition Hammer (Demolisher, Superheavy Melee): "[rules text omitted]
 *  turn."
 *
 * One on-hit rider: a Hull save against the Demolisher's Save Target, Stunned on a fail. The
 * compendium's structured `on_hit.add_status` is inert display data; the carrier is the frozen
 * weapon (`base.weapons`).
 */
export default {
  id: "npcf_demolition_hammer_demolisher",
  effects: [onHit([{ op: "force_save", actor: "target", stat: "hull", on_fail: [status("Stunned").add("target", turnEnd("target"))] }])],
} satisfies OverlayEntry;
