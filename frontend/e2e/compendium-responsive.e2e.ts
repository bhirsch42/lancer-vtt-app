/**
 * Flow #responsive — the COMPENDIUM archive reflows from its *measured* width, with no manual
 * wide/compact toggle. COMPENDIUM is a wide rail page (`decisions/0203`), so its width is the
 * viewport less the icon strip (68px) and COMMS (320px): shrinking the browser window collapses
 * the three-pane layout to a single stacked column (the category rail folds first), and widening
 * it restores the full three-pane. This proves the reflow is driven by the panel's measured width
 * against the COMPACT_W (700) / RAIL_FOLD_W (900) breakpoints, not by a button.
 *
 * The reflow is observed through real markers that only render in each layout:
 *   - the category RAIL (and its "⌗ GROUP BY MAKER" control) shows only when wide AND there's
 *     room for the rail (width ≥ 900);
 *   - the list pane's "filter frames…" input shows whenever a list is visible;
 *   - in compact (width < 700) the welcome pane replaces the list, so the filter input is gone.
 *
 * Read-only — it never dispatches a command; the proof is the layout DOM responding to a real
 * viewport resize end to end.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("flow #responsive — COMPENDIUM reflows from measured window width (§9)", () => {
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

  test("a narrow window collapses to single-column (rail folds), a wide one restores three-pane", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    const card = railPage(page, "COMPENDIUM — OMNINET ARCHIVE");

    // The "GROUP BY MAKER" control lives ONLY inside the (wide) category rail; the list pane's
    // "filter frames…" input shows whenever a list is rendered. Use them as layout witnesses.
    const railControl = card.getByText("GROUP BY MAKER", { exact: true });
    const filterInput = card.locator('input[placeholder^="filter"]');

    // 1440 wide → the page is 1440 − 68 − 320 = 1052px → full three-pane: rail and list visible.
    await railControl.waitFor({ state: "visible", timeout: 15000 });
    expect(await railControl.isVisible()).toBe(true);
    expect(await filterInput.isVisible()).toBe(true);

    // NARROW: a 1000px window leaves the page 612px, below COMPACT_W=700. The rail folds and the
    // layout becomes a single stacked column showing the welcome pane (no list → no filter input).
    await page.setViewportSize({ width: 1000, height: 900 });
    await railControl.waitFor({ state: "hidden", timeout: 15000 });
    expect(await railControl.isVisible()).toBe(false);
    await filterInput.waitFor({ state: "hidden", timeout: 15000 });
    expect(await filterInput.isVisible()).toBe(false);
    expect((await card.boundingBox())!.width).toBeLessThan(700);

    // WIDE again: back to 1440 (page above RAIL_FOLD_W=900). Full three-pane returns.
    await page.setViewportSize({ width: 1440, height: 900 });
    await railControl.waitFor({ state: "visible", timeout: 15000 });
    expect(await railControl.isVisible()).toBe(true);
    expect(await filterInput.isVisible()).toBe(true);

    await page.close();
  }, 30000);
});
