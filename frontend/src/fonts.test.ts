/**
 * Two cheap, permanent guards that the app's display faces stay self-hosted — no browser needed
 * for either. Mirrors `lib/tokenArt.test.ts`, which asserts shipped `public/` files exist the
 * same way.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC_DIR = import.meta.dir; // frontend/src
const FONTS_DIR = join(import.meta.dir, "../public/fonts");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// ---- regression fence: no Google Fonts host under frontend/src --------------------------------
//
// Built from concatenated fragments, deliberately: the walk below does NOT special-case this
// file, so spelling out a literal contiguous Google Fonts hostname anywhere in this file —
// including in a comment — would make the fence flag itself and fail regardless of the app code.
// Neither this comment nor `fonts.css`'s header may spell one out either.
const GOOGLE_FONT_HOSTS = ["fonts" + ".googleapis" + ".com", "fonts" + ".gstatic" + ".com"];

describe("no Google Fonts references under frontend/src (self-hosted-fonts regression fence)", () => {
  const files = walk(SRC_DIR);

  it("scans a real tree, not an empty or broken one (a bad SRC_DIR would pass vacuously)", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("the walk's substring check actually catches the thing it's guarding against", () => {
    // A synthetic fixture in the exact shape of the regression this guards against — an
    // `@import url("https://<google-fonts-host>/...")` line. NOT read from any real file, so
    // this proves the detection logic rather than the current tree.
    const fixture = `@import url("https://${GOOGLE_FONT_HOSTS[0]}/css2?family=Archivo");`;
    expect(GOOGLE_FONT_HOSTS.some((host) => fixture.includes(host))).toBe(true);
  });

  it("zero references to either Google Fonts host anywhere under frontend/src", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const host of GOOGLE_FONT_HOSTS) {
        if (text.includes(host)) offenders.push(`${file}: ${host}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ---- asset fence: the vendored files actually ship -------------------------------------------

describe("vendored font assets ship under frontend/public/fonts (self-hosted-fonts asset fence)", () => {
  const files = new Set(readdirSync(FONTS_DIR));

  it("ships both latin-subset variable woff2 files", () => {
    expect(files.has("archivo-latin-var.woff2")).toBe(true);
    expect(files.has("jetbrains-mono-latin-var.woff2")).toBe(true);
  });

  it("ships both OFL license texts, one per family", () => {
    expect(files.has("archivo-OFL.txt")).toBe(true);
    expect(files.has("jetbrains-mono-OFL.txt")).toBe(true);
  });

  it("the woff2 files are non-trivially sized (a truncated/zero-byte asset still 'exists')", () => {
    expect(statSync(join(FONTS_DIR, "archivo-latin-var.woff2")).size).toBeGreaterThan(10_000);
    expect(statSync(join(FONTS_DIR, "jetbrains-mono-latin-var.woff2")).size).toBeGreaterThan(10_000);
  });
});
