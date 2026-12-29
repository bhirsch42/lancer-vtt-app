/**
 * Flow — COMMS's **feed filter menu** (`comms-redesign` Phase 1): a filter icon at the right of the
 * COMMS / OMNINET FEED header opens a menu of four described checkboxes (Messages, Dice rolls, Combat
 * results, Activity log) that OR together, defaulting to everything but the activity log, with RESET.
 * The derivation is unit-tested pure (`src/routes/home/commsFilter.test.ts`) and the menu's keyboard
 * and focus rules in `src/routes/home/CommsFilterMenu.flow.test.tsx`; this flow proves what only a
 * real browser reaches:
 *
 *   1. **The menu opens from the header** and shows its options checked at the defaults, with no chip
 *      row left over the feed.
 *   2. **The options are independent and additive**, and the activity log cannot reveal the login's
 *      join event (presence noise is hidden by name).
 *   3. **The all-off state** is reachable and reads "Everything is filtered out. Show the defaults",
 *      and the link restores the defaults.
 *   4. **Away from the defaults the header says so** (the hidden-types label), and RESET clears it.
 *
 * The feed is filled through the real UI: a posted chat line and a `/roll 2d6`, on top of the login's
 * own system event. Screenshots: the menu open at the real COMMS width, and the all-off state.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { shotDir } from "./artifacts";
import { commsColumn, feedFilterIcon, feedOption, loginAsGm, openFeedFilter } from "./steps";

const chrome = resolveChrome();

const MENU_SHOT = join(shotDir(), "comms-filters-menu.png");
const ALL_OFF_SHOT = join(shotDir(), "comms-filters-all-off.png");

describe.skipIf(chrome === null)("COMMS feed filter menu", () => {
  let stack: Stack;
  let page: Page;

  const lineCount = (cls: string) => page.locator(`.comms-feed .${cls}`).count();
  const badge = () => commsColumn(page).locator(".comms-filter-badge");
  const resetItem = async () => (await openFeedFilter(page)).getByRole("menuitem", { name: "RESET" });
  const closeMenu = async () => {
    await page.keyboard.press("Escape");
    await commsColumn(page).getByRole("menu").waitFor({ state: "detached", timeout: 5000 });
  };

  beforeAll(async () => {
    stack = await bootStack(chrome!);
    page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

    // Fill the feed through the real input: one chat line, one `/roll` (server-parsed into a card).
    const input = page.getByLabel("Chat message");
    await input.fill("MOVING UP THE LEFT FLANK");
    await input.press("Enter");
    await waitFor(async () => (await lineCount("comms-line-chat")) > 0, "posted chat line to appear in the feed");
    await input.fill("/roll 2d6");
    await input.press("Enter");
    await waitFor(async () => (await lineCount("comms-line-roll")) > 0, "rolled dice card to appear in the feed");
  }, 180000); // covers the one-time SPA build + backend/Chrome boot on a cold worktree

  afterAll(async () => {
    await stack?.stop();
  });

  test("the header icon opens the menu, checked at the defaults; no chip row", async () => {
    expect(await page.locator(".comms-filters").count()).toBe(0);
    // The icon sits in the header row, at its right end.
    const head = await commsColumn(page).locator(".shell-comms-head").boundingBox();
    const icon = await feedFilterIcon(page).boundingBox();
    expect(icon!.width).toBeGreaterThanOrEqual(44);
    expect(icon!.y).toBeGreaterThanOrEqual(head!.y);
    expect(icon!.y + icon!.height).toBeLessThanOrEqual(head!.y + head!.height);
    expect(head!.x + head!.width - (icon!.x + icon!.width)).toBeLessThan(12);
    expect(await badge().count()).toBe(0);

    const menu = await openFeedFilter(page);
    expect(await (await feedOption(page, "Messages")).getAttribute("aria-checked")).toBe("true");
    expect(await (await feedOption(page, "Dice rolls")).getAttribute("aria-checked")).toBe("true");
    expect(await (await feedOption(page, "Combat results")).getAttribute("aria-checked")).toBe("true");
    expect(await (await feedOption(page, "Activity log")).getAttribute("aria-checked")).toBe("false");
    expect(await (await resetItem()).isDisabled()).toBe(true);
    // The menu fits inside the 320px column.
    const box = await menu.boundingBox();
    const column = await commsColumn(page).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(column!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(column!.x + column!.width);

    await commsColumn(page).screenshot({ path: MENU_SHOT });
    await closeMenu();
    expect(await page.evaluate(() => document.activeElement?.classList.contains("comms-filter-toggle"))).toBe(true);
  }, 30000);

  test("Activity log adds to the feed without exposing connect/disconnect noise", async () => {
    const chatBefore = await lineCount("comms-line-chat");
    const rollBefore = await lineCount("comms-line-roll");
    // Login emitted a real join event, but it is intentionally absent from every player-facing view.
    expect(await lineCount("comms-line-system")).toBe(0);

    await (await feedOption(page, "Activity log")).click();
    expect(await (await feedOption(page, "Activity log")).getAttribute("aria-checked")).toBe("true");
    expect(await badge().textContent()).toBe("SHOWING ALL");
    expect(await lineCount("comms-line-chat")).toBe(chatBefore);
    expect(await lineCount("comms-line-roll")).toBe(rollBefore);
    expect(await lineCount("comms-line-system")).toBe(0);

    await (await resetItem()).click();
    await waitFor(async () => (await badge().count()) === 0, "the hidden-types label to clear after RESET");
    await closeMenu();
  }, 30000);

  test("all off: the empty line says so and its link restores the defaults", async () => {
    await (await feedOption(page, "Messages")).click();
    await (await feedOption(page, "Dice rolls")).click();
    await (await feedOption(page, "Combat results")).click();
    await waitFor(async () => (await lineCount("comms-line-chat")) === 0, "chat lines to clear when Messages is off");
    expect(await badge().textContent()).toBe("4 TYPES HIDDEN");
    await closeMenu();

    const empty = page.locator(".comms-empty");
    await empty.waitFor({ timeout: 5000 });
    expect((await empty.textContent()) ?? "").toBe("Everything is filtered out. Show the defaults");
    await commsColumn(page).screenshot({ path: ALL_OFF_SHOT });

    await empty.getByRole("button", { name: "Show the defaults" }).click();
    await waitFor(async () => (await lineCount("comms-line-chat")) > 0, "chat lines to return after Show the defaults");
    expect(await lineCount("comms-line-roll")).toBeGreaterThan(0);
    expect(await badge().count()).toBe(0);
  }, 30000);

  test("an outside press closes the menu and leaves focus where it landed", async () => {
    await openFeedFilter(page);
    const input = page.getByLabel("Chat message");
    await input.click();
    await commsColumn(page).getByRole("menu").waitFor({ state: "detached", timeout: 5000 });
    expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
  }, 30000);
});
