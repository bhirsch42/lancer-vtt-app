/**
 * Flow — DICE.app in a real browser: the app is opened as its rail page from the shell's strip, its
 * steppers are driven the way a player would, and the ROLL button's `session.postChat` call is
 * followed all the way through the real websocket round-trip into COMMS.app's own feed DOM — not
 * just asserted against a fake `GameSession` (that's `DiceApp.flow.test.tsx`'s job).
 *
 *   1. **The GM rolls from COMMS's dice composer** (`CommsDice.tsx`, `dice-rework` 1.1/1.2): the GM's
 *      strip has no DICE entry; the die button left of SEND opens the composer, and its ROLL lands
 *      the exact preview notation as a `/roll` card in the feed. Writes `comms-dice-popover.png`.
 *   2. **A player's DICE roll sheet** (`dice-rework` 2.2): the page opens titled with the pilot and
 *      unclipped (preview and ROLL inside the body before any scroll); tapping the Assault row loads
 *      it, 2 ACC / 1 DIFF compose to net +1, and ROLL lands exactly the preview as a `/roll` card —
 *      the round-trip only a browser proves (`postChat` → `gameRoom.postChat` → the broadcast
 *      `chat_appended` → COMMS's `.comms-line-roll`). AGILITY's ROLL NOW then lands a flat `1d20+1`.
 *      Writes `dice-roll-sheet.png` at the 560px medium width, for the artboard comparison.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { seedForgeRoster } from "./seed-forge";
import { shotDir } from "./artifacts";
import { loginAsGm, loginAsPlayer, openApp, stableBox, stripApp } from "./steps";

const chrome = resolveChrome();

/**
 * Assert that `child`'s box is fully contained within `container`'s box (not just overlapping) —
 * the real proof a control is visible inside the DICE page's body, not scrolled out of it. `label` names the control in the
 * failure output (bun's `expect` carries no custom-message param, unlike Jest's).
 */
function assertFullyContained(container: { y: number; height: number }, child: { y: number; height: number }, label: string): void {
  const withinTop = child.y >= container.y - 0.5;
  const withinBottom = child.y + child.height <= container.y + container.height + 0.5;
  expect(withinTop && withinBottom, `${label} clipped by the DICE rail page body (container ${JSON.stringify(container)}, child ${JSON.stringify(child)})`).toBe(true);
}

