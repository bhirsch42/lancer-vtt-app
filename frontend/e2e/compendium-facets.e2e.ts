/**
 * Flow — COMPENDIUM facet chips:
 *   log in → pick the owned pilot → open COMPENDIUM.app → in the wide three-pane layout,
 *   open the Weapons category, apply a MOUNT facet chip and watch the list shrink, then add a
 *   second axis (SP) and watch it shrink further (multi-axis AND), clear them, then switch to
 *   Frames and apply a license-level chip.
 *
 * Covers only the facet axes the *core* corpus can drive (weapon mount + SP, frame LL — all
 * present in @massif/lancer-data). The NPC-class role facet is verified at the unit +
 * real-`.lcp`-fixture level only, since the dev corpus has 0 NPC records — see
 * `compendiumData.test.ts`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("COMPENDIUM facet chips (mount/SP/LL filter the live list)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("weapon mount + SP facets AND-combine, and a frame LL facet filters", async () => {
    const page = await stack.newPage();
    // Wide viewport → the wide COMPENDIUM rail page is 1400 − 68 − 320 = 1012px, the full
    // three-pane (rail · list · detail), so the category rail + facet chips are visible.
    await page.setViewportSize({ width: 1400, height: 860 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    // Open the Weapons category from the rail.
    await railPage(page).locator('button:has-text("Weapons")').first().click();

    // Count the live list rows (the list-pane row buttons carry `.compendium-hover-row`).
    const rows = page.locator(".compendium-hover-row");
    await rows.first().waitFor({ timeout: 15000 });
    const allWeapons = await rows.count();
    expect(allWeapons).toBeGreaterThan(10);

    // Apply the MOUNT=Auxiliary facet chip — the list shrinks to Auxiliary weapons only.
    await page.locator("button.compendium-hover-facet", { hasText: /^AUXILIARY$/ }).click();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".compendium-hover-row").length < n,
      allWeapons,
      { timeout: 10000 },
    );
    const mountOnly = await rows.count();
    expect(mountOnly).toBeGreaterThan(0);
    expect(mountOnly).toBeLessThan(allWeapons);

    // Add a second axis: SP=1 (chip label "1 SP"). Multi-axis AND — narrows further (or holds).
    await page.locator("button.compendium-hover-facet", { hasText: /^1 SP$/ }).click();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".compendium-hover-row").length <= n,
      mountOnly,
      { timeout: 10000 },
    );
    const both = await rows.count();
    expect(both).toBeGreaterThan(0);
    expect(both).toBeLessThanOrEqual(mountOnly);

    // Switch to Frames and apply the LL 2 facet — the frame list filters to LL-2 frames.
    await railPage(page).locator('button:has-text("Frames")').first().click();
    // Settle on the FRAME list (the filtered weapon rows are still there for a beat after the click).
    await rows.filter({ hasText: "Everest" }).first().waitFor({ timeout: 15000 });
    const allFrames = await rows.count();
    expect(allFrames).toBeGreaterThan(5);
    await page.locator("button.compendium-hover-facet", { hasText: /^LL 2$/ }).click();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".compendium-hover-row").length < n,
      allFrames,
      { timeout: 10000 },
    );
    const ll2 = await rows.count();
    expect(ll2).toBeGreaterThan(0);
    expect(ll2).toBeLessThan(allFrames);

    await page.close();
  }, 30000);
});
