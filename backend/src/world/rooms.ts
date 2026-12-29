/**
 * `WorldRooms` — the **boot/rehydrate path**. Reads a {@link WorldStore} and constructs all
 * of a server's authoritative rooms from it, each wired with a write-through persistence
 * hook so every subsequent command flushes back to the same folder (ack-after-write).
 *
 * This is the "persistence wires in at construction" seam the Game registry's docstring
 * names: a server with a world folder builds its `GameRegistry`, `RosterRoom`, and
 * per-encounter `EncounterRoom`s from {@link WorldRooms.boot} instead of the memory-only
 * singletons. Boot reads the folder; the rooms write it back. **The undo stacks are NOT
 * persisted** (memory-only, reset on reboot): a rehydrated room starts with empty undo/redo
 * but the exact durable raw state (and, for encounters, the full forward log) it had at
 * shutdown.
 *
 * **Naming — `session.json` holds the `Game` (deliberate).** The on-disk file is
 * `session.json` even though the object it holds is `GameState`; the durable object is
 * `Game`, never `Session`. The in-memory symbol stays `Game*`; only the file is
 * `session.json`, so the world folder and a hand-editing GM agree on the path. (Renaming
 * the file to `game.json` would be a one-line change in `store.ts` + the fixtures.)
 */
import {
  GameRegistry,
  assignmentsByEncounter,
  captureControlAssignments,
  emptyCodex,
  emptyEncounter,
  emptyRoster,
  loadEncounter,
  migrate,
  migrateGame,
  parseCodexFile,
  type CodexContent,
  type ActorRole,
  type CapturedControlAssignment,
  type CapturedRoom,
  type CapturedWorld,
  type EncounterState,
} from "@lancer-vtt/domain";
import { FEED_TAIL_CAP, type EncounterSummary, type GridMode, type StaleWorldSidecar, type WorldSidecarLoadEntry, type WorldSidecarLoadReport } from "@lancer-vtt/shared";
import { Compendium, loadCoreCompendium, parsePack, zipToRawPack, type Pack } from "@lancer-vtt/compendium";
import {
  randomDiceSource,
  SEED_OVERLAY,
  parseSidecar,
  partitionSidecarContent,
  loadSidecarChain,
  mergeOverlays,
  type DiceSource,
  type LoadedOverlay,
  type ParsedSidecar,
  type MoveCheckpointConsumer,
} from "@lancer-vtt/rules";
import { RosterRoom } from "../rosterRoom";
import { EncounterRoom, type EncounterFeedBridge } from "../encounterRoom";
import { GameRoom, type ControlAssignmentIO, type RoomLifecycleIO, type WorldLifecycleIO } from "../gameRoom";
import { hashPassword, verifyPassword } from "../passwords";
import type { WorldStore, WorldPack, WorldSidecar } from "./store";

/**
 * Named arguments for the {@link WorldRooms} constructor — the fully-rehydrated set of a
 * server's rooms, built from a world folder and write-through-wired back to it. The
 * `encounters` map holds one already-loaded `EncounterRoom` per persisted encounter id (a
 * joining client resolves its room from here, or {@link WorldRooms.resolveEncounter} creates
 * a fresh persisted one on first reference).
 */
export type WorldRoomsArgs = {
  store: WorldStore;
  games: GameRegistry;
  game: GameRoom;
  roster: RosterRoom;
  encounters: Map<string, EncounterRoom>;
  compendium: Compendium;
  diceFor: (encounterId: string) => DiceSource;
  /** The ownership-gate role resolver, threaded into fresh encounter rooms. */
  roleOf: (actorId: string) => ActorRole;
  /**
   * The GM-supplied content packs read from `<world>/packs/`. Validated once at boot,
   * merged into {@link compendium}, and served to each client on join via the pack
   * channel. Empty when the world has no `packs/` dir (the absence-UX path).
   */
  packs: WorldPack[];
  /**
   * The world's raw sidecar packs, each already run through
   * `parseSidecar`/`requireSidecarContent` at boot and kept ONLY if it validated — the exact
   * subset folded into {@link overlay} below, in the same order. Served
   * to each client over the sidecar channel so it can rebuild the identical merged overlay
   * client-side (mirrors {@link packs}' pack-bytes channel). Empty when the world has no
   * `sidecars/` dir or every sidecar failed validation.
   */
  sidecars: WorldSidecar[];
  /**
   * The additive count of sidecar-contributed ACCEPTED overlay entries across every sidecar
   * that survived the pack-level gate — summed at boot from the same loop that builds
   * {@link sidecars}/{@link overlay}. Deliberately entry-count, not
   * `sidecars.length`/`sidecarFiles().length`: a sidecar that loads "successfully" but has
   * every entry schema-rejected must still read as zero here. `index.ts` reads this to decide
   * whether the world booted with zero real sidecar content (the sidecarless-boot backstop).
   */
  sidecarAcceptedEntryCount: number;
  /**
   * The world's whole sidecar-load outcome (`decisions/0135`'s 2026-09-03 amendment) —
   * per-sidecar accepted count + the two per-entry reject buckets (schema-rejected,
   * unresolvable) plus the pack-level `dropped` bucket. `acceptedEntryCount` here is the SAME
   * number as {@link sidecarAcceptedEntryCount} above; the report explains it rather than
   * replacing it. Served additively over `GET /api/world/sidecars` as `load`
   * ({@link import("@lancer-vtt/shared").WorldSidecarsResponse.load}) and read by
   * `lvtt world sidecars`.
   */
  sidecarLoadReport: WorldSidecarLoadReport;
  /**
   * The world's **loaded action overlay**: the engine's intrinsic
   * {@link SEED_OVERLAY} merged with every world sidecar
   * pack read from `<world>/sidecars/*`, sidecar entries winning on an id clash.
   * Validated once at boot (missing-content gate) and threaded into every
   * `EncounterRoom` this class constructs, replacing the room constructor's bare
   * `SEED_OVERLAY` default — the merged overlay IS the room's overlay on the
   * world-boot path (no dual-path fallback).
   */
  overlay: LoadedOverlay;
  /**
   * The world's **campaign codex content**, read from `<world>/codex.json` and validated
   * once at boot. Empty when the world has no codex file. Served to clients over REST
   * ({@link import("@lancer-vtt/shared").WORLD_CODEX_PATH}); the *reveal* state travels
   * separately, inside the projected `PublicGameState`.
   */
  codex: CodexContent;
  /** The encounter → game feed bridge, threaded into every encounter room. */
  feed: EncounterFeedBridge;
  /**
   * The **movement checkpoint-consumer list** — mirrors {@link overlay}'s injection shape
   * exactly: `undefined` ⇒ every constructed `EncounterRoom` falls back to its own default
   * ({@link import("@lancer-vtt/rules").MOVE_CHECKPOINT_CONSUMERS}, empty). An integration
   * test threads a synthetic consumer list through this SAME seam a real consumer (Overwatch)
   * uses, so a real-CLI-over-real-ws proof can drive the halt/round-trip loop without any real
   * content existing.
   */
  moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];
}

