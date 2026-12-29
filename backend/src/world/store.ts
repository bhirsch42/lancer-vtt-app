/**
 * `WorldStore` — the durable world-folder persistence seam.
 *
 * **One server = one game = one on-disk world folder.** A server boots from a world
 * directory and writes every authoritative state change back to it through-write,
 * so the whole world survives a restart with zero game-state loss within a clean
 * lifetime. The folder is **hand-editable and fixture-friendly** (plain JSON +
 * newline-delimited logs), which is what makes a hand-built fixture world load and
 * a per-domain round-trip provable in tests.
 *
 * **Seam, two impls.** Everything that touches the world goes through this narrow
 * interface so the boot/flush path is identical in production and under test:
 *   - {@link FsWorldStore} — the real filesystem impl (a directory of files).
 *   - {@link InMemoryWorldStore} — a Map-backed impl for tests/fixtures (no disk).
 *
 * **The world-folder layout** (per-domain files in a world dir):
 *
 *   <world>/
 *     session.json              the durable Game: slots, roles, password hash,
 *                               per-slot viewState (the filename is historical; it
 *                               holds the `Game` object — see the naming note in
 *                               `boot.ts`).
 *     roster.json               the build-time roster: pilots/mechs.
 *     encounters/<id>.json      a fast-boot snapshot of one encounter's raw state.
 *     encounters/<id>.log       that encounter's append-only forward-log
 *                               (newline-delimited JSON — the replay/audit record).
 *     packs/<name>.lcp          GM-supplied content packs (read-only).
 *     sidecars/<name>/          engine-logic sidecar packs — one subdirectory per
 *                               sidecar, each a
 *                               `manifest.json` + `overlay/<slug>.json` directory (the
 *                               on-disk shape `packages/rules/src/encounter/effects/
 *                               sidecar.ts` and `cli/src/sidecar.ts` already define/write).
 *                               A DEDICATED top-level dir, not folded into `packs/`:
 *                               a sidecar is a directory tree, not a single
 *                               `.lcp` archive — `packs/`'s discovery is a flat
 *                               `*.lcp`-suffix filename filter, and a sidecar has no
 *                               single-file form to filter for; keeping the two
 *                               namespaces apart also means a `packs/` GM content pack
 *                               and a `sidecars/` engine-logic pack can share a stem
 *                               without colliding). Read-only, like `packs/`.
 *     scenes/<name>.json        named terrain presets (the reusable map library — cell
 *                               terrain + edge walls + map radius).
 *     codex.json                the campaign codex — the authored entries
 *                               (people/places/factions/ships) and their facts, served to
 *                               every client whole: one audience, no reveal state. Issuing
 *                               a new record to the table is an edit to this file, made
 *                               from the CLI with agent assistance. Read-only, like
 *                               `packs/`: the server never writes it. **Absent is fine**
 *                               (a world with no codex boots silently); **present but
 *                               structurally broken is a hard fail-to-boot** (a dangling
 *                               `links`/`location` reference degrades instead — see
 *                               `validateCodexContent`), unlike one bad `.lcp` among many
 *                               — see `readCodex` below.
 *     feed.jsonl                the game-scoped chat & activity feed (append-only
 *                               newline-delimited `FeedEntry` log — chat / roll /
 *                               system. Separate from session.json: NOT game state, not a
 *                               command, not undoable).
 *     client-errors.jsonl       browser crash reports (append-only
 *                               newline-delimited `ClientErrorRecord`, each with its stack
 *                               already symbolicated). Diagnostics, NOT game state — never a
 *                               command, never undoable, never broadcast. A deliberate sibling
 *                               of `feed.jsonl` rather than an entry in it: the feed is game
 *                               content and `game_welcome` ships a tail of it to every client,
 *                               so crash reports there would land in players' UI.
 *
 * **What is NOT persisted:** the per-actor **undo stacks** are memory-only
 * (reset on reboot; nobody undoes last week's moves). The durable
 * blobs are the raw domain state + the encounter forward log; histories rehydrate
 * with empty undo/redo.
 *
 * **Durability bar:** plain write-through, **ack-after-write** (a room only
 * acks/broadcasts a command after its flush to the store resolves — zero-loss on a
 * *clean* restart). **No fsync/power-cut hardening** — "it's just a game". The store's
 * writes are ordinary `Bun.write`/Map sets.
 */
