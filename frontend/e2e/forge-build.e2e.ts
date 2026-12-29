/**
 * Flow — a new pilot follows FORGE (`decisions/0204`): "＋ New pilot" mints a pilot and lands on
 * PILOT · EDIT with FORGE's panel open; SHOW ▸ on "callsign unset" rings the callsign and focuses
 * its input; setting it ticks the item off live, with the panel still open; the Loadout item
 * switches to MECH · EDIT on the active mech and focuses SELECT FRAME; NEXT ▸ walks back to the
 * first item on PILOT; research ↗ opens COMPENDIUM, whose "◀ BACK TO FORGE" returns with the panel
 * still open.
 *
 * FORGE edits nothing: the callsign is typed into the sheet's own input, and the server roster is
 * the witness that the sheet (not FORGE) wrote it. The completion end (the key leaving) needs a
 * pilot one item short, so it lives in `forge-card.e2e.ts` over the seeded Kestrel.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, serverRoster, waitFor } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer } from "./steps";

const chrome = resolveChrome();

const panel = (page: Page) => page.getByRole("region", { name: "FORGE build guide" });
const tasks = (page: Page) => panel(page).locator(".forge-term-task");
const ringed = (page: Page, anchor: string) => page.locator(`[data-build-anchor="${anchor}"].forge-ring`);
/** The focused element's accessible label or text, for "the jump focused its control". */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute("aria-label") ?? el?.textContent?.trim() ?? "";
  });

describe.skipIf(chrome === null)("forge-build — a new pilot follows FORGE across PILOT and MECH", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("new pilot → panel open → SHOW rings the callsign → set it → it ticks off → Loadout switches to MECH → NEXT → research and back", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await loginAsPlayer(page, stack.frontendUrl);
    const before = new Set(Object.keys(serverRoster(stack.world).pilots));
    await page.getByRole("button", { name: "Create a new pilot" }).click();

    // Lands on PILOT · EDIT with the panel already open, the key latched as CLOSE.
    await panel(page).waitFor({ timeout: 15000 });
    await page.getByText("EDITING · AUTO-SAVED").waitFor({ timeout: 15000 });
    expect(new URL(page.url()).pathname).toBe("/pilot/edit");
    await waitFor(() => Object.keys(serverRoster(stack.world).pilots).some((id) => !before.has(id)), "the minted pilot reaches the server");
    const pilotId = Object.keys(serverRoster(stack.world).pilots).find((id) => !before.has(id))!;
    const mechId = serverRoster(stack.world).pilots[pilotId]!.mechs[0]!.id;
    expect(serverRoster(stack.world).pilots[pilotId]!.owner).toBe(PLAYER_SLOT);

    const startCount = await tasks(page).count();
    expect(startCount).toBeGreaterThan(1);
    expect(await page.locator(".forge-key").getAttribute("aria-label")).toBe(`Close FORGE, ${startCount} build items left`);
    await page.screenshot({ path: join(shotDir(), "forge-build-landing.png") });

    // SHOW ▸ on the callsign: its anchor rings and the Callsign input takes focus.
    await tasks(page).filter({ hasText: "callsign unset" }).click();
    await ringed(page, "callsign").waitFor({ timeout: 5000 });
    await waitFor(async () => (await focused(page)) === "Callsign", "the callsign input takes focus");

    // Type into the sheet's own input and leave it: the sheet writes the callsign, and the item ticks off live.
    await page.keyboard.type("Wren");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await waitFor(() => serverRoster(stack.world).pilots[pilotId]!.callsign === "Wren", "the sheet commits the callsign");
    await tasks(page).filter({ hasText: "callsign unset" }).waitFor({ state: "detached", timeout: 5000 });
    expect(await tasks(page).count()).toBe(startCount - 1);
    expect(await panel(page).isVisible()).toBe(true);

    // The Loadout item switches to MECH · EDIT on the active mech; the panel stays open across the switch.
    await tasks(page).filter({ hasText: "no chassis — pick a frame" }).click();
    await ringed(page, "mech-frame").waitFor({ timeout: 5000 });
    expect(new URL(page.url()).pathname).toBe(`/mech/${mechId}/edit`);
    await waitFor(async () => (await focused(page)) === "SELECT FRAME", "SELECT FRAME takes focus");
    await page.screenshot({ path: join(shotDir(), "forge-build-mech-jump.png") });
    expect(await panel(page).isVisible()).toBe(true);

    // NEXT ▸ starts at the first item, Mech Skills on PILOT.
    await panel(page).getByRole("button", { name: "NEXT ▸" }).click();
    await ringed(page, "hase").waitFor({ timeout: 5000 });
    expect(new URL(page.url()).pathname).toBe("/pilot/edit");
    await waitFor(async () => (await focused(page)) === "increment Hull", "the first HASE increment takes focus");

    // research ↗ opens COMPENDIUM; its back chip returns to PILOT with the panel still open.
    await panel(page).getByRole("button", { name: /^research skill triggers/ }).click();
    await page.locator(".shell-panel-file", { hasText: "COMPENDIUM — OMNINET ARCHIVE" }).waitFor({ timeout: 15000 });
    expect(new URL(page.url()).pathname.startsWith("/compendium/pilots/skill/")).toBe(true);
    expect(await panel(page).count()).toBe(0);
    await page.getByRole("button", { name: "◀ BACK TO FORGE" }).click();
    await panel(page).waitFor({ timeout: 15000 });
    expect(new URL(page.url()).pathname).toBe("/pilot/edit");

    await page.close();
  }, 45000);
});
