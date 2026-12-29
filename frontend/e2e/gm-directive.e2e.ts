/**
 * Flow — the DIRECTOR over the omninet: the two GM→clients channels, driven through the real UI by
 * two clients at once on one seeded world — a **GM** page (logs in via host key, opens DIRECTOR) and a
 * **player** page (logs in to the player slot, carries the app-wide `DirectiveOverlay`).
 *
 *   - **Cues (ephemeral)** — the GM fires SHAKE, IMPACT and GLITCH; the player's screen mounts each
 *     cue's overlay ONCE (the app root wears its `lvtt-fx-screen-*` class for the beat), it self-clears,
 *     and on a player reload nothing replays. The GM reads `> SHAKE sent to 1 player`, and the GM's
 *     own screen plays each cue too. The server's persisted slot view-state is asserted unchanged —
 *     a cue leaves no durable trace.
 *   - **Transmission (durable)** — the GM transmits an ALERT banner; the player sees it live in the
 *     alert tone, the GM's own screen shows the same banner, the GM's ON PLAYER SCREENS NOW strip
 *     shows it, and after a full player reload it
 *     RE-APPEARS in the same tone (replayed via `game_welcome.viewState`). The persisted banner and
 *     tone are asserted. CLEAR in the strip drops it across a reload too.
 *   - **Scene** — with a fight on the table the SCENE card reads LIVE; END COMBAT opens the END COMBAT
 *     panel, whose "End without committing" stamps the fight over (`end_combat`) and the server puts
 *     Narrative on the table. Showing the ended fight again reads OVER; REOPEN COMBAT clears it
 *     (`reopen_combat`); PUT ON TABLE → Narrative sets the table scene.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEncounter } from "@lancer-vtt/domain";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openApp, railPage } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOT_DIR = shotDir();
const GM_PANEL_SHOT = `${SHOT_DIR}/gm-directive-panel.png`;
const PLAYER_FX_SHOT = `${SHOT_DIR}/gm-directive-player-fx.png`;
const PLAYER_BANNER_SHOT = `${SHOT_DIR}/gm-directive-player-banner-after-reload.png`;

const BANNER_TEXT = "Reactor breach. Clear the hangar.";
const FIGHT = "landing-zone";
const FX_CLASSES = ["lvtt-fx-shake", "lvtt-fx-impact", "lvtt-fx-glitch", "lvtt-fx-screen-shake"];

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Install a one-shot FX-sighting recorder in the player page: a MutationObserver that records whenever
 * an `.lvtt-fx-*` overlay element (or the root's screen-motion class) is present. Lets the test assert
 * the transient appeared without racing its lifetime (the observer catches it even after it cleared).
 */
async function armFxRecorder(page: Page): Promise<void> {
  await page.evaluate((classes) => {
    const w = window as unknown as { __fxSeen: string[]; __fxObs?: MutationObserver };
    w.__fxSeen = [];
    const scan = () => {
      for (const cls of classes) {
        if (document.querySelector("." + cls) && !w.__fxSeen.includes(cls)) w.__fxSeen.push(cls);
      }
    };
    const obs = new MutationObserver(scan);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    w.__fxObs = obs;
    scan();
  }, FX_CLASSES);
}

/** The FX classes the recorder has seen so far on the page. */
function fxSeen(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __fxSeen: string[] }).__fxSeen);
}

