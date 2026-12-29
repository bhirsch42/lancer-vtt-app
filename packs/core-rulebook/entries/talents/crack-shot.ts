import { modifier, onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Crack Shot rank 1 (Stable, Steady):** "As a protocol, you may steady your aim. If you do, you
 * become Immobilized until the start of your next turn but gain +1 Accuracy on all attacks you make
 * with Rifles."
 *
 * The protocol adds Immobilized and a private `Steady Aim` marker to the carrier, both until the
 * start of its next turn, and the Rifle accuracy bonus is gated on the marker (`decisions/0083`).
 * It is not gated on Immobilized itself, so an Immobilize from any other source grants nothing.
 * Rifles are always ranged, so the match needs no `ranged` fact.
 *
 * **Crack Shot rank 2 ([rules text omitted] ranged attack
 * with a Rifle, you can attempt to hit a weak point: gain +1 Difficulty on the attack roll, and
 * deal +1d6 bonus damage on a critical hit." Two clauses on the same `Steady Aim` + Rifle gate: a
 * −1 Accuracy modifier on every such attack, and a crit-triggered +1d6 bonus damage rider.
 *
 * Both clauses share one `consumeResourceOnApply` key, because the 1/round caps the whole attempt:
 * outside it neither the malus nor the bonus applies. A crit fires both clauses, and settlement
 * collapses their two uses of the key into one (BC-024). Capping only the
 * modifier would leave the bonus free on a later crit; capping only the rider would make the malus
 * a standing tax.
 *
 * The rider's `kinetic` type is a choice (RAW names none), matching `cb_overpower_caliber`;
 * `extra_damage` has no inherit-the-weapon's-type option.
 */
const steadyAim = status("Steady Aim");
const untilMyNextTurnStart = { kind: "turn", edge: "start", who: "source" } as const;

const rank1 = {
  id: "t_crack_shot:1",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      effect: [status("Immobilized").add("self", untilMyNextTurnStart), steadyAim.add("self", untilMyNextTurnStart)],
    },
    modifier({ attackerAccuracy: 1 }, { when: steadyAim.isOn(), match: { weaponType: "Rifle" } }),
  ],
} satisfies OverlayEntry;

const weakPointCap = { consumeResourceOnApply: { key: "t_crack_shot:2", max: 1 } };

const rank2 = {
  id: "t_crack_shot:2",
  effects: [
    modifier({ attackerAccuracy: -1, ...weakPointCap }, { when: steadyAim.isOn(), match: { weaponType: "Rifle" } }),
    onAttack(
      { crit: true, weaponType: "Rifle" },
      [{ op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, dtype: "kinetic", bonusDamage: true }],
      { when: steadyAim.isOn(), ...weakPointCap },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
