/**
 * The terrain art contact sheet (`projects/terrain-tile-art.md` 3.5): a dev-only page that paints
 * every catalogue tile and a few custom property sets as close-ups, the three map grounds,
 * landing-zone, and the map assets (`projects/map-assets.md` 3.1) at both damage bands. Served by the Vite dev server at `/terrain-contact-sheet.html`; not in the build.
 *
 * Every board is painted chunk by chunk and composited, exactly as the board layer will be, so a
 * seam between chunks shows here first. `window.__terrainSheet` reports readiness, errors and the
 * cold build time of each board for the screenshot script.
 */
import { TERRAIN_TILES, TILE_TYPE_IDS, type TerrainCell, type TerrainMap, type TerrainProperties } from "@lancer-vtt/domain";
import { CELL } from "../combatCells";
import { CHUNK, type Board, chunkRect, fbm } from "./geometry";
import landingZone from "./fixtures/landing-zone.json";
import { loadMaterials, type Materials } from "./materials";
import { ASSET_MARGIN, assetSprite } from "./assetArt";
import { placedAssets } from "./assetLook";
import { type TreeSprites, loadTreeSprites, treeSprite } from "./treeSprites";
import { type AssetFixture, assetCombatants, plainObject } from "./fixtures/assets";
import { chunkPixelSize, paintChunk } from "./paint";
import { type TerrainScene, prepareScene } from "./scene";
import { tileSwatches } from "./swatches";
import { type GroundId, cellArtLayers } from "./tileArt";

type SheetStatus = { ready: boolean; errors: string[]; buildMs: Record<string, number> };
const status: SheetStatus = { ready: false, errors: [], buildMs: {} };
(window as unknown as { __terrainSheet: SheetStatus }).__terrainSheet = status;

/** Paint a whole board chunk by chunk onto one canvas. */
function renderBoard(scene: TerrainScene, materials: Materials, resolution: number): { canvas: HTMLCanvasElement; ms: number } {
  const t0 = performance.now();
  const prepared = prepareScene(scene);
  const canvas = document.createElement("canvas");
  canvas.width = scene.board.width * CELL * resolution;
  canvas.height = scene.board.height * CELL * resolution;
  const out = canvas.getContext("2d")!;
  for (let cy = 0; cy * CHUNK < scene.board.height; cy++) {
    for (let cx = 0; cx * CHUNK < scene.board.width; cx++) {
      const rect = chunkRect(scene.board, cx, cy);
      const size = chunkPixelSize(rect, resolution);
      const chunk = new OffscreenCanvas(size.width, size.height);
      paintChunk({ ctx: chunk.getContext("2d")!, rect, resolution }, prepared, materials);
      out.drawImage(chunk, rect.x0 * CELL * resolution, rect.y0 * CELL * resolution);
    }
  }
  return { canvas, ms: performance.now() - t0 };
}

// ── Map assets ──────────────────────────────────────────────────────────────────────────────────

/** Every asset at both bands, trunks with a destroyed section and on both axes, and a felled tree's deadfall. */
const ASSET_BOARD = { width: 16, height: 14 };
const ASSET_FIXTURES: AssetFixture[] = [
  { assetId: "scale-tree", id: "scale-tree", at: [2, 2] }, // folds to variant a; "scale-hurt" to c
  { assetId: "scale-tree", id: "scale-hurt", at: [6, 2], hp: 12 },
  { assetId: "seal-tree", id: "seal", at: [9, 1] },
  { assetId: "seal-tree", id: "seal-hurt", at: [12, 1], hp: 8 },
  { assetId: "horsetail-stand", id: "horsetail", at: [1, 5] },
  { assetId: "horsetail-stand", id: "horsetail-hurt", at: [4, 5], hp: 6 },
  { assetId: "fallen-trunk", id: "trunk", at: [7, 5], sections: 5 },
  { assetId: "fallen-trunk", id: "trunk-v", at: [14, 4], sections: 4, axis: "v" },
  { assetId: "fallen-trunk", id: "trunk-broken", at: [1, 8], sections: 5, destroyed: [2] },
  { assetId: "fallen-trunk", id: "trunk-hurt", at: [7, 8], sections: 3, hp: 4 },
  { assetId: "hauler-wreck", id: "hauler", at: [1, 12] },
  { assetId: "hauler-wreck", id: "hauler-hurt", at: [3, 12], hp: 5 },
];

