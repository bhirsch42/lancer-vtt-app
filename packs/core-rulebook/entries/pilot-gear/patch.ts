import { and, not, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Patch (gear, Limited 1), Use Patch (full action): "Expend a charge to apply a patch to either
 * yourself or an adjacent pilot, restoring half their maximum HP. Patches have no effect on Down
 * and Out pilots."
 *
 * `heal` with `{ stat: "maxHp", who: "target", mult: 0.5 }` reads the healed combatant's max HP,
 * not the user's. It rounds up (`resolveMagnitude`, `Math.ceil`): RAW prints no rounding, so the
 * core book's Golden Rule II ("Always round up") applies.
 *
 * The gate is "a pilot, not Down and Out, and either yourself or adjacent". "A pilot" is the
 * `downAndOut` capability (a combatant that goes Down and Out at 0 HP), so an adjacent mech can't
 * be Patched for half its max HP. The adjacency arm reads the live map (`adjacent_to`); with either
 * combatant unplaced it reads false and only the self-heal passes.
 * The Limited cap is frozen at spawn
 * (`freezePilotGearActionCaps`), and the granted `pg_patch:0` resolves to this bare id.
 */
export default {
  id: "pg_patch",
  effects: [
    {
      kind: "action",
      activation: "full",
      condition: and(
        { op: "has_capability", who: "target", capability: "downAndOut" },
        not(status("Down and Out").isOn("target")),
        {
          op: "or",
          preds: [
            { op: "target_is", who: "self" },
            { op: "adjacent_to", who: "self", relativeTo: "target" },
          ],
        },
      ),
      effect: [{ op: "heal", target: "target", amount: { stat: "maxHp", who: "target", mult: 0.5 } }],
    },
  ],
} satisfies OverlayEntry;
