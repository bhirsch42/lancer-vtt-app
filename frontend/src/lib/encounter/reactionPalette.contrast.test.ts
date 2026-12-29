/**
 * Contrast pin for the reaction card palette (`comms-attack-reaction-cards` 4.1): every
 * text/background pair the COMMS `DecisionCard` and the shared `ReactionStakes` tiles use is
 * ≥ 4.5:1 (WCAG AA body text). The old card drew its buttons in `--gms-accent`, GMS red inside the
 * desktop shell, at 2.6:1; this is the test that keeps that from coming back.
 *
 * Reads the token declarations straight out of the two stylesheets, so a token edit is re-checked
 * without a second copy of the hexes living here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** `--<prefix>-<name>: #rrggbb;` declarations in one stylesheet, keyed by `<name>`. */
function tokens(file: string, prefix: string): Record<string, string> {
  const css = readFileSync(file, "utf8");
  const out: Record<string, string> = {};
  for (const m of css.matchAll(new RegExp(`--${prefix}-([a-z-]+):\\s*(#[0-9a-fA-F]{6})\\s*;`, "g"))) out[m[1]!] = m[2]!;
  return out;
}

/** WCAG 2.x relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const DC = tokens(join(import.meta.dir, "..", "..", "routes", "home", "decision-card.css"), "dc");
const RS = tokens(join(import.meta.dir, "ReactionStakes.css"), "rs");

/** [text token, background token, where it appears]. */
const DARK_PAIRS: [string, string, string][] = [
  ["ink", "bg", "question, tile values, outlined button labels"],
  ["muted", "bg", "decider label, tile labels, summary, a spectator's inert buttons"],
  ["label", "bg", "the REACTION · <unit> header"],
  ["fill-ink", "ink", "the filled accept button"],
];
const LIGHT_PAIRS: [string, string, string][] = [
  ["ink", "bg", "tile values on the prompt window's paper"],
  ["muted", "bg", "tile labels and summary on the prompt window's paper"],
];

describe("reaction card palette — every text/background pair ≥ 4.5:1", () => {
  test("the stylesheets declare every token this test checks (a rename can't silently skip a pair)", () => {
    for (const [fg, bg] of DARK_PAIRS) expect([DC[fg], DC[bg]]).not.toContain(undefined);
    for (const [fg, bg] of LIGHT_PAIRS) expect([RS[fg], RS[bg]]).not.toContain(undefined);
  });

  for (const [fg, bg, where] of DARK_PAIRS) {
    test(`COMMS card: --dc-${fg} on --dc-${bg} (${where})`, () => {
      expect(contrast(DC[fg]!, DC[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const [fg, bg, where] of LIGHT_PAIRS) {
    test(`prompt window: --rs-${fg} on --rs-${bg} (${where})`, () => {
      expect(contrast(RS[fg]!, RS[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("the ratio math itself: black on white is 21:1, a colour on itself is 1:1", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#23211c", "#23211c")).toBe(1);
  });

  test("the card palette never reads --gms-accent", () => {
    const css = readFileSync(join(import.meta.dir, "..", "..", "routes", "home", "decision-card.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toContain("--gms-accent");
  });
});
