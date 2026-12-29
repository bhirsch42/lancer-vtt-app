import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Regenerative Shielding (Aegis, Trait, BASE), Core p.287: "[rules text omitted]
 * ." (The whole Aegis spread is p.287, not p.286.)
 *
 * One unconditional modifier: status Immunity to exactly Impaired and Slowed. It blocks at
 * emission (RAW p.68): `statusBlockedByImmunity` drops the `status_add` step and warns, and other
 * statuses land normally. `{kind: "all"}` or `{kind: "damage_and_effects"}` would over-grant. It is
 * not gated on the Defense Net (that separate feature grants allies the same immunities). No
 * condition could be attacker-relative anyway: the immunity folds pass `attacker: targetId`
 * (`effects/seed.ts`), so a `range_to` or `is_closest_hostile` gate would never really evaluate.
 *
 * Not expressible: "can't be critically hit." `base.noCrits` (`resolve/toHit.ts`) is an
 * attacker-side gate (NPCs can't deal crits, p.281), not a defender-side one. The entry test pins
 * the gap: a PC's crit on a spawned Aegis still crits. A GM must waive crits against an Aegis by
 * hand.
 *
 * Open vocabulary demand: `suppressCrit`, a target-side modifier facet folded into `rollToHit`'s
 * `isCrit` (shared with `npcf_defense_net_aegis`).
 */
export default {
  id: "npcf_regenerative_shielding_aegis",
  effects: [modifier({ immunity: (["Impaired", "Slowed"] as const).map((name) => ({ kind: "status", name })) })],
} satisfies OverlayEntry;
