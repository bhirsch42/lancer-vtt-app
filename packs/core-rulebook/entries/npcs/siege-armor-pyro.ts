import type { OverlayEntry } from "@lancer-vtt/rules";
import siegeArmorGoliath from "./siege-armor-goliath";

/**
 * Siege Armor (Pyro, optional Trait): "[rules text omitted]
 * ." The same text as the Goliath's and the Bombard's Siege Armor, so the
 * same clause (`npcf_siege_armor_goliath`'s doc): Resistance to all damage from an attack whose
 * attacker is at range 4 or more. Rides `base.npcFeatureEffectIds` when picked.
 */
export default {
  id: "npcf_siege_armor_pyro",
  effects: siegeArmorGoliath.effects,
} satisfies OverlayEntry;
