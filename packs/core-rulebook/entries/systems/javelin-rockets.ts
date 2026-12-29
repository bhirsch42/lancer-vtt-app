import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Javelin Rockets (`ms_javelin_rockets`), Quick action: "Choose 3 free spaces within range 15 and
 * line of sight that aren't adjacent to each other. All characters know which spaces you have
 * chosen. You fire a volley of auto-targeting rockets into the air: until the start of your next
 * turn, when a character moves into or passes above a chosen space – no more than 10 spaces up –
 * they are hit by a rocket, taking 3 kinetic damage. Each space can be triggered once and then the
 * effect disappears on that space."
 *
 * One `deploy_mine` placing three mines (`count: 3`) on picked free spaces within 15 and line of
 * sight, none adjacent to another (`placement: { within: 15 }`). Each is `visible`, live at once
 * (`arm_now`), set off by a character moving into or over its space (`reach: "over"`, which catches
 * only that character) for 3 kinetic with no save, spent when it fires, and removed unfired at the
 * start of the deployer's next turn (`expires`).
 *
 * Not mechanized: "no more than 10 spaces up". The board keeps no altitude, so every flyer counts.
 */
export default {
  id: "ms_javelin_rockets",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "deploy_mine",
          name: "Javelin Rocket",
          groupId: "javelin_rocket",
          count: 3,
          placement: { within: 15 },
          reach: "over",
          arm_now: true,
          visible: true,
          expires: "deployer_turn_start",
          burstRadius: 1,
          damage: 3,
          damageType: "kinetic",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
