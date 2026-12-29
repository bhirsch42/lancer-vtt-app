/**
 * Flow — a malformed `/roll` gets a **visible, private, unfilterable, ephemeral** refusal line.
 *
 * `postRoll` (`backend/src/gameRoom.ts`) sends a `SystemFeedEntry { event: "roll_error" }` to the
 * author's socket alone — never persisted, never broadcast. The rendering half is easy to break
 * silently: `commsFilter.ts`'s `feedCategory()` must classify `roll_error`, because `filterFeed`
 * drops every entry whose category is `undefined`, so a line can cross the wire correctly and still
 * never reach the DOM. That gap is invisible to a headless assertion on the wire payload.
 *
 * Three malformed shapes: `-2d6`, `0d6`, `asdf`. They do NOT take three distinct parser branches
 * (`backend/src/diceNotation.ts`) — `0d6` matches the `NdM` term shape and fails the sub-1
 * dice-count check, while `-2d6` and `asdf` both fail to match the term grammar at all (a leading
 * `-` is not a valid first-term operator, same as non-numeric junk) and fall into the generic
 * "unrecognized notation" branch. Two branches, not three; the assertions below are written to
 * prove that rather than assume three-way variety.
 *
 * Assertion order matters: a positive witness (the line renders, with real text) before any absence
 * claim, and every absence is read inside a window a preceding positive event established — never a
 * bare read fired right after an action (`CLAUDE.md` "Assertion races").
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { shotDir } from "./artifacts";
import { seedRoster } from "./seed";
import { feedOption, loginAsGm, loginAsPlayer, openFeedFilter, type FeedOption } from "./steps";

const chrome = resolveChrome();

const SHOT = join(shotDir(), "roll-error-feedback.png");

describe.skipIf(chrome === null)("a malformed /roll produces a private, unfilterable, ephemeral refusal line", () => {
  let stack: Stack;
  let playerPage: Page;
  let gmPage: Page;

  const refusalCount = (page: Page) => page.locator(".comms-feed .comms-line-refusal").count();
  const chatCount = (page: Page) => page.locator(".comms-feed .comms-line-chat").count();
  const rollCount = (page: Page) => page.locator(".comms-feed .comms-line-roll").count();

  const toggleOption = async (page: Page, label: FeedOption) => (await feedOption(page, label)).click();

  /** Fire a `/roll` from the player's real chat input. Does not wait for any result. */
  const rollAsPlayer = async (notation: string): Promise<void> => {
    const input = playerPage.getByLabel("Chat message");
    await input.fill(`/roll ${notation}`);
    await input.press("Enter");
  };

  /** Post a plain chat line from the player's real input. Does not wait for any result. */
  const chatAsPlayer = async (text: string): Promise<void> => {
    const input = playerPage.getByLabel("Chat message");
    await input.fill(text);
    await input.press("Enter");
  };

  beforeAll(async () => {
    // A seeded pilot: the player home routes to a "SELECT PILOT" registry screen when the
    // slot owns no pilot at all (only "New pilot" is offered there, with no desktop behind
    // it) — COMMS only exists once a pilot is picked and the shell renders.
    stack = await bootStack(chrome!, seedRoster());
    playerPage = await stack.newPage();
    gmPage = await stack.newPage();
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await gmPage.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await playerPage.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

    await loginAsGm(gmPage, stack.frontendUrl);
    // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await gmPage.locator(".shell-comms .comms").waitFor({ timeout: 15000 });
  }, 180000); // covers the one-time SPA build + backend/Chrome boot on a cold worktree

  afterAll(async () => {
    await stack?.stop();
  });

  test("a malformed /roll renders a visible refusal line carrying the server's real text, for each of three malformed shapes", async () => {
    // `-2d6` — a leading `-` is not a valid first-term operator, so the parser never reaches the
    // dice-count check at all; it falls into the generic "unrecognized notation" branch.
    await rollAsPlayer("-2d6");
    await waitFor(async () => (await refusalCount(playerPage)) === 1, "first refusal line (-2d6) to render");
    let text = (await playerPage.locator(".comms-line-refusal").nth(0).textContent()) ?? "";
    expect(text).toContain("Bad roll");
    expect(text).toContain("-2d6"); // echoes the actual rejected input, not a generic placeholder
    expect(text.length).toBeGreaterThan("Bad roll — ".length);

    // `0d6` — DOES match the `NdM` term shape, so it reaches the sub-1 dice-count check and is
    // rejected there: a genuinely different branch from the other two.
    await rollAsPlayer("0d6");
    await waitFor(async () => (await refusalCount(playerPage)) === 2, "second refusal line (0d6) to render");
    text = (await playerPage.locator(".comms-line-refusal").nth(1).textContent()) ?? "";
    expect(text).toContain("Bad roll");
    expect(text).toContain("dice count"); // the sub-1-count branch's own wording
    expect(text).toContain("0d6");

    // `asdf` — no digits at all, so it fails to match the term grammar exactly like `-2d6` did
    // (same "unrecognized notation" branch), just via a different malformed shape.
    await rollAsPlayer("asdf");
    await waitFor(async () => (await refusalCount(playerPage)) === 3, "third refusal line (asdf) to render");
    text = (await playerPage.locator(".comms-line-refusal").nth(2).textContent()) ?? "";
    expect(text).toContain("Bad roll");
    expect(text).toContain("asdf");

    await playerPage.locator(".comms").screenshot({ path: SHOT });
  }, 30000);

  test("unfilterable: with every option off, the refusal lines stay on screen while chat/roll lines disappear", async () => {
    // Give the options real chat/roll content to hide, so their disappearance is a meaningful signal.
    await chatAsPlayer("checking in");
    await waitFor(async () => (await chatCount(playerPage)) > 0, "chat line to appear before toggling options off");
    await rollAsPlayer("2d6");
    await waitFor(async () => (await rollCount(playerPage)) > 0, "a valid roll card to appear before toggling options off");

    const refusalsBefore = await refusalCount(playerPage);
    expect(refusalsBefore).toBeGreaterThan(0); // the three from the previous test are still on screen

    await toggleOption(playerPage, "Messages");
    await toggleOption(playerPage, "Dice rolls");
    await toggleOption(playerPage, "Combat results");
    await waitFor(async () => (await chatCount(playerPage)) === 0, "chat lines to clear once every option is off");
    expect(await rollCount(playerPage)).toBe(0);

    // The discriminating property: a real option toggle cannot touch the refusal lines. This is what
    // tells "unfilterable" apart from "rides an existing option that happens to default on" — a check
    // against only the default selection would pass either way.
    expect(await refusalCount(playerPage)).toBe(refusalsBefore);

    // Restore the default selection so the remaining tests read a normal feed.
    await (await openFeedFilter(playerPage)).getByRole("menuitem", { name: "RESET" }).click();
    await playerPage.keyboard.press("Escape");
    await waitFor(async () => (await chatCount(playerPage)) > 0, "chat lines to return once RESET restores the defaults");
  }, 30000);

  test("private: the GM's client never receives the player's refusal lines", async () => {
    // Establish the window first: the player's `2d6` roll from the previous test is DURABLE and
    // broadcast to every socket, so its arrival on the GM's page is a positive witness that the
    // GM's feed is live and has caught up through the point where the refusals were sent. Reading
    // an absence before that witness would be a hollow negative — indistinguishable from a blank
    // or not-yet-loaded GM feed.
    await waitFor(async () => (await rollCount(gmPage)) > 0, "GM's feed to have received the player's broadcast roll card");

    // The refusal lines were sent to the player's socket alone — assert their absence now, inside
    // the window the wait above just established.
    expect(await refusalCount(gmPage)).toBe(0);
  }, 30000);

  test("ephemeral: a reload drops the refusal lines while the durable feed lines return", async () => {
    const chatBefore = await chatCount(playerPage);
    const rollBefore = await rollCount(playerPage);
    expect(chatBefore).toBeGreaterThan(0);
    expect(rollBefore).toBeGreaterThan(0);
    expect(await refusalCount(playerPage)).toBeGreaterThan(0);

    await playerPage.reload({ waitUntil: "domcontentloaded" });
    // COMMS is always on screen; wait for it to remount after the reload.
    // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await playerPage.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

    // Wait for the durable lines to come back FIRST — that establishes the settled window the
    // welcome-tail replay needs, so "the refusal is gone" is read once the feed has actually
    // finished repopulating, not off a still-loading, still-empty DOM.
    await waitFor(async () => (await chatCount(playerPage)) >= chatBefore, "durable chat lines to return after reload");
    await waitFor(async () => (await rollCount(playerPage)) >= rollBefore, "durable roll cards to return after reload");

    // Never persisted, so the reload's welcome-tail replay can't bring it back — assert the
    // absence now, inside the window the durable-lines wait above just established.
    expect(await refusalCount(playerPage)).toBe(0);
  }, 30000);
});
