import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Charged Stake (`ms_charged_stake`), Full Action: "This system fires a charged stake at a
 * character adjacent to you. Your target must succeed on a Hull save or be impaled by the stake,
 * taking 1d6 AP energy damage and becoming Immobilized while impaled. At the end of each of their
 * turns, an impaled character takes 1d6 AP energy damage. An impaled character can successfully
 * repeat this save as a full action to remove the stake and free themselves, which is the only way
 * to end the immobilization. You can only affect one character with the stake at a time."
 *
 * The target makes a Hull save against the activator's save target (`cause: "impale"`, the label
 * `npcf_impale_cataphract` uses). On a fail it takes 1d6 energy and is Immobilized until removed; a
 * pass lands nothing. The hit is `extra_damage {dice}` with `ap: true`, which ignores Armor and
 * runs the damage cascade.
 *
 * Immobilized is `until_removed`, not `save_ends`: `save_ends` re-saves for free at turn start
 * against DC 10 (`packages/rules/src/encounter/saves.ts`), which erases the full-action cost of the
 * printed release.
 *
 * GM-driven, through two advisories: adjacency; the one-at-a-time limit (a pre-save note on every
 * activation, since no predicate can gate it); and, on a fail, the end-of-turn tick and the
 * full-action repeat save, after which the GM removes Immobilized by hand.
 *
 * Open vocabulary demands:
 * - `impaled_companion_status_turn_end_tick` (atom): the tick fires at the impaled character's turn
 *   end, so it needs a companion `Impaled` status carrying an `on: "end_turn"` clause, added here too.
 * - `repeat_save_to_remove_status_action` (step): a target-initiated full action, granted by the
 *   status, that re-rolls the Hull save and removes it on a pass.
 * - `exclusive_mark_retarget_release` (step, shared with `ms_hunter_lock`): only its existential
 *   "does self source a live instance of this status on anyone" predicate. A resource sentinel
 *   would brick the system after one use, and `remove_status_from_source` would wrongly free the
 *   previous target.
 */
export default {
  id: "ms_charged_stake",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        {
          op: "advisory",
          message: "CHARGED STAKE: only one character can be impaled by the stake at a time — if another character is still impaled (Immobilized by this stake, not yet freed by their full-action Hull save), this activation is illegal; refuse it (GM-enforced: no existential predicate can gate it).",
        },
        {
          op: "force_save",
          actor: "target",
          cause: "impale",
          stat: "hull",
          on_fail: [
            { op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "energy", ap: true },
            status("Immobilized").add("target", UNTIL_REMOVED),
            {
              op: "advisory",
              message: "CHARGED STAKE: the target is IMPALED — (1) at the END of each of THEIR turns they take 1d6 AP energy damage (apply by hand — not automated); (2) they may repeat the Hull save as a FULL ACTION; on a success remove the stake: remove Immobilized by hand — that is the ONLY way the immobilization ends (it never expires on its own).",
            },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
