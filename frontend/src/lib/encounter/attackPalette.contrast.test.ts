/**
 * Contrast pin for the attack card palette (`comms-attack-reaction-cards` 3.1): every
 * text/background pair `AttackCard.css` draws is ≥ 4.5:1 (WCAG AA body text), the three outcome
 * stamps differ in lightness (not hue alone), and the palette never reads `--gms-accent` (GMS red
 * inside the desktop shell, the old card's 2.6:1 failure). The attack card's sibling pin is
 * `reactionPalette.contrast.test.ts`; both read the token declarations out of the stylesheet, so a
 * token edit is re-checked without a second copy of the hexes living here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS_FILE = join(import.meta.dir, "AttackCard.css");

/** `--ac-<name>: #rrggbb;` declarations, keyed by `<name>`. */
function tokens(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of readFileSync(CSS_FILE, "utf8").matchAll(/--ac-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]!] = m[2]!;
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

const AC = tokens();

/** [text token, background token, where it appears]. */
const PAIRS: [string, string, string][] = [
  ["ink", "bg", "headline, damage numbers, chips, breakdown text, group sums"],
  ["soft", "bg", "story line, breakdown sub rows, accuracy source chips, ledger lines"],
  ["muted", "bg", "second line, type codes, labels, the MISS stamp, a no-op RESIST, shot numbers"],
  ["warn", "bg", "warnings, the DESTROYED chip"],
  ["heat", "bg", "the heat chip"],
  ["fill-ink", "ink", "the HIT stamp"],
  ["fill-ink", "crit", "the CRIT stamp"],
];

describe("attack card palette", () => {
  test("the stylesheet declares every token this test checks (a rename can't silently skip a pair)", () => {
    for (const [fg, bg] of PAIRS) expect([AC[fg], AC[bg]]).not.toContain(undefined);
  });

  for (const [fg, bg, where] of PAIRS) {
    test(`--ac-${fg} on --ac-${bg} ≥ 4.5:1 (${where})`, () => {
      expect(contrast(AC[fg]!, AC[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("HIT, CRIT and MISS stamps differ in lightness: ink fill, crit fill, and the card itself (MISS is outlined)", () => {
    const [hit, crit, miss] = [AC.ink!, AC.crit!, AC.bg!];
    expect(contrast(hit, crit)).toBeGreaterThanOrEqual(1.2);
    expect(contrast(crit, miss)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hit, miss)).toBeGreaterThanOrEqual(4.5);
  });

  test("the ratio math itself: black on white is 21:1", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  test("the card palette never reads --gms-accent", () => {
    const css = readFileSync(CSS_FILE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toContain("--gms-accent");
  });
});
