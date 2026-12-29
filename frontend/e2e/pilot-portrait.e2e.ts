/**
 * Flow — the pilot profile-image upload path:
 *   log in as a player → pick the owned pilot → open PILOT.app → EDIT tab → upload a PNG
 *   through the real file picker → confirm the served URL PERSISTS on the authoritative
 *   server roster → confirm the GET route serves the stored bytes back → reload the whole
 *   page and confirm the real <img> RENDERS IN PLACE OF the placeholder glyph (decoded,
 *   naturalWidth > 0 — so AvatarImage's onError fallback never fired).
 *
 * The `image` field is read back off the **backend's authoritative roster state** (not just the
 * DOM), the served bytes + Content-Type are fetched from the real GET route, and the rendered
 * portrait is confirmed decoded after a full reload — the genuine upload → set_pilot_text over
 * /ws/roster → serve → render loop through the browser.
 *
 * The stored URL is a stable path PLUS a `?v=<ms>` cache-busting token (`versionedUploadUrl`,
 * `frontend/src/lib/api.ts`), so nothing here compares a stored URL to a literal: paths are
 * compared through `storedPath`, and the token is asserted by shape.
 *
 * The second test proves the client-side rejection banner is actually LOUD. `setInputFiles`
 * bypasses the `accept` attribute entirely — the same path a real OS dialog's "All Files" escape
 * hatch takes — so the client pre-check in `handleImageFile` is what rejects the file, and the test
 * asserts the rejection text actually renders (not just that upload didn't happen). It never
 * reaches the server, so the 415 guard is out of scope here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SEED_PILOT = "seed-pilot-1";
const SHOT_DIR = shotDir();
const REJECTION_SHOT = process.env.PORTRAIT_REJECTION_SHOT ?? `${SHOT_DIR}/pilot-portrait-rejection.png`;

// A valid 1×1 transparent PNG (real bytes so the browser <img> actually decodes and the
// AvatarImage onError fallback never fires — the point is that the real image renders).
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** The stable path a stored upload URL is served from, with the `?v=<ms>` cache-busting token
 *  stripped (`versionedUploadUrl`, `frontend/src/lib/api.ts`). The token's whole job is to differ
 *  per upload, so a stored URL can only be compared to a literal path-first; the token itself is
 *  asserted separately, by shape, where it lands. */
function storedPath(url: string | undefined): string | undefined {
  return url?.split("?")[0];
}

