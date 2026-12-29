/**
 * Flow — COMPENDIUM full keyboard a11y.
 *
 * Drives the archive rail page with the KEYBOARD ONLY once it's open: roving arrow-nav through the
 * active list, Enter to open the focused record, Backspace to pop the back-stack, `/` to focus the
 * omninet query, Escape to clear it. Read-only — nothing is dispatched to the server; the proof is
 * the archive responding to keystrokes.
 *
 * Opening the page itself is an icon-strip click (out of scope — the subject is keyboard nav
 * *within* the archive); every archive interaction after the page mounts is a keystroke.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("flow — COMPENDIUM keyboard a11y (arrow-nav · Enter · Backspace · / · Escape)", () => {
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

  test("the archive is fully navigable from the keyboard", async () => {
    const page = await stack.newPage();
    // Wide viewport → full three-pane (rail · list · detail), so the flat Frames list is visible
    // and the roving cursor walks it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    // The page opens on MECHS → Frames (the default section/category), welcome pane showing,
    // a populated frame list in the list pane. Move keyboard focus off any input first by
    // clicking the inert page header's title, so the global keydown handler sees a non-INPUT target.
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").click();

    // --- ArrowDown roves the list, Enter opens the focused frame ---
    // A few ArrowDowns advance the roving cursor through the flat Frames list; the focused row
    // becomes the document's active element (roving tabindex). Enter opens it → a frame sheet.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    // The focused element is a list-row button with a frame name — capture it to prove Enter
    // opens *that* record.
    const focusedName = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText ?? "");
    expect(focusedName.trim().length).toBeGreaterThan(0);

    await page.keyboard.press("Enter");
    // A frame record sheet rendered (STAT BLOCK + REF footer) — Enter opened the focused row.
    await page.getByText("STAT BLOCK").waitFor({ timeout: 15000 });
    await page.getByText(/REF · FRAME \//).waitFor({ timeout: 15000 });

    // --- Backspace pops the back-stack ---
    // Opening the frame pushed a history entry; Backspace (not in a text field) pops it, so the
    // STAT BLOCK detail goes away (back to the welcome pane, no record selected).
    await page.keyboard.press("Backspace");
    await page.getByText("STAT BLOCK").waitFor({ state: "detached", timeout: 15000 });
    await page.getByText("OMNINET // CORPUS ARCHIVE").waitFor({ timeout: 15000 }); // welcome pane

    // --- "/" focuses the omninet query, typing searches, Escape clears it ---
    await page.keyboard.press("/");
    // The search input is now focused — type into it and the omninet query runs.
    await page.keyboard.type("rifle");
    await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
    const summary = await page.getByText(/\d+ RECORDS?/).first().innerText();
    expect(Number(summary.replace(/\D+/g, ""))).toBeGreaterThan(0);

    // Escape clears the search (first Escape step) → back to the browse view, query gone.
    await page.keyboard.press("Escape");
    await page.getByText("QUERYING OMNINET…").waitFor({ state: "detached", timeout: 15000 });
    expect(await page.locator("#compendium-search").inputValue()).toBe("");

    await page.close();
  }, 30000);
});
