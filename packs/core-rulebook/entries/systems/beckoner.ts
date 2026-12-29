import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Beckoner (`ms_beckoner`), two Invade options.
 *
 * BECKON: "You take 1d6+2 AP energy damage and swap places with your target, both characters
 * teleporting to the other's position. Your target must be a Mech and be the same Size as you or
 * larger, or this action fails. Characters can only be swapped to spaces they could normally stand
 * or move on." (Ruling 8: the failures are filtered, never paid for.) The `when` offers it only
 * against a structure-track target (a mech or NPC mech; a pilot, drone or deployable has none) of
 * Size ≥ yours, whose swap lands both footprints legally (`can_swap`). The swap is the teleport
 * atom's `swap` mode: each lands on the other's anchor. Stasis on the target still refuses it
 * (involuntary), after the damage.
 *
 * SUMMON: "All characters within range 3 of your target are pulled adjacent to them, or as close as
 * possible." Each character in a Burst 3 around the target's anchor (the invader included) is
 * pulled 3 toward the target, nearest first by id order, stopping where the next space is blocked.
 * Adjacency is measured from the anchor, the `for_each` precedent, so it is exact for a Size 1
 * target only.
 */
export default {
  id: "ms_beckoner",
  effects: [
    {
      kind: "invade_option",
      key: "beckon",
      label: "Beckon",
      when: {
        op: "and",
        preds: [
          { op: "has_capability", who: "target", capability: "structureTrack" },
          { op: "size_vs", who: "target", cmp: ">=", relativeTo: "self" },
          { op: "can_swap", who: "self", relativeTo: "target" },
        ],
      },
      effect: [
        {
          op: "roll",
          count: 1,
          sides: 6,
          threshold: 1,
          bind: "beckon",
          on_hit: [{ op: "damage", target: "self", amount: { rolled: "beckon", add: 2 }, dtype: "energy", ap: true }],
        },
        { op: "teleport", who: "self", swap: "target" },
      ],
    },
    {
      kind: "invade_option",
      key: "summon",
      label: "Summon",
      effect: [
        {
          op: "for_each",
          in: { shape: "disk", size: 3, origin: "target", select: "character", exclude_origin: true },
          as: "partner",
          effect: [{ op: "forced_move", target: "partner", dist: 3, toward: "target" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
