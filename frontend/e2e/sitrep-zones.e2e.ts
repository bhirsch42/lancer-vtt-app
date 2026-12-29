/**
 * Flow — **sitrep zones on COMBAT.app**. Real-browser proof for the browser surface over the sitrep
 * mechanical layer (`SitrepZone`, the predicates, `seedSitrep`, CLI authoring, and the fog-of-war
 * projection that strips `hidden` zones).
 *
 * Two clients on ONE encounter, both live for the whole flow:
 *
 *   - a **GM**, whose frame is unredacted, and
 *   - a **player**, whose frame has been through `projectSitrepFor` server-side.
 *
 * ## What the redaction IS — read this before strengthening any assertion below
 *
 * `projectSitrepFor` strips the **`hidden` FLAG** off every zone for a non-GM viewer. It does **not**
 * remove the zone — `id`/`kind`/`rects` all survive into a player's frame (`projection.test.ts`:
 * *"player projection omits `hidden` from every zone, while ids/kinds/rects survive"*). That is the
 * mechanic it was built for: Recon's players see all four Control Zones and simply don't know which
 * is the secretly designated True CZ. So the stronger claim — "a player's frame carries no hidden
 * zone at all" — is FALSE against a correct engine: the player's SITREP row reads the same total as the
 * GM's, because the geometry is delivered. What is asserted below is the contract that exists.
 *
 * ## What is asserted, and why each assertion can actually fail
 *
 * 1. **The round header's SITREP row renders the right live numbers.** The fixture authors TWO `clear`-kind
 *    zones — a visible 3×3 `lz` with 2 rubble cells, and a concealed 2×2 `lz-secret` whose 4 cells
 *    are all rubble. Both viewers must read `7/13 CLEAR · 53%`, computed from zone geometry × terrain,
 *    so a wrong total is a real failure rather than a formatting nit.
 *
 * 2. **The `hidden` DESIGNATION reaches the GM and no one else — a real cross-client control, not a
 *    same-page inference.** Two clients, the same encounter, the same instant, the same mechanism
 *    (the SITREP row's `N GM-ONLY ZONE` chip, which counts `zones.filter(z => z.hidden)` off whatever
 *    frame the client received). The GM's chip says 1; the player's chip is absent, because that
 *    client's zones all arrive with `hidden` gone. **The positive control is on the player's own
 *    page**: the very same strip demonstrably renders `7/13 CLEAR` from the very same zone list —
 *    including the concealed zone's four cells. So "no GM-ONLY chip" cannot be explained by a dead
 *    client, an empty frame, an unmounted strip, or a zone list that never arrived; the only thing
 *    missing is the flag, which is exactly what the server redacts.
 *
 * 3. **The whole client pipeline is LIVE, not a join-snapshot fluke.** Mid-flow a rubble cell is
 *    cleared server-side by a real room command, and BOTH strips must move (7→8 of 13) over the ws
 *    broadcast. This is what proves ws → state → `zoneClearance` → render is wired, rather than a
 *    number that happened to be right once at mount. The redaction is re-checked AFTER it, so it is
 *    proven per-frame rather than a join-time one-off.
 *
 * 4. **Neither client throws.** `setSitrepZones` is a brand-new Pixi draw path (a fill, a dashed
 *    border via `dashedRect`, two `Text` nodes, and a per-obstructed-cell overlay) executed on
 *    every state change; a throw inside that effect surfaces as a `pageerror`. Both pages are
 *    watched for the whole flow, including across the live broadcast in (3).
 *
 * ## What is NOT asserted, deliberately
 *
 * **Canvas pixels.** This suite's standing convention is that Pixi output is not DOM-observable, so
 * flows assert authoritative state + absence of render errors and leave pixel fidelity to a human
 * eyeball pass. Screenshots below are that layer — and are checked
 * to be non-trivially sized, since a green flow with a blank PNG proves nothing.
 *
 * Viewport is **2400px wide**: below that the combat panel occludes the board.
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import type { Page } from "playwright-core";
import {
  customTerrainCell,
  applyEncounter,
  emptyEncounter,
  squareCell,
  type EncounterState,
  type SitrepConfig,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "sitrep-zones";
const ENCOUNTER_NAME = "Landing Site";
const SHOT_DIR = shotDir();
const GM_SHOT = `${SHOT_DIR}/sitrep-zones-gm.png`;
const PLAYER_SHOT = `${SHOT_DIR}/sitrep-zones-player.png`;
/** A capture smaller than this is a failed/blank grab, not a board — see the module doc. */
const MIN_SHOT_BYTES = 15_000;

