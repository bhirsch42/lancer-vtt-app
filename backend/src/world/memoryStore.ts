/**
 * `InMemoryWorldStore` — the Map-backed {@link WorldStore} impl for tests and
 * fixtures. No disk; everything lives in memory and is gone
 * when the instance is dropped. It runs the *exact same* boot/flush path as
 * {@link FsWorldStore}, so a round-trip proven against it is proven against the
 * seam — the FS impl only swaps the storage medium.
 *
 * It deep-copies on read and write (JSON round-trip) so a stored blob can never be
 * aliased by a caller mutating its own state object — the same isolation the FS
 * impl gets for free by serializing to disk.
 */
import type {
  WorldStore,
  SessionFile,
  RosterFile,
  EncounterSnapshot,
  WorldPack,
  WorldSidecar,
  ScenePreset,
  ClientErrorRecord,
} from "./store";
import { assertSafeSceneName } from "./safeNames";
import type { ForwardLogEntry } from "@lancer-vtt/domain";
import type { FeedEntry } from "@lancer-vtt/shared";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export class InMemoryWorldStore implements WorldStore {
  private session: SessionFile | null = null;
  private roster: RosterFile | null = null;
  private readonly snapshots = new Map<string, EncounterSnapshot>();
  private readonly logs = new Map<string, ForwardLogEntry[]>();
  // GM-supplied packs are read-only fixtures here; bytes are cloned via slice (a
  // JSON round-trip would corrupt a Uint8Array).
  private packs: WorldPack[] = [];
  // GM-supplied engine-logic sidecar packs — read-only fixtures, plain string
  // content so a JSON-round-trip `clone` is safe (unlike `packs`' bytes).
  private sidecars: WorldSidecar[] = [];
  private readonly scenes = new Map<string, ScenePreset>();
  // The codex content file's raw text — read-only fixture content, `null` for a world
  // with no codex (the shape every existing test is in, and must stay silently valid).
  private codex: string | null = null;
  private feed: FeedEntry[] = [];
  private clientErrors: ClientErrorRecord[] = [];

  /**
   * Seed a fixture world directly from in-memory blobs (the hand-editable-world
   * analogue for tests). Mirrors what {@link FsWorldStore} would read off disk.
   */
  static fixture(init: {
    session?: SessionFile;
    roster?: RosterFile;
    encounters?: Record<string, { snapshot?: EncounterSnapshot; log?: ForwardLogEntry[] }>;
    /** GM-supplied content packs — sorted by name, bytes copied. */
    packs?: WorldPack[];
    /** GM-supplied engine-logic sidecar packs — sorted by name. */
    sidecars?: WorldSidecar[];
    /** Saved terrain presets, keyed by name. */
    scenes?: ScenePreset[];
    /**
     * The campaign codex content file's raw **text** — the same thing `FsWorldStore`
     * would read off disk, so a fixture can seed a deliberately-malformed codex and
     * prove the fail-to-boot, not just the happy path.
     */
    codex?: string;
    /** Seed the game feed — oldest→newest. */
    feed?: FeedEntry[];
  }): InMemoryWorldStore {
    const store = new InMemoryWorldStore();
    if (init.session) store.session = clone(init.session);
    if (init.roster) store.roster = clone(init.roster);
    for (const [id, enc] of Object.entries(init.encounters ?? {})) {
      if (enc.snapshot) store.snapshots.set(id, clone(enc.snapshot));
      if (enc.log) store.logs.set(id, clone(enc.log));
    }
    store.packs = (init.packs ?? [])
      .map((p) => ({ name: p.name, bytes: p.bytes.slice() }))
      .sort((a, b) => a.name.localeCompare(b.name));
    store.sidecars = clone(init.sidecars ?? []).sort((a: WorldSidecar, b: WorldSidecar) => a.name.localeCompare(b.name));
    for (const scene of init.scenes ?? []) store.scenes.set(scene.name, clone(scene));
    store.codex = init.codex ?? null;
    store.feed = clone(init.feed ?? []);
    return store;
  }

  async readSession(): Promise<SessionFile | null> {
    return this.session ? clone(this.session) : null;
  }
  async writeSession(file: SessionFile): Promise<void> {
    this.session = clone(file);
  }

  async readRoster(): Promise<RosterFile | null> {
    return this.roster ? clone(this.roster) : null;
  }
  async writeRoster(file: RosterFile): Promise<void> {
    this.roster = clone(file);
  }

  async listEncounters(): Promise<string[]> {
    const ids = new Set([...this.snapshots.keys(), ...this.logs.keys()]);
    return [...ids].sort();
  }
  async readEncounterSnapshot(id: string): Promise<EncounterSnapshot | null> {
    const snap = this.snapshots.get(id);
    return snap ? clone(snap) : null;
  }
  async writeEncounterSnapshot(id: string, snap: EncounterSnapshot): Promise<void> {
    this.snapshots.set(id, clone(snap));
  }
  async readEncounterLog(id: string): Promise<ForwardLogEntry[]> {
    return clone(this.logs.get(id) ?? []);
  }
  async appendEncounterLog(id: string, entry: ForwardLogEntry): Promise<void> {
    const log = this.logs.get(id) ?? [];
    log.push(clone(entry));
    this.logs.set(id, log);
  }
  async deleteEncounter(id: string): Promise<boolean> {
    const hadSnap = this.snapshots.delete(id);
    const hadLog = this.logs.delete(id);
    return hadSnap || hadLog;
  }
  async readPacks(): Promise<WorldPack[]> {
    return this.packs.map((p) => ({ name: p.name, bytes: p.bytes.slice() }));
  }

  async readSidecars(): Promise<WorldSidecar[]> {
    return clone(this.sidecars);
  }

  async readCodex(): Promise<string | null> {
    return this.codex;
  }

  async listScenes(): Promise<string[]> {
    return [...this.scenes.keys()].sort();
  }
  async readScene(name: string): Promise<ScenePreset | null> {
    assertSafeSceneName(name);
    const scene = this.scenes.get(name);
    return scene ? clone(scene) : null;
  }
  async writeScene(scene: ScenePreset): Promise<void> {
    assertSafeSceneName(scene.name);
    this.scenes.set(scene.name, clone(scene));
  }
  async deleteScene(name: string): Promise<boolean> {
    assertSafeSceneName(name);
    return this.scenes.delete(name);
  }

  async appendFeedEntry(entry: FeedEntry): Promise<void> {
    this.feed.push(clone(entry));
  }
  async readFeedTail(limit: number): Promise<FeedEntry[]> {
    if (limit <= 0) return [];
    return clone(this.feed.slice(-limit));
  }

  async appendClientError(record: ClientErrorRecord): Promise<void> {
    this.clientErrors.push(clone(record));
  }
  async readClientErrors(limit: number): Promise<ClientErrorRecord[]> {
    if (limit <= 0) return [];
    return clone(this.clientErrors.slice(-limit));
  }
}
