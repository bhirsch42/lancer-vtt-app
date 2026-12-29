import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * PUPPETMASTER (`ms_puppetmaster`, Hydra LL1), two Quick Tech actions.
 *
 * Guide the Flock (`ms_puppetmaster:0`): "Move any number of drones within Sensors – including those
 * belonging to other characters – up to 4 spaces in any direction." A `for_each` over every drone
 * within the user's Sensors (`size_from: "sensors"`, `select: "drone"`, any side), each moved by a
 * `move_up_to` board-cell pick within 4 spaces of movement; picking the drone's own space leaves it.
 * A moved aura drone takes its field along.
 *
 * Electropulse (`ms_puppetmaster:1`): "Characters of your choice within Sensors adjacent to any Drone
 * or Deployable, even those they own, take 2 energy damage." A `count: "any"` board multi-pick over
 * the characters within Sensors that are `adjacent_to_deployed` (a mine never counts), the user
 * included, then 2 energy each.
 */
export default {
  id: "ms_puppetmaster",
  effects: [
    {
      kind: "action",
      activation: "quick_tech",
      effect: [
        {
          op: "for_each",
          in: { shape: "disk", size: 0, size_from: "sensors", origin: "self", select: "drone" },
          as: "target",
          effect: [{ op: "move_up_to", target: "target", dist: 4 }],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick_tech",
      effect: [
        {
          op: "choose_from_area",
          prompt: "ms_puppetmaster#electropulse",
          in: { shape: "disk", size: 0, size_from: "sensors", origin: "self", select: "character", where: { op: "adjacent_to_deployed", who: "target" } },
          as: "target",
          include_self: true,
          count: "any",
          effect: [{ op: "damage", amount: 2, dtype: "energy", target: "target" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
