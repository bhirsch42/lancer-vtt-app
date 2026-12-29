/**
 * Flow — a player can build the RAW-legal "two Auxiliary weapons on one Flexible mount" loadout
 * (core p.32) in the real browser editor, and it survives a reload. Then the mirror: equipping a
 * Main into slot 0 makes the editor render slot 1 as visibly LOCKED — greyed with a reason, never
 * hidden — rather than silently no-opping a write or leaving an openable-but-always-rejected picker.
 * Last, SWAP replaces that Main in one undo step (an atomic roster `batch`).
 *
 * A headless render pin doesn't settle this: every renderer reads a mount's `slots` array off
 * `composedMounts`, and the premise under test is that a stored 1-slot Flex mount normalizes to 2
 * slots when composed — a normalization only a real render exercises end to end.
 *
 * The Everest is the GMS LL0 starter chassis (mounts: Main(0) / Flex(1) / Heavy(2)) —
 * 18 of 29 core frames carry a Flex mount, so this is the common path, not an edge case.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, serverRoster, waitFor } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, mountRows, openApp, openMechEditor } from "./steps";

const chrome = resolveChrome();
const PILOT = "seed-pilot-1";
const MECH = "seed-mech-1";
const FLEX_MOUNT_IDX = 1; // Everest: [Main(0), Flex(1), Heavy(2)]
const AUX_ID = "mw_missile_rack"; // size Auxiliary
const AUX_NAME = "Missile Rack";
const MAIN_ID = "mw_assault_rifle"; // size Main
const MAIN_NAME = "Assault Rifle";
const SWAP_ID = "mw_thermal_rifle"; // size Main
const SWAP_NAME = "Thermal Rifle";

/** The seeded mech's Flex mount on the authoritative server roster. */
function flexMount(stack: Stack) {
  const mech = serverRoster(stack.world).pilots[PILOT]!.mechs.find((m) => m.id === MECH)!;
  return mech.loadouts[mech.activeLoadoutIndex]!.mounts[FLEX_MOUNT_IDX]!;
}

/** Type a query into the open explorer and click the first matching row (does NOT confirm). */
async function pickRow(page: Page, title: string, match: { query: string; rowText: string }) {
  await page.getByLabel(`Search ${title}`).fill(match.query);
  const row = page.locator(".be-exp-item", { hasText: match.rowText }).first();
  await row.click();
  return row;
}

/** Pick a row and confirm via the explorer's ADD footer button. */
async function pickAndAdd(page: Page, title: string, match: { query: string; rowText: string }) {
  await pickRow(page, title, match);
  await page.locator(".be-exp-footer button").click();
}

