import { and, not, onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stasis Bolt (`ms_stasis_bolt`), [rules text omitted]
 * projected stasis point. While it is charged, you gain the Interdiction Point reaction. It can
 * only hold one charge at a time, but charges last for the rest of the scene or until used."
 *
 * Interdiction Point, Reaction, 1/round. "Trigger: You or an allied character within Range 5 are
 * targeted by a ranged attack. Effect: Make a contested ranged attack roll: if you win the
 * contested roll, the attack automatically misses. The Stasis Bolt loses its charge."
 *
 * **The charge** is the "Stasis Bolt Charged" status on the carrier, for the scene. The action
 * refuses while one is held, so a second charge never wastes the action.
 *
 * **The reaction** is a declared-window bystander clause (`declaredReactions.ts`): offered before
 * the attack is rolled, once per target the attack names, when the target is the carrier or an
 * ally within Range 5 of it and the attack is ranged (a tech attack is not). The contest is
 * `contested_roll`: the carrier and the attacker each roll 1d20 plus their attack bonus, with no
 * Accuracy or Difficulty, and the carrier, who initiated it, wins ties. A win is `cause_miss`: the
 * attack on that target skips its d20 and records an automatic miss, so Reliable and the on-miss
 * effects still run. The charge is spent either way. 1/round is the reaction's named cap.
 */
const charged = status("Stasis Bolt Charged");

export default {
  id: "ms_stasis_bolt",
  effects: [
    {
      kind: "action",
      activation: "quick",
      condition: not(charged.isOn("self")),
      effect: [charged.add("self", { kind: "scene" })],
    },
    onAttack(
      { phase: "declared", ranged: true },
      [{ op: "contested_roll", vs: "attacker", kind: "ranged_attack", on_win: [{ op: "cause_miss" }] }, charged.remove("self")],
      {
        when: and(
          charged.isOn("self"),
          not({ op: "hostile_to", who: "target", relativeTo: "self" }),
          { op: "range_to", who: "target", relativeTo: "self", max: 5 },
        ),
        name: "Interdiction Point",
        optional: true,
        bystander: true,
      },
    ),
  ],
} satisfies OverlayEntry;