import type {
  GameState,
  RosterState,
  EncounterState,
  ForwardLogEntry,
  TerrainMap,
  EdgeMap,
} from "@lancer-vtt/domain";
import type { FeedEntry, ClientErrorReport } from "@lancer-vtt/shared";
import type { SidecarFiles } from "@lancer-vtt/rules";
import type { SymbolicatedFrame } from "../clientErrors/symbolicate";

/**
 * The serialized **session.json** blob — the durable Game. Just the
 * raw `GameState`; the per-actor undo stacks are deliberately NOT persisted
 * (memory-only). A flat wrapper (rather than the bare state) leaves room to add
 * sibling durable metadata later without a schema break and matches the
 * `{ state }`-shaped roster file the CLI already writes.
 */
export type SessionFile = {
  state: GameState;
  /**
   * The **remembered reclaim tokens**, keyed by
   * slot id → the opaque token string the server issued on that slot's first join.
   * A reconnecting client presents its token; the server matches it here, reclaims
   * the slot, and kicks any stale socket. Persisted alongside the Game so a token
   * survives a clean server restart — a reconnecting player shouldn't have to re-pick
   * their slot just because the server bounced. Tokens are random secrets, not game
   * state, and are stored in cleartext in this hand-editable file — the world folder is
   * trusted local state ("it's just a game"), and a GM can read/clear a token by hand to
   * revoke it. Optional so a `session.json` with no token map loads cleanly.
   */
  tokens?: Record<string, string>;
}

/** The serialized **roster.json** blob — the durable roster (pilots/mechs). Undo not persisted. */
export type RosterFile = {
  state: RosterState;
}

/** The serialized **encounters/<id>.json** snapshot — one encounter's raw state for fast boot. */
export type EncounterSnapshot = {
  state: EncounterState;
}

/**
 * One GM-supplied content pack read from `<world>/packs/` — delivery is a
 * server-seeded world pack. The GM drops their purchased
 * NPC `.lcp` into that subdir; the server reads the raw bytes here at boot and both
 * (a) merges it into the server-side {@link Compendium} and (b) serves the bytes to
 * each client on join. `name` is the archive's filename (for diagnostics + the
 * pack's `source` label); `bytes` is the raw `.lcp` ZIP content (already serializable
 * via the existing `PackLoadCommand`/`packLoadCommand` shape).
 *
 * **Never committed/redistributed**: the world's `packs/` dir holds the
 * GM's own paid copy and is gitignored. The in-repo fixtures stay test-only.
 */
export type WorldPack = {
  name: string;
  bytes: Uint8Array;
}

/**
 * One GM-supplied **engine-logic sidecar pack** read from `<world>/sidecars/<name>/`
 * — the on-disk directory shape
 * (`manifest.json` + `overlay/<slug>.json`) read back into the same in-memory
 * {@link SidecarFiles} shape `@lancer-vtt/rules`' `parseSidecar` consumes (mirrors
 * `cli/src/sidecar.ts`'s `readSidecarDir`, kept as a separate `fs`-touching read here
 * so `backend` doesn't need to depend on `@lancer-vtt/cli`). `name` is the subdirectory
 * name (for diagnostics); `files` is the raw manifest + overlay JSON text, unparsed —
 * the boot path runs it through `parseSidecar` + the missing-content gate, exactly how
 * `readPacks`' bytes run through `parsePack` in `rooms.ts`.
 */
export type WorldSidecar = {
  name: string;
  files: SidecarFiles;
}

/**
 * A named **terrain map preset** — a per-encounter terrain preset library, NOT a
 * standalone Scene entity. A preset is *just the
 * terrain layer* — the cell terrain + edge walls + the map radius — and carries no
 * combatants/turn/order, which is exactly what makes it reusable across encounters:
 * a GM saves a built battlefield, then loads it into any encounter (the load is the
 * one undoable `apply_terrain_map` command).
 *
 * Stored at `<world>/scenes/<name>.json` (plain, hand-editable JSON, same bar as
 * the rest of the world folder). `name` is the preset's library name (the filename
 * stem); the on-disk file holds the three terrain fields below.
 */
