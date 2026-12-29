import { push, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Total Strength Suite I (`ms_total_strength_suite_i`, Long Rim LL1), Quick action: "You rip up a
 * piece of the environment and hurl it at a character within Range 5 and line of sight. Your target
 * must pass an Agility save or take 1d6 kinetic damage and be knocked back 1 space directly away
 * from you. After you take this action, place a Size 1 piece of terrain that grants hard cover in a
 * free space adjacent to your target, even if they passed the save. The terrain has 10 HP and
 * Evasion 5."
 *
 * A targeted Agility save: a fail takes 1d6 kinetic and Knockback 1. Then a Size 1 hard-cover
 * object (10 HP, Evasion 5, blocks movement) goes in a free space beside the target, where the
 * push left it, picked on the board (`deploy_object` `within` the target's Burst 1). Each throw
 * leaves its own piece (`repeatable`). The Range 5 and line of sight, and whether there is
 * anything to rip up, are the table's.
 */
export default {
  id: "ms_total_strength_suite_i",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "force_save",
          actor: "target",
          stat: "agility",
          on_fail: [{ op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "kinetic" }, push(1, "target", "self")],
        },
        {
          op: "deploy_object",
          kind: "object",
          name: "Hurled Terrain",
          groupId: "total_strength_terrain",
          armor: 0,
          sectionCount: 1,
          repeatable: true,
          objectProfile: { blocksMovement: true, cover: "hard" },
          within: { origin: "target", shape: "disk", size: 1 },
        },
      ],
    },
  ],
} satisfies OverlayEntry;
