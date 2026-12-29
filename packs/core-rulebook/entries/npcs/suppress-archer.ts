import { SUPPRESSED_STATUS, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Suppress (Archer, base Trait, Quick Action, Reaction), Core p.~306: "[rules text omitted]
 *
 *
 *
 * ." Moving Target (Reaction,
 * 1/round): "Your Suppress target starts to move. Interrupt with a single weapon's attack."
 *
 *   - The Quick Action is a named clause (`npcf_suppress_archer#Suppress`): the lancer-data feature
 *     carries only the reaction in `actions[]`. Inside line of sight and Range 10 it clears this
 *     Archer's earlier mark wherever it is, then plants `Suppressed` and Impaired on the target until
 *     removed; outside, nothing lands and the GM is told why.
 *   - Moving Target is an interrupt clause (`moveInterrupts.ts`): offered before the marked
 *     character's move applies. Its grant (`REACTION_SHOT_GRANTS`' Suppress row) gives the mover no
 *     choice: the Archer is asked for the shot, any weapon, Range-gated, and taking it ends Suppress
 *     (the mark and this Archer's Impaired come off). Its name also answers the compendium reaction
 *     row, which the command menu then leaves out.
 *
 * Gaps, GM-ruled: choosing a new target leaves the old one Impaired (`remove_status_from_source`
 * can't reach Impaired: another entry plants it under an item id). The effect also ends when the target damages the Archer or leaves its line of
 * sight, when the Archer is Stunned, Jammed or destroyed, or when it ends Suppress as a free action;
 * none of those is mechanized.
 */
const suppressed = status(SUPPRESSED_STATUS);
const impaired = status("Impaired");

export default {
  id: "npcf_suppress_archer",
  effects: [
    {
      kind: "action",
      name: "Suppress",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: {
            op: "and",
            preds: [
              { op: "line_of_sight", who: "self", relativeTo: "target" },
              { op: "range_to", who: "self", relativeTo: "target", max: 10 },
            ],
          },
          then: [
            { op: "remove_status_from_source", status: suppressed.name },
            impaired.add("target", UNTIL_REMOVED),
            suppressed.add("target", UNTIL_REMOVED),
          ],
          else: [{ op: "advisory", message: "Suppress: the target must be within line of sight and Range 10 — nothing applied." }],
        },
      ],
    },
    {
      kind: "triggered",
      name: "Moving Target",
      on: "move",
      match: { family: "move", phase: "declared" },
      optional: true,
      bystander: true,
      condition: { op: "has_status", who: "target", status: SUPPRESSED_STATUS, source: { actor: "self" } },
      effect: [],
    },
  ],
} satisfies OverlayEntry;
