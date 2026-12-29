/**
 * Flow — COMPENDIUM triggered clauses (`on_attack` / `on_hit` / `on_crit`):
 *   open the archive → open the Gravity Gun → assert its damage RENDERS, and renders as the
 *   save-gated AoE rider it is → repeat for a prose-only weapon and for the one mod that
 *   carries a clause, so all three of the code paths behind the family are browser-proven.
 *
 * Why this is a browser flow and not just another `compendiumData.test.ts` case: the view-model
 * unit tests prove `buildDetail` *produces* the clause, which is a strictly weaker claim than the
 * pane *drawing* it. `TriggeredBlock` is a component the unit tier never mounts — a wrong
 * conditional, a block wired into the wrong body, or a `Detail` field the JSX never reads would
 * all leave those tests green and the record blank on screen. This is the tier that can tell the
 * difference, and a blank weapon record is a table-time failure: a player looks up their gun
 * mid-fight and finds nothing.
 *
 * The load-bearing assertion is NOT "the number appears somewhere". It's that the number appears
 * *with its condition attached* and *not* in the flat DAMAGE panel. A save-triggered AoE shown as
 * ordinary weapon damage is worse than a blank panel: blank reads as missing and sends the player
 * to the book, whereas a bare "1d6" gets acted on — they fire it, hit, and expect damage that RAW
 * only deals to characters who FAIL a Hull save inside the blast.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp, railPage } from "./steps";
import { shotDir } from "./artifacts";
import { join } from "node:path";

const chrome = resolveChrome();

/**
 * Open a record by name through the omninet query, and wait for its sheet's REF footer — the
 * footer carries the record's own id, so waiting on it proves we're reading the record we asked
 * for rather than whichever sheet happened to be open already.
 */
async function openRecord(page: Page, query: string, refText: string): Promise<void> {
  await page.locator("#compendium-search").fill(query);
  await page.getByText("QUERYING OMNINET…").waitFor({ timeout: 15000 });
  await page.locator(`button:has-text("${query}")`).first().click();
  await page.getByText(refText).waitFor({ timeout: 15000 });
}

/**
 * The TRIGGERED block as a scoped locator. The section label sits in its own padded header div
 * inside the block container, so the block is the label's grandparent — scoping to it is what
 * makes "the pips are in the TRIGGERED block" a real claim rather than "the pips are on the page
 * somewhere", which a flat `getByText` could satisfy from the flat DAMAGE panel instead.
 */
function triggeredBlock(page: Page): Locator {
  return page.getByText("TRIGGERED", { exact: true }).first().locator("xpath=../..");
}

/**
 * How many flat DAMAGE *panel headings* the open sheet draws. Exact-match only, so the word
 * "damage" inside rules prose ("…or take 1d6 energy damage…") can't be mistaken for the heading.
 * This is a count rather than a boolean because the zero case only means something if the same
 * selector can be seen returning one — see the Fuel Rod Gun's positive control below.
 */
async function damagePanelCount(page: Page): Promise<number> {
  return await page.getByText("DAMAGE", { exact: true }).count();
}

