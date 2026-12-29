import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Bonded rank 1 (I'm Your Huckleberry): "When you take this talent, choose another pilot... to be
 * your Bondmate. Any mech skill checks and saves either character makes while you are adjacent gain
 * +1 Accuracy. If both characters have this talent, this increases to +2 Accuracy, but additional
 * characters with this talent can't increase it any further."
 *
 * Both clauses key off the carrier's `Bondmate` status and its `partner` (`decisions/0054`). The
 * pilot names the Bondmate on the roster (`PilotData.bondmate`, `roster set-bondmate` or the pilot
 * editor), and deploying both mechs plants the status (`bondmatePlantSteps`); `status add
 * --partner` still sets one by hand:
 * - **Self half:** `saveCheckBonus: 1` while `adjacent_to(self, partner)`, a live-geometry check.
 *   `partner` resolves through `bondmatePartner`, threaded into the shared save/check gather
 *   (`selfCheck.ts`) that every save and check folds through.
 * - **Bondmate half:** the same bonus with `confer: "bound_partner"`. The confer gather reaches only
 *   the designated Bondmate and enforces adjacency itself; it never folds into the carrier's own
 *   gather, so it can't double-count with the self half.
 *
 * "+2 if both have it" needs no stacking logic: each side gets its own self +1 plus the other's
 * conferred +1. Replacing the Bondmate "between missions" is a roster edit.
 *
 * Bonded rank 2 (Sundance): "Gain the following reaction: Intercede — [rules text omitted]
 *  mech) and they take damage from a source within [rules text omitted]
 * ."
 *
 * No clauses: Intercede lives on the `Bondmate` status (`entries/statuses/bondmate.ts`), whose
 * optional `protector` clause `compileProtectorOffers` (`reactionRegistry.ts`) turns into an offer to
 * the protector. That compiler enforces the trigger: the protector's `partner` is the damaged
 * character, the two are adjacent, the protector has line of sight to the attacker, and the
 * `intercede` reaction is unspent (the 1/round). The status clause's condition requires the
 * protector to hold `t_bonded:2` (`has_effect_id`), so a rank-1 Bondmate gets no offer. On Use the
 * full pre-mitigation damage moves to the protector. The compiler reads only the status vector,
 * since it needs `Handler.partner`, so a clause authored on this talent would never be gathered.
 *
 * Non-attack damage offers it too, before mitigation (`nonAttackIntercept.ts`): a mine burst, a
 * bulldoze run-over, an authored `damage` atom (Trample, Spined's riposte, an activation), the Jockey
 * Menu's Damage, a reactor meltdown and dangerous terrain. Line of sight is measured to the
 * source: the mine, the rig, the clause's carrier, the rider, the exploding mech, the dangerous
 * cell. Damage with no positioned source never offers it: a burn tick, heat overflowing into
 * energy damage, and GM damage, which names no source.
 */
const rank1 = {
  id: "t_bonded:1",
  effects: [
    { kind: "modifier", condition: { op: "adjacent_to", who: "self", relativeTo: "partner" }, mod: { saveCheckBonus: 1 } },
    { kind: "modifier", confer: "bound_partner", mod: { saveCheckBonus: 1 } },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_bonded:2",
  effects: [],
} satisfies OverlayEntry;

export default [rank1, rank2];
