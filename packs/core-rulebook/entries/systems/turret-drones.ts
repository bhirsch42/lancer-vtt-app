import { not, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Turret Drones (`ms_turret_drones`, Limited 3): "Expend a charge to deploy a turret drone that
 * attaches to any object or surface within Sensors and line of sight. Gain the Turret Attack
 * reaction, which can be taken once for each deployed turret drone. Turret drones cannot be
 * recalled and expire at the end of the scene." The Turret Attack reaction: "Trigger: An allied
 * character within Range 10 of a turret [rules text omitted]
 *  Kinetic damage to their target, as long as it has line of sight to their target."
 *
 * Two clauses:
 * - deploy: a Size 0.5 turret with 10 Evasion and 10 E-Defense (5 HP is `spawnObject`'s default for
 *   its size). The Limited 3 charges are the engine's: the cap is frozen from `tg_limited` onto
 *   `ms_turret_drones:0` and spent by the referee (`decisions/0123` D4).
 * - Turret Attack: an optional on-hit rider, 3 kinetic `extra_damage`. It is offered to the
 *   deployer through the attack outcome's reactions (`packages/rules/src/encounter/toHitReactionRegistry.ts`),
 *   which links a drone to its owner by the `${deployerId}:turret_drones` group id. It is flat
 *   extra damage stacked on the ally's hit, not a separate attack roll. The drone is its own source,
 *   so the 3 pays the target's Armor (BC-019).
 *
 * Deliberate under-grant: one fixed `groupId`, so only one turret can be live at a time, where RAW
 * allows three. The deploy is gated on the group not being deployed, so a repeat activation is a
 * no-op that spends no charge. Three live turrets needs a per-activation group id or a
 * `deploy_object` that adds a member to a live group.
 */
export default {
  id: "ms_turret_drones",
  effects: [
    {
      kind: "action",
      activation: "quick",
      condition: not({ op: "object_group_deployed", groupId: "turret_drones", who: "self" }),
      effect: [
        {
          op: "deploy_object",
          kind: "object",
          name: "Turret Drone",
          groupId: "turret_drones",
          sectionCount: 1,
          size: 0.5,
          armor: 0,
          evasion: 10,
          edef: 10,
        },
      ],
    },
    {
      kind: "triggered",
      name: "turret_attack",
      on: "attack",
      match: { family: "attack", hit: true },
      optional: true,
      effect: [{ op: "extra_damage", amount: 3, dtype: "kinetic" }],
    },
  ],
} satisfies OverlayEntry;
