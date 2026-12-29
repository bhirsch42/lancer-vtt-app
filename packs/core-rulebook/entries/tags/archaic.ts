import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Archaic (Core p.105, pilot gear): "This weapon is old-fashioned and can't harm mechs." Carried by
 * `pg_archaic_melee` and `pg_archaic_ranged`.
 *
 * Engine-native (`ll1-readiness` 3.1): the attack spine reads the tag off the frozen weapon
 * (`archaicCantHarm`, `resolve/damage.ts`) and skips the weapon damage, Reliable floor included,
 * against a mech: a character with a Structure track that isn't Biological (mechs and NPC mechs;
 * not a pilot on foot, a drone, an object or a monstrosity). The attack still rolls to hit, and the
 * forecast shows no damage. Nothing rides the overlay.
 */
export default {
  id: "tg_archaic",
  effects: [],
} satisfies OverlayEntry;
