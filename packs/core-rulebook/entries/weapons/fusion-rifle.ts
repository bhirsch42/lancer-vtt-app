import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Fusion Rifle (`mw_fusion_rifle`, Long Rim), Main Rifle, Range 6, Energy: "This weapon deals damage
 * equal to its RANGE from the target (up to a maximum of 6 Energy Damage)."
 *
 * One weapon-own facet, `damageEqualsDistance { max: 6 }`: the attack spine sets the hit's damage to
 * the distance from the wielder to the target, capped at 6 (`resolve/weaponOwnDamage.ts`). The data
 * freezes the damage as `"1-6"`, which no dice expression parses, so without this entry the rifle
 * deals nothing.
 */
export default {
  id: "mw_fusion_rifle",
  effects: [{ kind: "modifier", mod: { damageEqualsDistance: { max: 6 } } }],
} satisfies OverlayEntry;
