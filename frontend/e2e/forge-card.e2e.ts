/**
 * Flow — where FORGE shows, and how it leaves (`decisions/0204`). Over `seed-forge.ts`'s pilots:
 *   - **Recon** (incomplete): the key sits on PILOT and MECH with the live item count; elsewhere
 *     the count is a badge on the Pilot strip icon instead. There is no FORGE strip icon.
 *   - **Vanguard** (complete): no key and no badge.
 *   - **Kestrel** (one HASE point short): finishing with the panel open shows VIRGIL's sign-off
 *     until CLOSE FILE; taking the point back brings the key back, closed; finishing again with it
 *     closed flips the key to ✓ COMBAT-LEGAL, which then leaves on its own.
 *   - **The GM** sees the key on whichever pilot PILOT shows (opened from ROSTER).
 *
 * The counts are the live model's (`reconSignalCount`), never constants.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, waitFor } from "./harness";
import { KESTREL_ID, RECON_ID, seedForgeRoster } from "./seed-forge";
import { buildSheet, loginAsGm, loginAsPlayer, openApp, stripApp } from "./steps";

const chrome = resolveChrome();

const key = (page: Page) => page.locator(".forge-key");
const panel = (page: Page) => page.getByRole("region", { name: "FORGE build guide" });
const pilotBadge = (page: Page) => stripApp(page, "PILOT").locator(".shell-app-badge");

describe.skipIf(chrome === null)("forge-card — the FORGE key on PILOT and MECH, the badge elsewhere, and completion", () => {
  let stack: Stack;
  let reconCount: number;

  beforeAll(async () => {
    const seed = seedForgeRoster();
    reconCount = seed.reconSignalCount;
    stack = await bootStack(chrome!, seed.state);
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  async function asPlayer(pilot: string): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: `Select pilot ${pilot}` }).click();
    return page;
  }

  test("an incomplete build: the key on PILOT and MECH, the Pilot badge elsewhere; a complete one shows neither", async () => {
    const page = await asPlayer("Recon");
    expect(reconCount).toBeGreaterThan(0);

    // The closed rail: the badge, no key. FORGE is no app of its own any more.
    await pilotBadge(page).waitFor({ timeout: 15000 });
    expect((await pilotBadge(page).textContent())?.trim()).toBe(`${reconCount}`);
    expect(await key(page).count()).toBe(0);
    expect(await page.locator('.shell-strip .shell-app[data-app="forge"]').count()).toBe(0);

    // PILOT: the key with the count; the badge moves onto it.
    await openApp(page, "PILOT");
    await key(page).waitFor({ timeout: 15000 });
    expect(await key(page).getAttribute("aria-label")).toBe(`Open FORGE, ${reconCount} build items left`);
    expect(await pilotBadge(page).count()).toBe(0);

    // MECH: the key stays.
    await openApp(page, "MECH");
    await buildSheet(page, "mech").waitFor({ timeout: 15000 });
    expect(await key(page).count()).toBe(1);

    // SQUAD: no key; the badge is back.
    await openApp(page, "SQUAD");
    await pilotBadge(page).waitFor({ timeout: 15000 });
    expect(await key(page).count()).toBe(0);

    // Vanguard is complete: its PILOT page (the witness that the shell follows Vanguard) has no key, and no badge anywhere.
    await page.locator(".shell-strip").getByRole("button", { name: /^Switch pilot — / }).click();
    await page.getByRole("button", { name: "Select pilot Vanguard" }).click();
    await openApp(page, "PILOT");
    await buildSheet(page, "pilot").getByText("VANGUARD", { exact: false }).first().waitFor({ timeout: 15000 });
    expect(await key(page).count()).toBe(0);
    expect(await pilotBadge(page).count()).toBe(0);

    await page.close();
  }, 45000);

  test("finishing with the panel open: VIRGIL signs off, CLOSE FILE removes the key", async () => {
    const page = await asPlayer("Kestrel");
    await openApp(page, "PILOT");
    await key(page).click();
    await panel(page).waitFor({ timeout: 15000 });
    expect(await panel(page).locator(".forge-term-task").count()).toBe(1);

    // SHOW ▸ focuses the first HASE increment; pressing it finishes the build through the sheet.
    await panel(page).locator(".forge-term-task", { hasText: "1 unspent mech-skill point" }).click();
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "increment Hull", "increment Hull takes focus");
    await page.keyboard.press("Enter");
    await waitFor(() => serverRoster(stack.world).pilots[KESTREL_ID]!.mechSkills.hull === 2, "the sheet spends the point");

    await panel(page).getByText("COMPLETE", { exact: true }).waitFor({ timeout: 5000 });
    await panel(page).getByText(/I'd hate to break in a new pilot/).waitFor({ timeout: 5000 });
    await panel(page).getByRole("button", { name: "CLOSE FILE" }).click();
    await key(page).waitFor({ state: "detached", timeout: 5000 });

    await page.close();
  }, 45000);

  test("new budget brings the key back closed; finishing with it closed flips to ✓ COMBAT-LEGAL, then it leaves", async () => {
    const page = await asPlayer("Kestrel");
    await openApp(page, "PILOT");
    await buildSheet(page, "pilot").waitFor({ timeout: 15000 });
    expect(await key(page).count()).toBe(0);

    // Take the point back in EDIT: one item again, the key returns closed.
    await page.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.getByRole("button", { name: "decrement Hull" }).click();
    await key(page).waitFor({ timeout: 5000 });
    expect(await key(page).getAttribute("aria-label")).toBe("Open FORGE, 1 build item left");
    expect(await panel(page).count()).toBe(0);

    // Spend it with the panel closed: the key flips, then leaves by itself.
    await page.getByRole("button", { name: "increment Hull" }).click();
    const flip = page.getByRole("button", { name: "Build complete, combat-legal. Dismiss" });
    await flip.waitFor({ timeout: 5000 });
    await flip.waitFor({ state: "detached", timeout: 8000 });
    expect(await key(page).count()).toBe(0);

    await page.close();
  }, 45000);

  test("the GM sees the key on whichever pilot PILOT shows", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await loginAsGm(page, stack.frontendUrl);
    await openApp(page, "ROSTER");
    await page.getByTitle("Open Recon", { exact: true }).click();
    await waitFor(() => new URL(page.url()).pathname === `/pilot/${RECON_ID}`, "ROSTER opens Recon's PILOT page");
    await key(page).waitFor({ timeout: 15000 });
    expect(await key(page).getAttribute("aria-label")).toBe(`Open FORGE, ${reconCount} build items left`);

    await page.close();
  }, 45000);
});
