import { sitrepClearance } from "@lancer-vtt/rules";
import { type DamageType, type EdgeTerrain, type EncounterGround, type EncounterState, type MapgenClass, type MapgenOptions, type TileTypeId, ENCOUNTER_GROUNDS, MAPGEN_DEFAULT_TILES, isEncounterGround, mapgenTileProblem, type MapgenRegion, type MapgenStats, type TerrainCell, type TerrainMap, type TerrainProperties, CUSTOM_TILE, DEFAULT_HAZARD_TYPE, DEFAULT_MAPGEN, OPEN_GROUND_TILE, TERRAIN_TILES, TILE_TYPE_IDS, customTerrainCell, edgeMapKey, generateTerrain, gridExtent, isTileTypeId, terrainMechanicsRegions, terrainRegionLabel, type TerrainRegion, type TerrainRegionBasis, renderTerrainAscii, tileProperties, tileType, worldFor } from "@lancer-vtt/domain";
import { err, ok, parseJson, type Result } from "@lancer-vtt/shared";
import { parseEdgeKey, parseSquareKey } from "@lancer-vtt/space";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { resizeGrid, setEdge, setGround, setTerrain, applyTerrainMap } from "./encounter-commands";
import { EncounterSessionError } from "./encounter-session";
import { EXIT } from "./report";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { encodePng } from "./png";
import { renderMapImage, type MapImageSpec } from "./mapImage";
import { encounterMapImageSpec } from "./encounterMapImage";
import { need, needEnum } from "./argHelpers";
import { clearanceLine } from "./encounter-sitrep-verbs";
import { type EncCtx, cellArg, drive } from "./encounter-verb-context";

/** A property bag's tags, in the fixed order `terrain show` prints them (e.g. `difficult(2) cover:soft`). */
export function terrainPropertyTags(flags: TerrainProperties): string[] {
  const tags: string[] = [];
  if (flags.blocksMovement) tags.push("solid");
  if (flags.blocksFlight) tags.push("full-height");
  if (typeof flags.moveCost === "number" && flags.moveCost > 1) tags.push(`difficult(${flags.moveCost})`);
  if (flags.blocksSight) tags.push("blocks-sight");
  if (flags.cover && flags.cover !== "none") tags.push(`cover:${flags.cover}`);
  if (flags.dangerous) tags.push(`dangerous(${flags.hazard ?? DEFAULT_HAZARD_TYPE})`);
  return tags;
}

/**
 * One stored cell as `terrain show` prints it: a catalogue tile leads with its name and id
 * (`Thick brush [thick-brush]: difficult(2) cover:soft`); a custom cell prints its property
 * tags alone, exactly as every cell printed before tiles existed.
 */
function renderTerrainCell(entry: TerrainCell): string {
  const tags = terrainPropertyTags(tileProperties(entry)).join(" ") || "(none)";
  if (entry.tile === CUSTOM_TILE) return tags;
  return `${tileType(entry.tile)?.name ?? entry.tile} [${entry.tile}]: ${tags}`;
}

/**
 * Render the encounter's terrain map as human-readable lines (sparse — only the
 * cells that differ from open ground).
 */
export function renderTerrain(state: EncounterState): string {
  const cellEntries = Object.entries(state.terrain);
  const edgeEntries = Object.entries(state.edges);
  const lines: string[] = [];
  if (cellEntries.length === 0) lines.push("terrain: (empty — featureless field)");
  else {
    lines.push(`terrain: ${cellEntries.length} cell(s)`);
    for (const [key, entry] of cellEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`  (${key}) ${renderTerrainCell(entry)}`);
    }
  }
  if (edgeEntries.length > 0) {
    lines.push(`edges: ${edgeEntries.length} wall(s)`);
    for (const [key, flags] of edgeEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
      const [ka, kb] = parseEdgeKey(key);
      const tags: string[] = [];
      if (flags.blocksMovement) tags.push("solid");
      if (flags.blocksFlight) tags.push("full-height");
      if (flags.blocksSight) tags.push("blocks-sight");
      if (flags.cover && flags.cover !== "none") tags.push(`cover:${flags.cover}`);
      lines.push(`  (${ka})|(${kb}) ${tags.join(" ") || "(none)"}`);
    }
  }
  return lines.join("\n");
}

/** `terrain tiles`: the catalogue, one tile per line with its id, name and properties. */
export function renderTileCatalogue(): string {
  const lines = [`terrain tiles: ${TILE_TYPE_IDS.length}`];
  for (const id of TILE_TYPE_IDS) {
    const t = TERRAIN_TILES[id];
    const tags = terrainPropertyTags(t.properties).join(" ") || (id === OPEN_GROUND_TILE ? "(clears the cell)" : "(none)");
    lines.push(`  ${id.padEnd(16)} ${t.name}: ${tags}`);
  }
  return lines.join("\n");
}

