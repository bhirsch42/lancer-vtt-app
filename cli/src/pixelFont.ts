/**
 * **A 5×7 bitmap font** — the only text `./mapImage` can draw.
 *
 * A rendered board is close to useless to an agent without labels: "there's an outcrop
 * chain in the upper left" is not an answer you can act on, and *"the impassable ridge runs
 * from (12,4) to (17,9)"* is. That needs a coordinate ruler, which needs glyphs, and a
 * canvas made of raw bytes has none.
 *
 * 5×7 is the smallest cell where every uppercase letter stays unambiguous (a 3×5 `S`/`B`
 * pair does not). Glyphs are written as literal pixel art below rather than packed into hex
 * so that a wrong pixel is visible in a diff instead of hiding in a constant.
 *
 * Coverage is uppercase-only plus digits and a little punctuation; {@link drawText}
 * upper-cases its input, and anything still unmapped renders as a blank cell rather than
 * throwing — a missing glyph should cost a label, never a map.
 */
import { setPixel, type Raster, type Rgb } from "./png";

/** Glyph width in pixels, before scaling. */
export const GLYPH_W = 5;
/** Glyph height in pixels, before scaling. */
export const GLYPH_H = 7;
/** Horizontal advance per character (glyph + a one-pixel gap), before scaling. */
export const GLYPH_ADVANCE = GLYPH_W + 1;

const GLYPHS: Record<string, readonly string[]> = {
  "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": ["..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".###.", "#...#", "#....", "#..##", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
  ".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
  ",": [".....", ".....", ".....", ".....", ".##..", ".##..", ".#..."],
  ":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
  "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
  "(": ["..##.", ".#...", "#....", "#....", "#....", ".#...", "..##."],
  ")": [".##..", "...#.", "....#", "....#", "....#", "...#.", ".##.."],
  "#": [".#.#.", ".#.#.", "#####", ".#.#.", "#####", ".#.#.", ".#.#."],
  "%": ["##..#", "##.#.", "..#..", ".#...", "#..##", "..##.", "......"],
  "×": [".....", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "....."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};

/** The pixel width `text` occupies at `scale` (the trailing inter-glyph gap is not counted). */
export function textWidth(text: string, scale = 1): number {
  return text.length === 0 ? 0 : (text.length * GLYPH_ADVANCE - 1) * scale;
}

/** Named arguments for {@link drawText}. */
export type DrawTextArgs = {
  /** Left edge of the first glyph, in pixels. */
  x: number;
  /** Top edge of the glyph row, in pixels. */
  y: number;
  text: string;
  color: Rgb;
  /** Integer pixel multiplier; 1 is the native 5×7. Default 1. */
  scale?: number;
};

/**
 * Draw `text` with its top-left corner at `(x, y)`. Input is upper-cased, and any character
 * with no glyph advances the cursor without drawing — so an unexpected symbol leaves a gap
 * rather than a crash or a misaligned line.
 */
export function drawText(raster: Raster, args: DrawTextArgs): void {
  const { x, y, text, color, scale = 1 } = args;
  let cursor = x;
  for (const ch of text.toUpperCase()) {
    const glyph = GLYPHS[ch];
    if (glyph !== undefined) {
      for (let gy = 0; gy < GLYPH_H; gy++) {
        const row = glyph[gy] ?? "";
        for (let gx = 0; gx < GLYPH_W; gx++) {
          if (row[gx] !== "#") continue;
          // One source pixel becomes a scale×scale block — nearest-neighbour, which is what
          // a pixel font wants (any smoothing would turn 5×7 glyphs to mush).
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              setPixel(raster, { x: cursor + gx * scale + dx, y: y + gy * scale + dy }, color);
            }
          }
        }
      }
    }
    cursor += GLYPH_ADVANCE * scale;
  }
}

/**
 * Draw `text` centred horizontally on `centerX`, with its top edge at `y`. `x` is computed,
 * so it is omitted from the arguments rather than passed and ignored — a caller that had to
 * supply a placeholder `x: 0` would read as if the position mattered.
 */
export function drawTextCentered(
  raster: Raster,
  args: Omit<DrawTextArgs, "x"> & { centerX: number },
): void {
  const { centerX, scale = 1 } = args;
  drawText(raster, { ...args, x: Math.round(centerX - textWidth(args.text, scale) / 2) });
}
