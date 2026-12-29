import { choice, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Custom Paint Job (`ms_custom_paint_job`): "When you take structure damage, roll 1d6. On a 6, you
 * return to 1 HP and ignore the damage – the hit simply "scratched your paint". This system can
 * only be used once before each Full Repair…"
 *
 * At the table this runs through the structure-loss interception window
 * (`packages/rules/src/encounter/structureIntercept.ts`), a built-in offer that fires before the
 * Structure Damage roll and so can un-take the point. `decisions/0112` §1 keeps interceptions out
 * of the event families, so this is not a `track_damage` clause. The offer's existence and charges
 * come from this entry: the clause's `limitedUses: { max: 1 }` freezes the cap at spawn, and
 * `PrintedMechState.limitedSystemUsed` persists the spend until `full_repair`. Delete the clause and
 * the offer goes dark.
 *
 * The clause itself is a reaction (choose to use it, roll 1d6, on a 6 set HP to 1). It gets no
 * pressable row, since inspectors show only activate and attack routes. Its threshold, die, HP and
 * option labels must match the offer; the drift pin in `custom-paint-job.test.ts` checks that.
 */
const paint = choice("custom_paint_job", { use: "Scratch the paint (spend the charge, roll 1d6)", save: "Save it" });

export default {
  id: "ms_custom_paint_job",
  effects: [
    {
      kind: "action",
      activation: "reaction",
      limitedUses: { max: 1 },
      effect: [paint.choose({ use: [{ op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", target: "self", val: 1 }] }] })],
    },
  ],
} satisfies OverlayEntry;
