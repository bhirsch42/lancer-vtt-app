import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Ace rank 1 (Acrobatics): "While flying, you get the following benefits: You make all Agility
 * checks and saves with +1 Accuracy. Any time an attack misses you, you may fly up to 2 spaces in
 * any direction as a reaction." lancer-data's `actions[0]` (trigger "While flying, an attack misses
 * you.") makes the Flying gate bind the reaction too, so both clauses carry it.
 *
 * - **Agility bonus:** `saveCheckBonus: 1` scoped by `saveScope.stat: "agility"`. All three
 *   save/check sites apply `scopeSaveModifiers`; the `save_ends` re-save scopes each re-save by its
 *   instance's `expiry.stat` (`packages/rules/src/encounter/saveCheckStatScope.test.ts`).
 * - **The reaction:** an on-miss clause on the defender's own carried effect (the target-side gather
 *   stamps `source` = the target, so `self` is the missed Ace), moving it up to 2 spaces toward a
 *   chosen cell. `optional: true` takes it off the unprompted on-miss bus and onto the miss-side
 *   attack outcome's reactions as a self-routed offer (`compileSelfRoutedMissReactionOffers`): the defender
 *   accepts or declines, then picks the direction. The clause `name` titles the offer and its prompt
 *   ("use Acrobatics?"). The offer is gated on `reactionAvailable`, keyed by that `name`, and an
 *   accept spends the reaction even for a zero-space move. Removing
 *   `optional` would re-arm an unlimited free reposition on every miss.
 *
 * Ace rank 2 (Afterburners): "When you Boost while flying, you may move an additional 1d6 spaces,
 * but take heat equal to half that amount."
 *
 * Fires after the Boost (`on: "action"`, `actionId: "boost"`), gated on Flying, with consent
 * (`requiresOptIn`, `decisions/0127`; `optInDefault: false`, since it costs heat). One 1d6 is
 * rolled and bound as `afterburn`: `grant_move` adds that many spaces to the move budget the Boost
 * just filled, and the Ace takes half of it as heat, rounded up. The heat is taken whether or not
 * the extra spaces are used: the choice is made before the roll.
 *
 * `previewOptInActionRiders` shows the checkbox on the Boost row whether or not the Ace is Flying;
 * the gate applies at fire time. A Boost folded into a move drop fires it when the drop carries the
 * opt-in, and a drop past the bare Boost's reach folds the Boost, rolls, and moves when the roll
 * reaches. A roll that falls short keeps the Boost and its roll, and the Ace stays put
 * (`refereeMove`'s `foldBoost`).
 */
const flying = { op: "has_status", status: "Flying", who: "self" } as const;

const rank1 = {
  id: "t_ace:1",
  effects: [
    modifier({ saveCheckBonus: 1, saveScope: { stat: "agility" } }, { when: flying }),
    {
      kind: "triggered",
      name: "Acrobatics",
      on: "attack",
      match: { family: "attack", hit: false },
      condition: flying,
      optional: true,
      effect: [{ op: "move_self_toward_target", who: "self", toward: "chosen", dist: 2 }],
    },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_ace:2",
  effects: [
    {
      kind: "triggered",
      name: "ace_afterburners",
      on: "action",
      match: { family: "action", actionId: "boost" },
      condition: flying,
      requiresOptIn: true,
      optInDefault: false,
      effect: [
        {
          op: "roll",
          count: 1,
          sides: 6,
          threshold: 1,
          bind: "afterburn",
          on_hit: [
            { op: "grant_move", cells: { rolled: "afterburn" } },
            { op: "add_heat", target: "self", amount: { rolled: "afterburn", mult: 0.5 } },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
