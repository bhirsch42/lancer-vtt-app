import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Ammo Case III (`ms_walking_armory_3`), Limited 6, the rank-3 Walking Armory talent item: "1/turn,
 * when you attack with a Main ranged weapon, you may expend charges to apply one of the following
 * effects to your attack at the listed cost. If you perform a critical hit using ammunition from
 * your Ammo Case, you don't expend any charges. If your attack has more than one target, this
 * effect only applies to the first attack roll you make." THUMPER, SHOCK and MAG cost 1 charge;
 * HELLFIRE, JAGER and SABOT (lancer-data `ammo[].cost: 2`) cost 2.
 *
 * The ammo effects live on the talent entries `t_walking_armory:1` and `:2`
 * (`entries/talents/walking-armory.ts`), which a rank-3 pilot carries beside this system (Ammo
 * Case III replaces I and II). The system gather is live at the attack fold, so re-authoring them
 * here would fire them twice.
 *
 * The charges are this system's Limited 6 pool, frozen at spawn (`freezeLimitedSystemPools`). The
 * talent's ammo pick raises the round's cost as an `expend_charges` event, which settles at the end
 * of the attack. **Efficiency** is one replacement clause on that event: when the declaration's
 * first attack roll is a critical hit, the spend from this case's pool does not happen. "The first
 * attack roll you make" is the first to-hit roll in the attack's ledger, so on a Blast only the
 * first caught target's roll can waive it. A miss or a non-crit hit pays.
 */
export default {
  id: "ms_walking_armory_3",
  effects: [{ kind: "replacement", name: "Efficiency", on: "expend_charges", match: { own: true, pool: "ms_walking_armory_3", firstAttackRoll: { crit: true } }, instead: { op: "prevent" } }],
} satisfies OverlayEntry;
