/**
 * Flow — the **tool rail's BUILD section** (`board-tool-rail` Phase 5). Real-browser proof that in
 * EDIT the rail shows Wall (6), Room (7), Objects (8), Tile (T) and erase (X) (Units left for the UNITS rail page); that Tile
 * opens the tile palette beside the rail with the collapsed **ADVANCED** fold holding the custom-cell
 * brushes (Solid · Cover · Difficult · Dangerous · Pit, `terrain-tile-types` Phase 4); and that the
 * keyboard scheme arms all of it: `1`–`9`, `T` and `X`. The paint *behavior* (which cell a brush
 * writes, toggle-clear, tile references vs custom cells) is unit-tested without a canvas
 * (`combatAuthoring.test.ts`, `buildTools.flow.test.tsx`); this guards the wiring those can't reach
 * in a real browser — the root key listener, the panel, and the Esc registry.
 *
 * Also: one Esc disarms the Tile tool and closes its palette, and a brush stays armed with no window
 * open, and when Map setup (a rail page since `website-shell` 4.1) opens and closes (5.2: arming no longer depends on a window).
 * SKIPs cleanly on a browserless machine.
 *
 * Screenshot: `TERRAIN_RAIL_SHOT`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { buildPanel, closeScenePanel, gotoStage, loginAsGm, openMapSetup, railTool, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "rail";
const SHOT_DIR = shotDir();
const TERRAIN_RAIL_SHOT = process.env.TERRAIN_RAIL_SHOT ?? `${SHOT_DIR}/terrain-rail-edit.png`;

/** A bare 14×14 square encounter — the rail/keyboard wiring needs only a board to author on. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Rail Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 14 })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app tool rail BUILD section + keyboard scheme (board-tool-rail Phase 5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the BUILD section arms from its buttons and keys; Esc closes the palette with its tool", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await setBoardMode(page, "edit");

      const pressed = (id: string) => railTool(page, id).getAttribute("aria-pressed");
      const waitPressed = (id: string, want: "true" | "false") =>
        page.waitForFunction(({ id, want }) => document.querySelector(`.combat-tool-rail [data-tool-id="${id}"] > button`)?.getAttribute("aria-pressed") === want, { id, want }, { timeout: 5000 });
      for (const id of ["wall", "room", "object", "tile", "erase-direction"]) await railTool(page, id).waitFor({ timeout: 10000 });
      await page.waitForFunction(() => !document.querySelector('.combat-tool-rail [data-tool-id="tile"] > button')?.hasAttribute("disabled"), undefined, { timeout: 10000 });

      // T arms the Tile tool: its palette opens beside the rail, every catalogue tile, ADVANCED shut.
      await page.keyboard.press("t");
      const panel = buildPanel(page);
      await page.locator('.combat-tool-panel[data-panel-for="tile"]').waitFor({ timeout: 5000 });
      expect(await panel.locator("button[data-tile-id]").count()).toBe(25);
      const advanced = panel.getByRole("button", { name: /Advanced/ });
      expect(await advanced.getAttribute("aria-expanded")).toBe("false");
      expect(await panel.locator("button.cw-rail-btn", { hasText: "Solid" }).count()).toBe(0);

      // A palette pick arms that tile.
      const mud = panel.locator('button[data-tile-id="mud"]');
      await mud.click();
      await page.waitForFunction(() => document.querySelector('button[data-tile-id="mud"]')?.getAttribute("aria-pressed") === "true", undefined, { timeout: 5000 });

      // 4 arms Difficult and opens the fold, so the armed brush shows; the Tile tool stays pressed.
      await page.keyboard.press("4");
      const difficult = panel.locator('button.cw-rail-btn[data-brush="difficult"]');
      await page.waitForFunction(() => document.querySelector('button.cw-rail-btn[data-brush="difficult"]')?.getAttribute("aria-pressed") === "true", undefined, { timeout: 5000 });
      expect(await difficult.getAttribute("aria-pressed")).toBe("true");
      expect(await advanced.getAttribute("aria-expanded")).toBe("true");
      expect(await mud.getAttribute("aria-pressed")).toBe("false");
      expect(await pressed("tile")).toBe("true");

      // 3 arms Cover, whose soft/hard grade shows.
      await page.keyboard.press("3");
      await panel.getByRole("button", { name: "soft", exact: true }).waitFor({ timeout: 5000 });
      await panel.getByRole("button", { name: "hard", exact: true }).waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: TERRAIN_RAIL_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[terrain-rail] EDIT screenshot → ${TERRAIN_RAIL_SHOT}`);

      // X flips the erase direction and leaves the brush armed; X again flips it back.
      await page.keyboard.press("x");
      await waitPressed("erase-direction", "true");
      expect(await pressed("tile")).toBe("true");
      await page.keyboard.press("x");
      await waitPressed("erase-direction", "false");

      // 6, 7 and 8 arm Wall, Room and Objects, each with its own panel; 1 returns to Select.
      for (const [key, id] of [["6", "wall"], ["7", "room"], ["8", "object"]] as const) {
        await page.keyboard.press(key);
        await waitPressed(id, "true");
        await page.locator(`.combat-tool-panel[data-panel-for="${id}"]`).waitFor({ timeout: 5000 });
      }
      await page.keyboard.press("1");
      await waitPressed("select", "true");
      await panel.waitFor({ state: "detached", timeout: 5000 });

      // One Esc disarms the Tile tool and closes its palette.
      await page.keyboard.press("t");
      await panel.waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached", timeout: 5000 });
      expect(await pressed("tile")).toBe("false");

      // A brush stays armed with no window open, and when Map setup opens and closes.
      await page.keyboard.press("2");
      await waitPressed("tile", "true");
      expect(await page.locator(".gms-window").count()).toBe(0);
      await openMapSetup(page);
      await closeScenePanel(page);
      expect(await pressed("tile")).toBe("true");
      expect(await panel.locator('button.cw-rail-btn[data-brush="solid"]').getAttribute("aria-pressed")).toBe("true");
    } finally {
      await page.close();
    }
  }, 30000);
});
