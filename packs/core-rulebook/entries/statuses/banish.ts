import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Banish: the status Viral Logic Suite's Banish plants (`ms_viral_logic_suite`). "They take 2 heat
 * for every space they voluntarily move, up to a maximum of 6 heat." Each move the carrier chooses
 * (`voluntary`, ruling 11: a move, Boost or reaction move; a push adds nothing) heats it 2 per
 * space walked, counted against `banish_heat` so the whole status deals at most 6.
 */
export default {
  id: "Banish",
  effects: [
    {
      kind: "triggered",
      on: "move",
      match: { family: "move", voluntary: true },
      effect: [{ op: "add_heat", target: "self", amount: { moved: "spaces", mult: 2 }, upTo: { key: "banish_heat", max: 6 } }],
    },
  ],
} satisfies OverlayEntry;
