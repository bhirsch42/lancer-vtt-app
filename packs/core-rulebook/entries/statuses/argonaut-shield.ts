import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Argonaut Shield: the status `ms_argonaut_shield` (IPS-N Drake) plants. While it holds, the carrier
 * has Resistance to all damage, and "however, you take half..." splits each incoming hit.
 *
 * The split is automatic (not optional): RAW states it, it offers no choice. `split_pending_damage`
 * only has a pending amount on attack damage; on non-attack damage (burn and the other trigger-bus
 * emitters) the clause still fires but the atom is a no-op, which the build reports as a warning.
 */
export default {
  id: "Argonaut Shield",
  effects: [
    modifier({ resistance: "all" }),
    { kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] },
  ],
} satisfies OverlayEntry;
