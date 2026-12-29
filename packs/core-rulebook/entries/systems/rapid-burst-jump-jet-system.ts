import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Rapid Burst Jump Jet System (`ms_rapid_burst_jump_jet_system`): "You can fly when you Boost;
 * however, you must end the movement on the ground or another solid surface, or else immediately
 * begin falling."
 *
 * An opt-in (RAW "can") trigger on the carrier taking Boost that grants Flying for one movement
 * (`{kind:"movement"}`): it comes off when the first movement committed after the Boost ends. A
 * Boost folded into a drag (`move-auto-boost`) flies that drag; a Boost pressed first flies the
 * next one; a later move that turn is on the ground. A Boost with no movement after it grounds at
 * the end of the turn (the flier-that-didn't-move fall). "On the ground or another solid surface"
 * has no meaning on a board with no elevation, so there is no end-of-movement landing check.
 * The Flying this grants is sourced to the carrier itself, so `ms_type_i_flight_system`'s heat
 * clause (which reads its own literal source) doesn't charge for it.
 */
export default {
  id: "ms_rapid_burst_jump_jet_system",
  effects: [
    {
      kind: "triggered",
      name: "rapid_burst_jump_jet_fly",
      on: "action",
      match: { family: "action", actionId: "boost" },
      requiresOptIn: true,
      optInDefault: false,
      effect: [status("Flying").add("self", { kind: "movement" })],
    },
  ],
} satisfies OverlayEntry;
