import { choice, onAttack, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * //SCORPION V70.1 (`ms___scorpion_v70.1`): "Any time you or any allied character adjacent to you
 * is missed by a tech attack or succeed on a [rules text omitted]
 * : • The attacker becomes IMPAIRED until the end of their next turn and takes 2 Heat.
 * • The attacker becomes JAMMED until the end of their next turn."
 *
 * lancer-data's activation is `None`: an automatic trigger, not a reaction. One clause authors the
 * "you are missed by a tech attack" half. `fireMissTriggers`
 * (`packages/rules/src/encounter/resolve/attackTriggerFires.ts`) gathers the missed defender's
 * equipped systems with `source` = the defender, so `self` is the carrier and `attacker` the
 * hacker. The same block also gathers the attacker's systems, so the `target_is: self` gate is
 * load-bearing: without it a carrier missing its own tech attack would Impair and heat itself.
 *
 * The `choose` is routed to the carrier with `actor: "target"`; left out, the prompt would go to
 * the attacker. Non-interactive resolution takes the first option (Impaired + 2 Heat). "Until the
 * end of their next turn" is `turnEnd("target")`, the status's own carrier. The miss half has no
 * hostility qualifier in print, so none is authored. The statuses are engine-stamped `cause:
 * "tech"`, so a tech-immune attacker shrugs them off.
 *
 * Open vocabulary demands: `confer_triggered_adjacent_allies` (an adjacent ally's miss never
 * gathers the carrier's system, and `confer` exists only on modifier clauses; an honest
 * under-grant), `save_resolved_saver_side_trigger` (the save family fires only before the roll,
 * on the forcer's handlers, with no pass/fail or tech-cause fact).
 */
const pick = choice("ms___scorpion_v70.1", {
  impair: "The attacker becomes IMPAIRED until the end of their next turn and takes 2 Heat",
  jam: "The attacker becomes JAMMED until the end of their next turn",
});

export default {
  id: "ms___scorpion_v70.1",
  effects: [
    onAttack(
      { hit: false, tech: true },
      [
        pick.choose(
          {
            impair: [status("Impaired").add("attacker", turnEnd("target")), { op: "add_heat", target: "attacker", amount: 2 }],
            jam: [status("Jammed").add("attacker", turnEnd("target"))],
          },
          { actor: "target" },
        ),
      ],
      { when: { op: "target_is", who: "self" } },
    ),
  ],
} satisfies OverlayEntry;
