import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Impale (Cataphract, System, Recharge 6+, Full Action), Core p.297: "[rules text omitted]
 *
 *
 * ."
 *
 * One full action. `move_self_toward_target { dist: 8 }` (RAW's printed number, not speed) stores
 * its landing cell in `ctx.site` and its path in `EffectContext.movePath`. `choose_from_area` then
 * enumerates both halves of RAW's pick in one selector: `passed_through: true` unions the
 * characters the move crossed with the endpoint-adjacent disk. `select: "character"` matches RAW's
 * unqualified "a character" (an ally is legal; the GM won't pick one in ordinary play). The GM's
 * pick round-trips as a real `impale_target` decision (`answerKind: "combatant"`); a lone
 * candidate auto-resolves with a warning.
 *
 * `force_save { accuracy: -1 }` is the +1 Difficulty as a one-off shift the forcing clause
 * imposes. On a failure, three atoms:
 * - `Grappled` on both sides, each partnered with the other. The engine's grapple machinery reads
 *   each party's own instance (drag, no-Boost/no-reaction, immobilized sync), so a one-sided grant
 *   would leave the Cataphract free to Boost and react and unable to drag its catch. RAW's GRAPPLE
 *   (Core p.69) binds both sides; both instances end together on broken adjacency.
 * - `place_adjacent { target, to: self }`: the pull, landing the victim in the nearest free space
 *   adjacent to the Cataphract's landing cell (a tie prompts the GM; no free space is an advisory,
 *   and the grapple then ends on broken adjacency).
 *
 * Unlike Charge, Impale's move does not ignore reactions (RAW has no such clause, and the
 * Cataphract's tactics text says "Cataphracts still provoke reactions when they move").
 * `provokesReactions: true` marks the walk: before it, the activation halts for the Overwatch
 * offers a move from the Cataphract's start cell would raise (`refereeIntent`'s
 * `provokedReactions`), and the answer re-runs the activation.
 *
 * The Recharge 6+ gate comes from the compendium affordance `:0` (`decisions/0176`) and needs no
 * authoring. Size is not gated: a larger victim can be pulled beside a smaller Cataphract (RAW
 * names no limit; Heavy Frame's veto is a separate gate). The browser answers the pick by clicking a
 * ringed unit and a tie by clicking a space (`frontend/e2e/impale-board-pick.e2e.ts`).
 */
const grappled = status("Grappled");

export default {
  id: "npcf_impale_cataphract",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        {
          op: "move_self_toward_target",
          dist: 8,
          toward: "chosen",
          upTo: true,
          provokesReactions: true,
        },
        {
          op: "choose_from_area",
          prompt: "impale_target",
          as: "target",
          in: {
            origin: "site",
            select: "character",
            shape: "disk",
            size: 1,
            passed_through: true,
          },
          effect: [
            {
              op: "force_save",
              actor: "target",
              accuracy: -1,
              cause: "impale",
              stat: "hull",
              on_fail: [
                { ...grappled.add("target", UNTIL_REMOVED), partner: "self" },
                { ...grappled.add("self", UNTIL_REMOVED), partner: "target" },
                { op: "place_adjacent", target: "target", to: "self" },
              ],
            },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
