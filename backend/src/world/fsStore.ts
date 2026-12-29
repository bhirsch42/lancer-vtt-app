/**
 * `FsWorldStore` — the real filesystem {@link WorldStore} impl. A world is a
 * **directory of plain files** the server boots from and writes through to; it is
 * deliberately hand-editable (pretty JSON + a newline-delimited log) so a GM (or a
 * fixture) can author a world by hand.
 *
 * Layout (see `store.ts` for the full map):
 *   <world>/session.json
 *   <world>/roster.json
 *   <world>/encounters/<id>.json   fast-boot snapshot
 *   <world>/encounters/<id>.log    newline-delimited forward-log (append-only)
 *   <world>/sidecars/<name>/       engine-logic sidecar packs (manifest.json + overlay/)
 *
 * Writes are plain `Bun.write` — **no fsync/power-cut hardening**; it's just a
 * game. The directory and its `encounters/` subdir are created lazily
 * on first write. Reading an absent file is `null`/`[]` (a fresh world), never an
 * error — so a brand-new world dir boots cleanly.
 */
import { join } from "node:path";
import { mkdir, readdir, rm, appendFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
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
import { assertSafeSceneName, assertSafeEncounterId } from "./safeNames";
import type { ForwardLogEntry } from "@lancer-vtt/domain";
import { parseJson, type FeedEntry } from "@lancer-vtt/shared";
import { MANIFEST_FILE, OVERLAY_DIR, type SidecarFiles } from "@lancer-vtt/rules";

export class FsWorldStore implements WorldStore {
  constructor(private readonly dir: string) {}

  private sessionPath(): string {
    return join(this.dir, "session.json");
  }
  private rosterPath(): string {
    return join(this.dir, "roster.json");
  }
  private encountersDir(): string {
    return join(this.dir, "encounters");
  }
  // `assertSafeEncounterId` is the defence-in-depth backstop for the `encounter_join`
  // traversal: the primary gate is at the join in
  // `index.ts`, but these two builders are the last point before `node:path.join`
  // normalises a `..` out of the world folder, exactly as `scenePath` below has always
  // guarded the scenes dir. Every caller reaching here with a bad id is a bug upstream,
  // so this throws rather than returning a `Result` (CODE_STYLE's programmer-error lane).
  private snapshotPath(id: string): string {
    assertSafeEncounterId(id);
    return join(this.encountersDir(), `${id}.json`);
  }
  private logPath(id: string): string {
    assertSafeEncounterId(id);
    return join(this.encountersDir(), `${id}.log`);
  }
  private packsDir(): string {
    return join(this.dir, "packs");
  }
  private sidecarsDir(): string {
    return join(this.dir, "sidecars");
  }
  private scenesDir(): string {
    return join(this.dir, "scenes");
  }
  private scenePath(name: string): string {
    assertSafeSceneName(name);
    return join(this.scenesDir(), `${name}.json`);
  }
  private feedPath(): string {
    return join(this.dir, "feed.jsonl");
  }
  private codexPath(): string {
    return join(this.dir, "codex.json");
  }

  /** Read+parse a JSON file, or `null` if it doesn't exist. */
  private async readJson<T>(path: string): Promise<T | null> {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    return (await file.json()) as T;
  }

  /** Write pretty JSON, creating the world dir lazily. */
  private async writeJson(path: string, value: unknown): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await Bun.write(path, JSON.stringify(value, null, 2) + "\n");
  }

  async readSession(): Promise<SessionFile | null> {
    return this.readJson<SessionFile>(this.sessionPath());
  }
  async writeSession(file: SessionFile): Promise<void> {
    await this.writeJson(this.sessionPath(), file);
  }

  async readRoster(): Promise<RosterFile | null> {
    return this.readJson<RosterFile>(this.rosterPath());
  }
  async writeRoster(file: RosterFile): Promise<void> {
    await this.writeJson(this.rosterPath(), file);
  }

  async listEncounters(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.encountersDir());
    } catch {
      return []; // no encounters/ dir yet — a fresh world
    }
    const ids = new Set<string>();
    for (const name of entries) {
      if (name.endsWith(".json")) ids.add(name.slice(0, -".json".length));
      else if (name.endsWith(".log")) ids.add(name.slice(0, -".log".length));
    }
    return [...ids].sort();
  }

  async readEncounterSnapshot(id: string): Promise<EncounterSnapshot | null> {
    return this.readJson<EncounterSnapshot>(this.snapshotPath(id));
  }
  async writeEncounterSnapshot(id: string, snap: EncounterSnapshot): Promise<void> {
    await mkdir(this.encountersDir(), { recursive: true });
    await this.writeJson(this.snapshotPath(id), snap);
  }

  async readEncounterLog(id: string): Promise<ForwardLogEntry[]> {
    const file = Bun.file(this.logPath(id));
    if (!(await file.exists())) return [];
    const text = await file.text();
    const out: ForwardLogEntry[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      out.push(JSON.parse(trimmed) as ForwardLogEntry);
    }
    return out;
  }

  async appendEncounterLog(id: string, entry: ForwardLogEntry): Promise<void> {
    await mkdir(this.encountersDir(), { recursive: true });
    // Newline-delimited JSON, append-only: read-modify-append the existing text so
    // the log grows the way the in-memory `forwardLog` does. (No O(1) append API on
    // Bun.file; for a game-scale log a rewrite-on-append is fine at this store's
    // no-hardening bar. Each line is one self-contained, hand-readable entry.)
    const line = JSON.stringify(entry) + "\n";
    const path = this.logPath(id);
    const existing = Bun.file(path);
    const prefix = (await existing.exists()) ? await existing.text() : "";
    await Bun.write(path, prefix + line);
  }

  async readPacks(): Promise<WorldPack[]> {
    let entries: string[];
    try {
      entries = await readdir(this.packsDir());
    } catch {
      return []; // no packs/ dir — a world with no GM-supplied content packs
    }
    const names = entries.filter((n) => n.toLowerCase().endsWith(".lcp")).sort();
    const packs: WorldPack[] = [];
    for (const name of names) {
      const bytes = new Uint8Array(await Bun.file(join(this.packsDir(), name)).arrayBuffer());
      packs.push({ name, bytes });
    }
    return packs;
  }

  async readSidecars(): Promise<WorldSidecar[]> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.sidecarsDir(), { withFileTypes: true });
    } catch {
      return []; // no sidecars/ dir — a world with no engine-logic sidecar packs
    }
    const names = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    const sidecars: WorldSidecar[] = [];
    for (const name of names) {
      const base = join(this.sidecarsDir(), name);
      const manifestFile = Bun.file(join(base, MANIFEST_FILE));
      if (!(await manifestFile.exists())) continue; // not a sidecar dir (no manifest) — skip, boot doesn't warn on this
      const files: SidecarFiles = {};
      files[MANIFEST_FILE] = await manifestFile.text();
      const overlayDir = join(base, OVERLAY_DIR);
      let overlayNames: string[] = [];
      try {
        overlayNames = (await readdir(overlayDir)).filter((n) => n.endsWith(".json")).sort();
      } catch {
        // no overlay/ dir — parseSidecar's own integrity check reports the empty-entries mismatch
      }
      for (const fname of overlayNames) {
        files[`${OVERLAY_DIR}/${fname}`] = await Bun.file(join(overlayDir, fname)).text();
      }
      sidecars.push({ name, files });
    }
    return sidecars;
  }

  async readCodex(): Promise<string | null> {
    // Raw text, not `readJson` — the parse is the validator's job, so a syntax error
    // reaches boot as a descriptive rejection rather than a thrown SyntaxError here.
    const file = Bun.file(this.codexPath());
    if (!(await file.exists())) return null; // no codex.json — a world with no campaign codex
    return file.text();
  }

  async listScenes(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.scenesDir());
    } catch {
      return []; // no scenes/ dir yet — a world with no saved terrain presets
    }
    return entries
      .filter((n) => n.endsWith(".json"))
      .map((n) => n.slice(0, -".json".length))
      .sort();
  }

  async readScene(name: string): Promise<ScenePreset | null> {
    return this.readJson<ScenePreset>(this.scenePath(name));
  }

  async writeScene(scene: ScenePreset): Promise<void> {
    await mkdir(this.scenesDir(), { recursive: true });
    await this.writeJson(this.scenePath(scene.name), scene);
  }

  async deleteScene(name: string): Promise<boolean> {
    const path = this.scenePath(name);
    if (!(await Bun.file(path).exists())) return false;
    await rm(path);
    return true;
  }

  async appendFeedEntry(entry: FeedEntry): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // Newline-delimited JSON, append-only (mirrors `appendEncounterLog`): read-modify-append
    // so the feed grows the way the in-memory tail does. No O(1) append on Bun.file; for a
    // game-scale chat log a rewrite-on-append is fine at this store's no-hardening bar.
    const line = JSON.stringify(entry) + "\n";
    const path = this.feedPath();
    const existing = Bun.file(path);
    const prefix = (await existing.exists()) ? await existing.text() : "";
    await Bun.write(path, prefix + line);
  }

  private clientErrorsPath(): string {
    return join(this.dir, "client-errors.jsonl");
  }

  async appendClientError(record: ClientErrorRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // A TRUE append (`appendFile`), unlike `appendFeedEntry`'s read-modify-rewrite. The feed
    // can afford the rewrite because it's chat-scale and bounded by a session; a crash log is
    // written by a *loop* — a component throwing every render can produce thousands of entries
    // — and rewriting the whole file per entry there is quadratic exactly when the app is
    // already on fire.
    await appendFile(this.clientErrorsPath(), JSON.stringify(record) + "\n", "utf8");
  }

  async readClientErrors(limit: number): Promise<ClientErrorRecord[]> {
    if (limit <= 0) return [];
    const file = Bun.file(this.clientErrorsPath());
    if (!(await file.exists())) return [];
    const out: ClientErrorRecord[] = [];
    for (const line of (await file.text()).split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      // One corrupt line (a torn write, a hand-edit) must not blind the whole log — skip it
      // and keep reading. This is the file most likely to be read while something is wrong.
      const record = parseJson<ClientErrorRecord>(trimmed);
      if (record.ok) out.push(record.value);
    }
    return out.slice(-limit);
  }

  async readFeedTail(limit: number): Promise<FeedEntry[]> {
    if (limit <= 0) return [];
    const file = Bun.file(this.feedPath());
    if (!(await file.exists())) return [];
    const text = await file.text();
    const out: FeedEntry[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      out.push(JSON.parse(trimmed) as FeedEntry);
    }
    return out.slice(-limit);
  }

  async deleteEncounter(id: string): Promise<boolean> {
    const snap = this.snapshotPath(id);
    const log = this.logPath(id);
    const hadSnap = await Bun.file(snap).exists();
    const hadLog = await Bun.file(log).exists();
    if (hadSnap) await rm(snap);
    if (hadLog) await rm(log);
    return hadSnap || hadLog;
  }
}