/**
 * Build the **server-side encounter → game bridge**: resolutions
 * + command activity on `/ws/encounter` thread into the durable `/ws/game` feed via the
 * {@link GameRoom}'s append path, and cross-actor decisions/teardowns thread into the ephemeral
 * `game_decision`/`game_decision_resolved` broadcast via {@link GameRoom.broadcastDecision}/
 * {@link GameRoom.broadcastDecisionResolved} — the SAME routing shape `game_fx`/`game_fx_event`
 * already uses (`targetSockets`), just invoked from the encounter side instead of a GM directive.
 * Fire-and-forget — a feed append or decision broadcast that fails is logged, never thrown into
 * the resolution/apply path that called it. The bridge locus is server-side, for client +
 * persistence consistency (see ARCHITECTURE.md "The chat & activity feed").
 */
function feedBridge(game: GameRoom): EncounterFeedBridge {
  return {
    resolution: (r) =>
      void game.emitResolution(r).catch((e) => console.warn("encounter→feed: resolution bridge failed", e)),
    command: (c) =>
      void game.emitCommandActivity(c).catch((e) => console.warn("encounter→feed: command bridge failed", e)),
    undo: (u) => void game.emitUndo(u).catch((e) => console.warn("encounter→feed: undo bridge failed", e)),
    combatOver: (c) => void game.followCombatOver(c).catch((e) => console.warn("encounter→game: table scene follow failed", e)),
    decision: (d, target) => {
      try {
        game.broadcastDecision(d, target);
      } catch (e) {
        console.warn("encounter→game: decision card bridge failed", e);
      }
    },
    decisionResolved: (promptId, target) => {
      try {
        game.broadcastDecisionResolved(promptId, target);
      } catch (e) {
        console.warn("encounter→game: decision-resolved bridge failed", e);
      }
    },
    // The durable outcome line for a resolved decision — an ordinary `system` feed append
    // (`event: "decision"`), persisted + broadcast like any other feed entry. The encounter
    // room has already applied the fog rule (suppressed decisions never reach this).
    decisionOutcome: (o) =>
      void game
        .emitSystemEvent({ event: "decision", text: o.text, ...(o.slotId !== undefined ? { slotId: o.slotId } : {}) })
        .catch((e) => console.warn("encounter→feed: decision outcome bridge failed", e)),
  };
}