export type ScenePreset = {
  /** The preset's library name (matches its filename stem). */
  name: string;
  /** The whole-cell terrain layer (solid/difficult/sight/cover), sparse. */
  terrain: TerrainMap;
  /** The per-edge wall layer (movement/sight), sparse. */
  edges: EdgeMap;
  /** The map's bound radius (hex-disk around the origin) — the bound the *hex* grid modes use. */
  mapRadius: number;
  /**
   * The square grid's extent the preset was authored at (`2d-square` boards only).
   * **Additive/optional**: a preset without it loads leaving the target encounter's
   * extent untouched, exactly as every preset did before the field existed. See
   * `ScenePresetPayload` in `shared/` for the full rationale.
   */
  gridWidth?: number;
  gridHeight?: number;
}

/**
 * One browser crash as it lands in `client-errors.jsonl` — the client's raw report plus what
 * only the server can know or do: when it actually arrived, which build it came from, and the
 * stack resolved back to original source.
 *
 * `frames` is the **whole point of the record**. The raw `stack` is kept beside it for the
 * cases symbolication can't reach, but the frames are what survive: the sourcemap that
 * produced them is deleted by the next deploy (see `clientErrors/symbolicate.ts`), so a
 * record without them can never be improved after the fact.
 */
export type ClientErrorRecord = ClientErrorReport & {
  /** `Date.now()` when the server accepted the report — differs from `capturedAt` for a queued/offline report. */
  receivedAt: number;
  /** The deployed release the client was running, read from the `RELEASE` stamp when present. */
  release?: string;
  /** The symbolicated stack. Absent when the report carried no stack at all. */
  frames?: SymbolicatedFrame[];
};

/**
 * The narrow persistence surface a booting/running server needs. Per-domain
 * read/write, plus an encounter-id enumeration so boot can rehydrate every
 * encounter room without a manifest. All async (the FS impl is I/O); a `null`
 * read means "not present" (a fresh world — boot starts that domain empty).
 *
 * The forward-log write is **append**-shaped (`appendEncounterLog`) to mirror the
 * append-only `forwardLog` it persists — a new resolution appends one entry rather
 * than rewriting the whole file, so the on-disk log grows the way the in-memory one
 * does. `readEncounterLog` returns the whole log for replay/rehydrate.
 */
