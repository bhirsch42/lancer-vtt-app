/**
 * The narrative backdrop end to end (`narrative-backdrop` Phase 1): the GM pins Verdigris from its
 * CODEX file, every client's narrative stage shows the world's hero type, a player reconnecting
 * still sees it, a rail page opening over it does not move it, a player's codex offers no pin, and
 * the GM clears it from the same file. Pinning Aubade then gives the stage Aubade's own planet look
 * (`data-planet`, `aubade-backdrop`) and its codex lines.
 *
 * The default harness Chrome has no WebGL (`agents/memories/e2e-validation.md`), so the planet canvas
 * takes its no-GL path here and this flow asserts on the type and the layer's geometry. The planet
 * itself was eyeballed and frame-timed on a GPU Chrome by a probe (`narrative-backdrop` tracker).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { seedRoster } from "./seed";
import { loginAsGm, loginAsPlayer, openApp, stripApp } from "./steps";

const chrome = resolveChrome();
const SEED_TEXT = readFileSync(join(import.meta.dir, "../../codex/session-one.codex.json"), "utf8");

const layer = (page: Page) => page.locator('.nb[data-backdrop="verdigris"]');
const box = async (page: Page, selector: string) => JSON.stringify(await page.locator(selector).boundingBox());

describe.skipIf(chrome === null)("narrative backdrop (narrative-backdrop Phase 1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { codex: SEED_TEXT });
  }, 180000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("pinned from the codex, shown on every narrative stage, steady under a rail page, cleared from the codex", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await waitForAppBoot(stripApp(gm, "CODEX"), "GM shell CODEX strip button");

    const player = await stack.newPage();
    await player.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    const pick = player.getByRole("button", { name: "Select pilot Recon" });
    await waitForAppBoot(pick, "player pilot picker after login");
    await pick.click();
    await player.locator(".shell-stage-desk").waitFor({ timeout: 15000 });

    // The GM pins Verdigris from its file.
    await openApp(gm, "CODEX");
    await gm.goto(`${stack.frontendUrl}/codex/rolodex/verdigris`);
    const pin = gm.locator(".rlx-band-backdrop");
    await pin.filter({ hasText: "SET AS BACKDROP" }).waitFor({ timeout: 15000 });
    await pin.click();
    await pin.filter({ hasText: "BACKDROP ▪ CLEAR" }).waitFor({ timeout: 10000 });
    await waitFor(() => stack.world.game.state.backdrop === "verdigris", "server holds the backdrop");

    // The player's stage shows the world: the codex's lines.
    await layer(player).waitFor({ timeout: 15000 });
    expect(await player.locator(".nb-name").textContent()).toBe("Verdigris");
    expect(await player.locator(".nb-designation").textContent()).toBe("C-621c · CHARTER AC-2");
    expect(await player.locator(".nb-details span").allTextContents()).toEqual(["RING 10", "CASCADE LINE"]);
    expect(await player.locator(".shell-stage-desk").count()).toBe(0);

    // A player's codex offers no pin.
    await player.goto(`${stack.frontendUrl}/codex/rolodex/verdigris`);
    await player.locator(".rlx-band-title", { hasText: "VERDIGRIS" }).waitFor({ timeout: 15000 });
    expect(await player.locator(".rlx-band-backdrop").count()).toBe(0);

    // A reconnecting player (each goto is a full reload) lands on it.
    await player.goto(`${stack.frontendUrl}/`);
    await layer(player).waitFor({ timeout: 15000 });

    // The layer is anchored to the viewport: a narrow rail page and the strip's collapse leave it
    // and its type exactly where they were.
    await gm.goto(`${stack.frontendUrl}/`);
    await layer(gm).waitFor({ timeout: 15000 });
    const before = [await box(gm, ".nb"), await box(gm, ".nb-hero")];
    await openApp(gm, "DIRECTOR");
    await gm.waitForTimeout(400);
    expect([await box(gm, ".nb"), await box(gm, ".nb-hero")]).toEqual(before);
    // …and the type stays clear of the open page.
    const page = (await gm.locator(".shell-panel").boundingBox())!;
    const hero = (await gm.locator(".nb-hero").boundingBox())!;
    expect(hero.x).toBeGreaterThanOrEqual(page.x + page.width);

    // The GM clears it from the file; every stage goes back to the desk.
    // The clear fades the whole screen through a view transition (`useBackdropFade`), not a cut;
    // under the harness's reduced motion it is instant (`E2E_MOTION=1` runs the fade).
    await player.evaluate(() => {
      const w = window as unknown as { __sawFade: boolean };
      w.__sawFade = false;
      new MutationObserver(() => {
        if (document.documentElement.classList.contains("backdrop-clearing")) w.__sawFade = true;
      }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    });
    await gm.goto(`${stack.frontendUrl}/codex/rolodex/verdigris`);
    await pin.filter({ hasText: "BACKDROP ▪ CLEAR" }).click();
    await pin.filter({ hasText: "SET AS BACKDROP" }).waitFor({ timeout: 10000 });
    await layer(player).waitFor({ state: "detached", timeout: 15000 });
    await player.locator(".shell-stage-desk").waitFor({ timeout: 15000 });
    expect(stack.world.game.state.backdrop).toBeNull();
    const fade = await player.evaluate(() => ({
      saw: (window as unknown as { __sawFade: boolean }).__sawFade,
      expected: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    }));
    expect(fade.saw).toBe(fade.expected);
    await player.waitForFunction(() => !document.documentElement.classList.contains("backdrop-clearing"), undefined, { timeout: 5000 });

    // Aubade gets its own look; its codex has no designation, so the lines are role and affiliation.
    await gm.goto(`${stack.frontendUrl}/codex/rolodex/aubade`);
    await pin.filter({ hasText: "SET AS BACKDROP" }).click();
    await waitFor(() => stack.world.game.state.backdrop === "aubade", "server holds Aubade");
    const aubade = player.locator('.nb[data-backdrop="aubade"]');
    await aubade.waitFor({ timeout: 15000 });
    expect(await aubade.getAttribute("data-planet")).toBe("aubade");
    expect(await player.locator(".nb-name").textContent()).toBe("Aubade");
    expect(await player.locator(".nb-designation").count()).toBe(0);
    expect(await player.locator(".nb-details span").allTextContents()).toEqual(["Colonial world, evacuation in progress", "Union"]);
  }, 120000);
});
