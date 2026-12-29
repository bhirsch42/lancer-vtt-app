import type { GameState, Slot } from "./types";
import { NARRATIVE_SCENE, encounterScene, parseTableScene, type TableScene } from "./tableScene";

/**
 * The schema version this build writes for the durable Game. Mirrors the roster's
 * {@link ../migrate.CURRENT_SCHEMA_VERSION} and the encounter's
 * {@link ../encounter/migrate.CURRENT_ENCOUNTER_SCHEMA_VERSION}. Bump when a
 * `vN → vN+1` transform is added below.
 */
export const CURRENT_GAME_SCHEMA_VERSION = 1;

/** The default id for the single game a server hosts (the registry-of-one keys on it). */
export const DEFAULT_GAME_ID = "game";

/** A fresh, empty Game at the current schema version: no slots, no password, a narrative table. */
export function emptyGame(id: string = DEFAULT_GAME_ID, name = "Untitled Game"): GameState {
  return {
    schemaVersion: CURRENT_GAME_SCHEMA_VERSION,
    id,
    name,
    slots: {},
    passwordHash: null,
    tableScene: NARRATIVE_SCENE,
    savedRulings: {},
    backdrop: null,
  };
}

/**
 * Migrate persisted Game data up to {@link CURRENT_GAME_SCHEMA_VERSION}.
 *
 * **The migrate body is deliberately a seam (mirrors the encounter migrate).**
 * There is only v1 today. This is the ordered-pipeline seam — an ordered list of
 * pure `vN → vN+1` plain-data transforms — identical in shape to the
 * roster/encounter migrates. When a breaking shape change lands, fill the pipeline
 * below; never a per-class deserializer.
 *
 * For now it version-stamps an already-current blob and falls back to an empty
 * Game for garbage, so a caller loading a world folder always gets a valid
 * `GameState`.
 */
export function migrate(
  data: unknown,
  fallbackId = DEFAULT_GAME_ID,
  fallbackName = "Untitled Game",
): GameState {
  if (data === null || typeof data !== "object") {
    return emptyGame(fallbackId, fallbackName);
  }
  const blob = data as Partial<GameState> & { activeEncounterId?: unknown };
  // Only v1 exists; trust a present, current-versioned blob, otherwise re-stamp.
  return {
    schemaVersion: CURRENT_GAME_SCHEMA_VERSION,
    id: typeof blob.id === "string" ? blob.id : fallbackId,
    name: typeof blob.name === "string" ? blob.name : fallbackName,
    slots: migrateSlots(blob.slots),
    passwordHash: typeof blob.passwordHash === "string" ? blob.passwordHash : null,
    tableScene: migrateTableScene(blob),
    // Absorbed with no schema bump and no ladder step — the same shape as `slots` above.
    // A world folder written without saved rulings loads with an empty library, which is
    // correct. The no-backward-compat rule forbids ladders for our own formats; the
    // roster's `PilotData` ladder is the one sanctioned exception and this is not it.
    savedRulings: blob.savedRulings ?? {},
    backdrop: typeof blob.backdrop === "string" ? blob.backdrop : null,
  };
}

/**
 * The table scene, absorbed with no schema bump like `savedRulings`. A world saved before
 * `website-shell` 2.1 carries the retired `activeEncounterId` pointer instead: a set
 * pointer becomes that encounter's scene, none becomes narrative. A malformed scene falls
 * back to narrative rather than refusing the world.
 */
function migrateTableScene(blob: { tableScene?: unknown; activeEncounterId?: unknown }): TableScene {
  if (blob.tableScene !== undefined) return parseTableScene(blob.tableScene) ?? NARRATIVE_SCENE;
  if (typeof blob.activeEncounterId === "string" && blob.activeEncounterId !== "") return encounterScene(blob.activeEncounterId);
  return NARRATIVE_SCENE;
}

/**
 * The slots, absorbed with no schema bump. A world saved before the screen pin was removed
 * (`director-build`, 2026-10-04) carries `viewState.currentScreen`; it is dropped, so the
 * slot's view-state is just its banner. A missing view-state reads as no banner.
 */
function migrateSlots(slots: Record<string, Slot> | undefined): Record<string, Slot> {
  const out: Record<string, Slot> = {};
  for (const [id, slot] of Object.entries(slots ?? {})) {
    out[id] = { ...slot, viewState: { activeBanner: slot.viewState?.activeBanner ?? null } };
  }
  return out;
}
