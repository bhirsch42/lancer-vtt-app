import { modifier, onStartTurn, or, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

const inZeroGOrUnderwater = or({ op: "scene_environment", value: "zero_g" }, { op: "scene_environment", value: "underwater" });

/**
 * EVA Module (`ms_eva_module`): "Your mech has a propulsion system suitable for use in low or zero
 * gravity and underwater environments. In those environments, you can fly and are not Slowed."
 *
 * Both halves gate on the scene's environment (`scene_environment`, which the GM sets with
 * `set_environment`) being zero-g or underwater:
 * - **Flight:** at the start of each of the carrier's turns, the carrier gains Flying until that
 *   turn ends. RAW lets any mech fly in those environments; nothing in the engine grants it
 *   automatically, so this removes the GM's manual step for this carrier only.
 * - **Not Slowed:** an `immunity` to the Slowed status, read literally: in those environments no
 *   source can make the carrier Slowed. `statusBlockedByImmunity` refuses the `add_status` atom.
 *
 * Under-grant: the immunity refuses a new Slowed; it does not lift one the carrier already
 * carries when the environment is set, and Prone's implied Slowed (`isSlowed`, domain) reads the
 * statuses directly. Nothing imposes an environmental Slowed yet (`set_environment` only sets the
 * field), so there is no baseline to exempt from either.
 *
 * The real-spawn reach is proven in `packages/rules/src/encounter/evaModuleReachability.test.ts`.
 */
export default {
  id: "ms_eva_module",
  effects: [
    onStartTurn([status("Flying").add("self", turnEnd("target"))], { when: inZeroGOrUnderwater }),
    modifier({ immunity: [{ kind: "status", name: "Slowed" }] }, { when: inZeroGOrUnderwater }),
  ],
} satisfies OverlayEntry;
