import type { OverlayEntry } from "@lancer-vtt/rules";
import { ASSAULT_CANNON_SPUN_UP } from "../weapons/assault-cannon";

/**
 * ASSAULT_CANNON_SPUN_UP: not a RAW status. `mw_assault_cannon`'s Spin Up action plants it on the mech and Cease Spin-Up removes
 * it. A pure marker: the weapon's `select_profile` fires Spin-Up Mode while it is on.
 */
export default {
  id: ASSAULT_CANNON_SPUN_UP,
  effects: [],
} satisfies OverlayEntry;