export class WorldRooms {
  readonly store: WorldStore;
  readonly games: GameRegistry;
  readonly game: GameRoom;
  readonly roster: RosterRoom;
  private readonly encounters: Map<string, EncounterRoom>;
  private readonly compendium: Compendium;
  private readonly diceFor: (encounterId: string) => DiceSource;
  private readonly roleOf: (actorId: string) => ActorRole;
  readonly packs: WorldPack[];
  /** The world's raw, validated sidecar packs — see {@link WorldRoomsArgs.sidecars}. */
  readonly sidecars: WorldSidecar[];
  /** The additive accepted-sidecar-entry count — see {@link WorldRoomsArgs.sidecarAcceptedEntryCount}. */
  readonly sidecarAcceptedEntryCount: number;
  /** The world's whole sidecar-load outcome — see {@link WorldRoomsArgs.sidecarLoadReport}. */
  readonly sidecarLoadReport: WorldSidecarLoadReport;
  /** The world's loaded action overlay — see {@link WorldRoomsArgs.overlay}. */
  private readonly overlay: LoadedOverlay;
  /** The world's validated campaign codex content — see {@link WorldRoomsArgs.codex}. */
  private readonly codex: CodexContent;
  /** The encounter → game feed bridge, threaded into rooms created after boot. */
  private readonly feed: EncounterFeedBridge;
  /** The movement checkpoint-consumer list — see {@link WorldRoomsArgs.moveCheckpointConsumers}. */
  private readonly moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];

  constructor(args: WorldRoomsArgs) {
    this.store = args.store;
    this.games = args.games;
    this.game = args.game;
    this.roster = args.roster;
    this.encounters = args.encounters;
    this.compendium = args.compendium;
    this.diceFor = args.diceFor;
    this.roleOf = args.roleOf;
    this.packs = args.packs;
    this.sidecars = args.sidecars;
    this.sidecarAcceptedEntryCount = args.sidecarAcceptedEntryCount;
    this.sidecarLoadReport = args.sidecarLoadReport;
    this.overlay = args.overlay;
    this.codex = args.codex;
    this.feed = args.feed;
    this.moveCheckpointConsumers = args.moveCheckpointConsumers;
  }

  /**
   * The raw bytes the server→client pack channel serves on join: each GM-supplied
   * pack's filename + `.lcp` bytes, already validated at boot. The client merges
   * these **transiently** into its live Compendium — never IndexedDB.
   */
  packBytes(): WorldPack[] {
    return this.packs;
  }

  /**
   * The raw sidecar files the server→client sidecar channel serves on join: each validated
   * world sidecar's name + its manifest/overlay files, unparsed — the client runs the SAME
   * `parseSidecar`/`loadSidecarChain`/`mergeOverlays`
   * pipeline this class ran at boot (see {@link overlay}) to rebuild the identical merged overlay,
   * so a granted row's client-derived `resolvable` matches what the server will accept.
   *
   * **Neither a per-entry schema rejection NOR a per-entry unresolvable-content skip strips
   * that entry's file out of what's served here — the bytes are served byte-identical to what
   * boot itself parsed, rejected AND unresolvable entries included.** This is deliberate, not
   * an oversight: if the server "helpfully" removed a rejected/unresolvable entry's
   * `overlay/*.json` file but left the manifest still declaring that id, the BROWSER's own
   * manifest-integrity cross-check (the same one `parseSidecar` runs server-side — see its
   * doc comment) would see a declared id with no backing file and THROW `"manifest declares
   * entry … but no overlay/ file provides it"` — turning one server-side per-entry
   * skip into a total whole-pack failure at the wire, on the client. Serving the untouched
   * bytes lets the browser run the identical `parseSidecar` parse over the identical input and
   * reach the identical schema-accept/reject verdict by construction — same accepted
   * `entries`, same `rejected` list, no special-casing needed on either side. The browser does
   * NOT re-run the content gate at all (`partitionSidecarContent` is server/CLI-only — see
   * `frontend/src/lib/compendium.ts`'s comment block), so an unresolvable entry merges into the
   * browser's overlay inert (D8, `decisions/0135`'s 2026-09-03 amendment) rather than being
   * filtered client-side. Pinned by `sidecarRuntimeLoading.integration.test.ts`'s per-entry
   * describe blocks.
   */
  sidecarFiles(): WorldSidecar[] {
    return this.sidecars;
  }

  /**
   * The world's campaign codex **content** the REST channel serves (mirrors
   * {@link packBytes}): every authored entry and its facts, already validated at boot.
   * A world with no `codex.json` serves an empty entry list.
   *
   * **The whole codex, unconditionally — one audience, no reveal state.** The codex is a
   * plain read-only browser over whatever is in `<world>/codex.json`; issuing a new
   * record to the table is an edit to that file, not a runtime distinction.
   */
  codexContent(): CodexContent {
    return this.codex;
  }

  /**
   * Read the whole world folder and construct every room from it, wiring each a
   * write-through hook back to the same store. A fresh/empty folder yields the
   * default empty rooms (a single fresh Game, an empty roster, no encounters) —
   * the rooms then *create* the folder on their first write.
   */
  static async boot(
    store: WorldStore,
    opts: {
      compendium?: Compendium;
      diceFor?: (encounterId: string) => DiceSource;
      /** The GM operator/host key the Game room authenticates a `hostKey` hello against. */
      hostKey?: string;
      /** Dice source for the Game room's `/roll`; defaults to live random. Tests inject a scripted source. */
      gameDice?: DiceSource;
      /** The movement checkpoint-consumer list — see {@link WorldRoomsArgs.moveCheckpointConsumers}. Tests inject a synthetic list; production leaves this unset. */
      moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];
      /**
       * The world folder's path, for **diagnostics only** — it names the offending file in
       * the codex fail-to-boot message, the same way `sidecarlessBootError` takes the dir
       * so an operator knows which world came up wrong. Never used to read anything (that
       * is the store's job); a caller with no path leaves it unset and the message says
       * `<world>` instead.
       */
      worldDir?: string;
      /**
       * World sidecar copies that differ from the repo's authored packs, found by the entrypoint's
       * `staleWorldSidecars` before boot. Carried into {@link sidecarLoadReport} so the GM sees them.
       */
      staleSidecars?: StaleWorldSidecar[];
    } = {},
  ): Promise<WorldRooms> {
    const diceFor = opts.diceFor ?? (() => randomDiceSource());
    const hostKey = opts.hostKey ?? "gm";
    const moveCheckpointConsumers = opts.moveCheckpointConsumers;

    // ── GM content packs (<world>/packs/*.lcp) ───────────────────────────────
    // Read every GM-supplied pack and validate each ONCE here, via `parsePack`, so a broken
    // GM pack fails loudly in the server log rather than per-client. A pack that fails to
    // parse is logged and skipped — a single broken `.lcp` never takes down boot. The packs
    // that DO parse are both merged into the server compendium and served to clients.
    const packs = await store.readPacks();
    const validPacks: Pack[] = [];
    const servedPacks: WorldPack[] = [];
    for (const p of packs) {
      try {
        validPacks.push(parsePack(zipToRawPack(p.bytes)));
        servedPacks.push(p);
      } catch (err) {
        console.error(
          `lancer-vtt: world pack "${p.name}" failed to load and was skipped:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    // The caller may inject a fixed compendium (tests); otherwise build base packs +
    // the validated GM packs (later-pack-wins, so a GM pack overrides core on a clash).
    const compendium = opts.compendium ?? loadCoreCompendium(validPacks);

    // ── World sidecar packs (<world>/sidecars/*/) ────────────────────────────
    // Parse + content-partition every world sidecar against the just-built `compendium`.
    // Three failure granularities now, two of them per-entry and deliberately NOT unified with
    // the third:
    //   - A per-ENTRY schema rejection (`parsed.rejected`) is logged individually below and its
    //     sibling entries still load — one malformed entry must not blank the other N-1.
    //   - A per-ENTRY content miss (`partitionSidecarContent`'s `unresolvable` — an id no loaded
    //     pack provides) is likewise logged individually and skipped; its siblings still load.
    //     This is `decisions/0135`'s 2026-09-03 amendment: an unresolvable id is a fact about
    //     ONE entity, the same as a schema rejection, not a reason to drop the whole sidecar (the
    //     `npc-features-fielded-roster` incident this amendment fixes: one `npcf_*` id with no
    //     NPC `.lcp` installed used to drop all 136 entries and trip the sidecarless-boot
    //     backstop). Both per-entry buckets look wrong next to the `.lcp` pack loop above (and
    //     this same loop's own pack-level catch immediately below) — that asymmetry is
    //     deliberate, not a bug to "fix" into matching.
    //   - A pack-level structural failure (bad manifest, a stray file, a manifest/overlay id
    //     mismatch, a format-version mismatch — all still thrown by `parseSidecar`) still drops
    //     the WHOLE sidecar via the `catch` below, into `droppedSidecars` — that isn't a
    //     per-entry fact and has no sane partial recovery. A sidecar dir missing its manifest was
    //     already filtered out by `store.readSidecars()`.
    const worldSidecars = await store.readSidecars();
    const parsedSidecars: ParsedSidecar[] = [];
    // The subset of `worldSidecars` that actually validated — served to clients over the sidecar
    // channel (`sidecarFiles()`) so they can rebuild the SAME merged overlay client-side. Mirrors
    // `servedPacks` above: a pack-level failure drops the sidecar from BOTH the server's own
    // overlay and the channel. Neither per-entry bucket drops the sidecar here — see above.
    const servedSidecars: WorldSidecar[] = [];
    // The additive count of sidecar-contributed ACCEPTED overlay entries — summed across every
    // sidecar that survived the pack-level gate below, of ONLY the
    // per-entry-accepted, per-entry-resolved entries (never `worldSidecars.length`/
    // `sidecarFiles().length`, which count bytes-served, not accepted content — a fully-rejected
    // sidecar still serves its bytes and must NOT count here). Additive, not the post-merge
    // deduped key count: this is a boot-time "did anything real load" signal, not an inventory.
    // `index.ts` reads this via `sidecarAcceptedEntryCount` to decide whether to hard-exit on a
    // content-less world; it equals the sum of `sidecarLoadReport.sidecars[].accepted`.
    let sidecarAcceptedEntryCount = 0;
    const sidecarLoadEntries: WorldSidecarLoadEntry[] = [];
    const droppedSidecars: { name: string; reason: string }[] = [];
    for (const sc of worldSidecars) {
      try {
        const parsed = parseSidecar(sc.files);
        // Per-entry schema rejections: log each individually by id + reason and carry on —
        // `parsed.entries` already excludes them, so the surviving entries load normally below.
        // Do NOT reach for the whole-sidecar skip here: a rejected entry is a fact about ONE
        // entity, not the pack.
        for (const rejection of parsed.rejected) {
          console.error(
            `lancer-vtt: world sidecar "${sc.name}" entry "${rejection.id}" failed the schema gate and was skipped: ${rejection.reason}`,
          );
        }
        // Per-entry content misses: partition rather than throw (`requireSidecarContent` is the
        // authoring-time throwing gate; the boot rail is tolerant per `decisions/0135`'s
        // amendment — "a world is not a pack"). Log each skip individually, same shape as the
        // schema-rejection log above, and carry the RESOLVED subset forward.
        const { resolved, unresolvable } = partitionSidecarContent(parsed.entries, compendium);
        for (const miss of unresolvable) {
          console.error(
            `lancer-vtt: world sidecar "${sc.name}" entry "${miss.id}" references content no loaded pack provides and was skipped: ${miss.reason}`,
          );
        }
        const total = parsed.entries.length + parsed.rejected.length;
        console.error(
          `lancer-vtt: world sidecar "${sc.name}": ${resolved.length} of ${total} entries accepted ` +
            `(${unresolvable.length} unresolvable, ${parsed.rejected.length} schema-rejected)`,
        );
        parsedSidecars.push({ ...parsed, entries: resolved });
        servedSidecars.push(sc);
        sidecarAcceptedEntryCount += resolved.length;
        sidecarLoadEntries.push({
          name: sc.name,
          accepted: resolved.length,
          rejected: parsed.rejected.map((r) => ({ id: r.id, reason: r.reason })),
          unresolvable: unresolvable.map((u) => ({ id: u.id, reason: u.reason })),
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error(`lancer-vtt: world sidecar "${sc.name}" failed to load and was skipped:`, reason);
        droppedSidecars.push({ name: sc.name, reason });
      }
    }
    const sidecarLoadReport: WorldSidecarLoadReport = {
      acceptedEntryCount: sidecarAcceptedEntryCount,
      sidecars: sidecarLoadEntries,
      dropped: droppedSidecars,
      stale: opts.staleSidecars ?? [],
    };
    // The room's loaded overlay: engine intrinsics (`SEED_OVERLAY`) merged with every
    // loaded sidecar, sidecar entries winning on an id clash (`mergeOverlays`,
    // last-argument-wins). NOTE: `SEED_OVERLAY` carries BOTH intrinsics AND an
    // un-migrated LCP-content half (Power Knuckles, Concussion Missiles, …), so this
    // merge is not a no-op.
    const overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain(parsedSidecars));

    // ── Campaign codex content (<world>/codex.json) ──────────────────────────
    // Read + validate the codex ONCE here, and take a DIFFERENT posture from the pack
    // loop above on purpose:
    //   - ABSENT is silently fine. Most worlds have no codex, every existing test has
    //     none, and a world with no campaign codex is a perfectly ordinary world.
    //   - PRESENT BUT BROKEN is a hard fail-to-boot. A `.lcp` is one of many and
    //     log-and-skip leaves the GM with working content; the codex is a single file
    //     the GM deliberately placed, so silently dropping it means every reveal at the
    //     table rejects for a reason nobody on either side of the screen can see. We
    //     refuse to boot instead, naming the file and the offending entry/fact.
    // Throwing (rather than returning an error string for `index.ts` to exit on, the way
    // `sidecarlessBootError` does) is deliberate: this wall SHOULD apply to every caller
    // that boots a world with a broken codex, including tests and the e2e harness, since
    // a broken file is always an authoring mistake. `resolveHostKey` is the same shape.
    // Run the persisted roster blob through `migrate()` on load — the reducer trusts that
    // every pilot carries the current schema's shape (skill/talent maps, the `licenses`
    // array), so a roster.json written under an older schemaVersion must be migrated forward
    // HERE before it reaches a room. (A null/garbage blob, or a missing file, migrates to an
    // empty roster.) Read before the codex: a lancer's codex entry names a roster pilot, and
    // an id naming none is dropped with a warning (`decisions/0205` point 8).
    const rosterFile = await store.readRoster();
    const rosterState = migrate(rosterFile?.state);
    const codexText = await store.readCodex();
    let codex = emptyCodex();
    if (codexText !== null) {
      const parsed = parseCodexFile(codexText, { pilotIds: new Set(Object.keys(rosterState.pilots)) });
      if (!parsed.ok) {
        throw new Error(
          `lancer-vtt: refusing to boot — the campaign codex "${opts.worldDir ?? "<world>"}/codex.json" is invalid: ${parsed.error}. ` +
            "Unlike a content pack (one of many, so a broken one is logged and skipped), the codex is a single " +
            "file you deliberately placed: booting without it would leave every GM reveal rejecting at the table " +
            "for a reason nobody can see. Fix the file (or remove it to boot with no codex at all) and restart. " +
            "The repo-versioned source is `codex/`; `codex/scripts/stage-into-world.sh` re-stages it.",
        );
      }
      codex = parsed.value;
    }

    // ── Game (session.json) ──────────────────────────────────────────────────
    const sessionFile = await store.readSession();
    // Load the persisted blob through the Game migrate rather than trusting it verbatim: a
    // session.json written by an older build would otherwise load with a new field
    // `undefined` despite the type saying otherwise. `migrateGame` version-stamps,
    // type-guards each field, defaults new ones (`savedRulings ?? {}`), and falls back to an
    // empty Game for garbage — which is also what keeps a hand-edited world folder (they are
    // hand-editable by design) from booting into a half-shaped GameState.
    const gameState = migrateGame(sessionFile?.state ?? null);
    // The chat & activity feed lives beside session.json in `feed.jsonl` — NOT in
    // GameState. Rehydrate the bounded tail at boot
    // (the join payload + broadcast buffer); the Game room appends through `store.appendFeedEntry`.
    const initialFeed = await store.readFeedTail(FEED_TAIL_CAP);
    // The registry-of-one holds the loaded GameHistory (undo stacks NOT persisted).
    const games = GameRegistry.fromState(gameState);
    // The Game room (login gate) wraps the same GameHistory, with the remembered
    // tokens rehydrated from session.json. Its persist hooks write the whole
    // session.json back (state + the current tokens) so a token survives a clean
    // restart. `persistTokens` receives the fresh map; `persistGame` reads the live
    // state — both write the same combined session.json blob.
    let game: GameRoom;
    const writeSession = (tokens?: Record<string, string>) =>
      store.writeSession({
        state: games.the().state,
        tokens: tokens ?? game.tokenSnapshot(),
      });
    game = new GameRoom({
      history: games.the(),
      hostKey,
      verifyPassword,
      hashPassword,
      tokens: sessionFile?.tokens ?? {},
      persistTokens: (tokens) => writeSession(tokens),
      persistGame: () => writeSession(),
      initialFeed,
      appendFeed: (entry) => store.appendFeedEntry(entry),
      diceSource: opts.gameDice,
    });

    // The ownership-gate role resolver: maps an actorId (a slot id) to its live slot
    // role off the durable GameState. Read off the registry-of-one so it always
    // reflects the current slots (a `set_slot_role` takes effect immediately).
    // Injected into the roster + encounter rooms so the server is the ownership
    // authority at every applyCommand chokepoint.
    //
    // **No empty-slots carve-out.** Identity is *always* a verified token: the
    // roster/encounter socket binds to a slot id `slotForToken` resolved, never an
    // un-slotted `"cli"` actor. The GM bootstraps a real `gm` slot via the host key
    // (`resolveOrBootstrapGmSlot`), so a fresh slot-less world is non-empty the moment
    // the GM logs in — `roleOf("gm")` resolves to `"gm"` off the real slot. Don't
    // reintroduce a "return `gm` while slots are empty" branch: by the time any
    // verified socket reaches a room, the slot it bound to exists in `slots`. An
    // actorId with no matching slot resolves to `undefined` (treated as a stray owning
    // nothing) — the gate's correct deny.
    const roleOf = (actorId: string): ActorRole => games.the().state.slots[actorId]?.role;

    // ── Roster (roster.json) ─────────────────────────────────────────────────
    // `rosterState` was read and migrated above, before the codex (whose `pilot` ids resolve
    // against it).
    const roster = new RosterRoom({
      compendium,
      initial: rosterState,
      persist: (state) => store.writeRoster({ state }),
      roleOf,
    });

    // The encounter → game feed bridge — closes over the just-built Game room's feed-append
    // path; threaded into every encounter room (boot-loaded + later-created).
    const feed = feedBridge(game);

    // ── Encounters (encounters/<id>.{json,log}) ──────────────────────────────
    const encounters = new Map<string, EncounterRoom>();
    for (const id of await store.listEncounters()) {
      const room = await buildEncounterRoom({ store, id, compendium, dice: diceFor(id), roleOf, feed, overlay, moveCheckpointConsumers });
      encounters.set(id, room);
    }

    // Wire the Game room's delete_room/restore_room I/O — a post-construction setter,
    // not a `game = new GameRoom({...})` constructor arg, because this closure needs
    // `feed` (which needs `game` itself) and `encounters` (built just above). See
    // `RoomLifecycleIO`'s docstring in `gameRoom.ts`.
    const roomIO = roomLifecycleIO({ store, compendium, diceFor, roleOf, feed, encounters, overlay, moveCheckpointConsumers });
    game.wireRoomLifecycle(roomIO);
    // Wire the Game room's reset_world/restore_world I/O — the world-scale sibling,
    // built on top of the SAME `roomIO` (one capture/drop/restore implementation for
    // both a single-room delete and a whole-world reset).
    game.wireWorldLifecycle(worldLifecycleIO({ roomIO, roster, encounters }));
    // Wire the Game room's remove_slot orphan-sweep I/O — the third seam beside the two
    // above, and the one that reads/writes INSIDE the rooms rather than creating and
    // destroying them.
    game.wireControlAssignments(controlAssignmentIO(encounters));
    // Wire the decision-card re-offer: a slot's reconnected `/ws/game` socket is re-sent every
    // card still open for it, from every encounter room's ledger (`connection-grace` 2.4).
    game.wireDecisionReoffer((slotId) => [...encounters.values()].flatMap((room) => room.outstandingCardsFor(slotId)));

    return new WorldRooms({
      store,
      games,
      game,
      roster,
      encounters,
      compendium,
      diceFor,
      roleOf,
      packs: servedPacks,
      sidecars: servedSidecars,
      sidecarAcceptedEntryCount,
      sidecarLoadReport,
      overlay,
      codex,
      feed,
      moveCheckpointConsumers,
    });
  }

  /**
   * Persist the durable Game (`session.json`) — the write-through for Game edits.
   * Writes the whole session.json (state + the Game room's remembered tokens) so a
   * direct Game edit doesn't drop the tokens the room is tracking.
   */
  async flushGame(): Promise<void> {
    await this.store.writeSession({
      state: this.games.the().state,
      tokens: this.game.tokenSnapshot(),
    });
  }

  /**
   * Resolve the encounter room for `id`, creating + persisting a fresh one on first
   * reference (mirrors the memory-only `EncounterRegistry.resolve`, but every room
   * here is write-through-wired). A newly-created room writes its first snapshot on
   * its first command.
   */
  resolveEncounter(id: string): EncounterRoom {
    let room = this.encounters.get(id);
    if (room === undefined) {
      room = buildFreshEncounterRoom({ store: this.store, id, compendium: this.compendium, dice: this.diceFor(id), roleOf: this.roleOf, feed: this.feed, overlay: this.overlay, moveCheckpointConsumers: this.moveCheckpointConsumers });
      this.encounters.set(id, room);
    }
    return room;
  }

  /** The loaded encounter ids (test/diagnostic read). */
  encounterIds(): string[] {
    return [...this.encounters.keys()].sort();
  }

  /**
   * Every encounter's library summary (id + name + grid mode), name-sorted — the
   * encounter-CRUD list. Read off the live rooms (boot preloads every on-disk encounter
   * into the map; `resolveEncounter`/`createEncounter` add the rest), so it reflects the
   * current authoritative name, not a stale snapshot.
   */
  encounterSummaries(): EncounterSummary[] {
    return [...this.encounters.values()]
      .map((r) => r.summary())
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Create a new encounter (encounter-CRUD): mint an id, seed an empty room with the given
   * name + grid mode, register it (so a same-session join resolves *this* room, not a fresh
   * blank one), and persist its snapshot (so a restart reloads it). Returns the new summary.
   */
  async createEncounter(name: string, gridMode: GridMode): Promise<EncounterSummary> {
    const id = crypto.randomUUID();
    const initial = emptyEncounter(id, name, gridMode);
    const room = new EncounterRoom({
      encounterId: id,
      compendium: this.compendium,
      initial,
      dice: this.diceFor(id),
      persist: encounterPersist(this.store, id),
      roleOf: this.roleOf,
      feed: this.feed,
      overlay: this.overlay,
      moveCheckpointConsumers: this.moveCheckpointConsumers,
    });
    this.encounters.set(id, room);
    await this.store.writeEncounterSnapshot(id, { state: initial });
    return room.summary();
  }

  /**
   * Delete an encounter (encounter-CRUD): drop the live room and remove its persisted
   * snapshot + log. Returns whether anything was removed. A client currently in the room
   * is not force-disconnected (v1 deletes encounters nobody's in).
   */
  async deleteEncounter(id: string): Promise<boolean> {
    const hadRoom = this.encounters.delete(id);
    const hadFiles = await this.store.deleteEncounter(id);
    return hadRoom || hadFiles;
  }

  /**
   * The server's live compendium (base packs + the validated GM world packs).
   * Test/diagnostic read — the rooms inject it as ctx; this exposes it so a test can
   * assert the GM packs merged (e.g. `count("npc_class") > 0`).
   */
  compendiumForTest(): Compendium {
    return this.compendium;
  }

  /**
   * The world's live loaded overlay (`SEED_OVERLAY` merged with every loaded sidecar
   * pack). Test/diagnostic read — mirrors {@link compendiumForTest} — so a
   * test can assert a world sidecar's entries merged (e.g. an authored id resolves via
   * `gatherActions` against this overlay) without re-deriving the merge itself.
   */
  overlayForTest(): LoadedOverlay {
    return this.overlay;
  }
}

/** The write-through hook an encounter room flushes through: snapshot + append-log. */
function encounterPersist(store: WorldStore, id: string) {
  return {
    snapshot: (state: import("@lancer-vtt/domain").EncounterState) =>
      store.writeEncounterSnapshot(id, { state }),
    appendLog: (entry: import("@lancer-vtt/domain").ForwardLogEntry) =>
      store.appendEncounterLog(id, entry),
  };
}

/**
 * Load one persisted encounter's state through {@link loadEncounter} — the v18 wall, then the
 * validate-and-stamp migrate — throwing a message that names the file when the wall refuses it.
 * The roster (`migrate`) and game (`migrateGame`) are loaded the same way in `boot`; without
 * this an encounter room would take the bytes verbatim and trust a shape nothing checked.
 *
 * **Exactly two call sites, on purpose** (`encounter-migrator-unwired` D3): the two paths that
 * read persisted bytes — {@link buildEncounterRoom} at boot and
 * {@link roomLifecycleIO}'s `captureAndDrop` for an id with no live room. `createEncounter`,
 * {@link buildFreshEncounterRoom} and `EncounterRegistry` all start from `emptyEncounter`, which
 * is already current; do not "complete" the wiring by adding them.
 *
 * Throwing at boot is deliberate, and is the codex's posture: a refused encounter aborts the
 * whole boot rather than being skipped, because a skipped id would be re-created EMPTY by
 * `resolveEncounter` on first reference and its first write would overwrite the refused file.
 *
 * Loading writes nothing (`encounter-migrator-unwired` D6): `encounterPersist` writes on
 * command, so a boot with no commands leaves every snapshot byte-unchanged. The first command
 * writes the stamped shape.
 */
function loadPersistedEncounter(id: string, state: unknown): EncounterState {
  const loaded = loadEncounter(state, id);
  if (!loaded.ok) {
    throw new Error(`lancer-vtt: refusing to load encounter "${id}" (encounters/${id}.json in the world folder): ${loaded.error}.`);
  }
  return loaded.value;
}

/** Named arguments for {@link buildEncounterRoom} / {@link buildFreshEncounterRoom}. */
type BuildEncounterRoomArgs = {
  store: WorldStore;
  id: string;
  compendium: Compendium;
  dice: DiceSource;
  roleOf: (actorId: string) => ActorRole;
  /** The encounter → game feed bridge. */
  feed: EncounterFeedBridge;
  /** The world's loaded overlay — see {@link WorldRoomsArgs.overlay}. */
  overlay: LoadedOverlay;
  /** The movement checkpoint-consumer list — see {@link WorldRoomsArgs.moveCheckpointConsumers}. */
  moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];
}

/** Build a write-through encounter room from the store's persisted snapshot + log. */
async function buildEncounterRoom(args: BuildEncounterRoomArgs): Promise<EncounterRoom> {
  const { store, id, compendium, dice, roleOf, feed, overlay, moveCheckpointConsumers } = args;
  const snap = await store.readEncounterSnapshot(id);
  const log = await store.readEncounterLog(id);
  // No snapshot (a log-only id) ⇒ `undefined` ⇒ EncounterRoom defaults to emptyEncounter(id, id).
  const initial = snap === null ? undefined : loadPersistedEncounter(id, snap.state);
  return new EncounterRoom({
    encounterId: id,
    compendium,
    initial,
    dice,
    persist: encounterPersist(store, id),
    initialLog: log,
    roleOf,
    feed,
    overlay,
    moveCheckpointConsumers,
  });
}

/** Named arguments for {@link roomLifecycleIO}. */
type RoomLifecycleIOArgs = {
  store: WorldStore;
  compendium: Compendium;
  diceFor: (encounterId: string) => DiceSource;
  roleOf: (actorId: string) => ActorRole;
  feed: EncounterFeedBridge;
  /** The SAME live `encounters` map `WorldRooms` holds — mutated in place, kept in sync. */
  encounters: Map<string, EncounterRoom>;
  /** The world's loaded overlay — see {@link WorldRoomsArgs.overlay}. */
  overlay: LoadedOverlay;
  /** The movement checkpoint-consumer list — see {@link WorldRoomsArgs.moveCheckpointConsumers}. */
  moveCheckpointConsumers?: readonly MoveCheckpointConsumer[];
}

/**
 * Build the {@link RoomLifecycleIO} the Game room's `delete_room`/`restore_room`
 * commands drive: capture-and-drop an encounter room (its
 * live state if it's loaded, else falling back to the store directly — an id that was
 * never referenced this boot still has a persisted snapshot), and the mirror-image
 * restore that recreates + re-persists it from a captured snapshot, wired with the same
 * `persist`/`roleOf`/`feed` every other encounter room gets so a restored room behaves
 * identically to one that was never deleted.
 */
function roomLifecycleIO(args: RoomLifecycleIOArgs): RoomLifecycleIO {
  const { store, compendium, diceFor, roleOf, feed, encounters, overlay, moveCheckpointConsumers } = args;
  return {
    async captureAndDrop(encounterId) {
      const room = encounters.get(encounterId);
      let captured: CapturedRoom;
      if (room !== undefined) {
        captured = { state: room.state, log: room.retainedLog() };
      } else {
        const snap = await store.readEncounterSnapshot(encounterId);
        if (snap === null) return null; // no live room AND no persisted snapshot — nothing to delete
        // Refused before anything is deleted, so a pre-v18 file survives a failed delete_room.
        captured = { state: loadPersistedEncounter(encounterId, snap.state), log: await store.readEncounterLog(encounterId) };
      }
      encounters.delete(encounterId);
      await store.deleteEncounter(encounterId);
      return captured;
    },
    async restore(encounterId, captured) {
      const room = new EncounterRoom({
        encounterId,
        compendium,
        initial: captured.state,
        dice: diceFor(encounterId),
        persist: encounterPersist(store, encounterId),
        initialLog: captured.log,
        roleOf,
        feed,
        overlay,
        moveCheckpointConsumers,
      });
      encounters.set(encounterId, room);
      await store.writeEncounterSnapshot(encounterId, { state: captured.state });
      // The snapshot alone is enough for a fast-boot reload; the log is the replay/audit
      // record — restore it too so a restored room's history is byte-identical
      // to the deleted one's, not just its current state.
      for (const entry of captured.log) await store.appendEncounterLog(encounterId, entry);
    },
  };
}

/**
 * Build the {@link ControlAssignmentIO} the Game room's `remove_slot` orphan sweep drives:
 * read every combatant in every loaded encounter room
 * that names a slot in either control field, and write assignments back one room at a time.
 *
 * Walking the live `encounters` map is complete coverage, not a shortcut: `WorldRooms.boot`
 * loads a room for **every** persisted encounter id up front, and `resolveEncounter` adds
 * each later-created one to the same map — so unlike {@link roomLifecycleIO}, which needs a
 * store fallback for an id nobody referenced this boot, there is no unloaded room to miss.
 */
function controlAssignmentIO(encounters: Map<string, EncounterRoom>): ControlAssignmentIO {
  return {
    capture(slotId) {
      const captured: CapturedControlAssignment[] = [];
      for (const [id, room] of [...encounters.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        captured.push(...captureControlAssignments(id, room.state, slotId));
      }
      return captured;
    },
    async write(actorId, assignments) {
      for (const [id, forRoom] of assignmentsByEncounter(assignments)) {
        const room = encounters.get(id);
        // A room deleted between capture and write has nothing left to sweep or restore.
        if (room === undefined) continue;
        await room.applyControlAssignments(actorId, forRoom);
      }
    },
  };
}

/** Named arguments for {@link worldLifecycleIO}. */
type WorldLifecycleIOArgs = {
  /** The already-built room-lifecycle I/O — reused per-id. */
  roomIO: RoomLifecycleIO;
  roster: RosterRoom;
  /** The SAME live `encounters` map `WorldRooms` holds — read to enumerate every room. */
  encounters: Map<string, EncounterRoom>;
}

/**
 * Build the {@link WorldLifecycleIO} the Game room's `reset_world`/`restore_world`
 * commands drive: capture-and-wipe the whole world (the
 * roster + every encounter room), and the mirror-image restore. Built entirely on top
 * of the already-built `roomIO` (one capture/drop/restore implementation, reused per
 * encounter id) plus the roster room's `snapshotForReset`/`replaceForReset` — no new
 * capture/drop/restore logic, just orchestration at world scale.
 */
function worldLifecycleIO(args: WorldLifecycleIOArgs): WorldLifecycleIO {
  const { roomIO, roster, encounters } = args;
  return {
    async captureAndWipe() {
      // Snapshot the roster BEFORE wiping it, and the id list BEFORE `captureAndDrop`
      // starts mutating `encounters` in place (id-sorted for a deterministic capture).
      const rosterSnapshot = roster.snapshotForReset();
      const ids = [...encounters.keys()].sort();
      const rooms: Record<string, CapturedRoom> = {};
      for (const id of ids) {
        const captured = await roomIO.captureAndDrop(id);
        // `captured` is only `null` for an id with neither a live room nor a persisted
        // snapshot — can't happen here (every id came off the live `encounters` map),
        // but the check keeps this honest rather than assuming an invariant elsewhere.
        if (captured !== null) rooms[id] = captured;
      }
      await roster.replaceForReset(emptyRoster());
      return { roster: rosterSnapshot, rooms };
    },
    async restore(captured: CapturedWorld) {
      await roster.replaceForReset(captured.roster);
      for (const [id, room] of Object.entries(captured.rooms)) {
        await roomIO.restore(id, room);
      }
    },
  };
}

/** Build a fresh (empty) write-through encounter room (first reference to a new id). */
function buildFreshEncounterRoom(args: BuildEncounterRoomArgs): EncounterRoom {
  const { store, id, compendium, dice, roleOf, feed, overlay, moveCheckpointConsumers } = args;
  return new EncounterRoom({
    encounterId: id,
    compendium,
    dice,
    persist: encounterPersist(store, id),
    initialLog: [],
    roleOf,
    feed,
    overlay,
    moveCheckpointConsumers,
  });
}
