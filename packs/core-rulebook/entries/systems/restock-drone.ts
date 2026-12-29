import type { OverlayEntry } from "@lancer-vtt/rules";

const CONDITIONS = ["Immobilized", "Impaired", "Jammed", "Lock On", "Shredded", "Slowed", "Stunned"] as const;

/**
 * Restock Drone (`ms_restock_drone`, Lancaster LL1, Limited 2, Unique): "Expend a charge to deploy a
 * restock drone to any free, adjacent space, where it primes at the end of your turn." The
 * deployable: a Size ½ Drone with 5 HP, 10 Evasion and 10 E-Defense (lancer-data). "While adjacent
 * to this drone, allied characters can activate it as a quick action, clearing 1d6 heat and one
 * condition, and reloading one Loading weapon. After being activated, the drone immediately
 * disintegrates."
 *
 * - The deploy is a Quick `action` clause: `deploy_object` at a picked free adjacent space,
 *   `repeatable` so a second charge deploys a second drone. The drone carries `Priming` until the
 *   end of the turn it deployed on (`this_turn`). The system's Limited 2 is the frozen charge pool
 *   (`tg_limited`), spent by the deploy only.
 * - "Activate Restock Drone" is a `usableBy` clause (`ll1-drones` D6): offered to every allied
 *   character adjacent to a primed drone, the deployer included, as `ms_restock_drone#Restock` with
 *   the drone as its target. The activator spends its own Quick action: it clears 1d6 heat, picks one
 *   condition it carries (only those are offered), reloads one Loading weapon, and the drone
 *   despawns. Disintegrating is not destruction, so the system is not destroyed and no charge is
 *   spent.
 */
export default {
  id: "ms_restock_drone",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_object",
          kind: "drone",
          name: "Restock Drone",
          groupId: "restock_drone",
          sectionCount: 1,
          size: 0.5,
          evasion: 10,
          edef: 10,
          repeatable: true,
          statuses: [{ status: "Priming", until: { kind: "this_turn" } }],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      name: "Restock",
      usableBy: { side: "ally", within: 1 },
      condition: { op: "not", pred: { op: "has_status", who: "target", status: "Priming" } },
      effect: [
        { op: "roll", count: 1, sides: 6, threshold: 0, bind: "restock_heat", on_hit: [{ op: "add_heat", amount: { rolled: "restock_heat", mult: -1 }, target: "self" }] },
        {
          op: "choose",
          prompt: "ms_restock_drone#condition",
          options: CONDITIONS.map((status) => ({
            id: status,
            label: `Clear ${status}`,
            when: { op: "has_status", who: "self", status },
            effect: [{ op: "remove_status", status, target: "self" }],
          })),
        },
        { op: "reload", pick: "one", target: "self" },
        { op: "despawn", target: "target" },
      ],
    },
  ],
} satisfies OverlayEntry;
