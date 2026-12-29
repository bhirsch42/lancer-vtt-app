import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/** Who the thrower or the mine's deployer teleports, measured from the recorded site. */
const teleport = (dist: number) => ({ op: "teleport", who: "target", from: "site", dist, chooser: "self", involuntary: true }) as const;

/**
 * Blink Charges (`ms_blink_charges`, Long Rim, Sunzi LL1, Limited 3, Grenade), two rows in
 * `actions[]`-then-`deployables[]` order (`decisions/0123` D3):
 *
 * - **Warp Grenade** (`:0`): "Throw a grenade with Range 5 and Blast 3. On impact, choose any
 *   character within the affected area and teleport them to any free, valid space within the same
 *   area. An unwilling character can pass an Engineering save to avoid this effect." The thrower
 *   picks a cell (the Blast 3 center), then a character in it (itself included), then a free space
 *   within the same Blast 3. "Unwilling" is read as hostile to the thrower: a hostile character
 *   makes an Engineering save first, an ally or the thrower does not. Range 5 is the GM's to judge.
 * - **Blink Mine** (`:1`): "Once detonated, the character that triggered it must pass an
 *   Engineering save or be teleported to a free, valid space of your choice within Range 5 of the
 *   mine and become Jammed until the end of their next turn. If they pass, they still teleport but
 *   do not become Jammed." A proximity mine (Burst 1, the MINE tag's default trigger) that catches
 *   only its detonator (`catches: "detonator"`). Both branches teleport the character to a space
 *   the deployer picks within 5 of the mine; a fail also Jams it.
 *
 * Both teleports are involuntary, so a character immune to involuntary movement (Stasis) stays.
 */
export default {
  id: "ms_blink_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "choose_from_area",
          prompt: "warp_grenade",
          in: { shape: "disk", size: 3, origin: "site", select: "character" },
          as: "target",
          include_self: true,
          effect: [
            {
              op: "if",
              cond: { op: "hostile_to", who: "target", relativeTo: "self" },
              then: [{ op: "force_save", actor: "target", stat: "engineering", on_fail: [teleport(3)] }],
              else: [teleport(3)],
            },
          ],
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Blink Mine",
          groupId: "blink_mine",
          burstRadius: 1,
          catches: "detonator",
          saveAxis: "engineering",
          on_fail: [teleport(5), status("Jammed").add("target", turnEnd("target"))],
          on_pass: [teleport(5)],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
