import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Pattern-A Jericho Deployable Cover (`ms_pattern_a_jericho_deployable_cover`): "Deploy two
 * sections of Size 1 hard cover in free spaces adjacent to you and to each other. Each section is
 * an object with 5 Evasion and 10 HP that can be targeted and destroyed individually. Sections of
 * cover can be picked up again as a full action. Repairing the system restores both sections."
 *
 * One `action` clause that toggles. If the `jericho_cover` group isn't deployed, `deploy_object`
 * places two mutually adjacent Size-1 hard-cover sections next to the carrier (`spawnObject`'s
 * defaults already give 10 HP and 5 Evasion). If it is, `recall_object` despawns them. A toggle,
 * because `resolveActivate` runs every `action` clause on an entity in one activation, and the
 * compendium record has no `actions[]` to mint a second id from. Recall's Full cost collapses to
 * the clause's one `quick` label; action cost is advisory anyway.
 *
 * Not automated: "Repairing the system restores both sections." `repair_object_group` exists, but a
 * second action clause would fire alongside the toggle and be despawned by its recall in the same
 * press, since `object_group_deployed` is true whenever any member exists. Hooking Stabilize's
 * Patch was tried and reverted as an over-grant: Patch heals the mech, not the system.
 *
 * Open vocabulary demand: `activation_sub_selection_or_group_destroyed_predicate` (step). Either
 * per-clause activation sub-selection in `resolveActivate`, or a "group has a Destroyed member"
 * predicate for a deploy/repair/recall chain.
 */
export default {
  id: "ms_pattern_a_jericho_deployable_cover",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: {
            op: "object_group_deployed",
            groupId: "jericho_cover",
            who: "self",
          },
          then: [
            {
              op: "recall_object",
              groupId: "jericho_cover",
            },
          ],
          else: [
            {
              kind: "object",
              op: "deploy_object",
              name: "Cover",
              armor: 0,
              groupId: "jericho_cover",
              objectProfile: {
                blocksMovement: true,
                blocksSight: true,
                cover: "hard",
              },
              sectionCount: 2,
            },
          ],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