/** One `terrain regions` record: a piece's label, size, bounding box and label cell. */
export type TerrainRegionRecord = { key: string; label: string; compact: string; cellCount: number; bbox: { x0: number; y0: number; x1: number; y1: number }; labelCell: string; cells: string[] };

/** A {@link TerrainRegion} as `terrain regions --json` reports it. */
export function terrainRegionRecord(r: TerrainRegion): TerrainRegionRecord {
  const cells = r.cells.map(parseSquareKey);
  const xs = cells.map((c) => c.x);
  const ys = cells.map((c) => c.y);
  return {
    key: r.key,
    label: terrainRegionLabel(r.properties),
    compact: terrainRegionLabel(r.properties, { compact: true }),
    cellCount: r.cells.length,
    bbox: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    labelCell: r.labelCell,
    cells: r.cells,
  };
}

/**
 * `terrain regions`: the terrain mechanics regions the board's overlay draws, one line per piece
 * (`DIFFICULT · SOFT COVER  3 cells  (3,0)..(5,0)  label (4,0)`).
 */
export function renderTerrainRegions(state: EncounterState, by: TerrainRegionBasis): string {
  const records = terrainMechanicsRegions(state.terrain, gridExtent(state), { by }).map(terrainRegionRecord);
  if (records.length === 0) return `terrain regions (by ${by}): none`;
  const width = Math.max(...records.map((r) => r.label.length));
  return [
    `terrain regions (by ${by}): ${records.length}`,
    ...records.map((r) => `  ${r.label.padEnd(width)}  ${r.cellCount} cell${r.cellCount === 1 ? "" : "s"}  (${r.bbox.x0},${r.bbox.y0})..(${r.bbox.x1},${r.bbox.y1})  label (${r.labelCell})`),
  ].join("\n");
}

/** The damage types a hazard cell's `--hazard` flag accepts (`@lancer-vtt/domain`'s `DamageType`). */
export const DAMAGE_TYPES = ["kinetic", "energy", "explosive", "burn", "heat", "variable"] as const;

/**
 * `terrain set|clear|show` — author/inspect the whole-cell terrain layer
 * (obstacles Increment A; `--dangerous`/`--hazard` are `dangerous-terrain`, Core
 * p.62). The CLI is the first driver: terrain must be drivable and validated from
 * here before any map-UI authoring.
 *
 *   terrain set --cell <q,r> --tile <id>
 *   terrain set --cell <q,r> [--solid] [--blocks-flight] [--difficult [n]] [--blocks-sight] [--cover soft|hard] [--dangerous [--hazard <type>]]
 *   terrain clear --cell <q,r>
 *   terrain tiles
 *   terrain regions [--by set|property]
 *   terrain show
 *
 * `--tile` paints a catalogue tile (`terrain tiles` lists them; `decisions/0185`). The
 * mechanic flags paint a **custom** cell carrying exactly those properties, so a script
 * written before tiles keeps its meaning; `--tile` and the flags are exclusive.
 * `set` is replace-semantics (the given tile becomes the cell's terrain wholesale).
 * The reducer normalizes/sparsifies; a rejected/empty set surfaces as the
 * unchanged authoritative state, the same discipline as the other verbs.
 * `--hazard` is meaningless without `--dangerous` and defaults to kinetic
 * (sparsified away at the default by the reducer, `DEFAULT_HAZARD_TYPE`).
 * `--blocks-flight` marks a **full-height** cell — solid even to a Flying mover, not
 * just pass-over. **Only meaningful
 * paired with `--solid`**: the reducer's sparsifier drops `blocksFlight` on any
 * cell that isn't also `blocksMovement: true` (a flight-only barrier has no 2D
 * physical reading), so `--blocks-flight` alone silently vanishes — this CLI
 * doesn't duplicate that validation, it just inherits the reducer's.
 */
