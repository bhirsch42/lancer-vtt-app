import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Siege Armor (Goliath, Trait), Core p.300: "[rules text omitted]
 * ."
 *
 * The same clause as the Bombard's Siege Armor (`npcf_siege_armor_bombard`) on a different
 * carrier: Resistance to all damage while the attacker is at range 4 or more. `min: 4` is
 * deliberate: "beyond range 3" excludes range 3, and `range_to`'s bounds are inclusive
 * (`decisions/0171`). `range_to` reads live grid geometry, so the Goliath and the attacker must
 * both be placed for it to hold.
 *
 * The compendium feature is `type: "Trait"`, so it rides `base.npcFeatureEffectIds`.
 *
 * "From attacks" is `match: {}`: the resistance fold binds an attack event only for damage an
 * attack delivers (the hit, the Reliable floor, an on-hit `extra_damage` rider such as Cluster
 * Munitions; `FoldedResistanceArgs.fromAttack` in `effects/seed.ts`). A mine, a bulldoze run-over,
 * Trample, dangerous terrain, burn, GM damage and the meltdown blast are not attacks, so Siege
 * Armor never halves them, however far away their source stands.
 */
export default {
  id: "npcf_siege_armor_goliath",
  effects: [modifier({ resistance: "all" }, { match: {}, when: { op: "range_to", who: "attacker", relativeTo: "self", min: 4 } })],
} satisfies OverlayEntry;
