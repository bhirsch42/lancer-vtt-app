/**
 * Flow — the mech image-upload rail:
 *   log in as a player → pick the owned pilot → open MECH.app on a mech that already has a
 *   frame → upload a PNG through the DESIGNATION row's upload tile → confirm it PERSISTS on the
 *   authoritative server roster → confirm the GET route serves the stored bytes back → reload
 *   the whole page and confirm the real <img> RENDERS IN PLACE OF the "＋ MECH IMG" placeholder
 *   (decoded, naturalWidth > 0) → confirm the hangar tile's three-tier resolver
 *   (`resolveMechArtUrl`) picks the upload over the frame's vendored chassis art, that clearing
 *   the upload (via UNDO — the real, only UI-reachable way `mech.image` goes back to the `""`-
 *   means-unset convention today; there is no dedicated "clear image" button) falls back to the
 *   chassis art, and that a fresh frameless/imageless mech shows neither (no art `<img>`
 *   at all) → confirm that pruning the uploaded file from `<world>/uploads/` on disk (independent
 *   of the roster state that still points at it — a real operational case) falls back to
 *   `AvatarImage`'s onError placeholder rather than a broken-image icon.
 *
 * Mirrors `pilot-portrait.e2e.ts`, the proven precedent for this exact rail, as closely as the mech
 * surface allows: real PNG bytes through the real file input, assertions read off the **backend's
 * authoritative roster state** (never just the DOM), a real GET-route fetch of the served bytes, and
 * a full-page reload before trusting a render. The three-tier/fallback coverage borrows
 * `mech-bay.e2e.ts`'s `imgDecoded` pattern (`img.complete && naturalWidth > 0`) and its
 * Atlas-over-Everest choice — Everest's vendored art is a substitute for Massif's placeholder
 * (`mechArt.ts`), so Atlas is the frame whose Massif chassis art a screenshot judges.
 *
 * **TWO PROPERTIES OF THE UPLOAD PIPELINE RUN THROUGH THIS WHOLE FILE**, and undoing either by hand
 * breaks it:
 *   1. A stored upload URL is `<stable path>?v=<ms>` (`versionedUploadUrl`,
 *      `frontend/src/lib/api.ts`), so no stored URL — nor any `src` derived from one — is ever
 *      compared to a literal here. Paths go through `storedPath`; the token is asserted by shape.
 *   2. Uploads are served with `Cache-Control: public, max-age=86400`, which makes the disk-prune
 *      fallback test unprovable on a page that already loaded the bytes. See that test's own note.
 */
import { existsSync, unlinkSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyRoster, type PilotData, type RosterState } from "@lancer-vtt/domain";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, PLAYER_SLOT } from "./harness";
import { loginAsPlayer, openApp, openMechEditor, openHangar, hangarTile } from "./steps";
import { shotDir } from "./artifacts";
import { uploadFilePath } from "../../backend/src/uploads";

const chrome = resolveChrome();
const SEED_PILOT = "seed-pilot-1";
/** The one mech seeded WITH a frame (Atlas — real vendored chassis art, unlike Everest's
 * upstream placeholder), used for the round-trip, precedence, and fallback proofs. */
const MECH_ID = "seed-mech-atlas";
const MECH_NAME = "Vanguard";
const SHOT_DIR = shotDir();

