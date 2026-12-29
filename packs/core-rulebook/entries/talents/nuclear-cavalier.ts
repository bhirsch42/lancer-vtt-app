import { and, modifier, onAttack, onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Nuclear Cavalier rank 1 ([rules text omitted]
 * while in the Danger Zone deals +2 Heat on a hit."
 *
 * An on-hit rider adding 2 Heat to the target, gated on `on_turn(self)` (RAW's "on your turn": an
 * Overwatch on someone else's turn doesn't count) and `danger_zone(self)` (the attacker's own heat).
 * The Heat goes to `target`, as weapon damage does (`decisions/0083`); it can't be a modifier, since
 * no facet adds heat.
 *
 * "The first attack roll" is a once-per-own-turn cap (`per: "own_turn"`) under the same gate, so an
 * attack made before entering the Danger Zone spends nothing (the sweep's default reading: "first"
 * counts only attacks matching the rest of the clause, pending developer review). The first
 * qualifying roll uses the slot hit or miss, so a declared-phase clause with no effect spends the
 * cap; the on-hit rider carries the same cap and reads it before that spend lands.
 *
 * **Nuclear Cavalier rank 2 ([rules text omitted]
 * on your turn while in the Danger Zone deals Energy instead of Kinetic or Explosive and
 * additionally deals +1d6 Energy bonus damage on a hit."
 *
 * Two facets, each written once per attack kind, because `match` is conjunctive
 * (`decisions/0112`): one arm matches `ranged`, the other `weaponType: "Melee"`. A weapon matches at
 * most one arm and a tech attack matches neither, which is RAW's exclusion stated positively (a
 * `not tech` gate would admit anything else non-weapon).
 * - `overrideDamageType: "energy"`, folded pre-roll into `atkMods`; it replaces the weapon's type
 *   outright.
 * - An on-hit `extra_damage` of 1d6 energy (a rolled die, not 3.5) to the target.
 *
 * All four clauses share one once-per-own-turn cap, so they land on the same attack: the pre-roll
 * override spends it hit or miss, and the on-hit bonus reads it before that spend lands. A tech
 * attack matches no clause and spends nothing, so it leaves the "first ranged or melee" slot open.
 */
/** "On your turn while in the Danger Zone." */
const onTurnInDangerZone = and({ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" });

const rank1Cap = { key: "t_nuclear_cavalier:1", max: 1, per: "own_turn" } as const;

const rank1 = {
  id: "t_nuclear_cavalier:1",
  effects: [
    onAttack({ phase: "declared" }, [], { when: onTurnInDangerZone, consumeResourceOnApply: rank1Cap }),
    onHit([{ op: "add_heat", target: "target", amount: 2 }], { when: onTurnInDangerZone, consumeResourceOnApply: rank1Cap }),
  ],
} satisfies OverlayEntry;

// Each rider applies to the first ranged OR melee attack each turn while in the Danger Zone,
// so every clause is written once per attack kind.
const firstAttack = [{ ranged: true }, { weaponType: "Melee" }] as const;
const rank2Cap = { key: "t_nuclear_cavalier:2", max: 1, per: "own_turn" } as const;

const rank2 = {
  id: "t_nuclear_cavalier:2",
  effects: [
    ...firstAttack.map((kind) => modifier({ overrideDamageType: "energy", consumeResourceOnApply: rank2Cap }, { when: onTurnInDangerZone, match: kind })),
    ...firstAttack.map((kind) =>
      onHit([{ op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "energy", bonusDamage: true }], {
        when: onTurnInDangerZone,
        match: kind,
        consumeResourceOnApply: rank2Cap,
      }),
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