/** Wait until the recorder has seen `cls` on the page. */
async function waitForFx(page: Page, cls: string): Promise<void> {
  const start = Date.now();
  while (!(await fxSeen(page)).includes(cls)) {
    if (Date.now() - start > 5000) throw new Error(`the page never showed ${cls}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("the DIRECTOR over the omninet", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [FIGHT]: { snapshot: { state: emptyEncounter(FIGHT, "Landing Zone") } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("cues: SHAKE, IMPACT and GLITCH reach the player once each and never replay on reload", async () => {
    // Two live clients on one world: the GM (DIRECTOR) and a player (DirectiveOverlay).
    const gm = await stack.browser.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });

    // Open DIRECTOR from the GM's strip (explicit click — no auto-open).
    await openApp(gm, "DIRECTOR");
    await gm.getByText("ON PLAYER SCREENS NOW").waitFor({ timeout: 10000 });

    const player = await stack.browser.newPage();
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);
    await armFxRecorder(player);
    await armFxRecorder(gm);
    // No FX has fired yet.
    expect(await fxSeen(player)).toHaveLength(0);

    // GM fires SHAKE → ephemeral game_fx → player's game_fx_event → one-shot overlay + root motion.
    await gm.getByRole("button", { name: "Fire screen shake on every player screen" }).click();
    await waitForFx(player, "lvtt-fx-shake");
    await waitForFx(player, "lvtt-fx-screen-shake");
    await gm.getByText("> SHAKE sent to 1 player").waitFor({ timeout: 5000 });
    await gm.screenshot({ path: GM_PANEL_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[gm-directive] GM panel screenshot → ${GM_PANEL_SHOT}`);

    // It self-clears: after the transient window the overlay and the root class are gone.
    {
      const start = Date.now();
      while ((await player.locator(".lvtt-fx-shake, .lvtt-fx-screen-shake").count()) !== 0) {
        if (Date.now() - start > 5000) throw new Error("FX overlay never cleared — ephemeral FX got stuck");
        await new Promise((r) => setTimeout(r, 25));
      }
    }

    // IMPACT and GLITCH land the same way.
    await gm.getByRole("button", { name: "Fire impact flash on every player screen" }).click();
    await waitForFx(player, "lvtt-fx-impact");
    await gm.getByRole("button", { name: "Fire glitch on every player screen" }).click();
    await waitForFx(player, "lvtt-fx-glitch");
    // The GM's own screen played every cue the players got.
    for (const cls of ["lvtt-fx-shake", "lvtt-fx-screen-shake", "lvtt-fx-impact", "lvtt-fx-glitch"]) await waitForFx(gm, cls);
    await player.screenshot({ path: PLAYER_FX_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[gm-directive] player FX screenshot → ${PLAYER_FX_SHOT}`);

    // The cues left NO durable trace: the persisted player slot view-state is still blank.
    expect(stack.world.game.state.slots[PLAYER_SLOT]?.viewState).toEqual({ activeBanner: null });

    // Reload the player → no cue replays (never persisted, never re-sent on reconnect).
    await player.reload({ waitUntil: "domcontentloaded" });
    await player.getByText("Linking to omninet…").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await armFxRecorder(player);
    await new Promise((r) => setTimeout(r, 1500)); // give any (incorrect) replay time to land
    expect(await fxSeen(player)).toHaveLength(0);

    await gm.close();
    await player.close();
  }, 30000);

  test("transmission: an ALERT banner persists in its tone and re-appears after the player reloads", async () => {
    const gm = await stack.browser.newPage();
    await gm.setViewportSize({ width: 1280, height: 860 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    const panel = await openApp(gm, "DIRECTOR");
    const message = panel.getByLabel("MESSAGE");
    await message.waitFor({ timeout: 10000 });

    const player = await stack.browser.newPage();
    await player.setViewportSize({ width: 1280, height: 860 });
    await loginAsPlayer(player, stack.frontendUrl);
    // No banner yet.
    expect(await player.getByText(BANNER_TEXT).count()).toBe(0);
    await panel.getByTestId("director-now-banner").getByText("None").waitFor({ timeout: 5000 });

    // GM transmits an ALERT (durable game_set_view → set_slot_view, persisted, tone included).
    await panel.getByRole("radio", { name: "ALERT" }).click();
    await message.fill(BANNER_TEXT);
    await panel.getByRole("button", { name: "TRANSMIT" }).click();

    // The player sees the banner LIVE in the alert tone, and it's PERSISTED server-side with it.
    const alert = player.locator('.lvtt-directive-banner[data-tone="alert"]');
    await alert.getByText(BANNER_TEXT).waitFor({ timeout: 10000 });
    await waitFor(() => stack.world.game.state.slots[PLAYER_SLOT]?.viewState.activeBanner?.tone === "alert");
    expect(stack.world.game.state.slots[PLAYER_SLOT]?.viewState.activeBanner).toEqual({ text: BANNER_TEXT, tone: "alert" });
    // The GM's strip shows what is up, and the send button now replaces it.
    await panel.getByTestId("director-now-banner").getByText(BANNER_TEXT).waitFor({ timeout: 5000 });
    await panel.getByRole("button", { name: "REPLACE BANNER" }).waitFor({ timeout: 5000 });
    // The GM's own screen shows the same banner, though it persists on the player slots only.
    await gm.locator('.lvtt-directive-banner[data-tone="alert"]').getByText(BANNER_TEXT).waitFor({ timeout: 5000 });
    // With the Director open, the GM's line starts past the page, over the visible stage.
    const pageRight = await gm.locator(".shell-panel").evaluate((e) => e.getBoundingClientRect().right);
    const lineStart = await gm.locator(".lvtt-banner-alert-text").evaluate((e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
    expect(lineStart).toBeGreaterThanOrEqual(pageRight);
    expect(stack.world.game.state.slots.gm?.viewState.activeBanner).toBeNull();

    // Reload the player → it reconnects and the banner comes back, still an ALERT.
    await player.reload({ waitUntil: "domcontentloaded" });
    await player.getByText("Linking to omninet…").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await alert.getByText(BANNER_TEXT).waitFor({ timeout: 15000 });
    await player.screenshot({ path: PLAYER_BANNER_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[gm-directive] player banner-after-reload screenshot → ${PLAYER_BANNER_SHOT}`);

    // CLEAR drops it durably too: the player loses it live, and a reload stays clear.
    await panel.getByTestId("director-now-banner").getByRole("button", { name: "CLEAR" }).click();
    await player.getByText(BANNER_TEXT).waitFor({ state: "detached", timeout: 10000 });
    await gm.locator(".lvtt-directive-banner").waitFor({ state: "detached", timeout: 10000 });
    await waitFor(() => stack.world.game.state.slots[PLAYER_SLOT]?.viewState.activeBanner === null);
    await player.reload({ waitUntil: "domcontentloaded" });
    await player.getByText("Linking to omninet…").waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    expect(await player.getByText(BANNER_TEXT).count()).toBe(0);

    await gm.close();
    await player.close();
  }, 30000);

  test("scene: END COMBAT marks the fight over and puts Narrative on the table; REOPEN COMBAT resumes a fight shown again", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: FIGHT } }, "gm");
    const gm = await stack.browser.newPage();
    await gm.setViewportSize({ width: 1280, height: 1400 });
    await loginAsGm(gm, stack.frontendUrl);
    await gm.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    const panel = await openApp(gm, "DIRECTOR");
    const card = panel.getByTestId("director-scene-card");
    const over = () => stack.world.resolveEncounter(FIGHT).state.combatEndedAt !== undefined;

    await card.getByText("Landing Zone").waitFor({ timeout: 10000 });
    await panel.locator('[data-testid="director-scene-card"][data-state="LIVE"]').getByText("ROUND 1").waitFor({ timeout: 10000 });
    expect(over()).toBe(false);

    // END COMBAT opens COMBAT's own commit panel; ending without a commit leaves the roster alone.
    await card.getByRole("button", { name: "END COMBAT" }).click();
    const endPanel = gm.getByRole("dialog", { name: "End combat" });
    await endPanel.getByRole("button", { name: "End without committing" }).click();
    await waitFor(over);
    await endPanel.waitFor({ state: "detached", timeout: 5000 });
    // Ending takes the fight off the table: the server switches the scene to Narrative.
    await waitFor(() => stack.world.game.state.tableScene.kind === "narrative");
    await panel.locator('[data-testid="director-scene-card"][data-state="ON THE TABLE"]').getByText("Narrative", { exact: true }).waitFor({ timeout: 5000 });
    await gm.getByRole("region", { name: "Narrative scene" }).waitFor({ timeout: 5000 });

    // The GM can show the ended fight again: it reads OVER, and REOPEN COMBAT resumes it in place.
    const scenes = panel.getByRole("radiogroup", { name: "Scene on the table" });
    await scenes.getByRole("radio", { name: /Landing Zone/ }).click();
    // Combat clears the screen (the rail closes on a move into an encounter); reopen DIRECTOR.
    await waitFor(() => stack.world.game.state.tableScene.kind === "encounter");
    await railPage(gm).waitFor({ state: "detached", timeout: 5000 });
    await openApp(gm, "DIRECTOR");
    await panel.locator('[data-testid="director-scene-card"][data-state="OVER"]').waitFor({ timeout: 10000 });
    await panel.getByTestId("director-now-scene").getByText("Landing Zone · combat over").waitFor({ timeout: 5000 });
    await card.getByRole("button", { name: "REOPEN COMBAT" }).click();
    await waitFor(() => !over());
    await panel.locator('[data-testid="director-scene-card"][data-state="LIVE"]').waitFor({ timeout: 5000 });
    expect(stack.world.game.state.tableScene).toEqual({ kind: "encounter", encounterId: FIGHT });

    await scenes.getByRole("radio", { name: /Narrative/ }).click();
    await waitFor(() => stack.world.game.state.tableScene.kind === "narrative");
    await panel.locator('[data-testid="director-scene-card"][data-state="ON THE TABLE"]').waitFor({ timeout: 5000 });

    await gm.close();
  }, 30000);
});
