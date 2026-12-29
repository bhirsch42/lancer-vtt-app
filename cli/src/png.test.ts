/**
 * PNG encoder tests (`./png`).
 *
 * The bar here is deliberately **round-trip, not shape**. Asserting "the first eight bytes
 * are the PNG signature" is the kind of test that passes for every broken encoder ever
 * written — the interesting failures (a CRC computed over the wrong span, a raw-deflate IDAT
 * where a zlib stream belongs, a filter applied on write but with the wrong predictor) all
 * produce a file whose header is perfect and whose pixels are garbage. So these tests
 * **decode** what the encoder wrote — walk the chunks, verify every CRC independently,
 * inflate the IDAT, reverse the per-scanline filters — and compare the recovered pixels to
 * the ones that went in.
 */
import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { createRaster, encodePng, fillRect, setPixel, type Raster, type Rgb } from "./png";

const BPP = 3;

type Chunk = { type: string; data: Uint8Array };

/**
 * Walk a PNG's chunk list, verifying each chunk's CRC-32 against an independently-computed
 * one. Throws on a bad signature, a truncated chunk, or a CRC mismatch — a decoder honest
 * enough to catch the encoder lying.
 */
function readChunks(png: Uint8Array): Chunk[] {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    if (png[i] !== sig[i]) throw new Error(`bad PNG signature at byte ${i}`);
  }
  // An independent CRC-32 — written out longhand rather than imported from ./png, so a bug
  // in the encoder's table cannot validate itself.
  const crc = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Chunk[] = [];
  let at = 8;
  while (at < png.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    const stated = view.getUint32(at + 8 + length);
    const computed = crc(png.subarray(at + 4, at + 8 + length));
    if (stated !== computed) throw new Error(`${type}: CRC mismatch (file ${stated}, computed ${computed})`);
    chunks.push({ type, data });
    at += 12 + length;
  }
  return chunks;
}

/** Decode a PNG this module wrote back into a {@link Raster}, reversing the scanline filters. */
function decodePng(png: Uint8Array): Raster {
  const chunks = readChunks(png);
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr) throw new Error("no IHDR");
  const header = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, ihdr.data.byteLength);
  const width = header.getUint32(0);
  const height = header.getUint32(4);
  expect(ihdr.data[8]).toBe(8); // bit depth
  expect(ihdr.data[9]).toBe(2); // colour type 2 (RGB)

  const idat = chunks.filter((c) => c.type === "IDAT");
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.data.length, 0));
  let offset = 0;
  for (const c of idat) {
    joined.set(c.data, offset);
    offset += c.data.length;
  }
  // `inflateSync` (not `inflateRawSync`) is the assertion that IDAT is a real zlib stream —
  // it fails outright on the raw-deflate bytes `Bun.deflateSync` would have produced.
  const raw = new Uint8Array(inflateSync(joined));

  const stride = width * BPP;
  const pixels = new Uint8Array(width * height * BPP);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const residual = raw[y * (stride + 1) + 1 + i]!;
      const left = i >= BPP ? pixels[y * stride + i - BPP]! : 0;
      const above = y > 0 ? pixels[(y - 1) * stride + i]! : 0;
      const predicted = filter === 1 ? left : filter === 2 ? above : 0;
      pixels[y * stride + i] = (residual + predicted) & 0xff;
    }
  }
  return { width, height, pixels };
}

const pixelAt = (raster: Raster, x: number, y: number): Rgb => {
  const i = (y * raster.width + x) * BPP;
  return [raster.pixels[i]!, raster.pixels[i + 1]!, raster.pixels[i + 2]!];
};

