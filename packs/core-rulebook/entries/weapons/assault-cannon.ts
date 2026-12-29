import type { OverlayEntry } from "@lancer-vtt/rules";
import { spinUpEffects } from "../_helpers/spin-up";

/**
 * Assault Cannon (`mw_assault_cannon`, Drake): "You can spin up this weapon's barrels as a quick
 * action. While spinning, it gains RELIABLE 3, but you become SLOWED. You can end this effect as a
 * protocol." lancer-data prints the Reliable 3 on its Spin-Up Mode profile, so the profile carries
 * it. The shape is `spinUpEffects` (`_helpers/spin-up.ts`).
 */
export const ASSAULT_CANNON_SPUN_UP = "Assault Cannon Spun Up";

export default {
  id: "mw_assault_cannon",
  effects: spinUpEffects({ weaponId: "mw_assault_cannon", marker: ASSAULT_CANNON_SPUN_UP }),
} satisfies OverlayEntry;
