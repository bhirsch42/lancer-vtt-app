import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * `Siege Stabilizers` — the marker `ms_siege_stabilizers` plants while extended: ranged attacks gain
 * +5 range, no ranged attack against or centered within range 5, and no melee attacks (Ram, Grapple
 * and an Improvised Attack included). The room's attack gates read it (`attackStance`).
 */
export default {
  id: "Siege Stabilizers",
  effects: [modifier({ rangeBonus: 5, minimumRange: 5, cannotMelee: true })],
} satisfies OverlayEntry;
