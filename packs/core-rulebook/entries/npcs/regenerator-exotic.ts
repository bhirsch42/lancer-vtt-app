import type { OverlayEntry } from "@lancer-vtt/rules";
import regeneratorMonstrosity from "./regenerator-monstrosity";

/**
 * Regenerator (Exotic template, optional Trait): "[rules text omitted]
 *
 * ." The same text as the Monstrosity's Regenerator, so the same two clauses
 * (`npcf_regenerator_monstrosity`'s doc): a turn-end heal of a quarter of max HP, gated on being
 * alive and not Regenerator Suppressed, and the energy-damage clause that plants the mark. Rides
 * `base.npcFeatureEffectIds` when picked.
 */
export default {
  id: "npcf_regenerator_exotic",
  effects: regeneratorMonstrosity.effects,
} satisfies OverlayEntry;
