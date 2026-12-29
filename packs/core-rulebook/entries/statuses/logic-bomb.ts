import { not, onEndTurn, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Logic Bomb: the marker Viral Logic Suite's Logic Bomb plants beside Slowed (`ms_viral_logic_suite`).
 * "Become SLOWED until they end one of their turns not adjacent to any character." At the end of
 * the carrier's turn, if no character (either side) is adjacent, it clears Slowed and itself.
 * `remove_status` takes Slowed by name, so a Slowed from another source on the same carrier goes too.
 */
export default {
  id: "Logic Bomb",
  effects: [
    onEndTurn([status("Slowed").remove("self"), status("Logic Bomb").remove("self")], {
      when: not({ op: "exists_ally", who: "self", rel: "adjacent", relativeTo: "self", among: "character" }),
    }),
  ],
} satisfies OverlayEntry;
