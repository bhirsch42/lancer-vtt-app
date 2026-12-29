import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Leadership Die: the status `t_leader:1` (Field Commander) gives an ally, with one
 * `leadership_die` resource. Rank 3 (Inspiring Presence): "Allies that have your Leadership Dice
 * can expend them to reduce damage by -1d6 when taking damage or to deal +1d6 bonus damage when
 * they hit with an attack."
 *
 * Only the damage-reduction spend is modeled: an optional damage clause that spends the die,
 * drops the status and reduces the pending damage by 1d6. Rank 3's bonus-damage spend and rank 1's
 * "+1 Accuracy" spend are not modeled; the table adjudicates them.
 */
const die = status("Leadership Die");

export default {
  id: die.name,
  effects: [
    {
      kind: "triggered",
      on: "damage",
      optional: true,
      effect: [
        { op: "add_resource", target: "self", delta: -1, key: "leadership_die" },
        die.remove(),
        { op: "reduce_pending_damage", dice: { count: 1, sides: 6 } },
      ],
    },
  ],
} satisfies OverlayEntry;