describe.skipIf(chrome === null)("flow — COMPENDIUM triggered on_attack/on_hit/on_crit clauses render", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  // Pages come from the TRACKED `stack.newPage()` and are swept here rather than closed inline at
  // the end of each test. That matters for a *failing* run, not a passing one: a test that throws
  // before its own close leaves its page holding the seeded player slot, and the next test's login
  // then times out on a disabled slot option — burying the real assertion failure under an
  // unrelated 30s timeout.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the Gravity Gun's damage renders under its trigger, gated, and NOT as flat weapon damage", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    await openRecord(page, "Gravity Gun", "REF · WEAPON / MW_GRAVITY_GUN");

    // (a) The damage is on screen at all. Scoped to the TRIGGERED block, so it can't be satisfied
    //     by the flat panel or by the word appearing in the prose.
    const block = triggeredBlock(page);
    await block.waitFor({ timeout: 15000 });
    const blockText = (await block.innerText()).replace(/\s+/g, " ");
    expect(blockText).toContain("ON ATTACK");
    expect(blockText).toContain("1d6");
    expect(blockText).toContain("ENERGY");

    // (b) …and its CONDITION is legible right beside it. Without these two chips the block would
    //     be the exact failure this flow exists to catch: a bare 1d6 a player acts on as if it
    //     landed on a hit.
    expect(blockText).toContain("HULL SAVE");
    expect(blockText).toContain("AOE");

    // (c) The rules prose rides along, so the half the structured fields DON'T encode (the pull
    //     toward the blast's center) is still on the sheet.
    expect(blockText).toContain("Hull save");
    expect(blockText).toContain("pulled");

    // (d) The flat DAMAGE panel is absent. This weapon deals no damage on a hit, and a DAMAGE
    //     heading — even over an empty box — asserts otherwise.
    expect(await damagePanelCount(page)).toBe(0);
    //     …but the range is real and must still be there, or suppressing the empty panel would
    //     have taken the whole stat row down with it. Asserted on the BLAST pip rather than the
    //     RANGE heading: a range pip's *type* label is itself the word "RANGE", so the heading
    //     can't be exact-matched unambiguously, whereas BLAST appears only as a pip.
    expect(await page.getByText("BLAST", { exact: true }).count()).toBe(1);

    await page.screenshot({ path: join(shotDir(), "compendium-triggered-gravity-gun.png") });

    // (e) …and it survives the compact breakpoint. The block lays its chips out in two wrapping
    //     flex rows, so a narrow pane should reflow them rather than clip or overlap — but "should"
    //     is the word that precedes a table-time surprise, so narrow the browser until the wide
    //     COMPENDIUM page (viewport − strip − COMMS) drops below COMPACT_W (700) and re-read.
    //     `compendium-responsive.e2e.ts` proves the LAYOUT reflows, which says nothing about
    //     whether this block's contents survive it.
    const card = railPage(page, "COMPENDIUM — OMNINET ARCHIVE");
    await page.setViewportSize({ width: 1000, height: 900 });
    await card.getByText("GROUP BY MAKER", { exact: true }).waitFor({ state: "hidden", timeout: 15000 });

    // The record stays open in the compact column, and every part of the clause is still there.
    const narrow = (await triggeredBlock(page).innerText()).replace(/\s+/g, " ");
    expect(narrow).toContain("ON ATTACK");
    expect(narrow).toContain("1d6");
    expect(narrow).toContain("HULL SAVE");
    expect(narrow).toContain("AOE");
    expect(await damagePanelCount(page)).toBe(0);

    await page.screenshot({ path: join(shotDir(), "compendium-triggered-gravity-gun-narrow.png") });
    await page.close();
  }, 60000);

  test("the family's other shapes render too — prose-only, and the one mod carrier", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);

    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "COMPENDIUM");
    await page.getByText("COMPENDIUM — OMNINET ARCHIVE").waitFor({ timeout: 15000 });

    // Prose-only clause — the shape 19 of the family's 28 clauses use, which the Gravity Gun
    // (structured) doesn't exercise at all. The Fuel Rod Gun's whole `on_attack` is four words.
    await openRecord(page, "Fuel Rod Gun", "REF · WEAPON / MW_FUEL_ROD_GUN");
    const fuelRod = (await triggeredBlock(page).innerText()).replace(/\s+/g, " ");
    expect(fuelRod).toContain("ON ATTACK");
    expect(fuelRod).toContain("Clear 4 heat");

    // The positive control for assertion (d) above: this weapon DOES have flat damage, and the
    // identical selector finds exactly one DAMAGE heading here. That's what makes the Gravity
    // Gun's zero a real absence rather than a selector that never matches anything.
    expect(await damagePanelCount(page)).toBe(1);

    await page.screenshot({ path: join(shotDir(), "compendium-triggered-fuel-rod-gun.png") });

    // The mod carrier — a different `buildDetail` branch and a different body component
    // (`SystemBody`), so the weapon proof above says nothing about it. Thermal Charge repeats its
    // prose verbatim in `effect`, so the block shows the structured half only: the Free-action
    // detonator and its +1d6 explosive.
    await openRecord(page, "Thermal Charge", "REF · MOD / WM_THERMAL_CHARGE");
    const thermal = (await triggeredBlock(page).innerText()).replace(/\s+/g, " ");
    expect(thermal).toContain("ON HIT");
    expect(thermal).toContain("FREE");
    expect(thermal).toContain("1d6");
    expect(thermal).toContain("EXPLOSIVE");
    // The duplicated sentence is NOT reprinted inside the block — it's already the EFFECT section.
    expect(thermal).not.toContain("expend a charge");
    expect(await page.getByText(/expend a charge/).count()).toBeGreaterThan(0);

    await page.screenshot({ path: join(shotDir(), "compendium-triggered-thermal-charge.png") });
    await page.close();
  }, 60000);
});
