import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Tiger-Hunter Combat Sheathe (`mw_xiaoli_combat_sheathe`, Long Rim), Main Melee, Threat 1, 1d3+2
 * Kinetic: "This weapon can attack two targets at a time, and can be used even while JAMMED."
 *
 * Two weapon-own facets: `attacksTargets: 2` (one more unit target, as the Sharanga Missiles') and
 * `usableWhileJammed`, which the room's status-legality gate reads beside Jammed's RAW carve-out
 * (Improvised Attack, Grapple, Ram). A Barrage shot carries the extra target too.
 */
export default {
  id: "mw_xiaoli_combat_sheathe",
  effects: [{ kind: "modifier", mod: { attacksTargets: 2, usableWhileJammed: true } }],
} satisfies OverlayEntry;
