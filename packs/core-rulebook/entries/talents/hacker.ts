import { choice, onHit, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hacker rank 1 ([rules text omitted] Lock On, your target
 * must choose to either take 2 Heat or be pushed 3 spaces in a direction of your choice."
 *
 * A tech on-hit rider gated on `match.consumes: "Lock On"`, the wielder's pre-roll consume answer
 * (`settleConsumeChoice`): consuming is optional, so a hit that keeps Lock On fires nothing. The
 * target picks (`actor: "target"`);
 * the push is `forced_move` with `toward: "chosen"` and `chooser: "attacker"`, so the target moves
 * but the hacker picks the heading (`decisions/0128`). The two prompts stack in one resolution:
 * the target's choice first, then the attacker's direction (`decisions/0094`).
 *
 * The push must stay on `forced_move`, not `move_self_toward_target`: the voluntary atom prompts
 * the mover for the heading and skips the "can't be moved" immunity gate that only the involuntary
 * atom applies (`decisions/0128` D1).
 */
const heatOrPush = choice("t_hacker:1:heat_or_push", { heat: "Take 2 Heat", push: "Be pushed 3 spaces" });

const rank1 = {
  id: "t_hacker:1",
  effects: [
    onHit(
      [
        heatOrPush.choose(
          {
            heat: [{ op: "add_heat", target: "target", amount: 2 }],
            push: [{ op: "forced_move", target: "target", dist: 3, toward: "chosen", chooser: "attacker" }],
          },
          { actor: "target" },
        ),
      ],
      { match: { tech: true, consumes: "Lock On" } },
    ),
  ],
} satisfies OverlayEntry;

/**
 * Hacker rank 2 (SAFE_CRACKER): "Gain the following options for INVADE." Each is an `invade_option`
 * clause: INVADE's post-hit menu lists it after Fragment Signal as `t_hacker:2#<key>`, the tech cards
 * show it as an "Invade ›" row, and the 2 Heat stays on `act_invade`.
 *
 * Each plants a status named for the option whose entry (`statuses/`) carries the walls' reading
 * name and the target's own clear-by-check action. Invade stamps them `cause: "tech"`, so Shut Down
 * ends all three.
 *
 * - **Jam Cockpit** (`statuses/jam-cockpit.ts`): no one may Mount or Dismount the target (Eject
 *   stays legal) until it passes an ENGINEERING check as a full action.
 * - **Disable Life Support** (`statuses/disable-life-support.ts`): +1 Difficulty on the target's
 *   saves, not its checks, until it passes a SYSTEMS check as a quick action.
 * - **Hack/Slash** (`statuses/hack-slash.ts`): the target can't take or benefit from tech actions
 *   until it passes a SYSTEMS check as a quick action or shuts down.
 */
const rank2 = {
  id: "t_hacker:2",
  effects: [
    {
      kind: "invade_option",
      key: "jam_cockpit",
      label: "Jam Cockpit",
      effect: [status("Jam Cockpit").add("target", UNTIL_REMOVED)],
    },
    {
      kind: "invade_option",
      key: "disable_life_support",
      label: "Disable Life Support",
      effect: [status("Disable Life Support").add("target", UNTIL_REMOVED)],
    },
    {
      kind: "invade_option",
      key: "hack_slash",
      label: "Hack/Slash",
      effect: [status("Hack/Slash").add("target", UNTIL_REMOVED)],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
