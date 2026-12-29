/**
 * Flow — **the broadcast cut between scenes** (`scene-transition` 1.3, `SceneCut.tsx`). The GM puts
 * an encounter on the table from the ENCOUNTERS page, and both the GM's and a player's stage dip to
 * black, show a card naming the encounter, then fade up onto the board. The table goes back to
 * Narrative with a world pinned, and the card reads NARRATIVE with the world's name. A client under
 * reduced motion gets a plain fade with no card.
 *
 * Every page carries an init-script recorder (`window.__cuts`): one entry per `.scene-cut` overlay,
 * with its kind, every card title and world line it showed, and when it began, carded and ended. So
 * the negatives ("the page load cut nothing", "the reduced-motion fade showed no card") are read off
 * a complete log that the positive cuts fill, never off one instant of the DOM.
 *
 * Runs with motion on (`bootStack(..., { motion: true })`). `E2E_CUT_FRAMES=1` also saves a frame
 * sequence of the GM's two cuts to `$E2E_SHOT_DIR/scene-cut/`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { seedRoster } from "./seed";
import { openApp, showEncounter, showNarrative, signInWithToken } from "./steps";

const chrome = resolveChrome();
const RIDGE_ID = "ridge";
const RIDGE_NAME = "Ridge Line";
const CODEX = readFileSync(join(import.meta.dir, "../../codex/session-one.codex.json"), "utf8");
const FRAMES = process.env.E2E_CUT_FRAMES === "1";

type Cut = { kind: string; titles: string[]; worlds: string[]; start: number; carded: number | null; end: number | null };

function ridge(): EncounterState {
  return emptyEncounter(RIDGE_ID, RIDGE_NAME, "2d-square");
}

/** Records every scene cut on the page into `window.__cuts`, from before the app's first script. */
async function recordCuts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const cuts: Cut[] = [];
    (window as unknown as { __cuts: Cut[] }).__cuts = cuts;
    let current: Cut | null = null;
    const scan = () => {
      const el = document.querySelector<HTMLElement>(".scene-cut");
      if (el === null) {
        if (current !== null) current.end = performance.now();
        current = null;
        return;
      }
      if (current === null) {
        current = { kind: el.dataset.kind ?? "", titles: [], worlds: [], start: performance.now(), carded: null, end: null };
        cuts.push(current);
      }
      const title = el.querySelector(".scene-cut-title")?.textContent;
      if (title) {
        current.carded ??= performance.now();
        if (!current.titles.includes(title)) current.titles.push(title);
      }
      const world = el.querySelector(".scene-cut-world")?.textContent;
      if (world && !current.worlds.includes(world)) current.worlds.push(world);
    };
    new MutationObserver(scan).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-phase"] });
  });
}

const cutsOf = (page: Page) => page.evaluate(() => (window as unknown as { __cuts: Cut[] }).__cuts);

/** Wait for the page's `n`th cut (1-based) to finish, and return it. */
async function nthCut(page: Page, n: number, label: string): Promise<Cut> {
  await waitFor(async () => {
    const cuts = await cutsOf(page);
    return cuts.length >= n && cuts[n - 1]!.end !== null;
  }, `${label}: cut ${n} finished`);
  return (await cutsOf(page))[n - 1]!;
}

/** Screenshot the page until its cut overlay goes (`E2E_CUT_FRAMES=1` only). */
async function captureFrames(page: Page, name: string): Promise<void> {
  if (!FRAMES) return;
  const dir = join(shotDir(), "scene-cut", name);
  mkdirSync(dir, { recursive: true });
  await page.locator(".scene-cut").waitFor({ timeout: 5000 });
  const t0 = Date.now();
  for (let i = 0; i < 60 && (await page.locator(".scene-cut").count()) > 0; i++) {
    await page.screenshot({ path: join(dir, `${String(i).padStart(2, "0")}-${Date.now() - t0}ms.png`) });
  }
  await page.screenshot({ path: join(dir, "99-after.png") });
}

describe.skipIf(chrome === null)("scene cut (scene-transition)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { codex: CODEX, motion: true, encounters: { [RIDGE_ID]: { snapshot: { state: ridge() } } } });
  }, 180000);

  afterAll(async () => {
    await stack?.stop();
  });

  async function open(role: "gm" | "player"): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await recordCuts(page);
    await signInWithToken(page, role);
    await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    const desk = page.locator(".shell-stage-desk");
    const picker = page.getByRole("button", { name: /^Select pilot / }).first();
    await waitForAppBoot(desk.or(picker), `${role}: the narrative stage (or the pilot picker)`);
    if (await picker.isVisible()) await picker.click();
    await desk.waitFor({ timeout: 15000 });
    return page;
  }

  test("put on the table: every stage cuts through a card naming the scene; reduced motion fades with no card", async () => {
    const gm = await open("gm");
    const player = await open("player");

    // The GM puts Ridge Line on the table from ENCOUNTERS.
    const encounters = await openApp(gm, "ENCOUNTERS");
    const frames = captureFrames(gm, "to-encounter");
    await encounters.getByRole("button", { name: `Put ${RIDGE_NAME} on table`, exact: true }).click();
    await frames;
    for (const [page, who] of [
      [gm, "GM"],
      [player, "player"],
    ] as const) {
      const cut = await nthCut(page, 1, `${who} to the encounter`);
      // The page load cut nothing: this is the first cut either page recorded.
      expect(cut.kind).toBe("broadcast");
      expect(cut.titles).toEqual([RIDGE_NAME.toUpperCase()]);
      expect(cut.worlds).toEqual([]);
      // The card came after the dip, and the cut ended within the ready ceiling (+ dip and rise).
      expect(cut.carded! - cut.start).toBeGreaterThanOrEqual(200);
      expect(cut.end! - cut.start).toBeLessThan(2900);
      await page.locator(`.shell-stage-combat[data-encounter="${RIDGE_ID}"] canvas`).waitFor({ timeout: 15000 });
    }

    // A world is pinned while the fight runs (no cut: the encounter is still the scene), then the
    // fight ends and the table goes back to Narrative.
    await stack.world.game.applyGameCommand({ type: "set_backdrop", actorId: "gm", entryId: "verdigris" }, "gm");
    const back = captureFrames(gm, "to-narrative");
    await showNarrative(stack);
    await back;
    for (const [page, who] of [
      [gm, "GM"],
      [player, "player"],
    ] as const) {
      const cut = await nthCut(page, 2, `${who} back to narrative`);
      expect(cut.kind).toBe("broadcast");
      expect(cut.titles).toEqual(["NARRATIVE"]);
      expect(cut.worlds).toEqual(["VERDIGRIS"]);
      await page.locator('.nb[data-backdrop="verdigris"]').waitFor({ timeout: 15000 });
      expect((await cutsOf(page)).length).toBe(2);
    }

    // Under reduced motion the player's stage only fades: a cut, but no card.
    await player.emulateMedia({ reducedMotion: "reduce" });
    await showEncounter(stack, RIDGE_ID);
    const faded = await nthCut(player, 3, "player (reduced motion) to the encounter");
    expect(faded.kind).toBe("fade");
    expect(faded.titles).toEqual([]);
    expect(faded.end! - faded.start).toBeLessThan(600);
    await player.locator(`.shell-stage-combat[data-encounter="${RIDGE_ID}"] canvas`).waitFor({ timeout: 15000 });
    // The GM, still in full motion, got the broadcast for the same change.
    expect((await nthCut(gm, 3, "GM to the encounter again")).titles).toEqual([RIDGE_NAME.toUpperCase()]);
  }, 90000);
});
