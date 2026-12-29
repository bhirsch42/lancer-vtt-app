import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stable Structure (`ms_stable_structure`): "You gain +1 Accuracy on saves to avoid PRONE or
 * KNOCKBACK."
 *
 * One passive `saveCheckBonus: 1` per cause, scoped with `saveScope: { cause }`
 * (`scopeSaveModifiers`, `packages/rules/src/encounter/effects/modifiers.ts`, exact lowercase
 * match). The system's modifiers fold into the carrier's saves from `base.equippedSystems` and go
 * dark while it is destroyed.
 *
 * The cause is tagged on the forcing clause's `force_save.cause` (`mw_power_knuckles`,
 * `t_stormbringer:2`, …), not here, so an untagged Prone or Knockback save gets no bonus.
 */
export default {
  id: "ms_stable_structure",
  effects: (["prone", "knockback"] as const).map((cause) => modifier({ saveCheckBonus: 1, saveScope: { cause } })),
} satisfies OverlayEntry;
