import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Point-Defense Shield (Cataphract, System, Shield), Core p.297: "[rules text omitted]
 *
 * ."
 *
 * One modifier: Resistance to all damage while the attacker is the Cataphract's closest hostile.
 * `unique: true` encodes the tie rule, so a tie grants nothing rather than picking one.
 * `is_closest_hostile` reads live grid geometry, so both must be placed.
 */
export default {
  id: "npcf_point_defense_shield_cataphract",
  effects: [modifier({ resistance: "all" }, { when: { op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true } })],
} satisfies OverlayEntry;
