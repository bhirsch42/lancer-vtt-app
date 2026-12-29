import { onAttack, onHit, type AttackFacts, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Executioner rank 1 ([rules text omitted] Superheavy melee
 * weapon, you can make another melee attack with the same weapon as a free action against a
 * different character within Threat and line of sight. This attack deals half damage, if
 * successful."
 *
 * A reservation, not a nested attack (`decisions/0109`). A Heavy/Superheavy melee hit, capped 1/round
 * by `consumeResourceOnApply`, plants `reserve_followup` on the attacker: the `Backswing Cut Ready`
 * status stamped with the weapon instance and the just-hit target as `partner`, lasting to the
 * start of the attacker's next turn. The follow-up is an ordinary later `request_attack`, which the
 * room authorizes as free and half-damage (`damageScale: "half"`, `decisions/0108`) only when it
 * uses the same weapon, targets someone other than the partner, and comes on the attacker's own
 * turn. Threat and line of sight stay GM-checked.
 *
 * **Executioner rank [rules text omitted] a critical
 * hit with a Heavy or Superheavy melee weapon, you deal 3 Kinetic damage to all characters and
 * objects of your choice within Threat, other than the one you just attacked."
 *
 * The trigger (the attacker's crit with a Heavy/Superheavy melee weapon) and the "first time in a
 * round" (`consumeResourceOnApply` under this rank's own key, so a pilot with both ranks can use
 * each once a round) gate one `for_each` over a disk around the Executioner:
 * - `size_from: "weapon_threat"` sizes it to the critting weapon's own Threat (1 to 3 across
 *   lancer-data), read off the attack event's weapon instance.
 * - `exclude_target` drops the character just attacked.
 * - `select: "enemy"` is the choice the engine makes for "of your choice": every hostile
 *   character, never an ally. A pilot who wants to spare a hostile undoes the resolution.
 * Each pick takes 3 Kinetic through the `damage` atom: a separate source from the attack, so its
 * Armor reduces it (Core p.67: "ARMOR reduces all incoming damage from a single source") and
 * Resistance halves it (`ll1-features` 9.3; it rode `extra_damage`, which skips Armor, until then).
 *
 * Objects are not enumerated by an area in v1 (`enumerateArea`), so the objects half is an
 * advisory on the same crit.
 */
const heavyMelee: AttackFacts = { weaponType: "Melee", mount: ["Heavy", "Superheavy"] };

const rank1 = {
  id: "t_executioner:1",
  effects: [
    onHit([{ op: "reserve_followup", status: "Backswing Cut Ready", until: { kind: "turn", edge: "start", who: "source" } }], {
      match: heavyMelee,
      consumeResourceOnApply: { key: "t_executioner:1", max: 1 },
    }),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_executioner:2",
  effects: [
    onAttack(
      { crit: true, ...heavyMelee },
      [
        {
          op: "for_each",
          in: { shape: "disk", size: 1, size_from: "weapon_threat", origin: "self", select: "enemy", exclude_target: true },
          as: "target",
          effect: [{ op: "damage", target: "target", amount: 3, dtype: "kinetic" }],
        },
        {
          op: "advisory",
          message: "WIDE ARC CLEAVE (Executioner 2): hostile characters in this weapon's Threat took 3 Kinetic. OBJECTS of your choice in Threat take 3 Kinetic too; apply that by hand.",
        },
      ],
      { consumeResourceOnApply: { key: "t_executioner:2", max: 1 } },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
