/**
 * Flow — self-hosted-fonts: proves the app renders its real display faces (Archivo +
 * JetBrains Mono) from vendored, same-origin files, and that it never even attempts to reach
 * Google to get them.
 *
 * This needs a real browser: whether Chrome actually painted glyphs with the vendored face or
 * silently fell back to a system font is a rasterization property, and no `bun:test` harness has a
 * layout engine.
 *
 * **`getComputedStyle` is NOT the witness.** It reports what the DECLARED `font-family` resolved to,
 * not which font Chrome rasterized the glyphs with, so it cannot tell a working self-hosted font
 * apart from a fallback that merely shares the declared stack. Ask Chrome directly via CDP instead
 * (`newCDPSession` → `DOM.enable` + `CSS.enable` → `DOM.getDocument`/`DOM.querySelector` →
 * `CSS.getPlatformFontsForNode`), which reports the font(s) actually used to rasterize an element's
 * child text nodes, plus whether each was a real ("custom") font or a system fallback.
 * `kiss-emote.e2e.ts` documents the same limit for the emoji-font case.
 *
 * **The surface.** The GM's shell with CHEATSHEET open is the shallowest surface carrying BOTH
 * vendored faces at once: the strip footer's LIVE label (`.shell-strip-foot`, `shell.css`) is
 * `font-family: "JetBrains Mono"`, and the cheatsheet's reading prose (`.gms-cheatsheet-page`,
 * `cheatsheet.css`) is `font-family: "Archivo"`. GM login reaches it with no roster, no pilot
 * selection, and no encounter. The `/login` terminal can't stand in — it sets every one of its own
 * text elements to JetBrains Mono explicitly, so it never exercises Archivo.
 *
 * **The elements**, both leaves with their own direct text: the first skill-check step
 * (`.gms-cheatsheet-steps li`, plain prose) for Archivo, and the strip footer's LIVE
 * label (`.shell-live`) for JetBrains Mono. Neither selector nests inside the
 * other, so each CDP query can't pick up the other's family.
 *
 * **`startsWith`, not `===`, on the family name.** `getPlatformFontsForNode` reports the concrete
 * INSTANCE of a variable font Chrome rasterized with, not the CSS family — a weight-600 Archivo
 * reports `familyName: "Archivo SemiBold"`, so an `=== "Archivo"` assertion fails against a
 * perfectly healthy self-hosted face, and breaks again on any weight change. `startsWith`
 * + `isCustomFont` tracks the property instead of the weight; neither face is installed
 * system-wide, so a fallback cannot satisfy the prefix.
 *
 * **What makes the assertion discriminating:** with Google blocked (below), an app that could only
 * reach these faces over the network would rasterize both elements with a system fallback and get
 * `familyName`/`isCustomFont` back wrong. Vendored `@font-face` files load from this same origin
 * regardless of network state.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { loginAsGm, openApp } from "./steps";

const chrome = resolveChrome();

/** What `CSS.getPlatformFontsForNode` reports for one font actually used to rasterize text. */
type PlatformFontUsage = {
  familyName: string;
  postScriptName: string;
  isCustomFont: boolean;
  glyphCount: number;
};

/**
 * Ask Chrome, via CDP, which font(s) it actually rasterized `selector`'s child text nodes
 * with. This is the ONLY technique in this suite that can distinguish a working self-hosted
 * font from a same-named fallback — see the file header. A fresh `CDPSession` is opened and
 * detached per call so callers can query multiple elements without session bookkeeping.
 */
async function platformFontsFor(page: Page, selector: string): Promise<PlatformFontUsage[]> {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("DOM.enable");
    await client.send("CSS.enable");
    const { root } = await client.send("DOM.getDocument");
    const { nodeId } = await client.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (nodeId === 0) throw new Error(`platformFontsFor: no element matched selector ${JSON.stringify(selector)}`);
    const { fonts } = await client.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts;
  } finally {
    await client.detach();
  }
}

describe.skipIf(chrome === null)("self-hosted fonts — no Google, real rasterized faces", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the GM shell never requests Google Fonts, and rasterizes Archivo + JetBrains Mono locally", async () => {
    const page = await stack.newPage();

    // (1) Block: if the app still depended on the network fetch, aborting it would make the
    // page fail to load the "real" faces — which is exactly the fix-minus red this flow needs
    // to witness. (2) Record: a positive log of any attempt, asserted empty below — proves we
    // don't even TRY, complementing (1)'s proof that we don't NEED to.
    const blockedRequests: string[] = [];
    for (const hostGlob of ["**/fonts.googleapis.com/**", "**/fonts.gstatic.com/**"]) {
      await page.route(hostGlob, (route) => route.abort());
    }
    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("fonts.googleapis.com") || url.includes("fonts.gstatic.com")) blockedRequests.push(url);
    });

    await loginAsGm(page, stack.frontendUrl);

    // Open CHEATSHEET from the strip — see file header for why this surface and these elements.
    await openApp(page, "CHEATSHEET");

    // POSITIVE WITNESSES first: real, visible, state-independent text in both faces — required
    // for `getPlatformFontsForNode` to have rasterized anything at all (an element with no
    // painted glyphs reports an empty font list, which would make the assertions below vacuous).
    const step = page.locator(".gms-cheatsheet-steps li").first();
    await step.waitFor({ state: "visible", timeout: 15000 });
    await page.locator(".shell-strip-foot .shell-live").waitFor({ state: "visible", timeout: 15000 });

    // THE WITNESS — see the file header for what makes this discriminating.
    const proseFonts = await platformFontsFor(page, ".gms-cheatsheet-steps li");
    expect(proseFonts.some((f) => f.familyName.startsWith("Archivo") && f.isCustomFont && f.glyphCount > 0)).toBe(true);

    const stripLabelFonts = await platformFontsFor(page, ".shell-strip-foot .shell-live");
    expect(
      stripLabelFonts.some((f) => f.familyName.startsWith("JetBrains Mono") && f.isCustomFont && f.glyphCount > 0),
    ).toBe(true);

    // No fallback contamination: every glyph on both elements came from a loaded web font, not a
    // system face. This is what catches a font subset failing to cover real UI text — a partial
    // cover shows up as a SECOND, non-custom entry alongside the correct one, which the
    // `.some(...)` assertions above would happily ignore.
    for (const fonts of [proseFonts, stripLabelFonts]) {
      expect(fonts.every((f) => f.isCustomFont)).toBe(true);
    }

    // The negative, made meaningful by the positive witnesses above: this page just rendered
    // both faces correctly (proven by the two assertions above), so an empty `blockedRequests`
    // here can only mean the app never tried Google for them — not that the route/request
    // probes never armed in the first place.
    expect(blockedRequests).toEqual([]);

    await page.close();
  }, 30000);
});
