import { and, not, onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mimic Mesh (`ms_mimic_mesh`), Quick Action: "Choose an allied character within Sensors: until the
 * end of your next turn, you gain the Battlefield Awareness reaction."
 *
 * Battlefield Awareness, Reaction. "Trigger: A hostile action is taken against your target. Effect:
 * You may move 3 spaces towards your target, by the most direct route possible. This movement
 * interrupts and resolves before the triggering action, ignores engagement and doesn't provoke
 * reactions. This reaction can be taken as many times per round as it is triggered."
 *
 * **The activation** picks the ally as its unit target: another character, not hostile to the
 * carrier, within the carrier's Sensors. It clears any `Mimic Mesh Target` this carrier placed
 * earlier, then marks the ally until the end of the carrier's next turn, so there is one target at a
 * time.
 *
 * **The reaction** is a declared-window bystander clause (`declaredReactions.ts`; ruling 2): offered
 * before a hostile attacker's attack on the marked ally is rolled, and the attack then resolves
 * against the post-move state, so a Blast the carrier steps into catches her. `hostileActions`
 * also offers it before a hostile activation that names the ally as its target (a Lock On). The move is
 * `move_self_toward_target` along the straight line, which no engagement stops and which provokes
 * nothing (no `provokesReactions`). `frequency: "unlimited"` lifts the named 1/round cap; the
 * reaction still uses the carrier's reaction for the turn ("You can only take one reaction per
 * turn"), and the declared window takes at most one reaction per reactor per attack.
 *
 * Not covered: an area activation thrown at a site (a grenade) whose Blast catches the ally opens
 * no window, because its catch is only known inside the interpreter.
 */
const mark = status("Mimic Mesh Target");

export default {
  id: "ms_mimic_mesh",
  effects: [
    {
      kind: "action",
      activation: "quick",
      condition: and(
        not({ op: "target_is", who: "self" }),
        not({ op: "hostile_to", who: "target", relativeTo: "self" }),
        { op: "range_to", who: "target", relativeTo: "self", max: "sensors" },
      ),
      effect: [{ op: "remove_status_from_source", status: mark.name }, mark.add("target", { kind: "turn", edge: "end", who: "source" })],
    },
    onAttack(
      { phase: "declared", hostileActions: true },
      [{ op: "move_self_toward_target", dist: 3, toward: "target" }],
      {
        when: and(mark.isOn("target", { actor: "self" }), { op: "hostile_to", who: "attacker", relativeTo: "target" }),
        name: "Battlefield Awareness",
        optional: true,
        bystander: true,
        frequency: "unlimited",
      },
    ),
  ],
} satisfies OverlayEntry;
