import { saveUnlessAlly, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Ferrous Lash (`ms_ferrous_lash`), Quick action: "Choose a character within range 8 and line of
 * sight. If they are allied, you may pull them 5 spaces in any direction; if they are hostile, they
 * must succeed on an Agility save or be pulled 5 spaces in a direction of your choice. This
 * movement ignores engagement and doesn't provoke reactions. If a hostile target moved by this
 * system collides with an obstruction or another mech, they stop moving and are knocked Prone."
 *
 * A hostile target makes an Agility save and is pulled only on a fail; an ally is pulled with no
 * save. Both arms are `forced_move{target:"target", dist:5, toward:"chosen", chooser:"attacker"}`:
 * the target moves, the caster picks the heading (`t_hacker:1`'s shape, `decisions/0128`).
 *
 * Both arms are pulls. Core's Involuntary Movement defines it by verb ("pushed, pulled, or
 * knocked") with no consent clause, so the allied pull is involuntary too. The caster chooses in
 * both: "a direction of your choice" (hostile) and "you may pull them" (allied).
 *
 * The pull must stay on `forced_move`, not `move_self_toward_target`. The voluntary atom prompts
 * the MOVER for the heading, so the victim would pick where it is dragged, and it skips the blanket
 * "can't be moved" immunity gate that only the involuntary atom applies. This entry shipped on the
 * voluntary atom until `involuntary-movement-atom` moved it; `decisions/0128` names it. One
 * consequence is deliberate: a Stasis-immune ALLY can't be pulled by a friendly lash either.
 *
 * The chosen-direction walk is a straight line, ignores engagement and provokes no reactions.
 *
 * GM-driven: range 8 and line of sight when the target is chosen.
 *
 * Open vocabulary demand: `forced_move_collision_destination_fact` (step, shared with
 * `t_juggernaut:2`), "collides with an obstruction or another mech, they stop moving and are
 * knocked Prone". The forced-move step records where the walk ended but not why it stopped short.
 * Here the Prone lands on the moved target itself, so Juggernaut's second demand
 * (`occupant_of_destination_actor_ref`) isn't needed.
 */
export default {
  id: "ms_ferrous_lash",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [saveUnlessAlly("agility", [{ op: "forced_move", target: "target", dist: 5, toward: "chosen", chooser: "attacker" }])],
    },
  ],
} satisfies OverlayEntry;
