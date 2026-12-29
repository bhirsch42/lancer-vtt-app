import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Sharanga Missiles (`mw_sharanga_missiles`), Main Launcher, Arcing, Range 15, 3 Explosive: "This
 * weapon can attack two targets at a time."
 *
 * One weapon-own facet, `attacksTargets: 2`: the attack may name one more unit target
 * (`RequestAttack.alsoTargets`, the CLI's `--also`), range- and LoS-gated like the first, and fans
 * out with a separate attack roll per target and one damage roll (`multiTargetCatch`,
 * `resolve/weaponOwnDamage.ts`). A Barrage shot carries the extra target too
 * (`RequestBarrage.alsoTargets`, picked on the board).
 */
export default {
  id: "mw_sharanga_missiles",
  effects: [{ kind: "modifier", mod: { attacksTargets: 2 } }],
} satisfies OverlayEntry;
