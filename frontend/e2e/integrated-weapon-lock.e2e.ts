/**
 * Flow — the EQUIP · MAIN picker must not offer **frame-integrated** gear, and must render a
 * multi-`profiles` weapon's stats instead of two empty panels.
 *
 * **ZF4 SOLIDCORE** (`mw_sherman_integrated`) is the Sherman's hard-mount, not open-market gear,
 * so it must list as locked rather than addable. It also keeps its stats inside `profiles[]`
 * rather than at the top level, which is the shape that renders blank DAMAGE / RANGE / description
 * panels if the detail pane only reads the top-level fields.
 *
 * Both halves are DOM-tier claims a headless view-model test can't make: the lock is a `disabled`
 * attribute + a reason string on a real row, and the profiles fix is rendered markup. The Assault
 * Cannon (an ordinary licensed weapon, same `profiles`-only shape) proves the render fix isn't
 * integrated-gear-specific, and the GMS assault rifle is the positive control that the picker pool
 * is otherwise intact — without it, "ADD is disabled" could just mean the picker is broken.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, mountRows, openApp, openMechEditor } from "./steps";

const chrome = resolveChrome();
const PILOT = "seed-pilot-1";
const SEED_MECH = "seed-mech-1";

/** The seeded mech's mounts on the authoritative server roster (empty until a frame is chosen). */
function seedMech(stack: Stack) {
  return serverRoster(stack.world).pilots[PILOT]!.mechs.find((m) => m.id === SEED_MECH)!;
}

/** Type a query into the open explorer and click the first matching row, returning that row. */
async function pickRow(page: Page, title: string, match: { query: string; rowText: string }) {
  await page.getByLabel(`Search ${title}`).fill(match.query);
  const row = page.locator(".be-exp-item", { hasText: match.rowText }).first();
  await row.click();
  return row;
}

describe.skipIf(chrome === null)("flow — frame-integrated gear is locked out of EQUIP · MAIN", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("ZF4 SOLIDCORE is locked (and readable); an open-market weapon still adds", async () => {
    const page = await stack.browser.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // Open the seeded mech on the MECH page and give it a frame, so it materializes real mounts.
    await openApp(page, "MECH");
    await openMechEditor(page, "Mech 1");
    await page.getByRole("button", { name: /SELECT FRAME/ }).click({ timeout: 15000 });
    await pickRow(page, "SELECT FRAME", { query: "everest", rowText: "Everest" });
    await page.locator(".be-exp-footer button").click();
    await waitFor(() => seedMech(stack).frameId != null);
    await mountRows(page, 0).first().waitFor({ timeout: 15000 });

    // Open the Main-mount picker.
    await page.getByRole("button", { name: "EQUIP · MAIN" }).first().click();
    const explorer = page.locator(".be-exp");
    await explorer.waitFor({ timeout: 15000 });

    // ── The lock ────────────────────────────────────────────────────────────────────────────
    const zf4 = await pickRow(page, "EQUIP · MAIN", { query: "solidcore", rowText: "ZF4 SOLIDCORE" });
    // The row still LISTS (this is a lock, like the license gates beside it — not a disappearance),
    // but it's marked locked and names the chassis that hard-mounts it.
    expect(await zf4.getAttribute("class")).toContain("locked");
    expect(await zf4.locator(".be-exp-itemmeta").innerText()).toContain("Sherman");
    // The ADD button is disabled.
    const addBtn = page.locator(".be-exp-footer button");
    expect(await addBtn.isDisabled()).toBe(true);
    expect(await addBtn.locator('[data-icon="lock"]').count()).toBe(1); // the lock icon

    // ── The render ──────────────────────────────────────────────────────────────────────────
    // Same selection: the detail pane must show the four Charge profiles with real damage/range.
    const detail = page.locator(".be-exp-read");
    const detailText = await detail.innerText();
    expect(detailText).toContain("PROFILES");
    for (const step of ["1 Charge", "2 Charges", "3 Charges", "4 Charges"]) expect(detailText).toContain(step);
    expect(detailText).toContain("4d6"); // the 4-Charge damage — proof the pips rendered, not just the labels
    expect(detailText).toContain("ENERGY");
    // The repeated per-profile effect is hoisted once into EFFECT, so the record isn't proseless.
    expect(detailText).toContain("EFFECT");
    expect(detailText).toContain("Charges");

    // The same profiles render on an ORDINARY licensed weapon — the render path isn't specific to
    // integrated gear.
    await pickRow(page, "EQUIP · MAIN", { query: "assault cannon", rowText: "Assault Cannon" });
    const cannonText = await detail.innerText();
    expect(cannonText).toContain("Standard");
    expect(cannonText).toContain("Spin-Up Mode");
    expect(cannonText).toContain("1d6+2");

    // ── Positive control: the pool is otherwise intact and ADD still works ───────────────────
    const rifle = await pickRow(page, "EQUIP · MAIN", { query: "assault rifle", rowText: "Assault Rifle" });
    expect(await rifle.getAttribute("class")).not.toContain("locked");
    expect(await addBtn.isDisabled()).toBe(false);
    await addBtn.click();

    // It lands on the authoritative server roster — so "disabled" above is the gate, not a dead UI.
    await waitFor(() => JSON.stringify(seedMech(stack).loadouts).includes("mw_assault_rifle"));
    expect(JSON.stringify(seedMech(stack).loadouts)).not.toContain("mw_sherman_integrated");

    await page.close();
  }, 45000);
});

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
