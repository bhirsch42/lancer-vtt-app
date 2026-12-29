import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Accelerate (`ms_accelerate`, Long Rim, Sunzi LL1), Quick Tech: "Choose and mark two free spaces
 * within your line of sight that share a surface and are within Range 5 of each other. Characters
 * that start their turn in one of these spaces or enter one for the first time in a round are pushed
 * as far as possible in a straight line towards the other space. If they collide with an
 * obstruction, they stop moving. They may avoid being pushed with a successful Hull save. ... This
 * effect lasts for the rest of the scene, or until you take this Quick Tech option again."
 *
 * - The marks are a `create_area` over the two spaces picked on the board (`origin: "site_pair"`):
 *   one single-space area on each, granting nothing, whose `pair` is the other, for the scene.
 *   The picks must be free, in the caster's line of sight and within 5 of each other (the
 *   directed-deploy placement `{ mutualWithin: 5 }`, which the browser's two-cell pick also reads).
 *   "Share a surface" is not checked: the board has no altitude. `replace`: retaking the action
 *   removes the earlier pair.
 * - The push is the entry's `on:"aura"` clause at `turn_start` and `enter` (`areaOnHolderInto`,
 *   and the move followups' area entry, walked along the path). "Characters" is literal, so the
 *   caster is pushed too. A Hull save against the caster's save target avoids it; a failure pushes
 *   the character toward the other space (`toward: "pair"`), ending on it or where an obstruction
 *   stops it (ruling 12a). `dist` is 10, past any pair 5 apart, so the walk ends at the space.
 * - "For the first time in a round" is the area enter cap, once per round per caster's marks
 *   across both spaces (`areaEnterCapKey`). The push's own arrival is not an entry (ruling 12b):
 *   the moves an area fire causes run no area check.
 * - A walk that crosses a mark fires after the move, so the push starts from where the walk ended.
 * - The grenade and deployable redirect (ruling 12c, `ll1-readiness` 2.8): an action that throws or
 *   deploys at a picked space (a site-origin `for_each` or area, `deploy_object`, `deploy_mine`)
 *   and lands on a mark has its space pushed in a straight line toward the pair before it
 *   resolves, stopping short of any character or object (`pairRedirectCell`, read by
 *   `resolveActivate`). RAW's "Size 1 or smaller" isn't checked, so a larger deployable is pushed
 *   too.
 */
export default {
  id: "ms_accelerate",
  effects: [
    {
      kind: "action",
      activation: "quick_tech",
      effect: [{ op: "create_area", origin: "site_pair", pairWithin: 5, shape: "disk", size: 0, grants: "none", until: { kind: "scene" }, replace: true }],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: ["turn_start", "enter"] },
      effect: [{ op: "force_save", stat: "hull", actor: "target", on_fail: [{ op: "forced_move", target: "target", toward: "pair", dist: 10 }] }],
    },
  ],
} satisfies OverlayEntry;