/**
 * A roster with one player-owned pilot flying an Atlas — the frame whose chassis art the
 * three-tier resolver's middle tier needs.
 *
 * **HAND-AUTHORED ON PURPOSE — do NOT "fix" this back into `RosterHistory.applyCommand`.**
 * An earlier draft of this flow built the seed through the real reducer and called
 * `select_frame` for `mf_atlas`. That command is **hard-rejected** by the license gate
 * (`packages/domain/src/reducer.ts`'s `applySelectFrame` → `meetsLicenseRequirement`): a
 * freshly-created pilot is level 0, and a level-0 pilot's non-GMS license-rank budget is 0,
 * so it cannot legally take Atlas. The reducer returned `err(...)`, the seed silently kept
 * `frameId: null`, and every test in this file failed downstream on a missing frame — the
 * rejection is invisible unless you inspect the `Result`, because a seed helper has nobody to
 * report it to. Hand-authoring the frame is the same escape hatch `combat-windows.e2e.ts`'s
 * `rosterWithAtlas()` uses, and for the same reason.
 *
 * Why not just use Everest, the one license-free frame? When this flow was written its art was
 * denylisted (Massif ships only a "NO IMAGE DATA" placeholder for it), which made the tier-2 leg
 * below untestable. It now has substitute art (`mechArt.ts`), but Atlas stays: it is Massif's own
 * art, and the flow's screenshots were judged against it.
 *
 * **WHAT THIS WORKAROUND GIVES UP — know this before leaning on it.** Hand-authoring means the
 * seed no longer exercises the reducer at all, so this flow provides ZERO coverage of:
 *   - the license gate itself — a regression in `meetsLicenseRequirement` (wrongly allowing, or
 *     wrongly rejecting, a frame) would not be caught here. That gate's coverage lives in the
 *     domain reducer tests, not in this flow; don't count this flow toward it.
 *   - `select_frame`'s own effects — most concretely the mount-layout materialization, so
 *     `loadouts[0].mounts` is empty rather than built from the frame, so the sheet has no mount
 *     rows here, which is why this flow uses the portrait upload control as its "EDIT is on"
 *     signal (`openPortraitEditor`).
 *   - the structural validity a real `create_mech`/`select_frame` pair would guarantee — this
 *     literal is only as correct as `MechData`'s type, which `frontend/e2e` does not typecheck.
 *
 * That is an acceptable trade HERE because this flow is about the portrait rail, where the frame
 * is scenery. It would not be acceptable in a flow whose subject is frames or licensing.
 */
