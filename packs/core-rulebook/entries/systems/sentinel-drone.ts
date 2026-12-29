import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Sentinel Drone (`ms_sentinel_drone`, Gorgon LL1): "The sentinel drone can be deployed to any free
 * space within Sensors and line of sight, where it establishes a burst 2 security perimeter …
 * The sentinel drone can be redeployed to a new location or recalled as a quick action." The
 * deployable: a Size ½ Drone with 5 HP, 10 Evasion and 10 E-Defense (lancer-data).
 *
 * One Quick `action` clause, the Hive Drone's toggle (`object_group_deployed` with `live`): deploy
 * within Sensors and line of sight, or, once out, Recall or Redeploy (a board-cell pick). A
 * destroyed drone destroys this system until it is repaired (`droneDestruction.ts`).
 *
 * The perimeter is the drone's `aura`, a Burst 2 with no static facet. "Hostile characters within
 * the affected area take 3 kinetic damage from the drone's automatic fire before making any attack"
 * is an `on:"aura"` clause at `before_attack` (`decisions/0201` D5): once per attack, before the
 * roll, for every attack resolution (a Barrage is two). If the 3 destroys the attacker, the attack
 * is not made.
 */
export default {
  id: "ms_sentinel_drone",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "sentinel_drone", live: true },
          then: [
            {
              op: "choose",
              prompt: "ms_sentinel_drone",
              options: [
                { id: "recall", label: "Recall the sentinel drone", effect: [{ op: "recall_object", groupId: "sentinel_drone" }] },
                { id: "redeploy", label: "Redeploy it to a new location", effect: [{ op: "redeploy_object", groupId: "sentinel_drone", placement: "sensors" }] },
              ],
            },
          ],
          else: [
            {
              op: "deploy_object",
              kind: "drone",
              placement: "sensors",
              name: "Sentinel Drone",
              groupId: "sentinel_drone",
              sectionCount: 1,
              size: 0.5,
              evasion: 10,
              edef: 10,
              aura: { radius: 2 },
            },
          ],
        },
      ],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: "before_attack" },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "damage", amount: 3, dtype: "kinetic", target: "target" }],
    },
  ],
} satisfies OverlayEntry;
