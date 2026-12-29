import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Razor Swarms (Hive, base System, Drone, Recharge 4+, Quick Action), Core p.301: "[rules text omitted]
 *
 *
 *
 *
 * ."
 *
 * The swarm is a drone (the print's Drone tag; the v3 fixture's `deployables[0].type: "Drone"`), so
 * it deploys as `ms_hive_drone`'s does: a `kind: "drone"` at the DRONE tag's defaults (Size ½,
 * 5 HP, 10 Evasion) on a picked free space within Sensors and line of sight, whose `aura` is the
 * Blast 1 field around it. `repeatable` mints a fresh swarm on every use ("any number"), and the
 * frozen deploy affordance carries Recharge 4+ (`spawnNpc` mints one per `deployables[]` entry).
 *
 * - "Allied characters gain soft cover" is the `ally_soft_cover` facet, read by the attack cover
 *   fold off the swarm's side, which is the Hive's.
 * - The Burn is an `on:"aura"` clause at `turn_start` and `enter`, `self` = the Hive (so `{tier}`
 *   reads the Hive's tier), `target` = the character in the field. The engine caps `enter` once per
 *   round per entry id and fires one field per entry id at each moment, so two overlapping swarms
 *   burn a character once.
 * - A destroyed swarm destroys Razor Swarms on the Hive until repaired (the DRONE tag, engine
 *   behavior in `droneDestruction.ts`).
 *
 * Not automated, and named in the advisory: "until the Hive is destroyed" (nothing removes a
 * deployer's drones when it dies). The data's `size: 3` is the Blast 1 footprint, which the aura
 * carries; the swarm token itself sits at its center.
 */
export default {
  id: "npcf_razor_swarms_hive",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_object",
          kind: "drone",
          placement: "sensors",
          name: "Razor Swarm",
          groupId: "razor_swarm",
          sectionCount: 1,
          repeatable: true,
          aura: { radius: 1, facets: ["ally_soft_cover"] },
        },
        {
          op: "advisory",
          message: "RAZOR SWARMS: a swarm lasts the scene; when the Hive is destroyed, remove its swarms by hand.",
        },
      ],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: ["turn_start", "enter"] },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "damage", amount: { tier: [2, 4, 6] }, dtype: "burn", target: "target" }],
    },
  ],
} satisfies OverlayEntry;