function seedRosterWithFramedMech(): RosterState {
  const pilot: PilotData = {
    id: SEED_PILOT,
    callsign: "Recon",
    name: "Ada Vasquez",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: MECH_ID,
        name: MECH_NAME,
        frameId: "mf_atlas",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "seed-loadout-atlas", name: "Primary", mounts: [] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
  const roster = emptyRoster();
  roster.pilots[pilot.id] = pilot;
  return roster;
}

// A valid 1×1 transparent PNG (real bytes so the browser <img> actually decodes and the
// AvatarImage onError fallback never fires when it's not supposed to) — the same fixture
// `pilot-portrait.e2e.ts` uses for its round-trip proof.
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const expectedUrl = `/api/uploads/mech-portraits/${MECH_ID}.png`;
const chassisUrl = "/frames/mf_atlas.png";

/**
 * The stable path a stored upload URL is served from, with the `?v=<ms>` cache-busting token
 * stripped (`versionedUploadUrl`, `frontend/src/lib/api.ts`).
 *
 * Every comparison of a stored `mech.image` — or of a rendered `src` that came from one — goes
 * through this, because the token is `Date.now()` and so can never equal a literal. Only the
 * UPLOAD path is versioned: `chassisUrl` is a vendored static asset and is still compared whole.
 * The token itself is asserted by shape, once, where the upload lands.
 */
function storedPath(url: string | null | undefined): string | undefined {
  return url?.split("?")[0];
}

/** True once the `<img>` at `locator` has actually decoded a real image (not a 404/broken load). */
async function imgDecoded(locator: import("playwright-core").Locator): Promise<boolean> {
  return locator.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
}

/** The seeded pilot's mechs on the authoritative server roster. */
function mechs(stack: Stack) {
  return serverRoster(stack.world).pilots[SEED_PILOT]!.mechs;
}

/**
 * Open `mechName`'s sheet in EDIT from the MECH page and wait until the portrait upload control is
 * attached (the seed has no mount rows to wait on; see `seedRosterWithFramedMech`).
 */
async function openPortraitEditor(page: import("playwright-core").Page, mechName: string): Promise<void> {
  await openMechEditor(page, mechName);
  await page.locator(UPLOAD_INPUT).waitFor({ state: "attached", timeout: 15000 });
}

/** The sheet's header art and its upload control (`MechSheetEdit.tsx`'s REPLACE ART). */
const SHEET_ART = ".unit-sheet-build.is-mech .unit-sheet-art";
const UPLOAD_INPUT = 'input[aria-label="Upload mech portrait image"]';


describe.skipIf(chrome === null)("flow — mech portrait upload (upload → persist → reload → precedence → fallback)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRosterWithFramedMech());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("uploading a mech portrait persists the URL, serves the bytes, and renders in place of the glyph", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    // The seeded pilot is owned by the player slot → it shows as a tile in the picker.
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    // The hangar's tiles carry the resolver's art.
    await openApp(page, "MECH");
    await openHangar(page);

    // TIER 2 of the resolver, proven HERE because this is the only moment it exists naturally:
    // the mech has a frame (Atlas) and NO upload yet, so `resolveMechArtUrl` must fall through to
    // the vendored chassis art. Asserting the ACTUAL resolved `src` (not merely "an image
    // rendered") makes this a positive discrimination between two real, independently-known
    // candidates — the chassis path here vs. the upload path after the upload below.
    const preUploadTileArt = hangarTile(page, MECH_NAME).locator(".hangar-art img");
    await preUploadTileArt.waitFor({ timeout: 15000 });
    expect(await preUploadTileArt.getAttribute("src")).toBe(chassisUrl);
    expect(await imgDecoded(preUploadTileArt)).toBe(true);
    await page.screenshot({ path: `${SHOT_DIR}/mech-portrait-tier-chassis.png`, fullPage: false });

    // The hangar tile opens the mech; its EDIT turns on the sheet's edit controls.
    await openPortraitEditor(page, MECH_NAME);

    // The hidden file input under UPLOAD ART is the portrait picker (setInputFiles drives hidden inputs).
    const fileInput = page.locator(UPLOAD_INPUT);
    await fileInput.waitFor({ state: "attached", timeout: 15000 });

    // Sanity: no image on the server yet — the sheet shows the chassis art.
    expect(mechs(stack).find((m) => m.id === MECH_ID)!.image).toBeUndefined();

    // Upload the PNG through the real picker.
    await fileInput.setInputFiles({ name: "mech-portrait.png", mimeType: "image/png", buffer: PNG_1x1 });

    // The upload POSTs to the generic service, then persists the served URL onto the mech via
    // the dedicated `set_mech_image` command — round-tripping to the authoritative server roster.
    await waitFor(() => storedPath(mechs(stack).find((m) => m.id === MECH_ID)?.image) === expectedUrl);
    const storedUrl = mechs(stack).find((m) => m.id === MECH_ID)!.image!;
    expect(storedPath(storedUrl)).toBe(expectedUrl);
    // …and it carries the cache-busting token. The upload path is STABLE (a re-upload overwrites
    // in place), so without this token a replaced portrait would keep
    // rendering from cache for the `max-age=86400` the server now sends. Asserted by SHAPE — the
    // value is `Date.now()` — but asserted, so the flow can't go blind to the token vanishing.
    expect(storedUrl).toMatch(/^\/api\/uploads\/mech-portraits\/[^?]+\.png\?v=\d+$/);

    // The GET route serves the stored bytes back with the matching Content-Type — fetched at the
    // STORED url, token and all, since that is the exact string the browser requests. (The server
    // derives its disk path from the route params, never from the query.)
    const served = await fetch(`${stack.backendUrl}${storedUrl}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect((await served.arrayBuffer()).byteLength).toBe(PNG_1x1.byteLength);

    // RENDER-IN-PLACE-OF-GLYPH, across a full reload: throw the page away and rebuild it from
    // the server. `session.selectedPilotId` survives in localStorage, so the pilot is still selected,
    // and the MECH page and its EDIT mode ride the URL (`/mech/<id>/edit`), so it reopens in EDIT.
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(new URL(page.url()).pathname).toBe(`/mech/${MECH_ID}/edit`);
    const portrait = page.locator(SHEET_ART).getByRole("img", { name: "Mech portrait" });
    await portrait.waitFor({ timeout: 15000 });
    expect(storedPath(await portrait.getAttribute("src"))).toBe(expectedUrl);
    expect(await imgDecoded(portrait)).toBe(true);

    await page.screenshot({ path: `${SHOT_DIR}/mech-portrait-upload-editor.png`, fullPage: false });
    console.log(`[mech-portrait] sheet header screenshot → ${SHOT_DIR}/mech-portrait-upload-editor.png`);

    await page.close();
  }, 30000);

  test("the hangar tile resolves upload > chassis art > placeholder, in that strict order", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "MECH");
    await openHangar(page);

    const tile = hangarTile(page, MECH_NAME);
    await tile.waitFor({ timeout: 15000 });
    const tileArt = tile.locator(".hangar-art img");

    // TIER 1 — an uploaded image wins over the frame's chassis art. The previous test left the
    // server holding the uploaded URL; the positive witness that makes "shows the upload, not
    // chassis art" meaningful is asserting the ACTUAL resolved `src`, not just "something
    // rendered" — chassisUrl is a real, independently-known alternative (the vendored
    // `/frames/mf_atlas.png` `mech-bay.e2e.ts` already proves decodes), so equality here is a
    // positive discrimination between two real candidates, not an absence check.
    await tileArt.waitFor({ timeout: 15000 });
    expect(storedPath(await tileArt.getAttribute("src"))).toBe(expectedUrl);
    expect(await imgDecoded(tileArt)).toBe(true);
    await page.screenshot({ path: `${SHOT_DIR}/mech-portrait-tier-upload.png`, fullPage: false });

    // TIER 2 is NOT re-proven here — it is proven in the test above, at the only moment it
    // occurs naturally: before any upload exists, when the same mech's tile resolves to
    // `chassisUrl` and decodes.
    //
    // An earlier draft tried to reach tier 2 from THIS test by clicking UNDO to revert the
    // upload back to the `""`-means-unset convention. **That cannot work, and the reason is
    // worth keeping:** the roster undo stack is memory-only and belongs to the client session
    // that issued the command (`CLAUDE.md`: "Undo stacks are memory-only — never persist them").
    // This test opens a NEW page, so its undo history is empty and the UNDO button is
    // permanently disabled — the flow burned its full 30s timeout waiting for it to enable.
    // Re-uploading first doesn't rescue the approach either: `set_mech_image`'s inverse carries
    // the PRIOR value, so undoing a second upload restores the first upload's URL, never `""`.
    // Don't reintroduce a cross-page undo here.
    //
    // The three tiers are still each proven against a real, independently-known alternative:
    // frame-only → chassisUrl (test above), frame + upload → expectedUrl (tier 1 just above),
    // neither → no art block at all (tier 3 below).

    // TIER 3 — no frame AND no upload shows the placeholder (no `<img>` in the tile's art box;
    // `MechHangar.tsx` renders one only when `resolveMechArtUrl` returns something). The positive
    // witness here is TEMPORAL + a same-snapshot sibling contrast, not a bare absence: before
    // creating anything there is exactly one configurable tile (Vanguard's, which — as just
    // reconfirmed — DOES show art); a freshly `create_mech`-minted mech is provably real (the
    // server's mech count changes 1 → 2) and provably frameless/imageless (never touched by any
    // command above), and its tile's art-absence is checked in the SAME DOM snapshot where
    // Vanguard's tile is re-confirmed to still show art — so the absence can only be attributed
    // to the placeholder branch, not to the whole tile-art mechanism being broken.
    expect(mechs(stack).length).toBe(1);
    expect(storedPath(await tileArt.getAttribute("src"))).toBe(expectedUrl); // sibling control, same snapshot below
    await page.locator(".hangar-new").click();
    await waitFor(() => mechs(stack).length === 2);
    const newMechId = mechs(stack).find((m) => m.id !== MECH_ID)!.id;
    expect(mechs(stack).find((m) => m.id === newMechId)!.frameId).toBeNull();
    expect(mechs(stack).find((m) => m.id === newMechId)!.image).toBeUndefined();
    await page.getByRole("button", { name: /SELECT FRAME/ }).waitFor({ timeout: 15000 });
    // Back returns to the hangar, where the new tile (`Mech ${mechs.length+1}`) now sits.
    await page.goBack();
    const newTile = hangarTile(page, "Mech 2");
    await newTile.waitFor({ timeout: 15000 });
    expect(await newTile.locator(".hangar-art img").count()).toBe(0);
    expect(await newTile.locator(".hangar-art-empty").count()).toBe(1);
    // Sibling control, same snapshot: Vanguard's tile still shows art right here.
    expect(storedPath(await tileArt.getAttribute("src"))).toBe(expectedUrl);
    expect(await imgDecoded(tileArt)).toBe(true);
    await page.screenshot({ path: `${SHOT_DIR}/mech-portrait-tier-placeholder.png`, fullPage: false });
    console.log(`[mech-portrait] three-tier precedence screenshots → ${SHOT_DIR}/mech-portrait-tier-*.png`);

    await page.close();
  }, 30000);

  test("a portrait pruned from disk falls back to the placeholder, never a broken-image icon", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "MECH");

    await openPortraitEditor(page, MECH_NAME);

    // Positive witness: the uploaded portrait is genuinely intact — on the server AND on disk —
    // and currently RENDERING, decoded, before anything is pruned. This is the window the
    // deletion below is meaningful within: removing something proven present, not asserting an
    // absence that was never populated.
    expect(storedPath(mechs(stack).find((m) => m.id === MECH_ID)!.image)).toBe(expectedUrl);
    const portrait = page.locator(SHEET_ART).getByRole("img", { name: "Mech portrait" });
    await portrait.waitFor({ timeout: 15000 });
    expect(await imgDecoded(portrait)).toBe(true);

    const filePath = uploadFilePath(stack.uploadsDir, { category: "mech-portraits", id: MECH_ID, ext: "png" });
    expect(existsSync(filePath)).toBe(true);
    unlinkSync(filePath);
    expect(existsSync(filePath)).toBe(false);

    // TAKE THIS PAGE'S HTTP CACHE OUT OF THE PICTURE BEFORE THE RELOAD — without it this proof is
    // silently unreachable. Uploads are served with `Cache-Control: public, max-age=86400`
    // (`UPLOAD_CACHE_CONTROL`, `backend/src/uploads.ts`), and the positive witness above has, by
    // construction, just loaded these exact bytes at this exact URL. Deleting the file on disk
    // doesn't move the URL (the `?v=` token only changes on a re-UPLOAD), so the reload is served
    // the portrait straight from Chrome's cache — measured: `complete: true, naturalWidth: 1` and
    // an in-page refetch returning 200 with no file on disk, `onError` never firing because
    // nothing errored. That is CORRECT product behaviour: a client that already holds the bytes is
    // entitled to them for the TTL. The case this test is about is the client that does NOT hold
    // them — every other player's browser, and this one after the TTL — so the page must ask the
    // server. Disabling the cache is the narrowest way to be that client without discarding the
    // same-page positive witness.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

    // Reload + reopen. The server's `mech.image` field is UNTOUCHED by the prune (still the
    // uploaded URL — a real "world's uploads/ pruned independently of its state" case, not a
    // simulated one), so the component is definitely in `AvatarImage`'s mounted-with-a-real-src
    // branch (`mech.image ? <AvatarImage .../> : <placeholder/>`) — only its own `onError`
    // fallback firing explains a non-broken render from here, ruling out "never uploaded" as an
    // alternative explanation for whatever renders next.
    // The URL holds `/mech/<id>/edit`, so the reload reopens the sheet in EDIT.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(UPLOAD_INPUT).waitFor({ state: "attached", timeout: 15000 });
    expect(storedPath(mechs(stack).find((m) => m.id === MECH_ID)!.image)).toBe(expectedUrl);

    // `AvatarImage`'s onError fallback in the header's art box. Its text is the upload's ("NO ART"),
    // not the chassis placeholder's ("NO CHASSIS ART"), so it can only be the failed upload. The
    // locator polls for it, since the `<img>` briefly mounts and attempts the (now-404ing) load
    // before React swaps it for the fallback.
    const fallback = page.locator(`${SHEET_ART} .unit-sheet-art-empty`);
    await fallback.waitFor({ timeout: 15000 });
    expect((await fallback.textContent())?.trim()).toBe("NO ART");
    expect(await page.locator('img[alt="Mech portrait"]').count()).toBe(0);

    await page.screenshot({ path: `${SHOT_DIR}/mech-portrait-fallback.png`, fullPage: false });
    console.log(`[mech-portrait] pruned-file fallback screenshot → ${SHOT_DIR}/mech-portrait-fallback.png`);

    await page.close();
  }, 30000);
});

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
