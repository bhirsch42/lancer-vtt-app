import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Charge (Cataphract, optional Trait, Recharge 5+, Quick Action), Core p.297: "[rules text omitted]
 *
 * ."
 *
 * One quick action, two atoms in order. "Ignoring reactions and engagement" needs no atom: the
 * walk (`travelDestination`) never stops for engagement and never reaches the Overwatch checkpoint.
 * RAW scopes the exemption to this move, so no `Disengaged` is planted; it would also cover the rest
 * of the turn.
 *   - `move_self_toward_target`, `dist: {stat: "speed"}` (the carrier's own frozen Speed, not a
 *     literal), `toward: "chosen"` (the GM picks the straight-line heading). `upTo: true` is inert
 *     in `"chosen"` mode (see `MoveSelfTowardTargetAtom.upTo`) and kept only as harmless fidelity.
 *   - `grant_free_action_use { verb: "skirmish" }` for the Ram Cannon attack. A verb-scoped
 *     earmark is honest only because the Cataphract has exactly one weapon (the entry test pins
 *     it); a variant with a second weapon would need a weapon-instance earmark.
 *
 * The Recharge 5+ gate is frozen from the feature's `tg_recharge` onto its
 * `npcf_charge_cataphract:0` affordance at spawn, so it needs no authoring here. Optional feature:
 * a spawn must pass it in `optionalFeatureIds`.
 */
export default {
  id: "npcf_charge_cataphract",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "chosen", upTo: true },
        { op: "grant_free_action_use", verb: "skirmish" },
      ],
    },
  ],
} satisfies OverlayEntry;
