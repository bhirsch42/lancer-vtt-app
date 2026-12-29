import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Strafe (Ace, optional Trait, Quick Action, 1/round), Core p.295: "[rules text omitted]
 * ."
 *
 * One quick action, two atoms in order.
 *   - `move_self_toward_target`, `dist: {stat: "speed"}`, `toward: "chosen"`, `as: "flying"`. The
 *     walk flies for its duration only (no Flying status is stamped), so it passes over characters
 *     and terrain the way any flight does. Unlike Charge, RAW has no "ignoring reactions" clause,
 *     so `provokesReactions: true` halts for the Overwatch offers the flight raises.
 *   - `choose_from_area`, `passed_through: true` over the endpoint-adjacent disk: the GM picks the
 *     one character "below" (crossed) or adjacent to where the flight ended. A lone candidate
 *     auto-resolves with a warning. `damage` of `{ tier: [3, 4, 6] }` kinetic, "automatically": no
 *     attack roll and no save. `damage`, not `extra_damage`, because a standalone hit needs armor
 *     mitigation and the structure cascade.
 *
 * Gap: RAW's "adjacent to the path taken" covers every cell along the route; the selector only
 * reaches characters the flight crossed or that stand next to its endpoint. A target adjacent to the
 * middle of the path, and neither crossed nor next to the landing cell, isn't offered; pick the
 * heading so the flight ends beside the victim. Needs an `adjacent_to_path` selector flag.
 *
 * The 1/round is the frozen round cap `spawn/npc.ts` stamps off the fixture's `frequency`; an Elite
 * Ace's second turn is what it refuses (`backend/src/npcFrequencyCap.integration.test.ts`). Optional
 * feature: a spawn must pass it in `optionalFeatureIds`.
 */
export default {
  id: "npcf_strafe_ace",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "chosen", upTo: true, as: "flying", provokesReactions: true },
        {
          op: "choose_from_area",
          prompt: "strafe_target",
          as: "target",
          in: { origin: "site", select: "character", shape: "disk", size: 1, passed_through: true },
          effect: [{ op: "damage", target: "target", amount: { tier: [3, 4, 6] }, dtype: "kinetic" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
