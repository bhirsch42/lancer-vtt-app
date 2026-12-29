import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Manipulators (`ms_manipulators`): "Your mech has an extra set of limbs. They are too small to have
 * any combat benefit, but allow the mech to interact with objects that would otherwise be too small
 * or sensitive (e.g., pilot-sized touch pads)."
 *
 * No clauses, by ruling (`ruledNarrative`): RAW disclaims any combat effect, the rest is
 * GM-adjudicated fiction, and lancer-data carries no `bonuses` for it.
 */
export default {
  id: "ms_manipulators",
  ruledNarrative: {
    reason: "RAW confers no combat mechanic: the effect prose disclaims one outright (\"too small to have any combat benefit\"), and its only remaining clause — interacting with objects otherwise too small or sensitive for a mech, e.g. a pilot-sized touch pad — is GM-adjudicated fiction permission, not a combat-resolution moment. lancer-data ships no `bonuses` array for this entry either, so there is no construction-lane footprint. `effects: []` here is the honest representation, not a missing clause.",
    ruling: "Confirmed by the developer 2026-07-29: `projects/session-one-combat-readiness/tuesday-readiness-audit.md:182` lists it under \"Explicitly out of scope\" among the \"Five items with no RAW combat hook\".",
  },
  effects: [],
} satisfies OverlayEntry;
