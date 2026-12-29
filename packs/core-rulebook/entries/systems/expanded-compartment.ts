import { choice, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Expanded Compartment (`ms_expanded_compartment`): "Your mech has space for one additional
 * non-Mech character or object of Size 1/2 to ride as a passenger in the cockpit. While inside the
 * mech, they cannot suffer any effect from outside or be targeted by attacks, as if they were a
 * pilot. You can hand over or take back control to or from them as a protocol …, but if they take
 * over the controls from you, the mech becomes Impaired and Slowed …"
 *
 * One protocol `choose`: handing over control adds Impaired and Slowed to the mech until removed;
 * taking it back removes them. RAW states only the hand-over penalty, so lifting it on take-back is
 * an inference. lancer-data's structured `actions` adds the statuses in both directions, which
 * reads as a compilation artifact.
 *
 * The take-back lifts only what the hand-over gave: the grant stamps the entry's own id as the
 * instance's `source` (`sourceOverride`), and each removal is gated on `has_status` with that
 * source. An Impaired or Slowed from anything else (an enemy's hit, a Glancing Blow) stays. A
 * status the mech already carried at the hand-over isn't re-added (statuses are one per name), so
 * the take-back leaves that one too.
 *
 * Nothing to author for the rest: no passenger is ever spawned as a combatant, so it can't be
 * targeted anyway, and the seat itself is fiction permission with no compendium `bonuses`.
 */
const SOURCE = "ms_expanded_compartment";
const PENALTY = ["Impaired", "Slowed"] as const;

const control = choice(SOURCE, {
  hand_over: "Hand over control to the passenger — the mech becomes Impaired and Slowed",
  take_back: "Take back control from the passenger — the lack-of-licensure penalty lifts",
});

export default {
  id: "ms_expanded_compartment",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      effect: [
        control.choose({
          hand_over: PENALTY.map((name) => ({ op: "add_status", status: name, target: "self", sourceOverride: SOURCE, until: UNTIL_REMOVED })),
          take_back: PENALTY.map((name) => ({
            op: "if",
            cond: { op: "has_status", who: "self", status: name, source: { id: SOURCE } },
            then: [status(name).remove()],
          })),
        }),
      ],
    },
  ],
} satisfies OverlayEntry;
