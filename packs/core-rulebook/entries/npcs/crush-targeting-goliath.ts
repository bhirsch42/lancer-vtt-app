import { status, turnStart, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Crush Targeting (Goliath, System, Recharge 4+, Quick Tech), Core p.300: "[rules text omitted]
 *
 * ."
 *
 * `+3` is a Difficulty, not a bonus. The PDF's icon doesn't survive text extraction, but the v3
 * compendium's action `detail` and `add_special` both say "+3 difficulty", which outranks the
 * prose (`decisions/0122`) and is the only reading consistent with the class's tactics (the
 * Goliath forces enemies to attack it).
 *
 * The action is `quick_tech`: a Quick action alone, and a Full Tech may take it as one of its two
 * picks (Core p.69), so Crush Targeting plus Invade is one Full action.
 *
 * This entry is only the mark's grant: the quick tech action plants `Crush Targeting Target` on
 * the target until the start of the Goliath's next turn (`who: "source"` binds the acting
 * Goliath). The -3 attacker accuracy lives on that status entry, the same split as Sniper's Mark.
 * The marker's name is the printed ability's, so the token badge reads plainly.
 *
 * The compendium feature is `type: "Tech"`, so it rides `base.npcFeatureEffectIds`. Recharge 4+ is
 * frozen onto the `:0` affordance at spawn (`decisions/0176`). Sensors reach is engine-gated: the
 * action declares no range, so `spawnNpc` freezes the Goliath's Sensors into `actionRanges`, and
 * `checkActivateUnitReach` refuses an out-of-reach or out-of-sight target at the backend gate
 * ladder (not inside `resolveActivate`, so the entry test covers the grant and the recharge gate).
 */
export default {
  id: "npcf_crush_targeting_goliath",
  effects: [
    {
      kind: "action",
      activation: "quick_tech",
      effect: [status("Crush Targeting Target").add("target", turnStart("source"))],
    },
  ],
} satisfies OverlayEntry;
