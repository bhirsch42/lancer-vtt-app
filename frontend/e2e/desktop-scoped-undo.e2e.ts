/**
 * Flow — roster-scoped undo:
 *   log in as a player → open PILOT.app's EDIT tab and make ONE pilot-scoped edit
 *   (Hull +1) → open MECH.app on the seed mech and make ONE mech-scoped edit (select a
 *   frame) → assert each window's UNDO walks back ONLY its own subject, and that the two
 *   UNDO availabilities are independent.
 *
 * Undo is partitioned by subject: a MECH.app UNDO un-selects the frame but leaves the
 * pilot's Hull allocation intact, and a PILOT.app UNDO reverses the Hull allocation but
 * leaves the mech frameless. Every outcome reads back off the **backend's authoritative
 * roster** (not just the DOM), so it exercises the genuine scoped `/ws/roster` undo
 * round-trip end to end.
 *
 * Window choreography: the two GMS//OS windows open cascaded (≈40px apart) and are each
 * ~680px wide, so they cannot sit side by side in the viewport — they overlap, with the
 * just-opened one on top. So this drives the FRONT window's UNDO directly, reads the back
 * window's UNDO availability off the DOM (a `disabled` read needs no visibility), then
 * closes the front window to reveal and drive the other's UNDO. Closing a window is pure
 * UI — the undo stacks live server-side on the one shared `/ws/roster` socket, so a window
 * close never drops them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage, openMechEditor } from "./steps";

const chrome = resolveChrome();
const PILOT = "seed-pilot-1";
const MECH = "seed-mech-1";

/** The seeded pilot on the authoritative server roster. */
function pilotState(stack: Stack) {
  return serverRoster(stack.world).pilots[PILOT]!;
}
/** The seeded mech on the authoritative server roster. */
function seedMech(stack: Stack) {
  return pilotState(stack).mechs.find((m) => m.id === MECH)!;
}

describe.skipIf(chrome === null)("flow — roster-scoped undo (mech UNDO ≠ pilot UNDO)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("each window's UNDO walks back only its own subject; the two availabilities are independent", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // ── PILOT page: ONE pilot-scoped edit (Hull +1). ─────────────────────────────────────
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    expect(pilotState(stack).mechSkills.hull).toBe(0);
    await page.getByRole("button", { name: "increment Hull" }).click();
    await waitFor(() => pilotState(stack).mechSkills.hull === 1);

    // ── MECH page: ONE mech-scoped edit (select a frame), from the page's mech bay. The rail
    //    shows one page at a time, so the PILOT page (and its footer) is gone from here on. ──
    await openApp(page, "MECH");
    await openMechEditor(page, "Mech 1");
    await page.getByRole("button", { name: /SELECT FRAME/ }).waitFor({ timeout: 15000 });
    expect(seedMech(stack).frameId).toBeNull();
    await page.getByRole("button", { name: /SELECT FRAME/ }).click();
    await page.getByLabel("Search SELECT FRAME").fill("everest");
    await page.locator(".be-exp-item", { hasText: "Everest" }).first().click();
    await page.locator(".be-exp-footer button").click();
    await waitFor(() => seedMech(stack).frameId != null);
    expect(seedMech(stack).frameId).toContain("everest");

    // Each page's UNDO is scoped to its own subject.
    // Scoped to the page's own frame, not the whole panel: during a page swap the outgoing page is
    // still in the panel for a moment, and its UNDO must not be mistaken for the incoming one's.
    const frame = (title: string) => page.locator(".shell-panel-frame", { has: page.locator(".shell-panel-file", { hasText: title }) });
    // The MECH sheet's UNDO is the EDITING bar's; the wear block below it carries its own Undo.
    const mechUndo = frame("MECH —").locator(".unit-sheet-editbar").getByRole("button", { name: "UNDO", exact: true });
    const pilotUndo = frame("PILOT —").locator(".unit-sheet-editbar").getByRole("button", { name: "UNDO", exact: true });

    // The mech edit landed → the MECH page's UNDO enables.
    await waitForEnabled(mechUndo);

    // ── The crux: UNDO on the MECH page reverses ONLY the frame select ───────────────
    await mechUndo.click();
    await waitFor(() => seedMech(stack).frameId == null);   // the mech edit is reversed…
    expect(pilotState(stack).mechSkills.hull).toBe(1);       // …the pilot edit is untouched.

    // Availability is independent: the mech scope is now empty (its UNDO disables)…
    await waitForDisabled(mechUndo);

    // ── The inverse: back to the PILOT page, whose UNDO still holds the Hull allocation
    //    (a single flat per-actor stack would have spent it on the mech UNDO above) and
    //    reverses ONLY it (the mech stays frameless). ────────────────────────────────
    await openApp(page, "PILOT");
    await page.getByRole("button", { name: "increment Hull" }).waitFor({ timeout: 15000 });
    await waitForEnabled(pilotUndo);
    await pilotUndo.click();
    await waitFor(() => pilotState(stack).mechSkills.hull === 0);  // the pilot edit is reversed…
    expect(seedMech(stack).frameId).toBeNull();                     // …the mech is still frameless.

    await page.close();
  }, 40000);
});

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Poll an async predicate (locator enabled/disabled checks hit the live DOM). */
async function waitForAsync(pred: () => Promise<boolean>, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error("waitForAsync timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitForEnabled(locator: Locator): Promise<void> {
  await waitForAsync(async () => locator.isEnabled());
}

async function waitForDisabled(locator: Locator): Promise<void> {
  await waitForAsync(async () => locator.isDisabled());
}
