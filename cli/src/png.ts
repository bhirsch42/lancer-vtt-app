/**
 * **A dependency-free PNG encoder** — the bottom half of the CLI's map-preview affordance
 * (`./mapImage` is the top half, and `lvtt encounter render` / `terrain generate --png` are
 * the surfaces).
 *
 * **Why this exists at all.** An agent driving this CLI cannot read a board. The ASCII
 * preview (`renderTerrainAscii`) is fine for "is the coverage roughly right", but it cannot
 * show a *shape* — whether an outcrop chain fences off a corner, whether a landing zone's
 * clutter actually reaches its far edge, whether two size-4 rigs' lanes line up. A picture
 * answers all three at a glance, and a coding agent can look at a PNG.
 *
 * **Why we encode it ourselves rather than adding a library.** A PNG is a signature, three
 * chunks, and a zlib stream — about a hundred lines, all of it in this file. The alternative
 * is a new runtime dependency in a workspace that currently has *none* outside build/test
 * tooling, carried forever, to write four chunks. `node:zlib` (a Bun builtin — no install)
 * does the only genuinely hard part. Note it must be `node:zlib`'s `deflateSync` and **not**
 * `Bun.deflateSync`: PNG's IDAT is a **zlib** stream (`0x78 0x9c`, header + Adler-32 trailer),
 * while `Bun.deflateSync` emits a **raw** deflate stream with neither — the bytes look
 * plausible and every decoder rejects the file.
 *
 * **Colour type 2 (RGB), 8 bits.** No alpha: a map preview is opaque, and dropping the alpha
 * channel is a free 25% off the raster with nothing lost.
 *
 * @module
 */
import { deflateSync } from "node:zlib";

/** PNG's fixed 8-byte file signature. */
const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Bytes per pixel at colour type 2 / bit depth 8. */
const BPP = 3;

/**
 * The CRC-32 lookup table PNG's chunk checksum uses (the standard reflected polynomial
 * `0xedb88320`). Built once on first use rather than at module load — most CLI invocations
 * never write a PNG, and this keeps the cost on the path that actually pays it.
 */
let crcTable: Uint32Array | undefined;
function crc32Table(): Uint32Array {
  if (crcTable !== undefined) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/** CRC-32 of `bytes`, as PNG computes it over a chunk's type + data. */
function crc32(bytes: Uint8Array): number {
  const table = crc32Table();
  let c = 0xffffffff;
  for (const byte of bytes) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * One PNG chunk: `length(4) type(4) data(...) crc(4)`, all big-endian. The CRC covers the
 * type **and** the data but never the length — a detail that produces a file every viewer
 * rejects if you get it wrong, and no error message anywhere that says so.
 */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * A mutable RGB raster — the drawing surface `./mapImage` paints into and this module
 * encodes. Row-major, 3 bytes per pixel, no padding.
 */
export type Raster = {
  width: number;
  height: number;
  /** `width * height * 3` bytes, `[r, g, b]` per pixel in row-major order. */
  pixels: Uint8Array;
};

/** An opaque colour, 0–255 per channel. */
export type Rgb = readonly [number, number, number];

/** A `width`×`height` raster filled with `background`. */
export function createRaster(width: number, height: number, background: Rgb): Raster {
  const pixels = new Uint8Array(width * height * BPP);
  for (let i = 0; i < pixels.length; i += BPP) {
    pixels[i] = background[0];
    pixels[i + 1] = background[1];
    pixels[i + 2] = background[2];
  }
  return { width, height, pixels };
}

/**
 * Paint one pixel. **Silently ignores out-of-bounds coordinates** — deliberate, because
 * every caller in `./mapImage` draws glyphs and rules that can legitimately run off the
 * canvas edge, and making each of them clip by hand would be the same check written a dozen
 * times with a dozen chances to get it wrong.
 */
export function setPixel(raster: Raster, at: { x: number; y: number }, color: Rgb): void {
  const { x, y } = at;
  if (x < 0 || y < 0 || x >= raster.width || y >= raster.height) return;
  const i = (y * raster.width + x) * BPP;
  raster.pixels[i] = color[0];
  raster.pixels[i + 1] = color[1];
  raster.pixels[i + 2] = color[2];
}

/** Fill the axis-aligned rect at `(x, y)` sized `w`×`h`. Clipped to the raster. */
export function fillRect(
  raster: Raster,
  rect: { x: number; y: number; w: number; h: number },
  color: Rgb,
): void {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(raster.width, rect.x + rect.w);
  const y1 = Math.min(raster.height, rect.y + rect.h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) setPixel(raster, { x, y }, color);
  }
}

/**
 * The per-scanline filters PNG defines that are worth applying here. Filtering is what makes
 * a PNG small: the encoder subtracts a *prediction* from each byte and compresses the
 * residual, so a run of identical rows (which cell-grid art is almost entirely made of)
 * turns into a run of zeros under `Up`.
 *
 * `Paeth`/`Average` are omitted deliberately — they cost more arithmetic per byte and buy
 * essentially nothing on flat-shaded grid art, which is the only thing this encoder is
 * pointed at.
 */
const FILTERS = { none: 0, sub: 1, up: 2 } as const;

/**
 * Encode `raster` as PNG bytes.
 *
 * Per scanline the encoder tries each filter in {@link FILTERS} and keeps whichever produces
 * the smallest sum of absolute (signed) residuals — the heuristic the PNG spec itself
 * recommends. It is a genuine heuristic, not an optimum, but it is within a few percent of
 * one on this kind of image and costs one extra pass per row.
 */
export function encodePng(raster: Raster): Uint8Array {
  const { width, height, pixels } = raster;
  const stride = width * BPP;

  // Each scanline is emitted as `filterByte` + `stride` filtered bytes.
  const raw = new Uint8Array(height * (stride + 1));
  const candidate = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    const outStart = y * (stride + 1);
    let bestFilter: number = FILTERS.none;
    let bestScore = Infinity;
    let best: Uint8Array | undefined;

    for (const filter of [FILTERS.none, FILTERS.sub, FILTERS.up]) {
      // `Up` on row 0 would predict against a nonexistent row; the spec defines the absent
      // row as all-zero, which makes it identical to `none` — so just skip the duplicate.
      if (filter === FILTERS.up && y === 0) continue;
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const value = pixels[rowStart + i]!;
        const left = i >= BPP ? pixels[rowStart + i - BPP]! : 0;
        const above = y > 0 ? pixels[rowStart - stride + i]! : 0;
        const predicted = filter === FILTERS.sub ? left : filter === FILTERS.up ? above : 0;
        const residual = (value - predicted) & 0xff;
        candidate[i] = residual;
        // Signed magnitude: a residual of 255 is "-1", a byte away from the prediction, and
        // scoring it as 255 would make the heuristic reject exactly the rows it should pick.
        score += residual < 128 ? residual : 256 - residual;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        best = candidate.slice();
      }
    }

    raw[outStart] = bestFilter;
    raw.set(best!, outStart + 1);
  }

  const ihdr = new Uint8Array(13);
  const header = new DataView(ihdr.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type 2 — truecolour RGB, no alpha
  ihdr[10] = 0; // compression: deflate (the only value PNG defines)
  ihdr[11] = 0; // filter method: adaptive (the per-scanline byte above)
  ihdr[12] = 0; // interlace: none

  const idat = new Uint8Array(deflateSync(raw, { level: 9 }));
  const parts = [SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
