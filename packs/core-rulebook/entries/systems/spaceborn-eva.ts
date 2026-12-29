import { modifier, onStartTurn, or, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

const inZeroGOrUnderwater = or({ op: "scene_environment", value: "zero_g" }, { op: "scene_environment", value: "underwater" });

/**
 * Spaceborn EVA (`ms_spaceborn_1`, Long Rim), the system `t_spaceborn:1` (Home in the Void)
 * integrates: "All of your mechs that you build come with built-in EVA capabilities, meaning you
 * suffer no penalties when operating underwater or in zero-g environments." Its action: "You can
 * shunt power into this component to fly 3 spaces and take Heat equal to your mech's Size + 1,
 * although you must land at the end of this movement or fall." Source: `@massif/long-rim-data`
 * 1.2.2 (`lib/systems.json`).
 *
 * - **No penalties:** the core book's Gravity rule: mechs "underwater, in zero-g, or in space are
 *   Slowed unless they have a propulsion or flight system; however, they can't fall and can fly".
 *   The EVA Module's two clauses, for the same environments (`scene_environment`, set by the GM):
 *   Flying at the start of each of the carrier's turns, and an immunity to Slowed. The EVA Module's
 *   under-grants apply (`eva-module.ts`).
 * - **The Quick action:** Flying for one movement (`{kind:"movement"}`, the Rapid Burst Jump Jet's
 *   shape: it comes off when the next committed movement ends, and a mech that doesn't move is
 *   grounded at the end of its turn), 3 more spaces on the move budget (`grant_move`), and Size + 1
 *   Heat. "Must land at the end of this movement" has no meaning on a board with no elevation.
 *
 * Approximation: the 3 spaces join the turn's move budget, so a mech that hasn't made its standard
 * move yet can fly it together with the 3 in one movement.
 */
export default {
  id: "ms_spaceborn_1",
  effects: [
    onStartTurn([status("Flying").add("self", turnEnd("target"))], { when: inZeroGOrUnderwater }),
    modifier({ immunity: [{ kind: "status", name: "Slowed" }] }, { when: inZeroGOrUnderwater }),
    {
      kind: "action",
      activation: "quick",
      effect: [
        status("Flying").add("self", { kind: "movement" }),
        { op: "grant_move", cells: 3 },
        { op: "add_heat", target: "self", amount: { stat: "size", add: 1 } },
      ],
    },
  ],
} satisfies OverlayEntry;
