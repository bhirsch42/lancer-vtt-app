/**
 * Flow — **live cursor names**: a remote participant's presence-cursor chip on the combat board
 * renders their CALLSIGN/slot name, not the raw server-stamped slot id. The raw id is NOT a UUID —
 * it's a slugified form of the display name (`mintSlotId` → `slugify(name)`,
 * `frontend/src/lib/game/slotAdmin.ts`), so the leak shape is a wrong-cased/wrong-form label (`gm`
 * instead of `GM`, `pilot-1` instead of `Pilot One`), not an opaque id. There is deliberately no
 * "looks like a UUID" check here: since slot ids are slugs by design, such a check could never fail
 * and would guard nothing. The assertion that catches the leak is `label !== by` below.
 *
 * The sender is excluded from its own cursor broadcast (`shared/src/index.ts` —
 * `encounter_cursor_event` only reaches every OTHER client), so a single-client test structurally
 * cannot see a presence cursor at all. This drives TWO real clients (GM + player) on the same bare
 * encounter, moves each one's pointer over the board, and reads the OTHER client's rendered chip
 * text straight off the live Pixi scene graph via `window.__combatBoardDebug.getCursorLabels()`
 * (`pixiCombatBoard.ts`'s `debugCursorLabels`), never the `cursors` prop: a prop assertion proves
 * plumbing, not pixels, and this repo has shipped canvas bugs behind a green headless/prop-only
 * test before (see the worktree `CLAUDE.md`'s "Assertion races" section).
 *
 * **Positive witness before the negative** (the hollow-negative guard): each client's read first
 * asserts the OTHER participant's label equals their real display name (`waitFor`), which is what
 * establishes the window the "no id leaked" absence check means anything inside.
 *
 * **NOT covered here, and not coverable by a headless unit test either — the late-resolving-label
 * race** (`pixiCombatBoard.ts`'s `setCursors` chip-rebuild branch, taken when a cursor's resolved
 * label changes after its reticle already exists). The app's auth gating guarantees a client's own
 * `useGameSessionContext().slots` is already populated with every GM-DEFINED slot (connected or
 * not) before it can reach `/combat/$id` at all, so the window this branch exists for — a cursor
 * event landing before ITS sender's slot is known to the VIEWER — could only be forced by racing
 * the `/ws/game` welcome broadcast against a `/ws/encounter` cursor broadcast on two DIFFERENT
 * sockets. The harness now has the knob for that (`stack.setGameWelcomeDelay`, holding `/ws/game`
 * frames server-side), but no flow drives the race yet. A headless `bun:test` can't substitute: `mountCombatBoard` needs a real
 * WebGL/canvas context `happy-dom` doesn't provide. The rebuild branch IS exercised on every
 * ordinary reconnect/re-render (any `setCursors` call for an already-alive `by` whose label is
 * unchanged takes the "leave it alone" side of the same `if`) — just not under the out-of-order
 * race it was written for.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "cursor-names";
const ENCOUNTER_NAME = "Signal Range";
const CELL = 40;

/** A bare 16×16 square encounter — cursors need only a board, no combatants. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 16 })).state;
  return s;
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

describe.skipIf(chrome === null)("live cursor names (Phase 1)", () => {
  let stack: Stack;
  const viewByPage = new Map<Page, { x: number; y: number }>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
    await setActive(stack, ENCOUNTER_ID);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The page-pixel screen point for a world-px board point. */
  async function screenPoint(page: Page, world: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const view = viewByPage.get(page);
    if (!view) throw new Error("screenPoint: capture the view first");
    return { x: wrap.x + view.x + world.x, y: wrap.y + view.y + world.y };
  }

  /** Capture the stage's one-time centred view (the board never re-centres after first measure). */
  async function captureView(page: Page): Promise<void> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(seededEncounter());
    viewByPage.set(page, {
      x: Math.round((wrap.width - ext.width * CELL) / 2),
      y: Math.round((wrap.height - ext.height * CELL) / 2),
    });
  }

  /** Read the live rendered cursor-chip labels off a page's `__combatBoardDebug` hook. */
  async function cursorLabels(page: Page): Promise<{ by: string; label: string }[]> {
    return page.evaluate(() => window.__combatBoardDebug?.getCursorLabels() ?? []);
  }

  test("a remote participant's cursor chip renders their display name, never the raw slot id — proven on the live Pixi scene graph, two real clients", async () => {
    const gmPage = await stack.newPage();
    await gmPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await gmPage.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
    await captureView(gmPage);

    const playerPage = await stack.newPage();
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(playerPage);
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await playerPage.waitForTimeout(150);
    await captureView(playerPage);

    // GM moves its pointer over the board — a real mousemove, not a synthetic prop write.
    const gmPoint = await screenPoint(gmPage, { x: 200, y: 200 });
    await gmPage.mouse.move(gmPoint.x, gmPoint.y);
    await gmPage.mouse.move(gmPoint.x + 20, gmPoint.y + 15); // a second move so the throttle's first-entry-free send definitely fired on real motion

    // POSITIVE WITNESS on the player's client: the GM's cursor renders with the GM's real display
    // name ("GM", from the seeded slot) — established BEFORE any absence check means anything.
    await waitFor(
      async () => (await cursorLabels(playerPage)).some((c) => c.by === "gm" && c.label === "GM"),
      "player client to render the GM's cursor chip labelled 'GM'",
      { timeoutMs: 10000 },
    );

    // Player moves its pointer over the board too.
    const playerPoint = await screenPoint(playerPage, { x: 350, y: 260 });
    await playerPage.mouse.move(playerPoint.x, playerPoint.y);
    await playerPage.mouse.move(playerPoint.x + 20, playerPoint.y + 15);

    // POSITIVE WITNESS on the GM's client: the player's cursor renders the seeded slot NAME
    // ("Pilot One" — the game slot's display name, distinct from the pilot's own callsign "Recon").
    await waitFor(
      async () => (await cursorLabels(gmPage)).some((c) => c.by === PLAYER_SLOT && c.label === "Pilot One"),
      "GM client to render the player's cursor chip labelled 'Pilot One'",
      { timeoutMs: 10000 },
    );

    // NEGATIVE, inside the window the two positive reads above just established: neither client's
    // rendered labels are the raw slot id (the leak shape).
    const gmSideLabels = await cursorLabels(gmPage);
    const playerSideLabels = await cursorLabels(playerPage);
    for (const { by, label } of [...gmSideLabels, ...playerSideLabels]) {
      expect(label).not.toBe(by); // never the raw id verbatim
    }

    await gmPage.close();
    await playerPage.close();
  }, 45000);
});