/** The visible landing zone: 3×3 at (2,2) — 9 cells, 2 of them rubble at seed time. */
const VISIBLE_RUBBLE: [number, number][] = [
  [2, 2],
  [4, 4],
];
/** The GM-only zone: 2×2 at (10,10) — 4 cells, ALL rubble, so it can never be confused for clear. */
const HIDDEN_RUBBLE: [number, number][] = [
  [10, 10],
  [11, 10],
  [10, 11],
  [11, 11],
];

const SITREP: SitrepConfig = {
  type: "clear",
  roundLimit: 99,
  zones: [
    { id: "lz", kind: "clear", rects: [{ x: 2, y: 2, w: 3, h: 3 }] },
    // `hidden` is Recon's True-CZ concealment marker, borrowed here as the sharpest available probe
    // of the redaction seam: its 4 cells are ALL rubble, so if the zone were ever dropped from a
    // frame (rather than just losing its flag) the totals below would diverge loudly.
    { id: "lz-secret", kind: "clear", hidden: true, rects: [{ x: 10, y: 10, w: 2, h: 2 }] },
  ],
};

/** A 16×16 square board with both zones' rubble painted and the `clear` sitrep set. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, ENCOUNTER_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 16 })).state;
  for (const [x, y] of [...VISIBLE_RUBBLE, ...HIDDEN_RUBBLE]) {
    s = unwrap(
      applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(x, y), terrain: customTerrainCell({ blocksMovement: true }) }),
    ).state;
  }
  s = unwrap(applyEncounter(s, { type: "set_sitrep", actorId: "gm", sitrep: SITREP })).state;
  return s;
}

describe.skipIf(chrome === null)("sitrep zones on COMBAT.app (Phase 3.4/3.5)", () => {
  let stack: Stack;
  const errorsByPage = new Map<Page, string[]>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Track uncaught page-side JS errors — a throw inside the new `setSitrepZones` draw path lands here. */
  function trackErrors(page: Page): void {
    const errors: string[] = [];
    errorsByPage.set(page, errors);
    page.on("pageerror", (err) => errors.push(String(err)));
  }

  /** The round header's SITREP row (mounted only when a sitrep is set; it was a strip under the
   *  top bar until `turn-state-on-the-map` 1.5 folded it into the header). */
  const sitrepRow = (page: Page) => page.getByTestId("round-header-sitrep");

  /** The SITREP row's full text on a page. */
  async function sitrepText(page: Page): Promise<string> {
    return (await sitrepRow(page).innerText()).replace(/\s+/g, " ").trim();
  }

  /** Poll until the strip's text satisfies `pred` — the ws-settle discipline, never a fixed sleep. */
  async function waitForSitrep(page: Page, pred: (text: string) => boolean, label: string): Promise<string> {
    const start = Date.now();
    let last = "";
    while (Date.now() - start < 15000) {
      last = await sitrepText(page).catch(() => "");
      if (pred(last)) return last;
      await page.waitForTimeout(50);
    }
    throw new Error(`waitFor timed out: ${label} (last strip text: "${last}")`);
  }

  test("both clients read the same clearance; only the GM's frame carries the `hidden` designation", async () => {
    // ── GM: unredacted frame. Both zones count, and the concealed one is marked. ─────────────────
    const gmPage = await stack.newPage();
    trackErrors(gmPage);
    await gmPage.setViewportSize({ width: 2400, height: 1200 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The strip mounting AT ALL is the first thing under test — before this project there was no
    // browser sitrep surface of any kind.
    await sitrepRow(gmPage).waitFor({ timeout: 10000 });
    const gmText = await waitForSitrep(gmPage, (t) => t.includes("/13"), "the GM's strip to count BOTH zones (13 cells)");
    expect(gmText).toContain("SITREP · CLEAR THE LZ");
    expect(gmText).toContain("7/13 CLEAR");
    expect(gmText).toContain("53%");
    expect(gmText).toContain("6 TO GO");
    // The concealed designation — present here, and (below) absent for the player.
    expect(gmText).toContain("1 GM-ONLY ZONE");

    // ── Player: redacted frame. The hidden zone's 4 cells are simply not there. ──────────────────
    await stack.world.game.applyGameCommand(
      { type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } },
      "gm",
    );
    const playerPage = await stack.newPage();
    trackErrors(playerPage);
    await playerPage.setViewportSize({ width: 2400, height: 1200 });
    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(playerPage);
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await sitrepRow(playerPage).waitFor({ timeout: 10000 });
    const playerText = await waitForSitrep(
      playerPage,
      (t) => t.includes("CLEAR"),
      "the player's strip to render its clearance",
    );

    // THE POSITIVE CONTROL, on the player's own page, and it is deliberately the STRONGEST available
    // one: this client renders `7/13` — a total that can only be reached by counting the CONCEALED
    // zone's four cells alongside the visible zone's nine. So the strip is mounted, the frame is
    // populated, and the concealed zone's geometry demonstrably arrived. The absence asserted next
    // therefore cannot be explained by a dead client, an empty frame, or a missing zone.
    expect(playerText).toContain("7/13 CLEAR");
    expect(playerText).toContain("53%");
    expect(playerText).toContain("6 TO GO");

    // THE ABSENCE, inside that established window: the one thing missing from the player's frame is
    // the `hidden` FLAG, so the chip that counts it renders for the GM and not here.
    expect(playerText).not.toContain("GM-ONLY");

    // ── Live reactivity: clear ONE rubble cell server-side; BOTH strips must move. ───────────────
    // This is what separates "the numbers were right at mount" from "ws → state → zoneClearance →
    // render is actually wired." A join-snapshot-only client would sit at the old value forever.
    // (2,2) is in the VISIBLE zone, so both viewers must move by exactly one cell.
    stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_terrain", actorId: "gm", cell: squareCell(2, 2), terrain: { tile: "open-ground" } },
    });

    const gmAfter = await waitForSitrep(gmPage, (t) => t.includes("8/13 CLEAR"), "the GM's strip to advance to 8/13");
    expect(gmAfter).toContain("5 TO GO");
    expect(gmAfter).toContain("1 GM-ONLY ZONE"); // the designation survives a live re-broadcast too
    const playerAfter = await waitForSitrep(playerPage, (t) => t.includes("8/13 CLEAR"), "the player's strip to advance to 8/13");
    expect(playerAfter).toContain("5 TO GO");
    // Still redacted after a live broadcast — the redaction is per-frame, not a join-time one-off.
    expect(playerAfter).not.toContain("GM-ONLY");

    // ── Screenshots: the human-eyeball layer for the Pixi zone layer itself (see the module doc). ─
    await gmPage.screenshot({ path: GM_SHOT, fullPage: false });
    await playerPage.screenshot({ path: PLAYER_SHOT, fullPage: false });
    expect(statSync(GM_SHOT).size).toBeGreaterThan(MIN_SHOT_BYTES);
    expect(statSync(PLAYER_SHOT).size).toBeGreaterThan(MIN_SHOT_BYTES);
    // eslint-disable-next-line no-console
    console.log(`[sitrep-zones] GM board → ${GM_SHOT}\n[sitrep-zones] player board → ${PLAYER_SHOT}`);

    // ── No render error on either client, across mount AND the live broadcast. The zone layer is a
    //    brand-new Pixi draw path; a throw inside its effect lands here and nowhere else. ─────────
    expect(errorsByPage.get(gmPage)).toEqual([]);
    expect(errorsByPage.get(playerPage)).toEqual([]);
  });

  test("clearing the sitrep unmounts the SITREP row entirely — a deathmatch encounter is unchanged", async () => {
    // The layer's resting state matters as much as its live one: every pre-sitrep encounter must
    // look exactly as it did before this project, with nothing docked under the menubar.
    const page = await stack.newPage();
    trackErrors(page);
    await page.setViewportSize({ width: 2400, height: 1200 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await sitrepRow(page).waitFor({ timeout: 10000 }); // present first — the window

    stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_sitrep", actorId: "gm", sitrep: null },
    });

    await sitrepRow(page).waitFor({ state: "detached", timeout: 10000 });
    expect(errorsByPage.get(page)).toEqual([]);
  });
});
