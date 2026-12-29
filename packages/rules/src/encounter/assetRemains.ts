/**
 * **Asset remains** (`decisions/0193` points 5 and 6): a destroyed map asset leaves the board, and
 * its `objectProfile.remains` tile (a felled scale tree's `deadfall`) is painted over its footprint.
 *
 * A re-scan sweep like `./wreckConversion.ts`, run right after it in `spawnDestructionConsequences`
 * (`referee/refereeIntent.ts`), so every destroy-capable path (attacks, mines, the bulldoze
 * follow-up, Jockey, meltdown) paints remains without a site of its own.
 *
 * **Unplacing is the idempotency marker.** An owed asset is placed and Destroyed; once unplaced it
 * drops off the scan. That is what keeps a later rig pass, which erases the `deadfall`, from finding
 * the destroyed tree again and repainting it. Plain objects keep `decisions/0057`'s Destroyed
 * marker on the board; only a combatant with an `assetId` or a `remains` tile is unplaced.
 *
 * The rig never feeds this sweep: its bulldoze removes every map asset the band touches outright,
 * with no remains (`bulldoze.ts` ruling 5). A plain rooted object felled by the run-over has no
 * `remains` and no `assetId`, so it is not owed anything here either.
 */
import {
  encounterGridMode,
  hasStatus,
  isTileTypeId,
  tagCell,
  worldFor,
  type Cell,
  type CombatantId,
  type EncounterState,
  type MoveStep,
  type TileTypeId,
} from "@lancer-vtt/domain";

/** One cell to paint with a destroyed asset's remains. */
export type RemainsPaint = { cell: Cell; tile: TileTypeId };

/** Every destroyed asset owed its remains right now: the unplace steps and the cells to paint. */
export type AssetRemains = { unplaceSteps: MoveStep[]; paints: RemainsPaint[] };

/**
 * The remains plan for every placed, Destroyed asset in `state`, in combatant-id order
 * (replay-stable). Empty when nothing is owed, which is the common case. A `remains` id the tile
 * catalogue doesn't know (hand-edited data) is skipped rather than painted, so the reducer's tile
 * wall can't reject the batch; the asset is still unplaced.
 */
export function resolveAssetRemains(state: EncounterState): AssetRemains {
  const world = worldFor(state);
  const mode = encounterGridMode(state);
  const unplaceSteps: MoveStep[] = [];
  const paints: RemainsPaint[] = [];
  const ids = Object.keys(state.combatants).sort();
  for (const id of ids) {
    const c = state.combatants[id]!;
    const remains = c.base.objectProfile?.remains;
    if (c.pos == null || !hasStatus(c.statuses, "Destroyed")) continue;
    if (c.assetId === undefined && remains === undefined) continue;
    unplaceSteps.push({ op: "move", target: id as CombatantId, from: c.pos, to: null });
    if (!isTileTypeId(remains)) continue;
    for (const cell of world.footprint(c.pos, c.base.size).cells()) paints.push({ cell: tagCell(mode, cell), tile: remains });
  }
  return { unplaceSteps, paints };
}
