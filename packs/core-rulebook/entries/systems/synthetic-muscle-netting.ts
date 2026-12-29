import { GRAPPLE_SIZE_EDGE_STATUS, GRAPPLE_SIZE_PARITY_STATUS } from "@lancer-vtt/domain";
import { modifier, onAttack, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Synthetic Muscle Netting (`ms_synthetic_muscle_netting`): "You may Ram targets larger than you, and
 * when you Grapple or Ram larger targets, you count as the same Size as the largest opponent. When
 * you Grapple or Ram opponents of the same Size or smaller, you count as at least one Size larger.
 * Additionally, your lifting and dragging capacity is doubled."
 *
 * - `ramsLarger`: Ram's Size gate stands down (`checkRamSize`), and on the carrier's Ram it counts
 *   as at least the target's Size, so a larger Heavy Frame doesn't veto the Prone or the push
 *   (`smallerCharacterImmunity` reads the Ram's attack event).
 * - A Grapple hit plants a Size claim on the carrier toward its target (`grappleSizeOrder`):
 *   against a larger target `Grapple Size Parity` (the pair counts as the same Size: no one drags
 *   until a same-Size contest, which either may start); against a same-Size or smaller one
 *   `Grapple Size Edge` (the carrier counts larger: it drags, the target is Immobilized, and there
 *   is nothing to contest). Grapple end clears the claim.
 *
 * Not mechanized: lifting and dragging have no rules in the engine (tow is `ll1-features` 9.4).
 */
const claim = (status: string) => ({ op: "add_status" as const, status, until: UNTIL_REMOVED, target: "self" as const, partner: "target" as const });

export default {
  id: "ms_synthetic_muscle_netting",
  effects: [
    modifier({ ramsLarger: true }),
    onAttack({ hit: true, verb: "grapple" }, [
      {
        op: "if",
        cond: { op: "size_vs", who: "target", cmp: ">", relativeTo: "self" },
        then: [claim(GRAPPLE_SIZE_PARITY_STATUS)],
        else: [claim(GRAPPLE_SIZE_EDGE_STATUS)],
      },
    ]),
  ],
} satisfies OverlayEntry;
