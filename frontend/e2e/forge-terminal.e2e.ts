/**
 * Flow — VIRGIL's transcript in FORGE's panel (`decisions/0204`, `0028B`), over `seed-forge.ts`'s
 * incomplete Recon:
 *   - **the transcript maps the build 1:1**: one VIRGIL quip per outstanding section and one task
 *     per signal (against the live model, not constants), the LL0 shape lines included;
 *   - **SHOW ▸ lands on the section** that fixes the item: PILOT · EDIT, the section ringed, its
 *     ＋ ADD focused;
 *   - **NEXT ▸ walks the items in order** from the first;
 *   - **the type-on rule**: the first open of a pilot's panel this session types the transcript on;
 *     a reopen paints it at once. The other tests run under reduced motion, which paints at once.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { BuildSection } from "../src/lib/editor/buildAdvisor";
import { VIRGIL_SECTIONS } from "../src/routes/home/virgilCopy";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { seedForgeRoster } from "./seed-forge";
import { loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();

const key = (page: Page) => page.locator(".forge-key");
const panel = (page: Page) => page.getByRole("region", { name: "FORGE build guide" });
const tasks = (page: Page) => panel(page).locator(".forge-term-task");
const ringed = (page: Page, anchor: string) => page.locator(`[data-build-anchor="${anchor}"].forge-ring`);
const focusedLabel = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");

describe.skipIf(chrome === null)("forge-terminal — VIRGIL's transcript, SHOW ▸, NEXT ▸ and the type-on", () => {
  let stack: Stack;
  let reconCount: number;
  let reconSections: BuildSection[];

  beforeAll(async () => {
    const seed = seedForgeRoster();
    reconCount = seed.reconSignalCount;
    reconSections = seed.reconSections;
    stack = await bootStack(chrome!, seed.state);
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  /** Fresh page → log in → Recon → PILOT → open the panel. */
  async function openPanel(motion: "reduce" | "no-preference" = "reduce"): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.emulateMedia({ reducedMotion: motion });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "PILOT");
    await key(page).click();
    await panel(page).waitFor({ timeout: 15000 });
    return page;
  }

  test("a VIRGIL quip per outstanding section and a task per signal, the LL0 shape lines included", async () => {
    const page = await openPanel();
    expect(reconSections.length).toBeGreaterThan(0);
    for (const section of reconSections) await panel(page).getByText(VIRGIL_SECTIONS[section]).waitFor({ timeout: 5000 });
    // Recon's callsign is set, so the tasks are exactly the advisor's signals.
    expect(await tasks(page).count()).toBe(reconCount);
    // Recon holds one of the three LL0 talents: the shape line renders beside, not instead of, the Σ line.
    await tasks(page).filter({ hasText: "needs 3 distinct talents at LL0 (1 held)" }).waitFor({ timeout: 5000 });
    await tasks(page).filter({ hasText: "2 unspent talent ranks" }).waitFor({ timeout: 5000 });
    await tasks(page).filter({ hasText: "needs 4 distinct skill triggers at LL0 (0 held)" }).waitFor({ timeout: 5000 });
    await page.close();
  }, 45000);

  test("SHOW ▸ on a talents item opens PILOT · EDIT, rings TALENTS and focuses ADD TALENT", async () => {
    const page = await openPanel();
    expect(new URL(page.url()).pathname).toBe("/pilot");
    await tasks(page).filter({ hasText: "needs 3 distinct talents" }).click();
    await ringed(page, "talents").waitFor({ timeout: 5000 });
    expect(new URL(page.url()).pathname).toBe("/pilot/edit");
    await waitFor(async () => (await focusedLabel(page)) === "Add talent", "ADD TALENT takes focus");
    // FORGE stays open across the page's switch into EDIT.
    expect(await panel(page).isVisible()).toBe(true);
    await page.close();
  }, 45000);

  test("NEXT ▸ walks the items in order from the first", async () => {
    const page = await openPanel();
    const next = panel(page).getByRole("button", { name: "NEXT ▸" });
    // Recon's items open with Mech Skills, then the two skill-trigger items.
    await next.click();
    await ringed(page, "hase").waitFor({ timeout: 5000 });
    await next.click();
    await ringed(page, "triggers").waitFor({ timeout: 5000 });
    await page.close();
  }, 45000);

  test("the first open types VIRGIL on; a reopen paints the transcript at once", async () => {
    const page = await openPanel("no-preference");
    // Mid-reveal: the caret rides the typing line, and the tasks have not all landed.
    await panel(page).locator(".forge-term-caret").waitFor({ timeout: 5000 });
    expect(await tasks(page).count()).toBeLessThan(reconCount);

    // Close and reopen: greeted this session, so everything is there at once with no typing line.
    await key(page).click();
    await panel(page).waitFor({ state: "detached", timeout: 5000 });
    await key(page).click();
    await panel(page).waitFor({ timeout: 5000 });
    expect(await tasks(page).count()).toBe(reconCount);
    expect(await panel(page).locator(".forge-term-caret").count()).toBe(0);
    await page.close();
  }, 45000);
});
