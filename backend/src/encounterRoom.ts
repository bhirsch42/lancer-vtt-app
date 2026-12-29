/**
 * The **encounter room's public module path** — a thin facade re-exporting the room, its registry,
 * and its injection-seam declarations from the sibling modules they now live in. Every symbol this
 * module exported before the split is still exported here, unchanged; import from here rather than
 * reaching into a sibling directly.
 *
 *  - `./encounterRoomCore` — the {@link EncounterRoom} class itself (the ws room).
 *  - `./encounterRoomSeams` — the persistence/feed injection seams + constructor args.
 *  - `./encounterRegistry` — the per-`encounterId` room registry.
 *  - `./encounterFeedVisibility`, `./encounterIntentShapes` — the room's internal pure helpers
 *    (never exported from this path before the split, and still not).
 */

// Re-exported for the room's existing consumers/tests; the canonical decls live in `./commandRoom`.
export type { RoleOf, RoomSocket } from "./commandRoom";

export { EncounterRoom } from "./encounterRoomCore";
export { encounterPacks, type EncounterFeedBridge, type EncounterPersist, type EncounterRoomArgs } from "./encounterRoomSeams";
export { EncounterRegistry } from "./encounterRegistry";
