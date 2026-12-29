import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * "Pause" Engine (Bastion, optional System, Recharge 5+, Full Action), Core p.292: "[rules text omitted]
 *
 *
 *
 * ."
 *
 * The self half only: plants `Pause Engine Shield` on the Bastion until the start of its next turn.
 * That status's own entry (`entries/statuses/pause-engine-shield.ts`) carries the immunity, the
 * turn-start Stun, and the advisory naming the ally gap. Recharge 5+ isn't authored: the
 * compendium affordance `:0` already carries the recharge gate, and a second would double-gate.
 *
 * The ally half isn't approximated: `for_each` would shield every adjacent ally (RAW says one), and
 * `choose` takes only static options, so it can't name a combatant found at resolve time.
 *
 * Open vocabulary demands: `choose_one_target_from_area` (Impale, Avalanche Charge and Aggression
 * want it too).
 */
export default {
  id: "npcf_pause_engine_bastion",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [status("Pause Engine Shield").add("self", { kind: "turn", edge: "start", who: "source" })],
    },
  ],
} satisfies OverlayEntry;
