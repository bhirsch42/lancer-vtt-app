import { IGNORE_DIFFICULT_TERRAIN_STATUS } from "@lancer-vtt/domain";
import { onEndTurn, onStartTurn, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Bulwark Mods (`ms_bulwark_mods`): "Your mech's extended limbs, additional armor, redundant motor
 * systems, and other reinforcements allow you to ignore difficult terrain."
 *
 * The Prowling precedent (`t_infiltrator:1`): the carrier's turn start grants the generic "Ignore
 * Difficult Terrain" status, its turn end takes it off. `movementContext`'s `moveCost` reads the
 * status (`packages/domain/src/encounter/movement.ts`), so a carrier pays 1 per space where
 * terrain or a passable object would charge 2; the Prone crawl floor still applies. A system
 * destroyed mid-fight stops granting at the next turn start.
 *
 * Known under-grant: a voluntary move off the carrier's own turn (a reaction that moves) pays full
 * difficult cost, since the status lives only on the carrier's turn.
 */
const ignoreDifficult = status(IGNORE_DIFFICULT_TERRAIN_STATUS);

export default {
  id: "ms_bulwark_mods",
  effects: [onStartTurn([ignoreDifficult.add("self", UNTIL_REMOVED)]), onEndTurn([ignoreDifficult.remove()])],
} satisfies OverlayEntry;
