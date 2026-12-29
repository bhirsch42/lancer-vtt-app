/**
 * Flow — COMPENDIUM manufacturer theming:
 *   open the COMPENDIUM archive → navigate into a GMS frame (Everest) → assert its detail
 *   subtree carries the GMS *brand* accent (`manufacturer.dark` = #db1a2d) through the
 *   `<ThemeScope>` / `var(--editor-accent)` seam → navigate into an IPS-N frame (Nelson) →
 *   assert the accent CHANGED to IPS-N's brand color (#1c9ae8). Two different makers ⇒ two
 *   different live, computed accents.
 *
 * The resolver itself is unit-tested in `compendiumData.test.ts`. The accent is read as the
 * *computed* `--editor-accent` custom property the detail's ThemeScope wrapper sets — i.e. what
 * the kit actually recolors against.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";

const chrome = resolveChrome();

/** Read the computed `--editor-accent` the detail subtree resolves to (the brand accent). */
const readDetailAccent = (): string => {
  // The REF footer is unique to a detail pane and lives INSIDE the ThemeScope wrapper, so its
  // inherited `--editor-accent` is exactly the accent the header + kit recolor against. Pick the
  // *deepest* element carrying the footer text (the leaf div, not an ancestor above ThemeScope):
  // an ancestor would inherit the page default ember, not the brand accent.
  const footer = [...document.querySelectorAll("div")]
    .filter((el) => (el.textContent ?? "").includes("OMNINET ARCHIVE · READ-ONLY"))
    .filter((el) => ![...el.children].some((c) => (c.textContent ?? "").includes("OMNINET ARCHIVE · READ-ONLY")))
    .pop();
  if (!footer) return "";
  return getComputedStyle(footer).getPropertyValue("--editor-accent").trim();
};

describe.skipIf(chrome === null)("flow — COMPENDIUM manufacturer theming (brand accents via ThemeScope)", () => {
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

  test("a GMS frame themes to GMS brand red; an IPS-N frame themes to IPS-N brand blue (distinct)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 760 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    // GMS frame — Everest. Brand `manufacturer.dark` = #db1a2d → rgb(219, 26, 45).
    await page.locator("#compendium-search").fill("everest");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Everest")').first().click();
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });

    const gmsAccent = await page.evaluate(readDetailAccent);
    // A custom property's computed value is returned verbatim (the hex we set, not rgb-normalized).
    expect(gmsAccent.toLowerCase()).toBe("#db1a2d");

    // IPS-N frame — Nelson. Brand `manufacturer.dark` = #1c9ae8 → rgb(28, 154, 232).
    await page.locator("#compendium-search").fill("nelson");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    await railPage(page).locator('button:has-text("Nelson")').first().click();
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });

    const ipsnAccent = await page.evaluate(readDetailAccent);
    expect(ipsnAccent.toLowerCase()).toBe("#1c9ae8");

    // The load-bearing assertion: a different maker yields a different live accent.
    expect(ipsnAccent.toLowerCase()).not.toBe(gmsAccent.toLowerCase());

    await page.close();
  }, 30000);
});
