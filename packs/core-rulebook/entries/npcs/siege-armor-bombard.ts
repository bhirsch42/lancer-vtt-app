import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Siege Armor (Bombard, Trait), Core p.294: "[rules text omitted]
 * ."
 *
 * One modifier: Resistance to all damage while the attacker is at range 4 or more. `min: 4` is
 * deliberate: "beyond range 3" excludes range 3, and `range_to`'s bounds are inclusive
 * (`decisions/0171`). `range_to` reads live grid geometry, so the Bombard and the attacker must
 * both be placed for it to hold.
 *
 * `match: {}` limits it to damage an attack delivers, as on `npcf_siege_armor_goliath` (see its
 * doc): a mine, a run-over or any other non-attack damage is never halved by it.
 */
export default {
  id: "npcf_siege_armor_bombard",
  effects: [modifier({ resistance: "all" }, { match: {}, when: { op: "range_to", who: "attacker", relativeTo: "self", min: 4 } })],
} satisfies OverlayEntry;