export const vTerrain = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2] ?? "show";
  if (sub === "show") {
    return drive(ctx, null, (res) =>
      ctx.r.out(() => console.log(renderTerrain(res.state)), {
        ok: true,
        encounterId: res.encounterId,
        terrain: res.state.terrain,
        state: res.state,
      }),
    );
  }
  if (sub === "generate") return vTerrainGenerate(parsed, ctx);
  if (sub === "tiles") {
    // The catalogue is a code constant, so listing it needs no server.
    ctx.r.out(() => console.log(renderTileCatalogue()), {
      ok: true,
      tiles: TILE_TYPE_IDS.map((id) => ({ id, name: TERRAIN_TILES[id].name, properties: TERRAIN_TILES[id].properties, blurb: TERRAIN_TILES[id].blurb })),
    });
    return EXIT.ok;
  }
  if (sub === "regions") {
    const by = optionValue(parsed, "by") === undefined ? "set" : needEnum({ r: ctx.r, parsed, key: "by", verb: "terrain regions", allowed: ["set", "property"] as const });
    if (by === null) return EXIT.usage;
    return drive(ctx, null, (res) =>
      ctx.r.out(() => console.log(renderTerrainRegions(res.state, by)), {
        ok: true,
        encounterId: res.encounterId,
        by,
        regions: terrainMechanicsRegions(res.state.terrain, gridExtent(res.state), { by }).map(terrainRegionRecord),
      }),
    );
  }
  if (sub !== "set" && sub !== "clear") {
    return ctx.r.fail(`terrain: needs a sub-action "set", "clear", "generate", "tiles", "regions", or "show" (got "${sub}")`, EXIT.usage);
  }
  const cellRaw = need({ r: ctx.r, parsed, key: "cell", verb: `terrain ${sub}` });
  if (cellRaw === null) return EXIT.usage;

  let entry: TerrainCell = { tile: OPEN_GROUND_TILE };
  if (sub === "set") {
    const flags: TerrainProperties = {};
    if (hasFlag(parsed, "solid")) flags.blocksMovement = true;
    if (hasFlag(parsed, "blocks-flight")) flags.blocksFlight = true;
    if (hasFlag(parsed, "blocks-sight")) flags.blocksSight = true;
    if (hasFlag(parsed, "difficult") || optionValue(parsed, "difficult") !== undefined) {
      const raw = optionValue(parsed, "difficult");
      const n = raw === undefined ? 2 : Number(raw);
      if (!Number.isInteger(n) || n < 1) {
        return ctx.r.fail(`terrain set: --difficult must be an integer >= 1 (got "${raw}")`, EXIT.usage);
      }
      flags.moveCost = n;
    }
    const cover = optionValue(parsed, "cover");
    if (cover !== undefined) {
      if (cover !== "soft" && cover !== "hard" && cover !== "none") {
        return ctx.r.fail(`terrain set: --cover must be soft|hard|none (got "${cover}")`, EXIT.usage);
      }
      if (cover !== "none") flags.cover = cover;
    }
    if (hasFlag(parsed, "dangerous")) {
      flags.dangerous = true;
      const hazardRaw = optionValue(parsed, "hazard");
      if (hazardRaw !== undefined) {
        const hazard = needEnum({ r: ctx.r, parsed, key: "hazard", verb: "terrain set", allowed: DAMAGE_TYPES });
        if (hazard === null) return EXIT.usage;
        flags.hazard = hazard as DamageType;
      }
    }
    const tile = optionValue(parsed, "tile");
    if (tile !== undefined) {
      if (Object.keys(flags).length > 0) {
        return ctx.r.fail("terrain set: --tile paints a catalogue tile; don't combine it with mechanic flags (use the flags alone for a custom cell)", EXIT.usage);
      }
      if (!isTileTypeId(tile)) {
        return ctx.r.fail(`terrain set: unknown tile "${tile}" (known: ${TILE_TYPE_IDS.join(", ")}; \`terrain tiles\` lists them)`, EXIT.usage);
      }
      entry = { tile };
    } else if (Object.keys(flags).length === 0) {
      return ctx.r.fail("terrain set: no tile or flags given (use --tile <id>, or --solid/--blocks-flight/--difficult/--blocks-sight/--cover/--dangerous for a custom cell, or `terrain clear`)", EXIT.usage);
    } else {
      entry = customTerrainCell(flags);
    }
  }

  return drive(
    ctx,
    (actorId, state) => setTerrain(actorId, cellArg(state, cellRaw, `terrain ${sub} --cell`), entry),
    (res) =>
      ctx.r.out(() => console.log(`terrain ${sub} (${cellRaw})\n${renderTerrain(res.state)}`), {
        ok: true,
        cell: cellRaw,
        terrain: res.state.terrain,
        state: res.state,
        undoState: res.undoState,
      }),
  );
};

/** The knob keys a mapgen config file may set, all optional. */
export const MAPGEN_CONFIG_NUMBERS = [
  "width", "height", "difficult", "soft", "hard", "solid", "difficultCost",
  "rockScale", "vegScale", "marshScale", "octaves", "persistence",
] as const;