describe("encodePng — the bytes decode back to the pixels that went in", () => {
  test("a flat-filled raster round-trips exactly", () => {
    const raster = createRaster(9, 5, [10, 20, 30]);
    const back = decodePng(encodePng(raster));
    expect(back.width).toBe(9);
    expect(back.height).toBe(5);
    expect([...back.pixels]).toEqual([...raster.pixels]);
  });

  test("a raster of every distinct pixel round-trips — nothing is smeared by a filter", () => {
    // Deliberately adversarial for the filter heuristic: no two neighbouring pixels agree, so
    // `sub` and `up` both predict badly and every residual is large. A predictor applied on
    // write but reversed wrongly on read shows up here and nowhere else.
    const raster = createRaster(16, 16, [0, 0, 0]);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) setPixel(raster, { x, y }, [(x * 16 + y) & 0xff, (x * 7 + 3) & 0xff, (y * 13 + 5) & 0xff]);
    }
    const back = decodePng(encodePng(raster));
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) expect(pixelAt(back, x, y)).toEqual(pixelAt(raster, x, y));
    }
  });

  test("a single-pixel image is a valid PNG (the degenerate extent)", () => {
    const raster = createRaster(1, 1, [255, 128, 0]);
    const back = decodePng(encodePng(raster));
    expect(back.width).toBe(1);
    expect(back.height).toBe(1);
    expect(pixelAt(back, 0, 0)).toEqual([255, 128, 0]);
  });

  test("the chunk sequence is signature → IHDR → IDAT → IEND", () => {
    const chunks = readChunks(encodePng(createRaster(4, 4, [1, 2, 3])));
    expect(chunks.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(chunks[2]!.data.length).toBe(0);
  });

  test("filtering actually pays: a banded image compresses far below its raw size", () => {
    // This is the property the per-scanline filter search exists for. 200 rows of solid
    // colour in 8-row bands is what a rendered map board looks like; under `Up` all but the
    // band boundaries become runs of zeros. Without filtering this lands near the raw size.
    const raster = createRaster(200, 200, [30, 30, 30]);
    for (let band = 0; band < 25; band++) {
      fillRect(raster, { x: 0, y: band * 8, w: 200, h: 8 }, [band * 9, 100, 200 - band * 5]);
    }
    const encoded = encodePng(raster);
    expect(encoded.length).toBeLessThan(raster.pixels.length / 10);
    // ...and it is still lossless.
    expect([...decodePng(encoded).pixels]).toEqual([...raster.pixels]);
  });
});

describe("the raster drawing primitives", () => {
  test("setPixel silently drops out-of-bounds writes rather than corrupting a neighbour", () => {
    const raster = createRaster(3, 3, [0, 0, 0]);
    // A naive `(y * width + x)` index with no bounds check turns (-1, 1) into (2, 0) and
    // (3, 1) into (0, 2) — both in-bounds, both wrong. Pinning the whole raster catches that.
    setPixel(raster, { x: -1, y: 1 }, [255, 0, 0]);
    setPixel(raster, { x: 3, y: 1 }, [255, 0, 0]);
    setPixel(raster, { x: 1, y: -1 }, [255, 0, 0]);
    setPixel(raster, { x: 1, y: 3 }, [255, 0, 0]);
    expect([...raster.pixels]).toEqual(new Array(27).fill(0));
  });

  test("fillRect clips to the raster instead of wrapping", () => {
    const raster = createRaster(4, 4, [0, 0, 0]);
    fillRect(raster, { x: 2, y: 2, w: 10, h: 10 }, [9, 9, 9]);
    expect(pixelAt(raster, 3, 3)).toEqual([9, 9, 9]);
    expect(pixelAt(raster, 1, 3)).toEqual([0, 0, 0]);
    expect(pixelAt(raster, 0, 0)).toEqual([0, 0, 0]);
  });

  test("fillRect with a negative origin paints only the visible part", () => {
    const raster = createRaster(4, 4, [0, 0, 0]);
    fillRect(raster, { x: -2, y: -2, w: 4, h: 4 }, [7, 7, 7]);
    expect(pixelAt(raster, 0, 0)).toEqual([7, 7, 7]);
    expect(pixelAt(raster, 1, 1)).toEqual([7, 7, 7]);
    expect(pixelAt(raster, 2, 2)).toEqual([0, 0, 0]);
  });
});