describe.skipIf(chrome === null)("flow — pilot portrait upload (pick → upload → persist → reload → render)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("uploading a portrait persists the URL, serves the bytes, and renders in place of the glyph", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    // The seeded pilot is owned by the player slot → it shows as a tile in the picker.
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // Open PILOT.app (defaults to VIEW); switch to EDIT for the portrait picker.
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();

    // The editor's hidden file input is the portrait picker (setInputFiles drives hidden inputs).
    const fileInput = page.locator('input[aria-label="Upload pilot profile image"]');
    await fileInput.waitFor({ state: "attached", timeout: 15000 });

    // Sanity: no image on the server yet — the pilot shows the placeholder.
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.image).toBeUndefined();

    // Upload the PNG through the real picker.
    await fileInput.setInputFiles({ name: "portrait.png", mimeType: "image/png", buffer: PNG_1x1 });

    // The upload POSTs to the generic service, then persists the served URL onto the pilot via
    // the SAME set_pilot_text command path — round-tripping to the authoritative server roster.
    const expectedUrl = `/api/uploads/pilot-portraits/${SEED_PILOT}.png`;
    await waitFor(() => storedPath(serverRoster(stack.world).pilots[SEED_PILOT]!.image) === expectedUrl);
    const storedUrl = serverRoster(stack.world).pilots[SEED_PILOT]!.image!;
    expect(storedPath(storedUrl)).toBe(expectedUrl);
    // …and it carries the cache-busting token. The stored value is what every render site drops
    // into an `<img src>`, and the upload path is STABLE (a re-upload overwrites in place), so
    // without this token a replaced portrait would keep rendering from cache for the
    // `max-age=86400` the server sends. Asserted by SHAPE — the value is `Date.now()`, so pinning
    // a literal is impossible — but asserted, so the flow can't go blind to the token
    // silently disappearing.
    expect(storedUrl).toMatch(/^\/api\/uploads\/pilot-portraits\/[^?]+\.png\?v=\d+$/);

    // The GET route serves the stored bytes back with the matching Content-Type — fetched at the
    // STORED url, token and all, since that is the exact string the browser requests. (The server
    // derives its disk path from the route params, never from the query.)
    const served = await fetch(`${stack.backendUrl}${storedUrl}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect((await served.arrayBuffer()).byteLength).toBe(PNG_1x1.byteLength);

    // RENDER-IN-PLACE-OF-GLYPH, across a full reload: throw the page away and rebuild it from
    // the server. The sheet's portrait box now holds the real <img>, decoded — not the
    // striped placeholder (the DOM was reconstructed from the server, not any client cache).
    await page.reload({ waitUntil: "domcontentloaded" });
    // EDIT rides the URL (`/pilot/edit`), so the reload lands back on the sheet in EDIT.
    await page.getByRole("button", { name: "EDITING", exact: true, pressed: true }).waitFor({ timeout: 15000 });
    const portrait = page.getByRole("img", { name: "Pilot portrait" });
    await portrait.waitFor({ timeout: 15000 });
    const decoded = await portrait.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0);
    expect(decoded).toBe(true);

    await page.close();
  }, 30000);

  test("picking a disallowed filetype renders a legible rejection, not a near-silent 8px swap", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();

    const fileInput = page.locator('input[aria-label="Upload pilot profile image"]');
    await fileInput.waitFor({ state: "attached", timeout: 15000 });

    // The standing hint (accepted formats + size cap) is visible BEFORE any pick — not just
    // on hover. Prove it renders as real DOM text, not only the label's `title` tooltip.
    await page.getByText("PNG · JPG · WEBP · 5MB MAX").waitFor({ timeout: 5000 });

    // Captured before the pick, not assumed `undefined` — the previous test in this file
    // already uploaded a real portrait for this same seeded pilot, so the server-side proof
    // here is "unchanged by this rejected pick," not "still empty."
    const imageBefore = serverRoster(stack.world).pilots[SEED_PILOT]!.image;

    // `setInputFiles` bypasses `accept` (Playwright drives the input directly) — the same
    // real-world path an OS "All Files" dialog escape hatch takes. The client pre-check in
    // `imageRejection` (sheetEdit.tsx) rejects on `file.type`, never reaching the server.
    await fileInput.setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not an image"),
    });

    const rejection = page.getByText("Use a PNG, JPG, or WEBP image.");
    await rejection.waitFor({ timeout: 5000 });

    // Legibility: the rejection renders at a real font size, in the accent's high-contrast
    // red-on-pink banner treatment rather than muted caption ink.
    const style = await rejection.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fontSize: parseFloat(cs.fontSize), color: cs.color, background: getComputedStyle(el.parentElement ?? el).backgroundColor };
    });
    expect(style.fontSize).toBeGreaterThanOrEqual(10);
    // The GMS brand accent is #c0240f → rgb(192, 36, 15); assert it's rendering in that channel,
    // not muted caption ink.
    expect(style.color).toBe("rgb(192, 36, 15)");

    // Nothing was uploaded — the client pre-check rejected before any POST, so the server's
    // roster image is unchanged. The server's own 415 guard is out of scope for this flow.
    expect(serverRoster(stack.world).pilots[SEED_PILOT]!.image).toBe(imageBefore);

    await page.screenshot({ path: REJECTION_SHOT, fullPage: false });
    console.log(`[pilot-portrait] rejection screenshot → ${REJECTION_SHOT}`);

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
