import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Viral Logic Suite (`ms_viral_logic_suite`), two Invade options.
 *
 * LOGIC BOMB: "All characters of your choice within burst 2 of your target must succeed on a
 * SYSTEMS save or become SLOWED until they end one of their turns not adjacent to any character."
 * A board multi-pick (`count: "any"`, ruling 10) over every character in Burst 2 of the target,
 * the target and the invader included; each pick saves against the invader's save target. A
 * failure lands Slowed and the `Logic Bomb` marker (`statuses/logic-bomb.ts`), which clears both.
 *
 * BANISH: "Until the end of your target's next turn, they take 2 heat for every space they
 * voluntarily move, up to a maximum of 6 heat." The `Banish` status (`statuses/banish.ts`) carries
 * the move clause; the option zeroes the target's `banish_heat` count first, so a fresh Banish
 * gets a fresh 6.
 */
export default {
  id: "ms_viral_logic_suite",
  effects: [
    {
      kind: "invade_option",
      key: "logic_bomb",
      label: "Logic Bomb",
      effect: [
        {
          op: "choose_from_area",
          prompt: "ms_viral_logic_suite:logic_bomb",
          in: { shape: "disk", size: 2, origin: "target", select: "character" },
          as: "target",
          include_self: true,
          count: "any",
          effect: [
            {
              op: "force_save",
              stat: "systems",
              actor: "target",
              on_fail: [status("Slowed").add("target", UNTIL_REMOVED), status("Logic Bomb").add("target", UNTIL_REMOVED)],
            },
          ],
        },
      ],
    },
    {
      kind: "invade_option",
      key: "banish",
      label: "Banish",
      effect: [
        { op: "set_resource", key: "banish_heat", val: 0, target: "target" },
        status("Banish").add("target", { kind: "turn", edge: "end", who: "target" }),
      ],
    },
  ],
} satisfies OverlayEntry;