/**
 * Parse a `terrain generate --config` file into mapgen options.
 *
 * **Why a file at all.** Once a map has authored {@link MapgenRegion}s, its definition stops
 * being a handful of flags and becomes a *document* — a landing strip at these coordinates,
 * with these knobs, inside a wilderness with those. Flattening that onto a command line
 * would be unreadable and, worse, unkeepable: the artifact worth committing is the config,
 * and a map you cannot commit is a map you cannot reproduce.
 *
 * Everything here is boundary validation of untrusted JSON, so it is a `Result` and it is
 * deliberately strict about *shape* while leaving *ranges* to `generateTerrain` — one wall
 * for legality, checked in one place, rather than two that can drift apart. An unknown key
 * is rejected rather than ignored: in a hand-edited config a stray key is a typo
 * (`"softCover"` for `"soft"`), and silently generating the wrong map is the failure this
 * whole file exists to avoid.
 */
export function parseMapgenConfig(raw: unknown): Result<MapgenConfig, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return err("config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const known = new Set<string>([...MAPGEN_CONFIG_NUMBERS, "seed", "regions", "tiles", "ground"]);
  for (const key of Object.keys(obj)) {
    if (!known.has(key)) return err(`config: unknown key "${key}" (expected one of ${[...known].join(", ")})`);
  }

  const out: Record<string, unknown> = {};
  for (const key of MAPGEN_CONFIG_NUMBERS) {
    const v = obj[key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v)) return err(`config: "${key}" must be a number (got ${JSON.stringify(v)})`);
    out[key] = v;
  }
  if (obj.seed !== undefined) {
    if (typeof obj.seed !== "string") return err(`config: "seed" must be a string (got ${JSON.stringify(obj.seed)})`);
    out.seed = obj.seed;
  }

  if (obj.tiles !== undefined) {
    if (typeof obj.tiles !== "object" || obj.tiles === null || Array.isArray(obj.tiles)) return err('config: "tiles" must be an object of class → tile id');
    const tiles: Partial<Record<MapgenClass, TileTypeId>> = {};
    for (const [cls, tile] of Object.entries(obj.tiles as Record<string, unknown>)) {
      if (!(cls in MAPGEN_DEFAULT_TILES)) return err(`config: tiles has unknown class "${cls}" (expected one of ${Object.keys(MAPGEN_DEFAULT_TILES).join(", ")})`);
      if (typeof tile !== "string") return err(`config: tiles.${cls} must be a tile id string`);
      const problem = mapgenTileProblem(cls as MapgenClass, tile);
      if (problem) return err(`config: tiles.${cls}: ${problem}`);
      tiles[cls as MapgenClass] = tile as TileTypeId;
    }
    out.tiles = tiles;
  }
  if (obj.ground !== undefined) {
    if (typeof obj.ground !== "string" || !isEncounterGround(obj.ground)) {
      return err(`config: "ground" must be one of ${ENCOUNTER_GROUNDS.map((g) => g.value).join(", ")} (got ${JSON.stringify(obj.ground)})`);
    }
    out.ground = obj.ground;
  }

  if (obj.regions !== undefined) {
    if (!Array.isArray(obj.regions)) return err('config: "regions" must be an array');
    const regions: MapgenRegion[] = [];
    for (const [i, entry] of obj.regions.entries()) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return err(`config: regions[${i}] must be an object`);
      }
      const r = entry as Record<string, unknown>;
      const where = typeof r.id === "string" ? `region "${r.id}"` : `regions[${i}]`;
      if (typeof r.id !== "string" || r.id.length === 0) return err(`config: ${where} needs a non-empty string "id"`);
      const rect = r.rect;
      if (typeof rect !== "object" || rect === null || Array.isArray(rect)) return err(`config: ${where} needs a "rect" object`);
      const rectObj = rect as Record<string, unknown>;
      const parsedRect: Record<string, number> = {};
      for (const key of ["x", "y", "w", "h"] as const) {
        const v = rectObj[key];
        if (typeof v !== "number" || !Number.isFinite(v)) return err(`config: ${where} rect.${key} must be a number`);
        parsedRect[key] = v;
      }
      const region: MapgenRegion = { id: r.id, rect: parsedRect as MapgenRegion["rect"] };
      for (const key of ["difficult", "soft", "hard", "solid", "difficultCost"] as const) {
        const v = r[key];
        if (v === undefined) continue;
        if (typeof v !== "number" || !Number.isFinite(v)) return err(`config: ${where} "${key}" must be a number`);
        region[key] = v;
      }
      for (const key of Object.keys(r)) {
        if (!["id", "rect", "difficult", "soft", "hard", "solid", "difficultCost"].includes(key)) {
          return err(`config: ${where} has unknown key "${key}"`);
        }
      }
      regions.push(region);
    }
    out.regions = regions;
  }
  return ok(out as MapgenConfig);
}

/** A `terrain generate --config` file: mapgen knobs, plus the map ground to set with the terrain. */
export type MapgenConfig = Partial<MapgenOptions> & { ground?: EncounterGround };