describe.skipIf(chrome === null)("flow — Flex mount: two Auxiliary weapons buildable, reload-durable; Main locks slot 1", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("two Aux equip into the Flex mount, survive a reload, then a Main locks slot 1 (D4)", async () => {
    const page = await stack.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();

    // Open the seeded (frameless) mech on the MECH page and give it the Everest, so it
    // materializes real mounts including the native Flex one.
    await openApp(page, "MECH");
    await openMechEditor(page, "Mech 1");
    await page.getByRole("button", { name: /SELECT FRAME/ }).click({ timeout: 15000 });
    await pickRow(page, "SELECT FRAME", { query: "everest", rowText: "Everest" });
    await page.locator(".be-exp-footer button").click();
    await waitFor(() => serverRoster(stack.world).pilots[PILOT]!.mechs.find((m) => m.id === MECH)!.frameId != null, "Everest frame lands on the server");

    // ── Slot 1 renders and the Flex mount shows BOTH per-slot fitting sizes ──────────────────
    // Positive witness before any equip: both controls exist and are real EQUIP buttons (not
    // some other affordance) — this is what a hidden slot 1 would fail.
    const flexRow = mountRows(page, FLEX_MOUNT_IDX);
    await flexRow.nth(1).waitFor({ timeout: 15000 });
    let equipButtons = flexRow.locator("button", { hasText: "EQUIP ·" });
    expect(await equipButtons.count()).toBe(2);
    expect(await equipButtons.nth(0).innerText()).toContain("FLEX");
    expect(await equipButtons.nth(1).innerText()).toContain("AUXILIARY");

    // ── Equip slot 1 (Auxiliary-only) ─────────────────────────────────────────────────────────
    await equipButtons.nth(1).click();
    const auxDialog = page.locator('[role="dialog"]');
    await auxDialog.waitFor({ timeout: 15000 });
    expect(await auxDialog.getAttribute("aria-label")).toBe("EQUIP · AUXILIARY");
    await pickAndAdd(page, "EQUIP · AUXILIARY", { query: "missile rack", rowText: AUX_NAME });
    await waitFor(() => flexMount(stack).slots[1]?.weaponId === AUX_ID, "slot 1 Aux lands on the server");

    // ── Equip slot 0 with a SECOND Auxiliary ─────────────────────────────────────────────────
    equipButtons = flexRow.locator("button", { hasText: "EQUIP ·" });
    expect(await equipButtons.count()).toBe(1); // slot 1 is now equipped, only slot 0's button remains
    expect(await equipButtons.nth(0).innerText()).toContain("FLEX");
    await equipButtons.nth(0).click();
    await pickAndAdd(page, "EQUIP · FLEX", { query: "missile rack", rowText: AUX_NAME });
    await waitFor(() => flexMount(stack).slots[0]?.weaponId === AUX_ID, "slot 0 Aux lands on the server");

    // Positive witness, pre-reload: both weapons visible in the row a player sees.
    await waitFor(async () => (await flexRow.allTextContents()).join("\n").split(AUX_NAME).length - 1 === 2, "both Aux names render in the Flex mount");
    expect(flexMount(stack).slots[0]!.weaponId).toBe(AUX_ID);
    expect(flexMount(stack).slots[1]!.weaponId).toBe(AUX_ID);

    // ── RELOAD. The MECH page and its EDIT mode ride `/mech/<id>/edit` in the URL, so it reopens on
    // the same mech's editor straight from the URL; the DOM is rebuilt from scratch. ──────────
    expect(new URL(page.url()).pathname).toBe(`/mech/${MECH}/edit`);
    await page.reload({ waitUntil: "domcontentloaded" });
    const flexRowAfterReload = mountRows(page, FLEX_MOUNT_IDX);
    await flexRowAfterReload.nth(1).waitFor({ timeout: 15000 });
    await page.locator(".unit-sheet-editbar").waitFor({ timeout: 15000 });
    // Read from the surface a player sees, cross-checked against the server's authoritative
    // roster (not client cache — the DOM was reconstructed fresh by this same reload).
    const reloadedText = (await flexRowAfterReload.allTextContents()).join("\n");
    expect(reloadedText.split(AUX_NAME).length - 1).toBe(2);
    expect(flexMount(stack).slots[0]!.weaponId).toBe(AUX_ID);
    expect(flexMount(stack).slots[1]!.weaponId).toBe(AUX_ID);

    // ── Unequip both, then equip a MAIN into slot 0 — slot 1 must render LOCKED, never a
    // hidden/openable picker. Two witnesses tie the transition to the Main-equip action itself
    // (not "the slot is just empty markup"): the button existed a moment ago (above, and again
    // right after the unequip below), and it specifically disappears once the Main lands. ──
    await page.getByRole("button", { name: `unequip ${AUX_NAME}`, exact: true }).first().click();
    await waitFor(() => flexMount(stack).slots.filter((s) => s.weaponId != null).length === 1, "the first Aux unequip round-trips");
    await page.getByRole("button", { name: `unequip ${AUX_NAME}`, exact: true }).first().click();
    await waitFor(() => flexMount(stack).slots.every((s) => !s.weaponId), "both Aux cleared from the server");

    // Positive witness: with the mount empty, slot 1 is a normal ＋EQUIP button again (the lock
    // is conditional on slot 0's occupant, not a standing "slot 1 is special" state).
    const flexRowEmpty = mountRows(page, FLEX_MOUNT_IDX);
    await waitFor(async () => (await flexRowEmpty.locator("button", { hasText: "EQUIP ·" }).count()) === 2, "both slots offer EQUIP again");
    const equipButtonsEmpty = flexRowEmpty.locator("button", { hasText: "EQUIP ·" });
    expect(await equipButtonsEmpty.count()).toBe(2);

    // Equip the Main into slot 0.
    await equipButtonsEmpty.nth(0).click();
    await pickAndAdd(page, "EQUIP · FLEX", { query: "assault rifle", rowText: MAIN_NAME });
    await waitFor(() => flexMount(stack).slots[0]?.weaponId === MAIN_ID, "the Main lands on the server");

    // The lock: slot 1 shows the locked affordance, not an EQUIP button — never hidden.
    const flexRowLocked = mountRows(page, FLEX_MOUNT_IDX);
    await waitFor(async () => (await flexRowLocked.locator("button", { hasText: "EQUIP ·" }).count()) === 0, "slot 1's EQUIP button disappears once the Main lands");
    const lockedSlot = flexRowLocked.locator(".unit-sheet-mini.is-reserved");
    await lockedSlot.waitFor({ timeout: 15000 });
    expect(await lockedSlot.innerText()).toContain("LOCKED");
    const title = await lockedSlot.getAttribute("title");
    expect(title).toContain("core p.32");
    expect(title).toContain("Unequip the Main weapon");
    // Never hidden: the slot still renders a control (the locked div itself), it's just not a
    // clickable EQUIP — so a player can see WHY.
    expect((await flexRowLocked.allInnerTexts()).join("\n")).toContain("LOCKED");

    // ── SWAP the Main for another Main: one atomic roster `batch` (unequip + equip) over the real
    // socket, so ONE UNDO restores the original weapon, not an empty slot. ──
    await page.getByRole("button", { name: `swap ${MAIN_NAME}`, exact: true }).click();
    await pickAndAdd(page, "SWAP · FLEX", { query: "thermal rifle", rowText: SWAP_NAME });
    await waitFor(() => flexMount(stack).slots[0]?.weaponId === SWAP_ID, "the swapped-in Main lands on the server");
    await page.locator(".unit-sheet-editbar").getByRole("button", { name: "UNDO", exact: true }).click();
    await waitFor(() => flexMount(stack).slots[0]?.weaponId === MAIN_ID, "one UNDO restores the swapped-out Main");

    await page.close();
  }, 45000);
});
