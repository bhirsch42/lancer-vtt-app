import { not, onStartTurn, or, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * SSC Flight System (Ace, base System), Core p.295: "The Ace can fly whenever they move or Boost."
 *
 * The same shape as `npcf_winged_monstrosity` (read its doc for the full flight-rules accounting):
 * at the Ace's own turn start, plant Flying on self until removed, unless it carries Immobilized,
 * Stunned, Shut Down or Down and Out. Flight itself is engine code keyed on the status name
 * (`FLYING_STATUS`, `movement.ts`), so an ordinary move or Boost flies. `applyEndTurn` lands a flyer
 * that spent no movement (Core p.63), and the next turn start re-arms it.
 *
 * Deviation: RAW is an election ("can fly whenever they move"); this clause puts the Ace in the air
 * for its whole turn, including before it moves, and the `Flying` status is only planted at its
 * FIRST turn start, not at spawn. A free LAND action hands the GM the election back. As a System it
 * rides `equippedSystems`, so System Trauma can take it dark.
 *
 * Gotcha: LAND surfaces by the feature's bare id through the carried effect-action path, and a bare
 * fire resolves every action clause on the entry, so never add a second action clause here.
 */
const flying = status("Flying");
const cantMove = ["Immobilized", "Stunned", "Shut Down", "Down and Out"].map((name) => status(name).isOn());

export default {
  id: "npcf_ssc_flight_system_ace",
  effects: [
    onStartTurn(
      [
        flying.add("self", UNTIL_REMOVED),
        {
          op: "advisory",
          message:
            "SSC FLIGHT SYSTEM — the Ace takes to the air at the start of its turn (automated: it passes over occupants and obstacles, and the engine lands it at turn end if it never moved). RAW lets it CHOOSE to fly per move; this grants flight for the whole turn, so use LAND (free) on the Ace to put it back on the ground, for instance to fight from the deck. Flight still cannot end on an occupied cell and is still stopped by engagement. Not automated: a structure or stress roll should force an AGILITY save or a fall, so call for it and remove Flying by hand on a failure. Before its first turn the Ace is on the ground.",
        },
      ],
      { when: not(or(...cantMove)) },
    ),
    {
      kind: "action",
      condition: flying.isOn(),
      activation: "free",
      effect: [
        flying.remove(),
        { op: "advisory", message: "LANDED — Flying is off until the Ace's next turn start. Not a printed action: it only hands the GM back RAW's per-move election." },
      ],
    },
  ],
} satisfies OverlayEntry;
