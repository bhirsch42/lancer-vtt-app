import { onAttack, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * ENCLAVE-Pattern Support Shield (`ms_enclave_pattern_support_shield`), Quick Action: "This system
 * generates a burst 3 dome that lasts until the end of your next turn. You become Immobilized for
 * the duration, but any ranged or melee attacks made against characters within the affected area
 * from outside the dome receive +1 Difficulty. Additionally, gain the Blinkfield Intervention
 * reaction while the shield is active."
 *
 * Blinkfield Intervention, Reaction, 1/round, 2 Heat (Self). "Trigger: A character or object within
 * the affected area is attacked. Effect: Grant the attack's target Resistance to all damage from
 * this attack."
 *
 * **The dome** is a standing `create_area` on the carrier's cell with `grants:
 * "outside_attack_difficulty"`, removed at the end of her next turn. The attack fold reads it live
 * (`outsideAttackDifficultyAreas`): an attack on a character inside, from an attacker outside, takes
 * +1 Difficulty, and a tech attack does not. It grants no cover. Immobilized is added to the carrier
 * for the same span, so the dome never has to follow her.
 *
 * **The reaction** is a declared-window bystander clause (`declaredReactions.ts`; ruling 4: "is
 * attacked" is before the roll, so a miss can still waste the heat and the reaction). It is offered
 * once per target the attack names while that target is inside her own dome (`in_area`), for any
 * attack and any attacker, and the target may be the carrier. Its effect takes the 2 Heat and sets
 * `resist_pending_damage`, which the declared window turns into Resistance for that target against
 * this attack's damage. 1/round is the reaction's named cap.
 */
export default {
  id: "ms_enclave_pattern_support_shield",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        { op: "create_area", origin: "self", shape: "disk", size: 3, grants: "outside_attack_difficulty", until: turnEnd("source") },
        status("Immobilized").add("self", turnEnd("source")),
      ],
    },
    onAttack(
      { phase: "declared" },
      [{ op: "add_heat", target: "self", amount: 2 }, { op: "resist_pending_damage" }],
      {
        when: { op: "in_area", who: "target", source: "self", grants: "outside_attack_difficulty" },
        name: "Blinkfield Intervention",
        optional: true,
        bystander: true,
      },
    ),
  ],
} satisfies OverlayEntry;
