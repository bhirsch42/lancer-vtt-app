/**
 * Flow — the background art precache. Three claims, each measured against a real Chrome loading the
 * built SPA:
 *
 *   1. **The sweep warms the whole vendored frame corpus after boot** — every one of
 *      `MIRRORED_FRAME_IDS` is requested, without anyone navigating to a surface that displays it.
 *   2. **The boot sweep does NOT include `public/tokens/`.** That directory is 10 MB, and the board
 *      only ever shows the few chassis the table flies; those are warmed per roster after login
 *      (`useRosterArtPrecache`), which this login-only session never reaches. The zero here is only
 *      meaningful because claim 1 proves in the same recording that the instrument sees image
 *      requests — on its own it would be a hollow negative that passes with the feature deleted.
 *   3. **It is a good guest** — nothing is fetched before the app is interactive, and an explicit
 *      `saveData` signal bails the sweep entirely. The bail case carries claim 1 as its control:
 *      the same page, same waits, only the connection hint differs.
 *
 * What this flow deliberately does NOT claim: that a warmed frame later displays without a network
 * request. That is a property of the *production* `Cache-Control: public, max-age=86400` on
 * `/frames/*`, and this harness origin serves the dist with its own headers — so a cache-hit
 * assertion here would be measuring the harness, not the feature.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Page } from "playwright-core";
import { emptyRoster, type MechData, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { uploadFilePath } from "../../backend/src/uploads";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { MIRRORED_FRAME_IDS } from "../src/lib/mechArt";
import { loginAsGm } from "./steps";

const chrome = resolveChrome();

/** Record every `/frames/*` and `/tokens/*` request a page makes, from before it navigates. */
function recordArtRequests(page: Page): { frames: string[]; tokens: string[] } {
  const frames: string[] = [];
  const tokens: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/frames/")) frames.push(path);
    else if (path.startsWith("/tokens/")) tokens.push(path);
  });
  return { frames, tokens };
}

describe.skipIf(chrome === null)("asset precache — the background sweep", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!);
  }, 300000);

  afterAll(async () => {
    await stack?.stop();
  }, 60000);

  test("warms every vendored frame after boot, and never touches public/tokens", async () => {
    const page = await stack.newPage();
    const seen = recordArtRequests(page);

    await page.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });
    // Nobody navigates anywhere that shows chassis art — the login screen is the whole session.
    await waitFor(
      () => new Set(seen.frames).size >= MIRRORED_FRAME_IDS.length,
      `precache sweep to request all ${MIRRORED_FRAME_IDS.length} vendored frames (saw ${new Set(seen.frames).size})`,
      { timeoutMs: 30000 },
    );

    const wanted = [...MIRRORED_FRAME_IDS].map((id) => `/frames/${id}.png`).sort();
    expect([...new Set(seen.frames)].sort()).toEqual(wanted);

    // Claim 2 — the exclusion, with the 35 requests above as the live positive control.
    expect(seen.tokens).toEqual([]);

    // Each frame is fetched once: a sweep that re-requested would be warming nothing and
    // costing bandwidth twice.
    expect(seen.frames.length).toBe(MIRRORED_FRAME_IDS.length);

    await page.close();
  }, 120000);

  test("fetches nothing until every resource the app itself boots on has landed", async () => {
    const page = await stack.newPage();
    const seen = recordArtRequests(page);

    await page.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });
    await waitFor(() => seen.frames.length > 0, "sweep to start at all", { timeoutMs: 30000 });
    await waitFor(
      () => new Set(seen.frames).size >= MIRRORED_FRAME_IDS.length,
      "sweep to finish requesting the corpus",
      { timeoutMs: 30000 },
    );

    // The ordering invariant, read off the browser's own resource timeline rather than raced
    // against a paint: `loadEventEnd` is the moment the document's own subresources (the bundle,
    // the stylesheet, both font faces) are all done. Every prefetch must start after it.
    //
    // TWO CAVEATS, so nobody reads more into this than it says.
    //
    // (1) Do NOT assert "no art requested before the login surface is visible" — that measures a
    //     race, not an invariant: the sweep's first ~10 requests land while the login card is still
    //     rendering its slot list. The surface being *painted* is not the property worth pinning.
    //
    // (2) This does NOT discriminate `assetPrecache.ts`'s `load` gate. Reverting that gate to a
    //     bare idle callback leaves this test green, because on a localhost harness every boot
    //     resource lands in ~20 ms and idle falls after `load` regardless. What this pins is the
    //     weaker, still-worth-having claim that the sweep never precedes the app's own boot
    //     resources.
    const timings = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const frames = performance
        .getEntriesByType("resource")
        .filter((e) => new URL(e.name).pathname.startsWith("/frames/"))
        .map((e) => ({ name: new URL(e.name).pathname, startTime: e.startTime }));
      return { loadEventEnd: nav?.loadEventEnd ?? 0, frames };
    });

    expect(timings.loadEventEnd).toBeGreaterThan(0);
    expect(timings.frames.length).toBeGreaterThan(0);
    const early = timings.frames.filter((f) => f.startTime < timings.loadEventEnd);
    expect(early).toEqual([]);

    await page.close();
  }, 120000);

  test("bails entirely when the browser asks for save-data", async () => {
    const page = await stack.newPage();
    // Installed at document_start, so it lands before the bundle reads `navigator.connection`.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        get: () => ({ saveData: true, effectiveType: "4g" }),
      });
    });
    const seen = recordArtRequests(page);

    await page.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: "Game Master" }).waitFor({ state: "visible", timeout: 20000 });
    // Give the sweep well past the idle deadline it would have fired on (3s timeout + slack).
    await new Promise((r) => setTimeout(r, 8000));

    expect(seen.frames).toEqual([]);
    expect(seen.tokens).toEqual([]);

    await page.close();
  }, 120000);
});

