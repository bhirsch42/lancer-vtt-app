import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Fold Knife (`mw_fold_knife`, Auxiliary Melee, Mourning Cloak LL1), [rules text omitted]
 *  the attack resolves."
 *
 * A crit fires `teleport` 2 on the attacker: a board pick of any free space within 2 (RAW p.63,
 * no path, so walls, engagement and reactions don't matter). `optional` is the "you may": the
 * attacker's own space is offered, and picking it stays. The clause rides the weapon's own entry,
 * so only a Fold Knife crit fires it.
 */
export default {
  id: "mw_fold_knife",
  effects: [onAttack({ crit: true }, [{ op: "teleport", dist: 2, optional: true }])],
} satisfies OverlayEntry;
