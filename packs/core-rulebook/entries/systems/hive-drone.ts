import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hive Drone (`ms_hive_drone`, Balor LL1): "This hive drone can be deployed to a free space within
 * Sensors and line of sight, where it releases a burst 2 greywash swarm … The drone can be deployed
 * to a different space or recalled as a quick action." The deployable: a Size ½ Drone with 5 HP,
 * 10 Evasion and 10 E-Defense (lancer-data).
 *
 * One Quick `action` clause that toggles on whether the drone is out (`object_group_deployed` with
 * `live`, so a shot-down drone reads as home):
 * - home: `deploy_object` places a `kind: "drone"` at a picked free space within Sensors and line of
 *   sight (`placement: "sensors"`). Drone Commander 1's +5 HP rides the deployer's frozen
 *   `droneHpBonus`.
 * - out: a choice between Recall (`recall_object`) and Redeploy (`redeploy_object`, a board-cell pick
 *   by the same placement rule; the drone keeps its HP).
 *
 * A destroyed drone destroys this system on the deployer (`tg_drone`: "must be repaired before it
 * can be used again"), so the row is unavailable until a Repair restores it; the next deploy clears
 * the wreck. That is engine behavior (`droneDestruction.ts`), not a clause here.
 *
 * The swarm is the drone's `aura`, a Burst 2 that moves with it: "Allied characters at least
 * partially within the affected area gain soft cover, as does the hive drone" is the
 * `ally_soft_cover` facet, read by the attack cover fold. A recalled or destroyed drone projects
 * nothing.
 *
 * "Hostile characters take 1 AP kinetic damage when they start their turn in the affected area or
 * enter it for the first time in a round" is an `on:"aura"` clause at `turn_start` and `enter`,
 * `self` = the deployer, `target` = the character in the field (`decisions/0201`). The engine caps
 * `enter` once per round per entry id and fires one field per entry id at each moment, which is
 * "damage from areas created by multiple hive drones does not stack". A field landing on a hostile
 * (deploy, redeploy) is not entering, so it deals nothing until that hostile's turn starts.
 */
export default {
  id: "ms_hive_drone",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "hive_drone", live: true },
          then: [
            {
              op: "choose",
              prompt: "ms_hive_drone",
              options: [
                { id: "recall", label: "Recall the hive drone", effect: [{ op: "recall_object", groupId: "hive_drone" }] },
                { id: "redeploy", label: "Redeploy it to a different space", effect: [{ op: "redeploy_object", groupId: "hive_drone", placement: "sensors" }] },
              ],
            },
          ],
          else: [
            {
              op: "deploy_object",
              kind: "drone",
              placement: "sensors",
              name: "Hive Drone",
              groupId: "hive_drone",
              sectionCount: 1,
              size: 0.5,
              evasion: 10,
              edef: 10,
              aura: { radius: 2, facets: ["ally_soft_cover"] },
            },
          ],
        },
      ],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: ["turn_start", "enter"] },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "damage", amount: 1, dtype: "kinetic", ap: true, target: "target" }],
    },
  ],
} satisfies OverlayEntry;
