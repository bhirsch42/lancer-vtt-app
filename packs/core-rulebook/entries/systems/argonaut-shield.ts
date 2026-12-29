import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Argonaut Shield (`ms_argonaut_shield`), Quick action: "Choose a character adjacent to you, giving
 * them Resistance to all damage; however, you take half of the damage your target would take
 * before calculating Armor and Resistance. This effect lasts until your target breaks adjacency,
 * at which point this effect ceases until you repeat this action."
 *
 * The planting half: plants the "Argonaut Shield" status on the chosen character with the Drake as
 * `partner`. The status's own entry (`entries/statuses/argonaut-shield.ts`) carries the Resistance
 * and the damage split. "A character adjacent to you" is the action's condition. "Until your target
 * breaks adjacency" is `argonautShieldRecomputer` (`spatialRecompute.ts`), which clears the status
 * after any move leaves the pair apart.
 */
export default {
  id: "ms_argonaut_shield",
  effects: [
    {
      kind: "action",
      activation: "quick",
      condition: { op: "adjacent_to", who: "self", relativeTo: "target" },
      effect: [
        {
          op: "add_status",
          status: "Argonaut Shield",
          target: "target",
          partner: "self",
          until: {
            kind: "until_removed",
          },
        },
      ],
    },
  ],
} satisfies OverlayEntry;
