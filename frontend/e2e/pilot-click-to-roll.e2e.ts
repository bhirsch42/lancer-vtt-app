/**
 * Flow — **rolling in place from the owner's PILOT and MECH pages** (`dice-rework` 3.1). The roll
 * icon-button (`button.unit-sheet-stat-roll`, `aria-label="roll <LABEL>"`) beside each skill-trigger
 * row, each HASE cell and the GRIT cell rolls that stat flat right there, through the shell's shared
 * flat roll (`shell/railDice.ts`'s `useFlatRoll`): a `/roll 1d20+<bonus>` card lands in COMMS and the
 * page stays put.
 *
 * The component tier (`SheetPages.render.test.tsx`) pins the notation against a fake session; this
 * drives the real websocket round-trip and the real rail:
 *
 *   1. **A trigger rolls in place**: Assault (+2) lands `1d20+2`, and the rail still shows PILOT —
 *      no DICE page, and no COMPENDIUM pushed by the same press (the row's rule link does that).
 *   2. **A +0 HASE cell rolls a bare d20** (SYSTEMS), a real roll, not a no-op.
 *   3. **The MECH page's HASE cells roll in place too** (HULL +1).
 *   4. Contrast for 1: the row's own OPEN IN COMPENDIUM link does open COMPENDIUM, so the negative
 *      selector is live.
 *
 * Plus the developer's eyeball shots of the PILOT page and its HASE grid.
 *
 * Fixture: `seed-forge.ts`'s **Vanguard** — LL0, HULL 1 / AGILITY 1 / SYSTEMS 0 / ENGINEERING 0,
 * GRIT 0, four rank-I triggers (each +2), the first Assault. Expected notations are transcribed from
 * that seed and the RAW "+2 per trigger rank" rule, never derived from the component under test.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { seedForgeRoster } from "./seed-forge";
import { shotDir } from "./artifacts";
import { loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();

// The rail panel carries its page title as its accessible name (`RailPanel.tsx`).
const PILOT_WIN = '.shell-panel-frame[aria-label^="PILOT —"]';
const MECH_WIN = '.shell-panel-frame[aria-label^="MECH —"]';
const COMPENDIUM_WIN = '.shell-panel-frame[aria-label^="COMPENDIUM —"]';

/** A sheet's roll button by its exact `aria-label`. */
const rollBtn = (win: string, label: string) => `${win} button.unit-sheet-stat-roll[aria-label="roll ${label}"]`;

/** The rail page on screen, by its title's app name (`"PILOT"`, `"DICE"`), or null when the rail is closed. */
async function openPage(page: Page): Promise<string | null> {
  // During a page swap the outgoing page lingers for its exit frame, so wait until only one is mounted.
  await waitFor(async () => (await page.locator(".shell-panel-frame").count()) <= 1, "the page swap to settle to one page", { timeoutMs: 5000 });
  const label = await page.locator(".shell-panel-frame").first().getAttribute("aria-label", { timeout: 2000 }).catch(() => null);
  return label === null ? null : label.split(" — ")[0]!;
}

/** Press a roll button and return the notation of the COMMS card it lands (found by position, never `.last()`). */
async function rollAndRead(page: Page, selector: string, label: string): Promise<string> {
  const cards = page.locator(".comms-line-roll");
  const before = await cards.count();
  await page.locator(selector).click();
  await waitFor(async () => (await cards.count()) > before, `${label} to land as a COMMS roll card`);
  return ((await cards.nth(before).locator(".comms-roll-notation").textContent()) ?? "").trim();
}

describe.skipIf(chrome === null)("PILOT and MECH roll buttons roll in place (dice-rework 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedForgeRoster().state);
  }, 180000); // covers the one-time SPA build + backend/Chrome boot on a cold worktree

  afterAll(async () => {
    await stack?.stop();
  }, 30000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  }, 30000);

  test("a trigger and a +0 HASE cell roll flat from PILOT, a HASE cell rolls from MECH, and the page stays put", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Vanguard" }).click();

    await openApp(page, "PILOT");
    await page.locator(rollBtn(PILOT_WIN, "Assault")).waitFor({ timeout: 15000 });
    await page.locator(".shell-comms .comms").waitFor({ timeout: 10000 });

    // Screenshots for the developer's eyeball, fonts settled first.
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.locator(rollBtn(PILOT_WIN, "Assault")).scrollIntoViewIfNeeded();
    await page.locator(PILOT_WIN).screenshot({ path: join(shotDir(), "pilot-click-to-roll-view.png") });
    await page.locator(`${PILOT_WIN} .unit-sheet-stats.is-hase`).screenshot({ path: join(shotDir(), "pilot-click-to-roll-hase.png") });

    // 1. A trigger rolls in place; the rail still shows PILOT, with no COMPENDIUM pushed.
    expect(await rollAndRead(page, rollBtn(PILOT_WIN, "Assault"), "the Assault roll")).toBe("1d20+2");
    expect(await openPage(page)).toBe("PILOT");
    expect(await page.locator(COMPENDIUM_WIN).count()).toBe(0);

    // 2. A +0 HASE cell is a real roll.
    expect(await rollAndRead(page, rollBtn(PILOT_WIN, "SYSTEMS"), "the SYSTEMS roll")).toBe("1d20");
    expect(await openPage(page)).toBe("PILOT");

    // 4. Contrast for 1: the row's own rule link does open COMPENDIUM.
    const assaultRow = page.locator(`${PILOT_WIN} .unit-sheet-lrow`, { hasText: "Assault" });
    await assaultRow.locator(".unit-sheet-lrow-head").click();
    await assaultRow.getByRole("button", { name: "OPEN IN COMPENDIUM ›" }).click();
    await page.locator(COMPENDIUM_WIN).waitFor({ timeout: 10000 });

    // 3. MECH's HASE cells roll in place too.
    await openApp(page, "MECH");
    await page.locator(rollBtn(MECH_WIN, "HULL")).waitFor({ timeout: 15000 });
    expect(await rollAndRead(page, rollBtn(MECH_WIN, "HULL"), "the MECH page's HULL roll")).toBe("1d20+1");
    expect(await openPage(page)).toBe("MECH");
  }, 60000);
});
