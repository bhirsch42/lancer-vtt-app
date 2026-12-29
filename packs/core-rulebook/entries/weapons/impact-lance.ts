import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Impact Lance (`mw_impact_lance`), Main Melee, Threat 3, 1d6 Energy, [rules text omitted]
 *  between you and your target. You take 1 heat for each target past the
 * first."
 *
 * One weapon-own facet, `lineToTarget { heatPerExtra: 1 }`: the attack fans out over every character
 * in a Line from the wielder to its unit target (the target included), a separate attack roll each
 * and one damage roll, and the wielder takes 1 heat per target past the first
 * (`multiTargetCatch`, `resolve/weaponOwnDamage.ts`).
 */
export default {
  id: "mw_impact_lance",
  effects: [{ kind: "modifier", mod: { lineToTarget: { heatPerExtra: 1 } } }],
} satisfies OverlayEntry;
