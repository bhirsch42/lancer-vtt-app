import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * "Roller" Directed Payload Charges (`ms_roller_directed_payload_charges`, Limited 2, Grenade),
 * two rows in `actions[]`-then-`deployables[]` order (`decisions/0123` D3):
 *
 * - **Roller Grenade** (`:0`): "Instead of throwing this grenade, it rolls along a line 10 path
 *   directly from you, bouncing over obstructions and objects up to Size 1 and passing through
 *   holes or gaps no smaller than Size 1/2. It detonates when it moves through or adjacent to the
 *   space occupied by any character: they must succeed on an Agility save or take 1d6+3 explosive
 *   damage and be knocked 3 spaces in the direction the grenade was rolled. On a success, they
 *   take half damage and aren't knocked back." The thrower picks a direction (the line's aim), and
 *   a Line 10 `first_reached` selector finds the character(s) the roll comes on or beside first.
 *   Each makes an Agility save: a fail takes 1d6+3 explosive and is pushed 3 away from the thrower,
 *   a pass takes half. Approximations: the push runs away from the thrower rather than along the
 *   roll (the same heading for a character on the line, close beside it); nothing stops the roll,
 *   so an obstruction larger than Size 1 does not.
 * - **Bouncing Mine** (`:1`): "This mine detonates when a flying character passes over or adjacent
 *   to it, up to 10 spaces high. … all characters within the affected area must succeed on a
 *   Systems save or take 2d6 explosive damage and immediately land (this counts as falling without
 *   any damage); additionally, they can't fly until the end of their next turn. On a success, they
 *   take half damage and are otherwise unaffected." A `deploy_mine` with the `flying` trigger, so
 *   only a mover carrying Flying sets it off; Burst 1, 2d6 explosive, Systems save for half. A
 *   failed save lands the character (Flying removed, no fall damage) and plants `Grounded`
 *   (`GROUNDED_STATUS`) until the end of its next turn, which stops content from making it fly.
 *
 * Not mechanized: "up to 10 spaces high". The board keeps no altitude, so every flyer counts.
 */
const roller = { op: "extra_damage", target: "target", dice: { count: 1, sides: 6 }, amount: 3, dtype: "explosive" } as const;

export default {
  id: "ms_roller_directed_payload_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "for_each",
          as: "target",
          in: { shape: "line", size: 10, origin: "self", select: "character", exclude_origin: true, first_reached: true },
          effect: [{ op: "force_save", actor: "target", stat: "agility", on_fail: [roller, { op: "forced_move", target: "target", dist: 3, away_from: "self" }], on_pass: [{ ...roller, half: true }] }],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Bouncing Mine",
          groupId: "bouncing_mine",
          trigger: "flying",
          burstRadius: 1,
          damage: { count: 2, sides: 6 },
          damageType: "explosive",
          saveAxis: "systems",
          on_fail: [status("Flying").remove("target"), status("Grounded").add("target", turnEnd("target"))],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
