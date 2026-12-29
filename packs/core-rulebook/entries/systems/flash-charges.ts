import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Flash Charges (`ms_flash_charges`, Limited 2, Grenade), two rows in `actions[]`-then-
 * `deployables[]` order (`decisions/0123` D3):
 *
 * - **Flash Grenade** (`:0`): "Throw a Flash Grenade within Range 5. Until the end of your next
 *   turn, this grenade creates a Blast 3 zone of blinding light and sparks. While characters other
 *   than you are at least partly inside the area, they can't draw line of sight out of the area."
 *   A `create_area` at the thrown site granting `blind_out` until the end of the thrower's next
 *   turn; every combatant-drawn LoS check reads it (`sightCut`). Range 5 is the GM's to judge.
 * - **Flash Mine** (`:1`): "This mine detonates in a Burst 1 area when a character moves adjacent
 *   to or over it. Characters within the affected area must succeed on an Agility save or they only
 *   have line of sight to adjacent spaces until the end of their next turn." A proximity
 *   `deploy_mine` with no damage whose `on_fail` clause plants `Blinded` (`BLINDED_STATUS`), which
 *   the attack, tech and area-origin LoS walls read.
 */
export default {
  id: "ms_flash_charges",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "create_area", origin: "site", shape: "disk", size: 3, grants: "blind_out", until: turnEnd("source") }],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Flash Mine",
          groupId: "flash_mine",
          burstRadius: 1,
          saveAxis: "agility",
          on_fail: [status("Blinded").add("target", turnEnd("target"))],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