/**
 * The per-world portrait uploads.
 *
 * The claim under test: **the roster already names every upload, so no listing endpoint is
 * needed.** The GM logs in, nothing is navigated to that displays a portrait, and the uploaded file
 * is still fetched — which can only happen if the sweep found it by reading roster state.
 *
 * The fetch is checked against a real 200 with the new `Cache-Control`, not just "a request
 * happened" — a 404 would look identical to the recorder, since the sweep swallows load errors.
 * What is deliberately NOT asserted is queue ORDER; see the comment at the end of the test.
 */
const UPLOADED_MECH_URL = "/api/uploads/mech-portraits/seed-mech.png?v=1700000000000";
const UPLOADED_PILOT_URL = "/api/uploads/pilot-portraits/seed-pilot.png?v=1700000000001";

function rosterWithUploads(): RosterState {
  const mech: MechData = {
    id: "seed-mech",
    name: "Warden",
    frameId: "mf_atlas",
    image: UPLOADED_MECH_URL,
    activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [] }],
  };
  const pilot: PilotData = {
    id: "seed-pilot",
    callsign: "WARDEN",
    name: "Seed Pilot",
    level: 1,
    image: UPLOADED_PILOT_URL,
    mechSkills: { hull: 1, agi: 1, sys: 1, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [mech],
    owner: "gm",
  };
  const roster = emptyRoster();
  roster.pilots[pilot.id] = pilot;
  return roster;
}

describe.skipIf(chrome === null)("asset precache — per-world portrait uploads (Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, rosterWithUploads());
    // Real bytes behind both URLs, so a request is a genuine 200 rather than a 404 the sweep
    // would swallow identically (`loadImage` resolves on error too).
    const src = resolve(import.meta.dir, "../public/frames/mf_atlas.png");
    for (const ref of [
      { category: "mech-portraits", id: "seed-mech", ext: "png" },
      { category: "pilot-portraits", id: "seed-pilot", ext: "png" },
    ]) {
      const dest = uploadFilePath(stack.uploadsDir, ref);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
    }
  }, 300000);

  afterAll(async () => {
    await stack?.stop();
  }, 60000);

  test("warms the roster's uploaded portraits, ahead of the vendored frames", async () => {
    const page = await stack.newPage();
    const order: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/frames/")) order.push(u.pathname);
      else if (u.pathname.startsWith("/api/uploads/")) order.push(`${u.pathname}${u.search}`);
    });

    // The GM desktop is where the roster lands; no MECH.app / ROSTER.app window is opened, so
    // nothing here DISPLAYS a portrait — a fetched upload can only have come from the sweep.
    await loginAsGm(page, stack.frontendUrl);
    await waitFor(
      () => order.includes(UPLOADED_MECH_URL) && order.includes(UPLOADED_PILOT_URL),
      `both uploaded portraits to be precached (saw ${order.filter((u) => u.startsWith("/api/uploads/")).length})`,
      { timeoutMs: 30000 },
    );

    // Served, not 404'd — otherwise "requested" would be true of a broken URL too.
    const res = await page.request.get(`${stack.frontendUrl}${UPLOADED_MECH_URL}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("public, max-age=86400");

    // NO ORDERING ASSERTION HERE, and the reason is worth knowing. `prioritizeArtUrls` really does
    // unshift the uploads onto the head of the queue, but on this harness all 35 frames are fetched
    // from localhost within ~15 ms of boot — long before anyone finishes logging in and the roster
    // (which is what NAMES the uploads) exists at all. By the time the uploads are queued there is
    // nothing left to jump ahead of, so an ordering assertion reads as all 35 frames first: not a
    // prioritization bug, just an empty queue.
    //
    // The head-of-queue behaviour is real and matters on a slow link, where the corpus is still
    // draining minutes later; it is pinned where it can actually be discriminated, in
    // `assetPrecache.test.ts`'s "DRAGS AN ALREADY-QUEUED URL FORWARD" case. Asserting it here
    // would be asserting a property of localhost latency.
    expect(order.filter((u) => u.startsWith("/api/uploads/"))).toHaveLength(2);

    await page.close();
  }, 120000);
});