/**
 * Write `spec` out as a PNG and return the one-line report.
 *
 * **Why the CLI can produce a picture at all** (`terrain generate --png`, `encounter render`):
 * an agent driving this CLI cannot look at a board. The ASCII preview answers *how much* —
 * coverage percentages, cell counts — and cannot answer *what shape*, which is most of what
 * matters about a battlefield: whether an outcrop chain fences off a corner, whether a
 * landing zone's clutter reaches its far edge, whether two size-4 rigs' lanes overlap by a
 * row. A PNG answers all three at a glance, and an agent can read a PNG.
 *
 * Synchronous `writeFileSync` on purpose: `drive`'s report callback is sync, and a CLI
 * writing one file at exit has nothing to gain from an await.
 */
export function writeMapPng(args: { path: string; spec: MapImageSpec }): { path: string; bytes: number } {
  const bytes = encodePng(renderMapImage(args.spec));
  const path = resolvePath(args.path);
  writeFileSync(path, bytes);
  return { path, bytes: bytes.length };
}

/**
 * `terrain generate` — **procedurally generate a whole battlefield** from seeded
 * Perlin noise (`@lancer-vtt/domain`'s `mapgen.ts`), then apply it as ONE undoable
 * step. The third terrain-authoring mode, alongside per-cell `terrain set` (the
 * paint tool's command) and `scene load` (a saved preset).
 *
 *   terrain generate [--width n] [--height n] [--seed s] [--dry-run]
 *                    [--difficult f] [--soft f] [--hard f] [--solid f] [--difficult-cost n]
 *                    [--rock-scale n] [--veg-scale n] [--marsh-scale n]
 *                    [--octaves n] [--persistence f]
 *
 * The four coverage knobs are **fractions of the whole board** (`--soft 0.18` ⇒ 18%
 * of cells grant soft cover), and they land on target for every seed — the generator
 * cuts each layer at that quantile of its noise field rather than at a raw noise
 * value. `--solid` is a nested band of the same field as `--hard`, so impassable
 * boulders always sit inside their own hard-cover shelf; it must be `<= --hard`.
 *
 * `--seed` is any string and defaults to a random one, **always echoed back** — a
 * map is reproducible from its seed alone, so that line is the artifact worth
 * keeping, not the megabyte of JSON it expands to.
 *
 * `--dry-run` generates and prints the ASCII preview + stats **without a server
 * round-trip** — the cheap way to flip through seeds before committing one. Note it
 * is the one `terrain` path that never opens a socket.
 *
 * Applied live, this sends `batch[resize_grid, apply_terrain_map]` so the board's
 * extent and its contents change together and **undo in a single step** — a
 * generated map that landed badly is one `undo` away from the board you had.
 * `resize_grid` is included only when the requested extent actually differs.
 *
 * Width/height default to the *encounter's current extent* on the live path (so a
 * bare `terrain generate` re-rolls the board you already have, at its size) and to
 * 40×40 under `--dry-run`, where there is no encounter to ask.
 */
