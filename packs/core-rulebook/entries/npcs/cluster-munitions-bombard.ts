import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Cluster Munitions (Bombard, Trait), Core p.294: "[rules text omitted]
 * ."
 *
 * One on-hit `extra_damage` whose amount is the product of the carrier's tier and the attack's
 * settled target count: `{ targetCount: "beyond_first", mult: { tier: [2, 3, 4] } }`. A tier-1
 * Blast catching three targets adds +4 to each of them; the area fan-out fires the clause once
 * per caught target with the same count. A one-target attack floors at 0 and emits nothing, so a
 * `match.targetCount` gate would only restate the rule.
 *
 * - `hit: true`, not `phase: "declared"`: the target count only exists once the area fan-out has
 *   settled (`resolve/attack.ts`); at declaration it is absent and would scale to 0. For the
 *   Arcing Bombard Cannon the count is every caught target, LoS-unfiltered, which is RAW.
 * - `bonusDamage` is deliberately unset, the entry's one contested ruling. p.67's halving applies
 *   to "bonus damage" on multi-target attacks, and the book says "+2/+3/+4 damage", not "bonus
 *   damage" (compare Retribution, p.293). The flag is an explicit opt-in on the printed term
 *   (`decisions/0119`). Set, it would halve every nonzero firing, so the printed numbers could
 *   never occur. The entry test pins the unhalved value.
 * - `dtype: "explosive"`: nothing prints a type, and p.67 lets the attacker choose the firing
 *   weapon's type. Both Bombard weapons are Explosive in the v3 data, so the constant always
 *   agrees; the atom's `kinetic` fallback would be wrong against typed Resistance.
 * - No weapon scoping: RAW says "the Bombard's attacks", all of them (unlike Earthshaker Shells).
 *
 * The rider carries no Armor of its own (the weapon half already spent it) but is halved by the
 * target's Resistance (`interpretExtraDamage`, via `nonAttackResistant`). Flat, so a crit has no
 * dice to double.
 */
export default {
  id: "npcf_cluster_munitions_bombard",
  effects: [
    onHit([
      {
        op: "extra_damage",
        target: "target",
        amount: { targetCount: "beyond_first", mult: { tier: [2, 3, 4] } },
        dtype: "explosive",
      },
    ]),
  ],
} satisfies OverlayEntry;
