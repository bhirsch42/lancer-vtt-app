import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Exemplar's Mark: not a RAW catalog status. `t_exemplar:1` grants it ("The first time on your turn
 * that you attack a hostile character within Range 3, hit or miss, you may give them the
 * Exemplar's Mark as a free action"; see `entries/talents/exemplar.ts`), and while it holds the
 * Exemplar has Valiant Aid: "1/round, when an ally makes an attack against a character with your
 * Exemplar's Mark and misses, they may reroll the attack, and must use the new result even if it's
 * worse."
 *
 * The mark rides the target. Its one clause (optional, on a miss) is gathered off the target's
 * statuses and routed to the mark's `source`, the Exemplar. `compileValiantAidOffers`
 * (`toHitReactionRegistry.ts`) reads its `match`/`optional`/`name` to compile the two chained
 * offers (the Exemplar's spend, then the ally's accept). An accept returns a bare reroll signal and
 * `resolve.ts` redraws the whole roll, because only it holds the accuracy pool and advantage flag.
 * So `effect: []` is the real shape: the clause's atoms are never interpreted on the reroll path,
 * and any atom placed here would be dead.
 */
export default {
  id: "Exemplar's Mark",
  effects: [
    {
      kind: "triggered",
      name: "valiant_aid",
      on: "attack",
      match: { family: "attack", hit: false },
      optional: true,
      effect: [],
    },
  ],
} satisfies OverlayEntry;
