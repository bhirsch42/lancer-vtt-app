import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Grounding Charges (`ms_grounding_charges`, Limited 2, Grenade), two rows in `actions[]`-then-
 * `deployables[]` order (`decisions/0123` D3):
 *
 * - **Gravity Grenade** (`:0`): "Throw a Gravity Grenade within Range 5. Your target must succeed
 *   on an Agility save or be Slowed until they make no voluntary movements for a full turn on their
 *   own turn." A targeted Agility save whose fail plants Slowed and the `Gravity Grenade` marker;
 *   the marker's own entry (`entries/statuses/gravity-grenade.ts`) lifts both at the end of a turn
 *   of the target's in which it did not move. Range 5 is the GM's to judge.
 * - **Grounding Mine** (`:1`): "This mine must be detonated remotely as a quick action, affecting a
 *   single character within range 5 of the mine: they must succeed on a Hull save or be pulled as
 *   far as possible toward the mine and knocked Prone. Flying characters that fail the save are
 *   affected the same way, except they are also forced to land (this counts as falling but without
 *   damage)." A remote, single-target `deploy_mine` with radius 5: Detonate Mine asks the deployer
 *   which character it catches, and a failed save lands it (Flying removed, no fall damage), pulls
 *   it up to 5 spaces toward the mine, onto the spent mine's own space when the way is clear, and
 *   knocks it Prone.
 */
export default {
  id: "ms_grounding_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "force_save", actor: "target", stat: "agility", on_fail: [status("Slowed").add("target"), status("Gravity Grenade").add("target")] }],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Grounding Mine",
          groupId: "grounding_mine",
          trigger: "remote",
          single_target: true,
          burstRadius: 5,
          saveAxis: "hull",
          on_fail: [status("Flying").remove("target"), { op: "forced_move", target: "target", dist: 5, toward: "site" }, status("Prone").add("target")],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
