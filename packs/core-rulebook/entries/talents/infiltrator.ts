import { REELING_STATUS } from "@lancer-vtt/domain";
import { onHit, onStartTurn, onEndTurn, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Infiltrator rank 1 (Prowl):** "During your turn: entering line of sight of hostiles or moving
 * from cover does not stop you from being Hidden; you can pass freely through (but not end your
 * turn in) enemy spaces; you can Hide even in plain sight of enemies."
 *
 * The carrier holds the `Prowling` marker (`PROWLING_STATUS`) from the start to the end of its own
 * turn, and three built-ins read it:
 * - the mid-turn reveal sweep (`revealExposedHiddenSteps`, `hide.ts`) skips the carrier; its own
 *   turn-end reveal still runs, so an exposed infiltrator is revealed when the turn ends;
 * - the Hide action waives its cover precondition (`refereeSelfAction`);
 * - `classifyOccupant` (`movement.ts`) treats a hostile occupant as pass-through-only, and
 *   `footprintEndpointFits` already keeps such cells out of legal endpoints.
 *
 * **Infiltrator rank 2 (Ambush):** "When you start your turn Hidden, the first attack roll of any
 * type that you make sends your target reeling on a hit. Your target must succeed on a Hull save or
 * become Slowed, Impaired, and unable to take reactions until the end of their next turn." A
 * first-attack-this-turn on-hit rider, gated on the attacker being `Hidden`, forcing a Hull save
 * that adds Slowed, Impaired and `Reeling` (`REELING_STATUS`) to the end of the target's next turn.
 * `checkReactionStatusLegality` refuses every reaction from a Reeling carrier. One gap: Hidden is
 * read at attack time, not latched at turn start, so gaining Hidden mid-turn before the first
 * attack also qualifies (rare).
 *
 * Unlike Duelist/Gunslinger/Exemplar/Nuclear Cavalier, this is NOT gated on `on_turn`: RAW names
 * no "on your turn", only "the first attack roll … that you make" after starting a turn Hidden. So
 * `firstAttackThisTurn` (the first attack since the carrier's own turn started) is the whole
 * window, and an Overwatch made later, on someone else's turn, still qualifies if it is that first
 * attack.
 */
const prowling = status("Prowling");

const rank1 = {
  id: "t_infiltrator:1",
  effects: [onStartTurn([prowling.add("self", UNTIL_REMOVED)]), onEndTurn([prowling.remove()])],
} satisfies OverlayEntry;

const untilTargetsNextTurnEnd = { kind: "turn", edge: "end", who: "target" } as const;

const rank2 = {
  id: "t_infiltrator:2",
  effects: [
    onHit(
      [
        {
          op: "force_save",
          actor: "target",
          stat: "hull",
          on_fail: ["Slowed", "Impaired", REELING_STATUS].map((name) => status(name).add("target", untilTargetsNextTurnEnd)),
        },
      ],
      { when: { op: "has_status", status: "Hidden", who: "self" }, match: { firstAttackThisTurn: true } },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