/**
 * The landing zone's wrecks as prod holds them: plain objects named "Hauler Wreck", two at half HP
 * and one destroyed but still placed, then the same at Size 2.
 */
const PLAIN_WRECKS = [
  plainObject({ id: "wreck-2", name: "Hauler Wreck", at: [5, 12], hp: 5 }),
  plainObject({ id: "wreck-3", name: "Hauler Wreck", at: [7, 12], hp: 5 }),
  plainObject({ id: "wreck-1", name: "Hauler Wreck", at: [9, 12], destroyed: true }),
  plainObject({ id: "wreck-big", name: "Hauler Wreck", at: [11, 12], size: 2 }),
  plainObject({ id: "wreck-big-hurt", name: "Hauler Wreck", at: [13, 12], size: 2, hp: 8 }),
];

function assetTerrain(): TerrainMap {
  const terrain: TerrainMap = {};
  // Mud under the hurt horsetails (placing an asset leaves the ground alone), a felled scale tree's
  // deadfall, and a giant-trunk tile beside the standing trees' cuts, which share its look.
  for (const [x, y] of [[4, 5], [5, 5], [5, 6]] as const) terrain[`${x},${y}`] = tile("mud");
  for (let x = 11; x <= 13; x++) for (let y = 7; y <= 9; y++) terrain[`${x},${y}`] = tile("deadfall");
  for (let x = 14; x <= 15; x++) for (let y = 9; y <= 10; y++) terrain[`${x},${y}`] = tile("giant-trunk");
  // A blown-apart hauler wreck's loose debris, and dead growth under a wreck as on the landing zone.
  terrain["1,11"] = tile("loose-debris");
  terrain["5,12"] = tile("dead-growth");
  return terrain;
}

/** The asset board: terrain painted as the board paints it, each asset's drawing over it, the trees from their sprites. */
function renderAssets({ materials, trees }: { materials: Materials; trees: TreeSprites }, resolution: number): HTMLCanvasElement {
  const { canvas } = renderBoard({ board: ASSET_BOARD, terrain: assetTerrain(), edges: {} }, materials, resolution);
  const out = canvas.getContext("2d")!;
  for (const a of placedAssets([...ASSET_FIXTURES.flatMap(assetCombatants), ...PLAIN_WRECKS])) {
    out.drawImage(treeSprite(a.look, trees, resolution) ?? assetSprite(a.look, materials, resolution), (a.minX * CELL - ASSET_MARGIN) * resolution, (a.minY * CELL - ASSET_MARGIN) * resolution);
  }
  return canvas;
}

// ── Close-up boards (the Phase 1 prototype's scenes.js layout) ──────────────────────────────────

const W = 12;
const H = 8;
type Entry = { id: string; name: string; cell: TerrainCell; neighbour: TerrainCell };

const tile = (id: keyof typeof TERRAIN_TILES): TerrainCell => ({ tile: id });
const custom = (properties: TerrainProperties): TerrainCell => ({ tile: "custom", properties });

/** A contrasting neighbour for each tile's context close-up. */
const NEIGHBOUR: Record<string, TerrainCell> = {
  scrub: tile("boulders"),
  "scattered-rocks": tile("boulders"),
  "dead-growth": tile("deadfall"),
  "thick-brush": tile("scree"),
  scree: tile("scrub"),
  mud: tile("thick-brush"),
  "oil-slick": tile("wreckage"),
  "tangled-roots": tile("giant-trunk"),
  boulders: tile("scattered-rocks"),
  trees: tile("dead-growth"),
  wreckage: tile("oil-slick"),
  deadfall: tile("mud"),
  "rock-outcrop": tile("boulders"),
  "giant-trunk": tile("tangled-roots"),
  bulkhead: tile("wreckage"),
  chasm: tile("scree"),
  "lava-field": tile("scree"),
  "acid-pool": tile("wreckage"),
  minefield: tile("scrub"),
  crates: tile("cargo-stacks"),
  "cargo-stacks": tile("crates"),
  "cable-snarl": tile("loose-debris"),
  "loose-debris": tile("bulkhead"),
};

