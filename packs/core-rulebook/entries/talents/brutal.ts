import { onAttack, push, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Brutal rank 1 ([rules text omitted] any attack (sometimes called a
 * 'natural 20') and critical hit, you deal the maximum possible damage and bonus damage."
 *
 * A `maximize` replacement on the damage roll, matched on the outcome that causes it: `natural20`
 * and `crit`, read off the roll that stands (a Valiant Aid reroll's, when one was taken). The
 * damage roll then draws nothing and every die shows its top face. "Bonus damage" is the weapon's
 * own flat bonus, which already applies on top of the maxed dice.
 *
 * **Brutal rank 2 (Cull the Herd):** "Your critical hits gain Knockback 1." A crit-triggered rider
 * pushing the target 1 space away from the attacker. `crit` implies a hit, so the match doesn't
 * also set `hit`.
 */
const rank1 = {
  id: "t_brutal:1",
  effects: [{ kind: "replacement", name: "Predator", on: "roll", roll: "damage", match: { family: "attack", natural20: true, crit: true }, instead: { op: "maximize" } }],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_brutal:2",
  effects: [onAttack({ crit: true }, [push(1)])],
} satisfies OverlayEntry;

export default [rank1, rank2];
