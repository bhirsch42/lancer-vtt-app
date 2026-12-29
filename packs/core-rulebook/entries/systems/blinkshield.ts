import { status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Blinkshield (`ms_blinkshield`), Full Action, Heat 4 (Self): "This system generates a burst 4
 * bubble around your mech … Nothing can enter or exit the bubble, not even light – it's both
 * impermeable and has Immunity to all damage and effects. Line of sight can't be drawn through the
 * border of the area, and it can't be crossed by any action or effect … When the Blinkshield is
 * activated, characters partially within the affected area must make an Agility save: on a
 * success, they move to the nearest free space on the side of their choice, inside or outside the
 * area; on a failure, you choose. This effect remains stationary even if you move, and lasts until
 * the end of your next turn."
 *
 * The action adds a `Blinkshield Active` marker to the carrier until the end of its next turn
 * (lancer-data's `next_turn_end_self`), charges the Heat 4 (Self), and posts the bubble's rules to
 * the GM as an advisory. The marker is a content status with no definition and confers nothing; it
 * only tracks the duration. The heat is authored because the engine folds `tg_heat_self` only for
 * weapons (`packages/rules/src/encounter/resolve/weaponConsume.ts`), never at `resolveActivate`.
 *
 * GM-driven, through the advisory: the bubble itself. Neither a soft-cover `create_area` nor a
 * blanket immunity on the carrier is authored, since both would be wrong (anyone inside the bubble
 * can still attack the carrier).
 *
 * Open vocabulary demands: `standing_area_impermeable_border` (the impermeable, immune,
 * LoS-blocking border; `create_area` grants only `soft_cover`), `footprint_partially_within_area`
 * (a `for_each` over the disk would also catch fully-inside characters, but only a straddling
 * footprint saves), `move_to_nearest_free_space_side_choice` (a per-target side choice: the
 * saver's on a pass, the activator's on a fail).
 */
export default {
  id: "ms_blinkshield",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        status("Blinkshield Active").add("self", turnEnd("source")),
        { op: "add_heat", target: "self", amount: 4 },
        {
          op: "advisory",
          message: "Blinkshield is UP — a Burst 4 bubble centred on the activating mech's CURRENT cell. It is STATIONARY (it does not move with the mech): mark it on the map by hand. AUTOMATED: the 'Blinkshield Active' duration marker on the mech (expires at the end of the mech's NEXT turn — erase the bubble then) and the Heat 4 (Self) cost. NOT AUTOMATED, adjudicate by hand: (1) the border is impermeable — nothing moves in or out, line of sight cannot be drawn through it, and no attack, action or effect crosses it (even ones that need no line of sight); the bubble itself has IMMUNITY to all damage and effects; characters entirely inside interact with each other normally, as do characters entirely outside. (2) On activation, every character PARTIALLY within the bubble (a footprint straddling the border — only Size 2+ can) makes an AGILITY save against the activator's save target: on a success THEY choose a side and move to the nearest free space on it, inside or outside; on a failure the ACTIVATOR chooses.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
