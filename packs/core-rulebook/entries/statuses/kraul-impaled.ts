import type { OverlayEntry } from "@lancer-vtt/rules";
import { KRAUL_IMPALED_STATUS } from "@lancer-vtt/domain";

/**
 * Kraul Impaled: not a RAW status. `mw_kraul_rifle`'s hit plants it on the target, sourced by the
 * attacker, until the end of the target's next turn. A pure marker: the attacker's `Kraul Line`
 * reel-in gates on the instance it sourced, and a teleport by its carrier removes it.
 */
export default {
  id: KRAUL_IMPALED_STATUS,
  effects: [],
} satisfies OverlayEntry;
