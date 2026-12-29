import { not, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Wandering Nightmare (`ms_tear_firmament`, Long Rim), Full Tech: "You generate a Blast 2 zone of
 * distorted timeflow within SENSORS and line of sight that affects all characters other than you.
 * Characters within the affected area cannot take reactions, and if they start their turn within
 * it, they must succeed on a Systems save or take 2 Heat and become Slowed until the end of their
 * next turn. This effect lasts until this action is taken again or the scene ends."
 *
 * Literal (the tracker's Tear Firmament ruling): "other than you" exempts only the caster, so allies
 * inside lose their reactions too.
 *
 * - The zone is a `create_area` at the picked site with `grants: "no_reactions"`, for the scene.
 *   `checkReactionStatusLegality` refuses a reaction from any character inside it but its source.
 *   `replace`: retaking the action removes the caster's earlier zone first.
 * - The save is the entry's `on:"aura"` clause at `turn_start`: the referee fires it for each
 *   character who starts its turn inside a zone this entry made (`areaOnHolderInto`), against the
 *   caster's save target; its condition spares the caster.
 *
 * The action is a Full action with `tech: true`: RAW's Full Tech costs the same, and the flag puts it
 * behind the Jammed and Hack/Slash tech walls. "Within SENSORS and line of sight": `reach:
 * "sensors"`, frozen onto `actionRanges` at spawn, so `checkActivateSiteRange` refuses a site beyond
 * Sensors or out of sight.
 */
export default {
  id: "ms_tear_firmament",
  effects: [
    {
      kind: "action",
      activation: "full",
      tech: true,
      reach: "sensors",
      effect: [{ op: "create_area", origin: "site", shape: "disk", size: 2, grants: "no_reactions", until: { kind: "scene" }, replace: true }],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: "turn_start" },
      condition: not({ op: "target_is", who: "self" }),
      effect: [
        {
          op: "force_save",
          stat: "systems",
          actor: "target",
          on_fail: [{ op: "add_heat", target: "target", amount: 2 }, status("Slowed").add("target", turnEnd("target"))],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
