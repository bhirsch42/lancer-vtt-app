import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Everest trait Initiative (`everest_initiative`): "1/scene, the Everest may take any quick action
 * as a free action."
 *
 * A free `action` whose `grant_action_allowance` gives the carrier a bonus use of the reserved
 * `grant_quick_action` sentinel (`GRANT_FREE_QUICK_ACTION_SENTINEL`). `grantsFreeQuickAction`
 * (`packages/rules/src/encounter/referee/refereeIntent.ts`) reads that step off the activation
 * and folds a `grant_action_allowance` command, +1 Quick action on the turn budget. Granting the
 * action up front instead of making a later one cost nothing leaves the same action balance, and
 * the budget has no per-intent cost-override seam. The +1 goes into the shared Quick pool, so it
 * covers any quick action, as RAW says. The 1/scene cap is the trait's own `frequency`, frozen
 * into its affordance record at spawn and enforced by the generic capped-action gate.
 */
export default {
  id: "everest_initiative",
  effects: [
    {
      kind: "action",
      activation: "free",
      effect: [
        {
          op: "grant_action_allowance",
          actionId: "grant_quick_action",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
