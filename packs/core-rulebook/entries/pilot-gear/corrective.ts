import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Corrective (gear, Limited 1), Use Corrective (full action): "Expend a charge to apply
 * correctives to Down and Out pilots, immediately bringing them back to consciousness at 1 HP."
 *
 * Gated on the target being Down and Out, so it can't set a healthy ally to 1 HP. The target is
 * `target`, not `self`: a Down and Out pilot can't act, so someone else applies it. The charge is
 * not authored here: spawn freezes the item's Limited cap onto the granted `pg_corrective:0`
 * (`freezePilotGearActionCaps`, `packages/rules/src/encounter/spawn/pilot.ts`), and the reducer
 * enforces it before this clause resolves.
 */
const downAndOut = status("Down and Out");

export default {
  id: "pg_corrective",
  effects: [
    {
      kind: "action",
      activation: "full",
      condition: downAndOut.isOn("target"),
      effect: [downAndOut.remove("target"), { op: "set_hp", target: "target", val: 1 }],
    },
  ],
} satisfies OverlayEntry;
