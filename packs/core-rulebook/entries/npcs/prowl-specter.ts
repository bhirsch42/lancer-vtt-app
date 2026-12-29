import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Prowl (Specter, System, Quick Action), Core p.318: "[rules text omitted]
 * ."
 *
 * One quick action, addressed as the compendium affordance `npcf_prowl_specter:0` (the compendium
 * action's own `add_status` data is inert). It adds two statuses:
 *   - `Prowling` until the end of the Specter's turn: the engine's primitive for "ignores
 *     engagement and doesn't provoke reactions" (`PROWLING_STATUS`,
 *     `packages/domain/src/encounter/model/statuses.ts`), which lets the mover pass hostile-occupied
 *     spaces and skips the mid-turn reveal sweep.
 *   - `Hidden` until removed by the ordinary reveal rules.
 *
 * The move itself isn't authored: the Specter's controller already makes it, and no atom would add
 * anything. Not a demand.
 */
export default {
  id: "npcf_prowl_specter",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        status("Prowling").add("self", { kind: "turn", edge: "end", who: "source" }),
        status("Hidden").add("self", UNTIL_REMOVED),
      ],
    },
  ],
} satisfies OverlayEntry;