export const vTerrainGenerate = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  // `--config <file.json>` supplies any knob (plus authored regions); explicit CLI flags then
  // override it, so a committed map config can still be poked at from the command line
  // without editing the file. Precedence: DEFAULT_MAPGEN < config < flags.
  const configPath = optionValue(parsed, "config");
  let config: MapgenConfig = {};
  if (configPath !== undefined) {
    let rawText: string;
    try {
      rawText = readFileSync(resolvePath(configPath), "utf8");
    } catch (e) {
      return ctx.r.fail(`terrain generate: cannot read --config ${configPath}: ${(e as Error).message}`, EXIT.usage);
    }
    const rawJson = parseJson<unknown>(rawText);
    if (!rawJson.ok) {
      return ctx.r.fail(`terrain generate: --config ${configPath} is not valid JSON: ${rawJson.error}`, EXIT.usage);
    }
    const parsedConfig = parseMapgenConfig(rawJson.value);
    if (!parsedConfig.ok) return ctx.r.fail(`terrain generate: ${parsedConfig.error}`, EXIT.usage);
    config = parsedConfig.value;
  }

  // A fraction/scale knob: absent ⇒ the config's value, else the tuned default; present ⇒
  // must parse as a number. `generateTerrain` is the real wall on ranges; this only catches
  // non-numeric input, so the two never drift out of agreement about what's legal.
  const num = (key: string, fallback: number): number | undefined => {
    const raw = optionValue(parsed, key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      ctx.r.fail(`terrain generate: --${key} must be a number (got "${raw}")`, EXIT.usage);
      return undefined;
    }
    return n;
  };

  const knobs = {
    difficult: num("difficult", config.difficult ?? DEFAULT_MAPGEN.difficult),
    soft: num("soft", config.soft ?? DEFAULT_MAPGEN.soft),
    hard: num("hard", config.hard ?? DEFAULT_MAPGEN.hard),
    solid: num("solid", config.solid ?? DEFAULT_MAPGEN.solid),
    difficultCost: num("difficult-cost", config.difficultCost ?? DEFAULT_MAPGEN.difficultCost),
    rockScale: num("rock-scale", config.rockScale ?? DEFAULT_MAPGEN.rockScale),
    vegScale: num("veg-scale", config.vegScale ?? DEFAULT_MAPGEN.vegScale),
    marshScale: num("marsh-scale", config.marshScale ?? DEFAULT_MAPGEN.marshScale),
    octaves: num("octaves", config.octaves ?? DEFAULT_MAPGEN.octaves),
    persistence: num("persistence", config.persistence ?? DEFAULT_MAPGEN.persistence),
  };
  if (Object.values(knobs).some((v) => v === undefined)) return EXIT.usage;

  const widthRaw = optionValue(parsed, "width") ?? (config.width === undefined ? undefined : String(config.width));
  const heightRaw = optionValue(parsed, "height") ?? (config.height === undefined ? undefined : String(config.height));
  for (const [key, raw] of [["width", widthRaw], ["height", heightRaw]] as const) {
    if (raw !== undefined && !Number.isInteger(Number(raw))) {
      return ctx.r.fail(`terrain generate: --${key} must be an integer (got "${raw}")`, EXIT.usage);
    }
  }
  // A random default seed keeps `terrain generate` a one-word command, and echoing it
  // back on every path keeps the result reproducible anyway.
  const seed = optionValue(parsed, "seed") ?? config.seed ?? Math.random().toString(36).slice(2, 10);

  const build = (width: number, height: number) =>
    generateTerrain({
      width,
      height,
      seed,
      difficult: knobs.difficult!,
      soft: knobs.soft!,
      hard: knobs.hard!,
      solid: knobs.solid!,
      difficultCost: knobs.difficultCost!,
      rockScale: knobs.rockScale!,
      vegScale: knobs.vegScale!,
      marshScale: knobs.marshScale!,
      octaves: knobs.octaves!,
      persistence: knobs.persistence!,
      regions: config.regions,
      tiles: config.tiles,
    });

  /** The shared human report — the preview, the legend, and the realized numbers. */
  const describe = (args: { width: number; height: number; stats: MapgenStats; terrain: TerrainMap }): string => {
    const { width, height, stats, terrain } = args;
    const pct = (n: number) => `${((n / stats.cells) * 100).toFixed(1)}%`;
    const connected = stats.largestOpenRegion === stats.openCells;
    return [
      renderTerrainAscii({ terrain, width, height }),
      "",
      "  # impassable   H hard cover   S soft cover   , difficult   . open",
      "  (a lowercase cover glyph — h/s — means that cell is difficult too)",
      "",
      `seed "${seed}"  ${width}×${height} (${stats.cells} cells)`,
      `  difficult ${stats.difficult} (${pct(stats.difficult)})   soft ${stats.soft} (${pct(stats.soft)})` +
        `   hard ${stats.hard} (${pct(stats.hard)})   impassable ${stats.solid} (${pct(stats.solid)})`,
      `  traversable: ${connected ? "one connected region" : `${stats.openRegions} DISJOINT REGIONS — largest ${stats.largestOpenRegion}/${stats.openCells}`}`,
    ].join("\n");
  };

  // `--png <path>` renders the generated board to an image beside the ASCII preview. It is
  // most useful exactly here, under `--dry-run`: flipping through seeds and coverage knobs is
  // a *visual* judgement ("does this read as an outcrop chain or as litter?") that the
  // character grid can state the numbers for but cannot answer.
  const pngPath = optionValue(parsed, "png");
  const cellSize = optionValue(parsed, "cell-size");
  if (cellSize !== undefined && !(Number.isInteger(Number(cellSize)) && Number(cellSize) > 0)) {
    return ctx.r.fail(`terrain generate: --cell-size must be a positive integer (got "${cellSize}")`, EXIT.usage);
  }
  const png = (args: { width: number; height: number; terrain: TerrainMap; stats: MapgenStats }) =>
    pngPath === undefined
      ? undefined
      : writeMapPng({
          path: pngPath,
          spec: {
            width: args.width,
            height: args.height,
            terrain: args.terrain,
            cellSize: cellSize === undefined ? undefined : Number(cellSize),
            title: `seed ${seed}`,
            subtitle: `${args.width}x${args.height}  difficult ${args.stats.difficult}  soft ${args.stats.soft}  hard ${args.stats.hard}  impassable ${args.stats.solid}`,
          },
        });

  if (hasFlag(parsed, "dry-run")) {
    // No encounter to read an extent from, so the documented 40×40 default applies.
    const width = widthRaw === undefined ? 40 : Number(widthRaw);
    const height = heightRaw === undefined ? 40 : Number(heightRaw);
    const gen = build(width, height);
    if (!gen.ok) return ctx.r.fail(`terrain generate: ${gen.error}`, EXIT.usage);
    const { terrain, stats } = gen.value;
    const image = png({ width, height, terrain, stats });
    ctx.r.out(
      () => console.log(`${describe({ width, height, stats, terrain })}${image ? `\n\nwrote ${image.path} (${image.bytes} bytes)` : ""}`),
      { ok: true, dryRun: true, seed, width, height, stats, terrain, ...(image ? { png: image.path } : {}) },
    );
    return EXIT.ok;
  }

  // Captured out of `build` (which runs inside the session, once the authoritative
  // state is known) so the report below can describe what was actually generated.
  let generated: { width: number; height: number; stats: MapgenStats; terrain: TerrainMap } | undefined;

  return drive(
    ctx,
    (actorId, state) => {
      const extent = gridExtent(state);
      const width = widthRaw === undefined ? extent.width : Number(widthRaw);
      const height = heightRaw === undefined ? extent.height : Number(heightRaw);
      const gen = build(width, height);
      if (!gen.ok) {
        // `drive`'s build has no rejection channel of its own, so surface the option
        // error by throwing the session's own error type — the same shape a bad
        // `--cell` takes, and it reports before anything is sent.
        throw new EncounterSessionError(`terrain generate: ${gen.error}`);
      }
      generated = { width, height, stats: gen.value.stats, terrain: gen.value.terrain };
      const apply = applyTerrainMap({
        actorId,
        terrain: gen.value.terrain,
        edges: {},
        mapRadius: state.mapRadius,
      });
      // One batch ⇒ one undo: the extent and the contents move together, so undoing a
      // generated map can't strand a 40×40 terrain layer on a 20×20 board.
      const needsResize = width !== extent.width || height !== extent.height;
      // A config's ground lands in the same undo step as its terrain.
      const commands = [...(needsResize ? [resizeGrid(actorId, width, height)] : []), apply, ...(config.ground ? [setGround(actorId, config.ground)] : [])];
      return commands.length === 1 ? apply : { type: "batch", commands };
    },
    (res) => {
      if (generated === undefined) return;
      const g = generated;
      const image = png(g);
      ctx.r.out(
        () =>
          console.log(
            `${describe({ width: g.width, height: g.height, stats: g.stats, terrain: g.terrain })}\n\napplied to encounter ${res.encounterId} (one undo step)` +
              (image ? `\nwrote ${image.path} (${image.bytes} bytes)` : ""),
          ),
        { ok: true, seed, width: g.width, height: g.height, stats: g.stats, terrain: res.state.terrain, state: res.state, undoState: res.undoState, ...(image ? { png: image.path } : {}) },
      );
    },
  );
};

