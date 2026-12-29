/**
 * Flow #3 — the COMPENDIUM archive (in-fiction OMNINET compendium browser):
 *   log in as a player → pick the owned pilot → the shell opens → press COMPENDIUM in the icon
 *   strip → the archive mounts as the wide rail page on its welcome/section view → navigating into the Everest frame renders its stat
 *   block → the omninet query finds records across types → a cross-link follows into another
 *   record.
 *
 * NOTE: the COMPENDIUM strip button opens the archive at its welcome view — `DEFAULT_COMPENDIUM_PAGE` has
 * no `selected`, so no record is open. This flow therefore navigates into Everest (via the omninet
 * query) before asserting the frame STAT BLOCK, rather than expecting it on open.
 *
 * Real assertions: the window draws over the real seeded backend, the section strip shows the
 * *actual* compendium counts (not a curated mock DB), and search resolves against the loaded packs.
 * Read-only — it never dispatches a command, so there's nothing on the server to read back; the
 * proof is that the genuine compendium renders end-to-end.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage, stripApp } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("flow #3 — COMPENDIUM archive (browse + search the real compendium)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the archive mounts with live counts, renders a frame sheet, and searches", async () => {
    const page = await stack.browser.newPage();
    await page.setViewportSize({ width: 1280, height: 760 });
    await loginAsPlayer(page, stack.frontendUrl);

    // The seeded pilot is owned by the player slot → pick it to land on the shell, then open
    // the COMPENDIUM archive from the icon strip (the wide rail page).
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");

    // The page mounts at its welcome/section view (no record open by default — the strip opens
    // COMPENDIUM at DEFAULT_COMPENDIUM_PAGE, `selected: null`), and the strip marks it current.
    await railPage(page, "COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });
    expect(await stripApp(page, "COMPENDIUM").getAttribute("aria-current")).toBe("page");
    expect(new URL(page.url()).pathname).toBe("/compendium/mechs/frame");

    // The MECHS section tab reports the real frame+weapon+system+mod total — far more than
    // the mock's handful — so this is the live index, not the bundled sample.
    const mechs = await railPage(page).locator('button:has-text("MECHS")').first().innerText();
    const mechCount = Number(mechs.replace(/\D+/g, ""));
    expect(mechCount).toBeGreaterThan(200);

    // Navigate into the Everest frame via the omninet query, then assert its sheet. The frame
    // stat block is a real read off the compendium (Everest HP = 10).
    await page.locator("#compendium-search").fill("everest");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Everest")').first().click();
    // The record sheet renders the frame STAT BLOCK + the REF footer for the Everest frame
    // (the name is a styled div, not a heading role — assert on the frame-detail markers).
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });
    await page.getByText(/REF · FRAME \//).waitFor({ timeout: 15000 });

    // Omninet query resolves across types.
    await page.locator("#compendium-search").fill("rifle");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    const summary = await page.getByText(/\d+ RECORDS?/).first().innerText();
    expect(Number(summary.replace(/\D+/g, ""))).toBeGreaterThan(0);

    // Follow a hit into its record sheet (back to a detail view with the REF footer).
    await railPage(page).locator('button:has-text("Rifle")').first().click();
    await page.getByText(/REF · WEAPON \//).waitFor({ timeout: 15000 });

    // Pilot armor's numbers live in `bonuses[]`, not `damage`/`range`, so a card that only reads
    // those two renders nothing numeric at all. Assert the stat profile actually renders: HP is
    // additive (+3), EVASION/E-DEF/SPEED are `replace` bonuses (rendered as a set value, no `+`,
    // since they displace the pilot's base rather than add to it).
    await page.locator("#compendium-search").fill("light hardsuit");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Light Hardsuit")').first().click();
    await page.getByText(/REF · PILOT-GEAR \//).waitFor({ timeout: 15000 });
    await page.getByText(/HP\+3/).waitFor({ timeout: 15000 });
    await page.getByText(/EVASION=10/).waitFor({ timeout: 15000 });
    await page.getByText(/E-DEF=10/).waitFor({ timeout: 15000 });
    await page.getByText(/SPEED=4/).waitFor({ timeout: 15000 });

    // The five armors don't all share a bonus set (compendiumData.test.ts pins the full table);
    // spot-check two more shapes in the real browser so a layout issue with a *different* chip
    // count wouldn't hide behind the one Light Hardsuit case: Assault Hardsuit adds a pilot_armor
    // row (mixed additive+replace, 5 chips), Mobility Hardsuit is replace-only (no HP/ARMOR row
    // at all, 3 chips) — the two branches this profile loop can take.
    await page.locator("#compendium-search").fill("assault hardsuit");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Assault Hardsuit")').first().click();
    await page.getByText(/REF · PILOT-GEAR \//).waitFor({ timeout: 15000 });
    await page.getByText(/ARMOR\+1/).waitFor({ timeout: 15000 });
    await page.getByText(/EVASION=8/).waitFor({ timeout: 15000 });

    await page.locator("#compendium-search").fill("mobility hardsuit");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Mobility Hardsuit")').first().click();
    await page.getByText(/REF · PILOT-GEAR \//).waitFor({ timeout: 15000 });
    await page.getByText(/EVASION=10/).waitFor({ timeout: 15000 });
    await page.getByText(/SPEED=5/).waitFor({ timeout: 15000 });

    await page.close();
  }, 30000);
});
