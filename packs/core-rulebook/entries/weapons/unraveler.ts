import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Unraveler (`mw_unraveler`, Long Rim), Main Launcher, Range 10, 2d6 Energy, Reliable 2: "If an
 * attack from this weapon would not deal enough damage to destroy its target or cause it to take at
 * least 1 structure damage, it instead only deals RELIABLE 2 damage, even on a hit."
 *
 * One weapon-own facet, `reliableUnlessStructure`: the attack spine resolves the hit, and when its
 * steps neither destroy the target nor take a Structure from it, it deals the Reliable floor instead
 * (`resolve/weaponOwnDamage.ts`). The miss-side Reliable 2 is the frozen tag's.
 *
 * A reaction taken against the discarded hit (Brace) carries over to the floor: its reaction stays
 * spent, `Braced` lands, and its Resistance halves the floor (`HitDamageApplication.reaction`). A
 * protector's split or redirect does not carry; the floor never splits.
 */
export default {
  id: "mw_unraveler",
  effects: [{ kind: "modifier", mod: { reliableUnlessStructure: true } }],
} satisfies OverlayEntry;
