import { turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Pattern-A Smoke Charges (`ms_pattern_a_smoke_charges`). Grenade (`actions[0]`): "Throw a Smoke
 * Grenade within Range 5. All characters and objects within a Blast 2 area benefit from soft cover
 * until the end of your next turn, at which point the smoke disperses." Smoke Mine
 * (`deployables[0]`): "This mine detonates when any allied character moves over or adjacent to it.
 * All characters and objects within a Burst 3 area benefit from soft cover until the end of the
 * detonating character's next turn, at which point the smoke disperses."
 *
 * Two `action` clauses, in `actions[]`-then-`deployables[]` order (`decisions/0123` D3), so the
 * mine is `ms_pattern_a_smoke_charges:1`:
 * - the grenade: `create_area` makes a standing Blast-2 soft-cover disk at the thrown site, removed
 *   at the end of the thrower's next turn. Cover is a positional query (`areaContributions.ts`), so
 *   walking in grants it, walking out drops it, and objects count too. It doesn't stack with a
 *   carried Soft Cover status (`mw_veil_rifle`'s); both fold into one cover degree.
 * - the mine: `deploy_mine` with an ally trigger (overriding the MINE default of any character)
 *   and a Burst-3 soft-cover area as its whole payload. It has no damage and no save.
 */
export default {
  id: "ms_pattern_a_smoke_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "create_area", origin: "site", shape: "disk", size: 2, grants: "soft_cover", until: turnEnd("source") }],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "deploy_mine", name: "Smoke Mine", groupId: "smoke_mine", trigger: "ally", burstRadius: 3, areaGrants: "soft_cover" }],
    },
  ],
} satisfies OverlayEntry;
