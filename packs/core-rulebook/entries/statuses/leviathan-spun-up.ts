import type { OverlayEntry } from "@lancer-vtt/rules";
import { LEVIATHAN_SPUN_UP } from "../weapons/leviathan-heavy-assault-cannon";

/**
 * LEVIATHAN_SPUN_UP: not a RAW status. `mw_leviathan_heavy_assault_cannon`'s Spin Up action plants it on the mech and Cease Spin-Up removes
 * it. A pure marker: the weapon's `select_profile` fires Spin-Up Mode while it is on.
 */
export default {
  id: LEVIATHAN_SPUN_UP,
  effects: [],
} satisfies OverlayEntry;