const ENTRIES: Entry[] = [
  ...TILE_TYPE_IDS.filter((id) => id !== "open-ground").map((id) => ({ id, name: TERRAIN_TILES[id].name, cell: tile(id), neighbour: NEIGHBOUR[id]! })),
  { id: "custom-sight", name: "Custom: blocks sight", cell: custom({ blocksSight: true }), neighbour: tile("scrub") },
  { id: "custom-slow-hard", name: "Custom: move cost 3, hard cover", cell: custom({ moveCost: 3, cover: "hard" }), neighbour: tile("mud") },
  { id: "custom-energy-soft", name: "Custom: dangerous (energy), soft cover", cell: custom({ dangerous: true, hazard: "energy", cover: "soft" }), neighbour: tile("scree") },
];

function closeUp(entry: Entry, variant: "patch" | "bits" | "context"): TerrainMap {
  const terrain: TerrainMap = {};
  const put = (x: number, y: number, cell: TerrainCell) => {
    if (x >= 0 && y >= 0 && x < W && y < H) terrain[`${x},${y}`] = cell;
  };
  if (variant === "patch") {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = ((x - 5.5) / 4.2) ** 2 + ((y - 3.5) / 2.7) ** 2 + (fbm(x / 2.5, y / 2.5, { seed: 3, octaves: 2 }) - 0.5) * 0.9;
        if (d < 1) put(x, y, entry.cell);
      }
    }
  } else if (variant === "bits") {
    // A single cell, a line, a 2×2, an L and another single: how small patches read.
    put(1, 1, entry.cell);
    for (let x = 4; x <= 7; x++) put(x, 2, entry.cell);
    for (const [x, y] of [[1, 5], [2, 5], [1, 6], [2, 6]] as const) put(x, y, entry.cell);
    for (const [x, y] of [[6, 5], [7, 5], [8, 5], [8, 6], [8, 4]] as const) put(x, y, entry.cell);
    put(10, 1, entry.cell);
  } else {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const n = fbm(x / 3, y / 3, { seed: 8, octaves: 2 }) * 1.6;
        if (x + n < 6) put(x, y, entry.cell);
        else if (x + n > 7.6 && y > 1) put(x, y, entry.neighbour);
      }
    }
  }
  return terrain;
}

/** The mechanics chips under a close-up: what the tile does, so the art can be read against it. */
function chips(cell: TerrainCell): string {
  const l = cellArtLayers(cell);
  const out: string[] = [];
  if (l.surface?.rough) out.push(`difficult ×${l.surface.moveCost}`);
  if (l.cover) out.push(`${l.cover.grade} cover`);
  if (l.impassable) out.push(`impassable (${l.impassable.form})`);
  if (l.rim === "double") out.push("blocks flight");
  if (l.hazard) out.push(`dangerous: ${l.hazard.type}`);
  if (l.veil) out.push("blocks sight");
  return out.join(" · ") || "no mechanics";
}

// ── Page ────────────────────────────────────────────────────────────────────────────────────────

function section(title: string, note?: string): HTMLElement {
  const s = document.createElement("section");
  const h = document.createElement("h2");
  h.textContent = title;
  s.append(h);
  if (note) {
    const p = document.createElement("p");
    p.textContent = note;
    s.append(p);
  }
  document.body.append(s);
  return s;
}

function figure(parent: HTMLElement, { id, canvas, caption }: { id: string; canvas: HTMLCanvasElement; caption: string }): void {
  const f = document.createElement("figure");
  f.id = id;
  const c = document.createElement("figcaption");
  c.textContent = caption;
  f.append(canvas, c);
  parent.append(f);
}

