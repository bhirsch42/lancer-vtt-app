import type { OverlayEntry } from "@lancer-vtt/rules";
import { spinUpEffects } from "../_helpers/spin-up";

/**
 * Leviathan Heavy Assault Cannon (`mw_leviathan_heavy_assault_cannon`, Drake): "You can spin up
 * this weapon's barrels as a quick action. While spinning, you are SLOWED and can no longer use the
 * Leviathan with SKIRMISH. You can cease this effect as a protocol." lancer-data prints Reliable 5
 * and Heat 2 (Self) on its Spin-Up Mode profile, and `skirmish: true` only on Standard, which
 * `checkSuperheavySkirmish` already reads. The shape is `spinUpEffects` (`_helpers/spin-up.ts`).
 */
export const LEVIATHAN_SPUN_UP = "Leviathan Spun Up";

export default {
  id: "mw_leviathan_heavy_assault_cannon",
  effects: spinUpEffects({ weaponId: "mw_leviathan_heavy_assault_cannon", marker: LEVIATHAN_SPUN_UP }),
} satisfies OverlayEntry;
