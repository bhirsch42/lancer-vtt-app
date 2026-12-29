import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Multi-Gear Maneuver System (`ms_multi_gear_maneuver_system`, Long Rim, Atlas LL1), Quick action
 * Fire Zip Line: an 8-space line between two free spaces in line of sight, one adjacent to you,
 * live from the end of your turn. Size 1/2 characters beside either end can ride it to the other
 * end as a quick action; Size 1+ characters crossing it (first time in a round) or starting a turn
 * in it make an Agility save or fall Prone; it has 1 HP and Evasion 10 and comes down to a Hull
 * check or a melee attack on either end.
 *
 * An advisory: the engine has no line-shaped terrain object, so the line, its ride and its
 * crossing saves are the GM's to run (`ll1-features` Owed human passes).
 */
export default {
  id: "ms_multi_gear_maneuver_system",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "advisory",
          message:
            "FIRE ZIP LINE: an 8-space line between two free spaces in line of sight, one adjacent to you, live at the end of your turn. Size 1/2 characters next to an end can ride it to the other end (quick action); Size 1+ characters crossing it the first time in a round, or starting a turn in it, make an Agility save or fall Prone. 1 HP, Evasion 10; a Hull check or melee hit on an end tears it down. Track it by hand.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
