import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Engineer rank 1 (Prototype): a custom prototype weapon, rebuilt or modified at each Full Repair.
 *
 * No clauses: every part of it happens at Full Repair, a downtime/roster concern outside the combat
 * effects engine. Nothing combat-mechanical is missing, so there is no demand.
 */
export default {
  id: "t_engineer:1",
  effects: [],
} satisfies OverlayEntry;
