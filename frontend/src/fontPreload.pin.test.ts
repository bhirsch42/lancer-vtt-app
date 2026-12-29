/**
 * `index.html`'s `<link rel="preload" as="font">` set must stay EXACTLY the set of faces
 * `fonts.css` declares.
 *
 * WHY BOTH DIRECTIONS MATTER, and why they are different failures:
 *  - a face declared in `fonts.css` with NO preload silently gives up the whole win — the tag
 *    was the only thing making the URL visible to Chrome's preload scanner, and nothing goes
 *    red when it's missing;
 *  - a preload for a face the page never requests is WORSE than no tag: Chrome downloads it
 *    anyway, then logs "The resource … was preloaded using link preload but not used within a
 *    few seconds" — a wasted request plus console noise.
 *
 * WHY `crossorigin` IS ASSERTED: fonts are fetched in CORS-anonymous mode even same-origin, so a
 * preload without `crossorigin` does not match the CSS's later request. The result is two
 * downloads and the same unused-preload warning.
 *
 * WHY A TEXT PIN AND NOT A BROWSER FLOW: what a browser proves (Chrome really fetches these files)
 * is recorded in `index.html`'s comment. What DRIFTS is the pair of files — someone adds a third
 * face to `fonts.css`, or renames a woff2 — and that is a cheap static check belonging in the
 * ordinary `bun test`, not behind a multi-minute e2e gate.
 *
 * Controls: both extracted sets are asserted non-empty before they are compared, because an
 * equality assertion between two accidentally-empty sets passes while measuring nothing (a
 * regex that stops matching after a formatting change would otherwise go quietly green).
 */
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FRONTEND_DIR = join(import.meta.dir, ".."); // frontend/
const INDEX_HTML = readFileSync(join(FRONTEND_DIR, "index.html"), "utf8");
const FONTS_CSS = readFileSync(join(import.meta.dir, "fonts.css"), "utf8");

/** Every `<link rel="preload" … as="font" …>` tag in `index.html`, as its raw tag text. */
function fontPreloadTags(html: string): string[] {
  return [...html.matchAll(/<link\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /\brel=["']preload["']/.test(tag) && /\bas=["']font["']/.test(tag));
}

function hrefOf(tag: string): string | null {
  return /\bhref=["']([^"']+)["']/.exec(tag)?.[1] ?? null;
}

/** Every URL a `src: url(...)` in `fonts.css` points at. */
function fontCssUrls(css: string): string[] {
  return [...css.matchAll(/url\(["']([^"']+)["']\)/g)].map((m) => m[1]).filter((u): u is string => u !== undefined);
}

describe("font preloads track fonts.css exactly (boot-warmup Phase 3)", () => {
  const tags = fontPreloadTags(INDEX_HTML);
  const preloaded = tags.map(hrefOf).filter((h): h is string => h !== null);
  const declared = fontCssUrls(FONTS_CSS);

  it("the extractors matched a real, non-empty set on both sides (a vacuous pass would be silent)", () => {
    expect(tags.length).toBeGreaterThan(0);
    expect(preloaded.length).toBe(tags.length); // every tag had a parseable href
    expect(declared.length).toBeGreaterThan(0);
  });

  it("the tag extractor rejects a non-font preload and a plain stylesheet link", () => {
    // Proves the filter discriminates rather than matching every <link> — otherwise the set
    // equality below could pass for the wrong reason on a page with other preloads.
    const fixture = [
      '<link rel="stylesheet" href="/x.css" />',
      '<link rel="preload" href="/x.png" as="image" />',
      '<link rel="preload" href="/x.woff2" as="font" type="font/woff2" crossorigin />',
    ].join("\n");
    expect(fontPreloadTags(fixture).map(hrefOf)).toEqual(["/x.woff2"]);
  });

  it("preloads exactly the faces fonts.css declares — no extra (wasted + warns), none missing", () => {
    expect([...preloaded].sort()).toEqual([...declared].sort());
  });

  it("every font preload carries crossorigin — without it the CSS request does not match it", () => {
    const missing = tags.filter((tag) => !/\bcrossorigin\b/.test(tag)).map((tag) => hrefOf(tag) ?? tag);
    expect(missing).toEqual([]);
  });

  it("every preloaded font file actually ships in public/", () => {
    const absent = preloaded.filter((url) => !existsSync(join(FRONTEND_DIR, "public", url)));
    expect(absent).toEqual([]);
  });
});
