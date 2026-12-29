/**
 * Player-side CHEATSHEET.app entry point: a real Session 0 participant can open the primer
 * from the shell's icon strip and move from the canon setting frame into the practical
 * first-session checklist. The component test owns page prose; this owns the actual strip button +
 * the page's URL path (`/cheatsheet/<pageId>`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { seedRoster } from "./seed";
import { loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("CHEATSHEET.app — player Session 0 primer", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("opens the setting page from the player strip and navigates to the Session Zero checklist", async () => {
    const player = await stack.newPage();
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);

    // Login lands on the pilot picker, NOT the shell: `routes/home/index.tsx` only renders the
    // shell (and its icon strip, CHEATSHEET included) once a pilot is selected. `seedRoster()`
    // seeds one pilot, callsign "Recon".
    await player.getByRole("button", { name: "Select pilot Recon" }).click();

    await openApp(player, "CHEATSHEET");
    await player.getByRole("heading", { name: "THE SETTING" }).waitFor({ timeout: 10000 });
    await player.getByText("At the core of humanity’s territory there is a golden age.", { exact: false }).waitFor({ timeout: 5000 });
    // The strip opens the player's first page (THE SETTING) as the bare page path.
    expect(new URL(player.url()).pathname).toBe("/cheatsheet");

    // `exact` matters: accessible-name matching is substring-by-default.
    await player.getByRole("button", { name: "SESSION ZERO", exact: true }).click();
    await player.getByRole("heading", { name: "SESSION ZERO" }).waitFor({ timeout: 5000 });
    await player.getByText("BRING THESE ANSWERS").waitFor({ timeout: 5000 });
    expect(new URL(player.url()).pathname).toBe("/cheatsheet/session-zero");

    await player.close();
  }, 30000);
});
