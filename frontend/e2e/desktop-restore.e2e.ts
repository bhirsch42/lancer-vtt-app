/**
 * Flow #4 — the rail-page URL-restore path (`decisions/0203` point 6):
 *   log in as a player → pick the owned pilot → the shell opens → drive PILOT to its EDIT
 *   sub-page → open COMPENDIUM and navigate to a record sheet (Everest frame) → the URL is that
 *   page's path → RELOAD and assert the page restores from the path alone → then browser
 *   BACK/FORWARD walk rail pages: back to the compendium list, back again to PILOT EDIT.
 *
 * The contract: the URL holds the one rail page on screen (`/pilot/edit`,
 * `/compendium/mechs/frame/<id>`), so a fresh load restores it and Back walks pages. The
 * assertions are on the real path and on the rebuilt DOM after a full reload (the Everest STAT
 * BLOCK comes back without re-clicking anything), proving the restore comes from the URL, not
 * client state.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("flow #4 — rail-page URL restore (page path → reload → back/forward walks pages)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("PILOT EDIT and a COMPENDIUM record are paths; the record restores on reload; back/forward walk pages", async () => {
    const page = await stack.browser.newPage();
    await page.setViewportSize({ width: 1280, height: 760 });
    await loginAsPlayer(page, stack.frontendUrl);

    // Pick the owned pilot → the shell opens with the rail closed (`/`) and the strip expanded.
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await page.locator(".shell-strip.shell-strip--expanded").waitFor({ timeout: 15000 });
    expect(new URL(page.url()).pathname).toBe("/");
    const path = () => new URL(page.url()).pathname;

    // Open PILOT from the strip (VIEW), then drive it to EDIT (a real editor control proves it).
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    expect(path()).toBe("/pilot/edit");

    // Open COMPENDIUM from the strip, then navigate into the Everest frame via the omninet query
    // (the strip opens the welcome view, `selected: null`).
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });
    expect(path()).toBe("/compendium/mechs/frame");
    await page.locator("#compendium-search").fill("everest");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Everest")').first().click();
    // The record sheet renders the frame STAT BLOCK + REF footer (the name is a styled div).
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });
    await page.getByText(/REF · FRAME \//).waitFor({ timeout: 15000 });

    // The path now names the record: `/compendium/mechs/frame/<id>` (type = category, so short).
    const recordPath = path();
    expect(recordPath).toMatch(/^\/compendium\/mechs\/frame\/[^/]+$/);

    // RELOAD: throw away the whole page and rebuild it from the URL alone. The token
    // auto-reclaims, the remembered pilot lands on the shell, and the page restores from the path.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });
    await page.getByText(/REF · FRAME \//).waitFor({ timeout: 15000 });
    expect(path()).toBe(recordPath);

    // BACK: the search→select was a history step, so Back returns COMPENDIUM to its list (no
    // record selected) — the STAT BLOCK goes away.
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.getByText("STAT BLOCK").waitFor({ state: "detached", timeout: 15000 });
    expect(path()).toBe("/compendium/mechs/frame");

    // BACK again walks to the previous PAGE: PILOT, still on EDIT.
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    expect(path()).toBe("/pilot/edit");

    // FORWARD returns to the archive.
    await page.goForward({ waitUntil: "domcontentloaded" });
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });
    expect(path()).toBe("/compendium/mechs/frame");

    await page.close();
  }, 40000);
});
