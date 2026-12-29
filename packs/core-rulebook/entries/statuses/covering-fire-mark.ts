import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Covering Fire Mark: not a RAW status. `t_heavy_gunner:1` (Covering Fire) plants it on the target
 * alongside the real Impaired: "For the duration, if your target moves more than 1 space, they
 * clear Impaired... and it immediately ends if your target damages you." The watcher half lives on
 * the caster (`Covering Fire Watcher`).
 *
 * A separate marker, not a clause on Impaired, because a status entry's clauses fire for every
 * carrier of that name: an auto-clear on Impaired would fire for Impaired from any source.
 *
 * Two move clauses with the same `distance > 1` gate, deliberately not merged: the automatic one
 * clears Impaired and the mark (`resolveMoveTrigger`); the optional, effect-less one is the shape
 * `compileAuthoredMoveReactionOffers` (`checkpointRegistry.ts`) compiles into the caster's
 * take-or-decline reaction offer, routed to the mark's `source`. The two gathers filter on
 * `optional` in opposite directions. The distance is the spaces the declared route walks. The offer
 * comes once, before the move, and honours RAW's "at any point during their movement" with a cell
 * answer: the caster may pick a cell on the path, the move holds there for the shot and then
 * finishes as the same movement (`splitMoveAnswer`, `refereeMove`'s `driveSplitPrefix`,
 * `decisions/0195` point 3). The auto-clear fires once, when the rest of a split move commits, so
 * the Mark is still on for the shot.
 *
 * The reaction shot itself is not here: `reactionShotGrant`
 * (`packages/rules/src/encounter/economy/coveringFire.ts`) recognizes a Heavy ranged reaction
 * attack at a target carrying this status from the attacker, matching on the literal name, and
 * the referee gates it, the cost spends `covering_fire` and the room halves it. Renaming this
 * status breaks that silently.
 */
const mark = status("Covering Fire Mark");
const movedMoreThanOne = { family: "move", distance: { ">": 1 } } as const;

export default {
  id: mark.name,
  effects: [
    {
      kind: "triggered",
      on: "move",
      match: movedMoreThanOne,
      effect: [status("Impaired").remove(), mark.remove()],
    },
    { kind: "triggered", name: "covering_fire", on: "move", match: movedMoreThanOne, optional: true, effect: [] },
  ],
} satisfies OverlayEntry;
