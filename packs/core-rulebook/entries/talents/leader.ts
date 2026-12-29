import type { OverlayEntry } from "@lancer-vtt/rules";

/** The Leadership Dice pool's ledger slot, shared by both ranks' actions. */
const LEADERSHIP_POOL = "t_leader";

/** Issue Order / Issue Command: give an allied PC one Leadership Die and the status that spends it. */
const giveDie = [
  { op: "add_resource" as const, target: "target", delta: 1, key: "leadership_die" },
  { op: "add_status" as const, status: "Leadership Die", target: "target", until: { kind: "until_removed" as const } },
];

/**
 * Leader rank 1 (Field Commander): "1/turn, on your turn as a free action, you may issue an order
 * to an allied PC you can communicate with... give them a Leadership Die. They may either expend
 * the Leadership Die to gain +1 Accuracy on any action that directly follows from that order, or
 * they may return it to you as a free action. Allies can have one Leadership Die at a time..."
 *
 * A free action that gives the target one `leadership_die` and the `Leadership Die` status; the
 * status entry carries the spend. The leader's own dice are a Limited pool (`limitedUses`, shared
 * slot `t_leader` with rank 2): 3 dice, frozen at spawn (`freezeTalentAffordances`), spent one per
 * order by the granted-action gate, kept across encounters and restored by a Full Repair. The
 * 1/turn cap is the engine's once-per-turn action wall (`checkActionUseLegality`). Not modeled: the
 * ally's free-action return of a die to the pool, and the rest regain of one die.
 */
const rank1 = {
  id: "t_leader:1",
  effects: [{ kind: "action", activation: "free", limitedUses: { max: 3, pool: LEADERSHIP_POOL }, effect: giveDie }],
} satisfies OverlayEntry;

/**
 * Leader rank 2 (Open Channels): "Gain 5 Leadership Dice instead of 3; additionally, you can now
 * issue a command as a reaction at the start of any other player's turn, any number of times per
 * round."
 *
 * Issue Command is the same gift as Issue Order, as a reaction: the economy prices a
 * `request_activate` of `t_leader:2` as a reaction, so the leader takes it out of turn. It spends
 * the same pool as rank 1, sized 5 at this rank: every record on a pool freezes its largest `max`.
 * The trigger ("another player starts their turn") is kept by the table. "Any number of times per round" is `frequency: "unlimited"`: no 1/round cap of its
 * own, though each use still spends the leader's reaction slot.
 */
const rank2 = {
  id: "t_leader:2",
  effects: [{ kind: "action", activation: "reaction", frequency: "unlimited", limitedUses: { max: 5, pool: LEADERSHIP_POOL }, effect: giveDie }],
} satisfies OverlayEntry;

export default [rank1, rank2];