export type WorldStore = {
  /** Read the durable Game (`session.json`), or `null` if the world has none yet. */
  readSession(): Promise<SessionFile | null>;
  /** Write the durable Game through to the store (whole-blob, write-through). */
  writeSession(file: SessionFile): Promise<void>;

  /** Read the durable roster (`roster.json`), or `null` if absent. */
  readRoster(): Promise<RosterFile | null>;
  /** Write the durable roster through to the store. */
  writeRoster(file: RosterFile): Promise<void>;

  /** The ids of every encounter the world holds (those with a snapshot and/or a log). */
  listEncounters(): Promise<string[]>;
  /** Read one encounter's fast-boot snapshot (`encounters/<id>.json`), or `null` if absent. */
  readEncounterSnapshot(id: string): Promise<EncounterSnapshot | null>;
  /** Write one encounter's fast-boot snapshot through to the store. */
  writeEncounterSnapshot(id: string, snap: EncounterSnapshot): Promise<void>;
  /** Read one encounter's whole append-only forward log (`encounters/<id>.log`), `[]` if absent. */
  readEncounterLog(id: string): Promise<ForwardLogEntry[]>;
  /** Append one entry to an encounter's forward log (newline-delimited, append-only). */
  appendEncounterLog(id: string, entry: ForwardLogEntry): Promise<void>;
  /**
   * Delete one encounter's persisted snapshot **and** forward log. Returns whether anything
   * was removed (`false` if the id had neither). A currently-open in-memory room is not
   * force-closed by this — it just stops being persisted (v1 deletes encounters nobody's in).
   */
  deleteEncounter(id: string): Promise<boolean>;

  /**
   * Read every GM-supplied content pack in `<world>/packs/*.lcp`, sorted by filename
   * for a stable merge order. **Read-only** — the
   * server never writes packs (the GM drops them in by hand). An absent `packs/`
   * dir yields `[]` (a world with no GM packs — the absence-UX path), never an error.
   */
  readPacks(): Promise<WorldPack[]>;

  /**
   * Read every GM-supplied engine-logic sidecar pack in `<world>/sidecars/*`,
   * sorted by directory name for a stable merge order (mirrors {@link readPacks}'
   * later-wins ordering). **Read-only.** A subdirectory missing its `manifest.json` is
   * skipped here (not an error) — the caller (`WorldRooms.boot`) is the one that parses
   * + gates content and logs a loud per-sidecar warning on a genuine failure, exactly
   * how a broken `.lcp` is handled. An absent `sidecars/` dir yields `[]` (a world with
   * no sidecar packs — the absence-UX path `packs/`/`scenes/` already follow), never an
   * error.
   */
  readSidecars(): Promise<WorldSidecar[]>;

  /**
   * Read the campaign codex content file (`<world>/codex.json`) as **raw text**, or
   * `null` when the world has no codex (the absence-UX path `packs/`/`scenes/` follow).
   * **Read-only** — the server never writes the codex; the GM authors it (staged from
   * the repo-versioned `codex/` source).
   *
   * Text rather than parsed JSON, deliberately: the parse is a *rejection case* the pure
   * validator owns (`parseCodexFile` in `@lancer-vtt/domain`), so malformed JSON arrives
   * at the boot path on the same `Result` channel as a duplicate id instead of as a
   * thrown `SyntaxError` from in here. It also keeps `null` unambiguous — a file whose
   * whole content is the literal `null` is malformed, not absent, and this signature
   * cannot confuse the two.
   */
  readCodex(): Promise<string | null>;

  /**
   * The names of every saved terrain preset (`<world>/scenes/*.json`), sorted, the
   * filename stems. An absent `scenes/` dir yields `[]` (a world with no presets —
   * the absence-UX path the `packs/` reader follows), never an error.
   */
  listScenes(): Promise<string[]>;
  /** Read one saved terrain preset (`<world>/scenes/<name>.json`), or `null` if absent. */
  readScene(name: string): Promise<ScenePreset | null>;
  /** Write one terrain preset through to the store (write-through; creates `scenes/` lazily). */
  writeScene(scene: ScenePreset): Promise<void>;
  /** Delete a saved preset. Returns whether one was removed (`false` if it didn't exist). */
  deleteScene(name: string): Promise<boolean>;

  /**
   * Append one {@link FeedEntry} to the game-scoped feed (`feed.jsonl`, append-only,
   * newline-delimited). Mirrors
   * {@link appendEncounterLog}'s append shape: a new entry appends one line rather than
   * rewriting the whole feed. NOT game state — it lives beside `session.json`, never inside it.
   */
  appendFeedEntry(entry: FeedEntry): Promise<void>;
  /**
   * Read the bounded **tail** (last `limit` entries, oldest→newest) of the feed log, `[]` if
   * absent. The whole history is on disk; a joining client only loads this tail (the
   * `game_welcome.feed` payload). `limit <= 0` yields `[]`.
   */
  readFeedTail(limit: number): Promise<FeedEntry[]>;

  /**
   * Append one {@link ClientErrorRecord} to `client-errors.jsonl` (append-only,
   * newline-delimited). Diagnostics, not game state: nothing reads
   * this back into the running game, and no client is ever told about it.
   */
  appendClientError(record: ClientErrorRecord): Promise<void>;
  /**
   * Read the bounded **tail** (last `limit` records, oldest→newest) of the crash log, `[]` if
   * absent — the review surface (`lvtt errors`). `limit <= 0` yields `[]`.
   */
  readClientErrors(limit: number): Promise<ClientErrorRecord[]>;
}
