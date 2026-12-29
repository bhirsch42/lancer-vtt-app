import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Everest trait Replaceable Parts (`everest_[rules text omitted]
 *  rate of 1 Repair per 1 structure damage, instead of 2 Repairs."
 *
 * No clauses: repair cost is a between-scenes roster fact, and no combat gather reaches it. It is
 * wired through the trait's compendium bonus `{ id: "cheap_struct", val: 1 }`: `collectMechBonuses`
 * (`packages/rules/src/compute.ts`) folds frame-trait bonuses, `ComputedMechStats.structureRepairCost`
 * becomes 1, and `spend_repairs` charges that.
 */
export default {
  id: "everest_replaceable_parts",
  effects: [],
} satisfies OverlayEntry;
