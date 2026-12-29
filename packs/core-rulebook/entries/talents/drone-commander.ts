import { and, not, onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Drone Commander rank 1 (Shepherd): "Your Drone systems gain +5 HP. Additionally, gain the
 * Shepherd Drone Protocol" ("As a protocol, you may move one this drone up to 4 spaces if it is
 * within Sensors.").
 *
 * The +5 HP is compendium bonus data, not an overlay clause. The protocol is a `protocol` action
 * whose `move_self_toward_target` (`who: "target"`, `toward: "chosen"`, `dist: 4`) moves the
 * targeted drone, not the pilot, toward the chosen cell.
 *
 * "If it is within Sensors" is the clause's condition: the target is not the pilot and is within the
 * pilot's Sensors (`range_to` `max: "sensors"`). Out of Sensors, the protocol does nothing. Which
 * character is a drone is left to the player: no predicate reads it.
 *
 * Drone Commander rank 2 (Energized Swarm): "1/round, when you make an attack that consumes the
 * LOCK ON condition, your DRONES immediately emit a vicious pulse of energy. All characters of your
 * choice within Burst 1 areas centered on each of your drones take 1d6 Energy damage. Each character
 * can only be affected by the pulse from one drone, even if the areas overlap."
 *
 * - **Trigger:** `match.consumes: "Lock On"` at the resolved fire, hit or miss: the wielder answers
 *   the consume prompt before the roll (`settleConsumeChoice`, `weaponConsume.ts`), and RAW says
 *   "an attack that consumes", not "a hit". `attacker_is: self` keeps a defender's own copy from
 *   firing, since the miss fire also gathers the target's handlers.
 * - **1/round:** `consumeResourceOnApply` under this rank's own key. It is spent by any qualifying
 *   attack, drones deployed or not: the pulse is what the attack triggers.
 * - **Pulse:** one 1d6 roll, then a `count: "any"` board multi-pick over `origin: "own_drones"`, the
 *   union of Burst 1 areas around each placed, not Destroyed drone this pilot deployed. A character
 *   inside two areas is one member, so it is offered and damaged once. Any character in the areas
 *   can be picked, the attacker and the drones included ("characters of your choice").
 */
const rank1 = {
  id: "t_drone_commander:1",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      condition: and(not({ op: "target_is", who: "self" }), { op: "range_to", who: "target", relativeTo: "self", max: "sensors" }),
      effect: [{ op: "move_self_toward_target", who: "target", toward: "chosen", dist: 4 }],
    },
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_drone_commander:2",
  effects: [
    onAttack(
      { phase: "resolved", consumes: "Lock On" },
      [
        {
          op: "roll",
          count: 1,
          sides: 6,
          threshold: 0,
          bind: "energized_swarm",
          on_hit: [
            {
              op: "choose_from_area",
              prompt: "t_drone_commander:2#pulse",
              in: { shape: "disk", size: 1, origin: "own_drones", select: "character" },
              as: "target",
              include_self: true,
              count: "any",
              effect: [{ op: "damage", amount: { rolled: "energized_swarm" }, dtype: "energy", target: "target" }],
            },
          ],
        },
      ],
      { when: { op: "attacker_is", who: "self" }, consumeResourceOnApply: { key: "t_drone_commander:2", max: 1 } },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