describe.skipIf(chrome === null)("DICE.app and COMMS's dice composer roll a check that lands in COMMS.app's feed", () => {
  let stack: Stack;

  beforeAll(async () => {
    // `seed-forge.ts`'s Vanguard: a built LL0 pilot (HULL 1 / AGILITY 1, four rank-I triggers, the
    // first Assault), close to the artboard's own sample. The GM test needs no pilot.
    stack = await bootStack(chrome!, seedForgeRoster().state);
  }, 180000); // covers the one-time SPA build + backend/Chrome boot on a cold worktree

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("GM: no DICE in the strip; COMMS's composer rolls '1d20+2+1d6kh1' and the SAME notation lands in the feed", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    // The strip is up (ENCOUNTERS shows) and carries no DICE entry for the GM.
    await stripApp(page, "ENCOUNTERS").waitFor({ timeout: 10000 });
    expect(await stripApp(page, "DICE").count()).toBe(0);

    const comms = page.locator(".shell-comms");
    await comms.locator(".comms").waitFor({ timeout: 10000 });
    const toggle = comms.getByRole("button", { name: "Roll dice", exact: true });
    await toggle.click();
    const pop = comms.getByRole("dialog", { name: "Dice roll" });
    await pop.waitFor({ timeout: 10000 });

    await pop.getByRole("button", { name: "Increase Bonus" }).click();
    await pop.getByRole("button", { name: "Increase Bonus" }).click();
    await pop.getByRole("button", { name: "Increase Accuracy" }).click();
    await pop.getByRole("button", { name: "Increase Accuracy" }).click();
    await pop.getByRole("button", { name: "Increase Difficulty" }).click();
    const previewText = (await pop.locator(".comms-dice-preview").textContent())?.trim();
    expect(previewText).toBe("/roll 1d20+2+1d6kh1");

    await comms.screenshot({ path: join(shotDir(), "comms-dice-popover.png") });

    const cardsBefore = await page.locator(".comms-line-roll").count();
    await pop.getByRole("button", { name: "ROLL", exact: true }).click();
    await waitFor(
      async () => (await page.locator(".comms-line-roll").count()) > cardsBefore,
      "COMMS dice composer's ROLL to echo back as a roll card",
    );
    const notation = (await page.locator(".comms-line-roll").nth(cardsBefore).locator(".comms-roll-notation").textContent())?.trim();
    expect(notation).toBe(previewText!.replace("/roll ", ""));
    // A successful roll closes the composer and hands focus back to the die button.
    await pop.waitFor({ state: "detached", timeout: 5000 });
    expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(true);
  }, 30000);

  test("PLAYER: the DICE roll sheet loads a trigger, rolls it with accuracy, and a tile's ROLL NOW rolls flat; both land as COMMS cards", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Vanguard" }).click();

    const dice = await openApp(page, "DICE");
    await expect(dice.getAttribute("aria-label")).resolves.toStartWith("DICE — VANGUARD");
    await dice.locator(".dice-tile-name", { hasText: "ENGINEERING" }).waitFor({ timeout: 10000 });

    // The ROLLING bar opens unclipped: its preview and ROLL sit inside the page body before any scroll.
    const cardBox = await stableBox(dice.locator(".shell-panel-body"), "DICE rail page body");
    const previewBox = await dice.locator(".dice-preview").boundingBox();
    const rollButtonBox = await dice.getByRole("button", { name: "ROLL", exact: true }).boundingBox();
    if (previewBox === null || rollButtonBox === null) throw new Error("preview / ROLL did not render a box");
    assertFullyContained(cardBox, previewBox, "preview");
    assertFullyContained(cardBox, rollButtonBox, "ROLL button");

    // Load Assault (+2 at rank I), then 2 accuracy and 1 difficulty: net +1.
    await dice.locator("button.dice-pick", { hasText: "Assault" }).click();
    await dice.getByRole("button", { name: "Increase Accuracy" }).click();
    await dice.getByRole("button", { name: "Increase Accuracy" }).click();
    await dice.getByRole("button", { name: "Increase Difficulty" }).click();
    const previewText = (await dice.locator(".dice-preview").textContent())?.trim();
    expect(previewText).toBe("/roll 1d20+2+1d6kh1 # Assault");

    await page.locator(".shell-comms .comms").waitFor({ timeout: 10000 });
    const cardsBefore = await page.locator(".comms-line-roll").count();
    await dice.getByRole("button", { name: "ROLL", exact: true }).click();
    await waitFor(async () => (await page.locator(".comms-line-roll").count()) > cardsBefore, "the loaded roll to echo back as a COMMS roll card");
    // The server's canonical re-serialization of exactly what ROLL sent (`diceNotation.ts`'s `canon()`).
    const card = page.locator(".comms-line-roll").nth(cardsBefore);
    expect((await card.locator(".comms-roll-notation").textContent())?.trim()).toBe("1d20+2+1d6kh1");
    // Real dice: 1d20 (1-20) + 2 + 1d6kh1 (1-6) is [4, 28].
    const total = Number.parseInt(((await card.locator(".comms-roll-total").textContent()) ?? "").replace(/[^\d-]/g, ""), 10);
    expect(total).toBeGreaterThanOrEqual(4);
    expect(total).toBeLessThanOrEqual(28);

    // AGILITY's ROLL NOW rolls flat (+1, no accuracy) whatever the bar holds.
    await dice.getByRole("button", { name: "Roll AGILITY now, +1" }).click();
    await waitFor(async () => (await page.locator(".comms-line-roll").count()) > cardsBefore + 1, "the flat AGILITY roll to echo back");
    expect((await page.locator(".comms-line-roll").nth(cardsBefore + 1).locator(".comms-roll-notation").textContent())?.trim()).toBe("1d20+1");
    expect((await dice.locator(".dice-bar-sent").textContent())?.trim()).toBe("> sent to COMMS · /roll 1d20+1 # AGILITY");

    // The COMMS card names the roll, and so does its toast, which sits on the stage between the
    // DICE page and COMMS (item 16): clear of both, the total big.
    expect((await page.locator(".comms-line-roll").nth(cardsBefore + 1).locator(".comms-roll-label").textContent())?.trim()).toBe("AGILITY");
    const toast = page.locator(".lvtt-dice-card").first();
    await toast.waitFor({ timeout: 10000 });
    expect((await toast.locator(".lvtt-dice-label").textContent())?.trim()).toBe("AGILITY");
    const toastBox = (await toast.boundingBox())!;
    const panelBox = (await page.locator(".shell-panel").boundingBox())!;
    const commsBox = (await page.locator(".shell-comms").boundingBox())!;
    expect(toastBox.x).toBeGreaterThanOrEqual(panelBox.x + panelBox.width);
    expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(commsBox.x);
    await page.locator(".lvtt-dice-readout").screenshot({ path: join(shotDir(), "roll-toasts.png") });
    await page.screenshot({ path: join(shotDir(), "roll-toasts-full.png") });

    // The sheet against the approved 560px artboard: re-load Assault for the bar, fonts settled.
    await dice.locator("button.dice-pick", { hasText: "Assault" }).click();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    expect(Math.round((await page.locator(".shell-panel").boundingBox())!.width)).toBe(560);
    await dice.screenshot({ path: join(shotDir(), "dice-roll-sheet.png") });
  }, 45000);
});
