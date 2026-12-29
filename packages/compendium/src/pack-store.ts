/**
 * Persistence interface for loaded content packs.
 *
 * Offline-first: a user-loaded `.lcp` should survive a page reload. We persist
 * the **raw `.lcp` bytes** (not the parsed objects) and rebuild the Compendium on
 * reload by re-running the ZIP adapter + `parsePack` — so schema changes take
 * effect on the next load and there's a single validation path.
 *
 * This module defines only a storage *interface* plus an in-memory
 * implementation. The real IndexedDB-backed store lives in `frontend/` (browser
 * only; IndexedDB has no Bun runtime). Keeping the contract here lets us
 * unit-test consumers headless against {@link InMemoryPackStore} and lets the
 * compendium package stay framework-free.
 */

/** A persisted content pack: its raw `.lcp` bytes plus light metadata. */
export type StoredPack = {
  /**
   * Stable key for the pack. Use the validated pack id (`<name>@<version>`,
   * from `packId`) so re-loading the same pack overwrites rather than
   * duplicates, and a later version supersedes an earlier one only if the
   * caller chooses that key. The `frontend` store keys its object store on this.
   */
  id: string;
  /** Human label, e.g. the uploaded filename, for diagnostics/UI. */
  source?: string;
  /** The raw `.lcp` ZIP bytes, re-parsed on load to rebuild the Compendium. */
  bytes: Uint8Array;
  /** Epoch millis the pack was stored, for ordering in the UI. */
  storedAt: number;
}

/**
 * Async key-value store of {@link StoredPack}s. The real implementation is
 * IndexedDB (in `frontend/`); {@link InMemoryPackStore} is the test double.
 * Load order on reload is the responsibility of the consumer — `getAll` returns
 * packs in insertion/`storedAt` order so the base pack can be applied first.
 */
export type PackStore = {
  /** Persist (or overwrite by `id`) a pack. */
  put(pack: StoredPack): Promise<void>;
  /** Fetch all stored packs, ordered oldest-first (stable for merge order). */
  getAll(): Promise<StoredPack[]>;
  /** Remove a pack by id. No-op if absent. */
  delete(id: string): Promise<void>;
  /** Remove every stored pack. */
  clear(): Promise<void>;
}

/**
 * In-memory {@link PackStore} for tests and non-browser contexts. Preserves
 * insertion order (a re-`put` of an existing id keeps its original position but
 * updates the value), mirroring how the IndexedDB store should behave for merge
 * ordering.
 */
export class InMemoryPackStore implements PackStore {
  private readonly map = new Map<string, StoredPack>();

  async put(pack: StoredPack): Promise<void> {
    // Map preserves first-insertion order across value updates, which is the
    // ordering guarantee consumers rely on for later-pack-wins merge.
    this.map.set(pack.id, pack);
  }

  async getAll(): Promise<StoredPack[]> {
    return [...this.map.values()];
  }

  async delete(id: string): Promise<void> {
    this.map.delete(id);
  }

  async clear(): Promise<void> {
    this.map.clear();
  }
}
