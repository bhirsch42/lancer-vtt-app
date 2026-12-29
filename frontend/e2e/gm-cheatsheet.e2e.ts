/**
 * Flow — **CHEATSHEET.app**: the real-browser proof that the GM's paginated rules reference opens
 * and renders as a narrow rail page. No pilots/encounters are seeded — the page is pure static
 * content, so a GM login + the shell is the whole fixture.
 *
 * What this proves, beyond the component-render test (`CheatsheetApp.flow.test.tsx`, which never
 * touches a browser and can't see CSS/scroll behaviour):
 *   - the strip button actually opens the real page in the real shell (`shell/RailPanel.tsx`), not
 *     just the isolated component;
 *   - the ACCURACY AND DIFFICULTY rule-card pair and the DIFFICULT/RISKY/HEROIC table's RISKY row
 *     (including its "Can be pushed further?" column) are actually painted;
 *   - `.gms-cheatsheet-pane` is genuinely a scroll container on a short screen — easy to silently
 *     break via the rail body's flex chain (`.shell-fill`). Proven by *driving a real scroll*
 *     (setting `scrollTop` and reading it back), not just reading `overflow-y` off a stylesheet — a
 *     computed style can report a rule that moved nothing.
 *
 * The page is shrunk by shrinking the browser window: a rail page has no size of its own.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { loginAsGm, openApp } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOT_DIR = shotDir();
const DEFAULT_SIZE_SHOT = `${SHOT_DIR}/gm-cheatsheet-default.png`;
const SMALL_WINDOW_SHOT = `${SHOT_DIR}/gm-cheatsheet-small-window.png`;


describe.skipIf(chrome === null)("CHEATSHEET.app — GM rules reference (gm-cheat-sheet 2.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("opens from the GM strip, renders the acc/diff cards + RISKY row, and scrolls on a short screen", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });

    // Open CHEATSHEET.app from the GM's icon strip (explicit click).
    await openApp(gm, "CHEATSHEET");

    // The page + its default sub-page (skill-checks) are live.
    const pane = gm.locator(".gms-cheatsheet-pane");
    await pane.waitFor({ state: "visible", timeout: 10000 });
    await gm.getByRole("heading", { name: "ADJUDICATING SKILL CHECKS" }).waitFor({ timeout: 10000 });

    // ACCURACY AND DIFFICULTY's two glance-first rule cards are painted with their real text.
    const kickers = await gm.locator(".gms-cheatsheet-rule-kicker").allTextContents();
    expect(kickers).toEqual(["Cancel 1:1", "Take the highest, never sum"]);
    await gm.getByText("ACCURACY and DIFFICULTY cancel", { exact: false }).waitFor({ timeout: 5000 });

    // The DIFFICULT/RISKY/HEROIC table's RISKY row, including its "Can be pushed further?" column —
    // asserted on the row's own cells, not just page-wide text presence.
    // Match on the row-header cell exactly — the DIFFICULT row's own "Can be pushed further?"
    // cell mentions "retried as RISKY", so a bare `hasText: "RISKY"` on the row matches two rows.
    const riskyRow = gm.locator(".gms-cheatsheet-table tbody tr").filter({ has: gm.locator("th", { hasText: /^RISKY$/ }) });
    await riskyRow.waitFor({ state: "visible", timeout: 5000 });
    const riskyCells = await riskyRow.locator("th, td").allTextContents();
    expect(riskyCells).toEqual([
      "RISKY",
      "10+",
      "Only with GM permission — becomes HEROIC",
      "anything under 20 — even on a success",
    ]);

    await gm.screenshot({ path: DEFAULT_SIZE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[gm-cheatsheet] default-size screenshot → ${DEFAULT_SIZE_SHOT}`);

    // Shrink the screen: the narrow page fills the window's height, so a 360px-tall window
    // leaves the pane far shorter than its content.
    await gm.setViewportSize({ width: 1280, height: 360 });

    // The pane is small now — content overflows it, and `.gms-cheatsheet-pane` is the scroll
    // owner. Read BOTH the overflow (does it need to scroll) and a driven scrollTop (does
    // it actually scroll) — a plain overflow check alone wouldn't catch a `height` regression
    // that leaves the ancestor scrolling instead while this pane stays pinned at scrollTop 0.
    const overflow = await gm.evaluate(() => {
      const el = document.querySelector(".gms-cheatsheet-pane");
      if (el === null) return null;
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    if (overflow === null) throw new Error(".gms-cheatsheet-pane vanished after the resize");
    expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);

    await gm.evaluate(() => {
      const el = document.querySelector(".gms-cheatsheet-pane");
      if (el) el.scrollTop = 150;
    });
    const scrollTop = await gm.evaluate(() => (document.querySelector(".gms-cheatsheet-pane") as HTMLElement | null)?.scrollTop ?? 0);
    expect(scrollTop).toBeGreaterThan(0);

    await gm.screenshot({ path: SMALL_WINDOW_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[gm-cheatsheet] resized-small-window screenshot → ${SMALL_WINDOW_SHOT}`);

    await gm.close();
  }, 30000);
});