async function main(): Promise<void> {
  const [materials, trees] = await Promise.all([loadMaterials(), loadTreeSprites()]);
  const board: Board = { width: W, height: H };

  const assets = section(
    "Map assets",
    "Top row: great tree and pillar tree (generated sprites), intact then damaged (half HP or below). Middle: horsetail stand intact, damaged on mud; a five-section fallen trunk; a vertical one on the right. Then a trunk with its middle section destroyed, a damaged trunk, and a felled tree's deadfall. Bottom: hauler wrecks, spawned intact and damaged (loose debris above them is what a destroyed one leaves); the live plain Hauler Wreck objects at half HP, then destroyed and still placed; then two at Size 2. At 1× and 2×.",
  );
  const assetRow = document.createElement("div");
  assetRow.className = "row";
  assetRow.id = "assets";
  assets.append(assetRow);
  for (const resolution of [1, 2]) figure(assetRow, { id: `assets-${resolution}x`, canvas: renderAssets({ materials, trees }, resolution), caption: `${resolution}×` });

  const tiles = section("Every tile", "Each row: a merged region, small bits (single, line, 2×2, L), and the tile beside a contrasting neighbour. Painted at 2× in 16×16-cell chunks.");
  for (const entry of ENTRIES) {
    const row = document.createElement("div");
    row.className = "row";
    row.id = `tile-${entry.id}`;
    const label = document.createElement("h3");
    label.textContent = `${entry.name} — ${chips(entry.cell)}`;
    tiles.append(label, row);
    for (const variant of ["patch", "bits", "context"] as const) {
      const { canvas, ms } = renderBoard({ board, terrain: closeUp(entry, variant), edges: {} }, materials, 2);
      status.buildMs[`${entry.id}-${variant}`] = ms;
      figure(row, { id: `${entry.id}-${variant}`, canvas, caption: variant });
    }
  }

  const swatches = section("Swatches", "Each tile's legend and palette chip (a 2×2 patch on the ground, rims showing) and its fill (the tile to every edge, for authoring ghosts), at their painted size.");
  const swatchRow = document.createElement("div");
  swatchRow.className = "row swatches";
  swatchRow.id = "swatches";
  swatches.append(swatchRow);
  for (const entry of ENTRIES) {
    const f = document.createElement("figure");
    f.id = `swatch-${entry.id}`;
    for (const shape of ["chip", "fill"] as const) {
      const img = document.createElement("img");
      img.src = (await tileSwatches.get({ kind: "tile", cell: entry.cell, shape })).url;
      img.alt = `${entry.name} ${shape}`;
      f.append(img);
    }
    const c = document.createElement("figcaption");
    c.textContent = entry.name;
    f.append(c);
    swatchRow.append(f);
  }

  const grounds = section("Map grounds", "forest-floor (the default until encounters carry a ground), dust and deck, each with a few tiles on it.");
  const groundRow = document.createElement("div");
  groundRow.className = "row";
  groundRow.id = "grounds";
  grounds.append(groundRow);
  const sampler: TerrainMap = {};
  for (let x = 1; x <= 3; x++) for (let y = 1; y <= 2; y++) sampler[`${x},${y}`] = tile("scrub");
  for (let x = 7; x <= 9; x++) for (let y = 4; y <= 6; y++) sampler[`${x},${y}`] = tile("boulders");
  for (const [x, y] of [[2, 5], [3, 5], [3, 6]] as const) sampler[`${x},${y}`] = tile("mud");
  for (const ground of ["forest-floor", "dust", "deck"] as GroundId[]) {
    const { canvas } = renderBoard({ board, terrain: sampler, edges: {}, ground }, materials, 2);
    figure(groundRow, { id: `ground-${ground}`, canvas, caption: ground });
  }

  const lz = section("landing-zone", "The prod encounter hand-converted to catalogue tiles (terrain-tile-types Phase 3), 44×26, painted at 1× in six chunks. The chunk lines are at x = 16 and 32, y = 16.");
  const lzScene: TerrainScene = { board: { width: landingZone.width, height: landingZone.height }, terrain: landingZone.terrain as TerrainMap, edges: {} };
  const cold = renderBoard(lzScene, materials, 1);
  status.buildMs["landing-zone-1x"] = cold.ms;
  figure(lz, { id: "landing-zone", canvas: cold.canvas, caption: `cold build ${cold.ms.toFixed(0)} ms at 1×` });
  const detail = renderBoard(lzScene, materials, 2);
  status.buildMs["landing-zone-2x"] = detail.ms;
  figure(lz, { id: "landing-zone-2x", canvas: detail.canvas, caption: `2×, cold build ${detail.ms.toFixed(0)} ms` });
}

window.addEventListener("error", (e) => status.errors.push(String(e.message)));
main()
  .catch((e: unknown) => status.errors.push(e instanceof Error ? `${e.message}\n${e.stack}` : String(e)))
  .finally(() => {
    status.ready = true;
  });
