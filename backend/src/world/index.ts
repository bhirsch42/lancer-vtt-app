/**
 * The world-folder persistence module — the `WorldStore` seam, its two impls, and the
 * boot/rehydrate path. See `store.ts` for the layout and the durability bar.
 */
export type {
  WorldStore,
  SessionFile,
  RosterFile,
  EncounterSnapshot,
  WorldPack,
  WorldSidecar,
  ScenePreset,
} from "./store";
export { FsWorldStore } from "./fsStore";
export { InMemoryWorldStore } from "./memoryStore";
export { WorldRooms } from "./rooms";
export { isSafeSceneName, assertSafeSceneName, isSafeEncounterId, assertSafeEncounterId } from "./safeNames";
export { sceneFromState, applyTerrainMapFromScene, sceneTerrainProblem } from "./sceneLibrary";
export {
  syncCoreRulebookSidecar,
  CORE_RULEBOOK_SIDECAR_NAME,
  type SidecarSyncResult,
} from "./sidecarAutoSync";
export { staleWorldSidecars, staleSidecarWarning, restageCommand } from "./sidecarStaleness";