/**
 * `render` — **draw the live board to a PNG.** The counterpart to `terrain generate --png`:
 * that one previews a board that does not exist yet, this one photographs the one on the
 * table, units and objectives included.
 *
 *   render [--out <path.png>] [--cell-size n] [--no-units] [--no-zones]
 *
 * Everything the picture adds over `encounter show` is *spatial*: where the hostiles are
 * relative to the cover, whether a size-4 unit's footprint actually spans the gap it needs
 * to, and — for a `clear` sitrep — **which** cells of the landing zone are still obstructed
 * rather than merely how many. That last one is why the clearance read is wired in here: "18
 * cells to go" tells the rig's driver nothing about where to drive.
 *
 * `--out` defaults to `<encounterId>.png` in the working directory. Square boards only; a hex
 * encounter is refused rather than drawn on a square lattice it does not live on.
 */
export const vRender = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const cellSizeRaw = optionValue(parsed, "cell-size");
  if (cellSizeRaw !== undefined && !(Number.isInteger(Number(cellSizeRaw)) && Number(cellSizeRaw) > 0)) {
    return ctx.r.fail(`render: --cell-size must be a positive integer (got "${cellSizeRaw}")`, EXIT.usage);
  }
  return drive(ctx, null, (res) => {
    const clearance = res.state.sitrep?.type === "clear" ? sitrepClearance(res.state, res.state.sitrep) : undefined;
    const spec = encounterMapImageSpec(res.state, {
      cellSize: cellSizeRaw === undefined ? undefined : Number(cellSizeRaw),
      hideUnits: hasFlag(parsed, "no-units"),
      hideZones: hasFlag(parsed, "no-zones"),
      title: res.state.name,
      subtitle: clearance ? clearanceLine(clearance) : `round ${res.state.activation.round}`,
    });
    if (!spec.ok) {
      ctx.r.fail(spec.error, EXIT.usage);
      return;
    }
    const image = writeMapPng({ path: optionValue(parsed, "out") ?? `${res.encounterId}.png`, spec: spec.value });
    ctx.r.out(() => console.log(`wrote ${image.path} (${image.bytes} bytes, ${spec.value.width}x${spec.value.height} cells)`), {
      ok: true,
      encounterId: res.encounterId,
      png: image.path,
      bytes: image.bytes,
      width: spec.value.width,
      height: spec.value.height,
      ...(clearance ? { clearance } : {}),
    });
  });
};

/**
 * `edge set|clear|show` — author/inspect the per-edge wall layer (obstacles
 * Increment B). A thin wall lives on the boundary *between* two adjacent cells
 * (units stand on both sides) — named by its two endpoint cells `--a`/`--b`
 * (order-independent; the reducer canonicalizes). `edge show` is an alias of
 * `terrain show` (the edges render alongside cells).
 *
 *   edge set --a <q,r> --b <q,r> [--solid] [--blocks-flight] [--blocks-sight] [--cover soft|hard]
 *   edge clear --a <q,r> --b <q,r>
 *   edge show
 *
 * `set` is replace-semantics. The reducer rejects non-adjacent `a`/`b` (an edge is
 * a shared boundary), surfaced as the unchanged authoritative state. `--blocks-flight`
 * marks a **full-height wall** — solid even to a Flying mover's crossing; only
 * meaningful paired with `--solid` (same reducer-sparsifier coupling as `terrain set`'s
 * `--blocks-flight`). `--cover` grants a low wall's cover degree to a sightline crossing
 * it — RAW p.66 names a "fence" as soft cover. **Unlike `--blocks-flight`, `--cover` is NOT paired with `--solid`** — it's
 * orthogonal (a fence you can shoot over AND step over is still cover), so it takes
 * effect on its own, with or without `--solid`.
 */
export const vEdge = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const sub = parsed.positionals[2] ?? "show";
  if (sub === "show") {
    return drive(ctx, null, (res) =>
      ctx.r.out(() => console.log(renderTerrain(res.state)), {
        ok: true,
        encounterId: res.encounterId,
        edges: res.state.edges,
        state: res.state,
      }),
    );
  }
  if (sub !== "set" && sub !== "clear") {
    return ctx.r.fail(`edge: needs a sub-action "set", "clear", or "show" (got "${sub}")`, EXIT.usage);
  }
  const aRaw = need({ r: ctx.r, parsed, key: "a", verb: `edge ${sub}` });
  if (aRaw === null) return EXIT.usage;
  const bRaw = need({ r: ctx.r, parsed, key: "b", verb: `edge ${sub}` });
  if (bRaw === null) return EXIT.usage;

  let flags: EdgeTerrain = {};
  if (sub === "set") {
    flags = {};
    if (hasFlag(parsed, "solid")) flags.blocksMovement = true;
    if (hasFlag(parsed, "blocks-flight")) flags.blocksFlight = true;
    if (hasFlag(parsed, "blocks-sight")) flags.blocksSight = true;
    const cover = optionValue(parsed, "cover");
    if (cover !== undefined) {
      if (cover !== "soft" && cover !== "hard" && cover !== "none") {
        return ctx.r.fail(`edge set: --cover must be soft|hard|none (got "${cover}")`, EXIT.usage);
      }
      if (cover !== "none") flags.cover = cover;
    }
    if (Object.keys(flags).length === 0) {
      return ctx.r.fail("edge set: no flags given (use --solid/--blocks-flight/--blocks-sight/--cover, or `edge clear`)", EXIT.usage);
    }
  }

  let edgeKeyStr = `${aRaw}|${bRaw}`;
  return drive(
    ctx,
    (actorId, state) => {
      const world = worldFor(state);
      const a = cellArg(state, aRaw, `edge ${sub} --a`);
      const b = cellArg(state, bRaw, `edge ${sub} --b`);
      edgeKeyStr = edgeMapKey(world, a, b);
      return setEdge({ actorId, a, b, edge: flags });
    },
    (res) =>
      ctx.r.out(() => console.log(`edge ${sub} (${aRaw})|(${bRaw})\n${renderTerrain(res.state)}`), {
        ok: true,
        edge: edgeKeyStr,
        edges: res.state.edges,
        state: res.state,
        undoState: res.undoState,
      }),
  );
};
