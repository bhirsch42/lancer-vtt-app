/**
 * Flow — the **Dangerous brush + terrain-preset round-trip**. `terrain-rail.e2e.ts` only proves the
 * Dangerous tool RENDERS on the unified rail; this flow drives the brush's actual paint gesture and a
 * real save→clear→reload preset round-trip, so the hazard-type flag is proven reachable from the
 * browser end-to-end, not just via the reducer unit tests (`combatAuthoring.test.ts`) or the CLI
 * proof (`cli/proofs/dangerous-terrain.test.ts`).
 *
 *   1. Arm the **Dangerous** brush (rail button, key `5`) and pick a NON-DEFAULT hazard (`burn`,
 *      not the default `kinetic`) off the rail's hazard sub-toggle.
 *   2. PAINT one cell — a real `page.mouse` press, no drag — and assert the SERVER's authoritative
 *      terrain carries `{ dangerous: true, hazard: "burn" }`.
 *   3. SAVE it as a named preset over the real scene-library REST route (`PUT /api/world/scenes/
 *      <name>`, GM host-key gated) — the same endpoint `lvtt encounter scene save` drives, now
 *      also mounted on the e2e harness (`mountScenes`, shared with production `index.ts`).
 *   4. CLEAR the cell — press the SAME armed brush a second time (a solid/cover/dangerous press
 *      toggles: press-flags equal the live cell ⇒ clear back to open ground, `combatAuthoring.ts`'s
 *      `strokeTarget`) — and assert the server's terrain map drops the cell.
 *   5. RELOAD/APPLY the preset: `GET` it back over the same REST route, then dispatch the ONE
 *      undoable `apply_terrain_map` command it builds (`sceneLibrary.ts`'s pattern — a GM client
 *      reads a preset and sends the load over the encounter ws; there is no in-app "load preset"
 *      button yet, so this issues the identical command an EncounterRoom applies for any GM
 *      client, in-process, against the SAME room the open page's live ws is subscribed to).
 *   6. Confirm the reload landed **on the open page** — no navigation/reload — by polling the
 *      server-authoritative state the canvas renders from. The amber `DangerousOverlay`
 *      (`CombatStage.tsx`) is a pure Konva paint keyed only on `dangerous`, not `hazard`, so
 *      hazard-type fidelity has to be asserted off `state.terrain`, the same source the overlay
 *      reads. Then screenshot the board for a human check.
 *
 * Screenshot: `DANGEROUS_PRESET_SHOT`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  propertiesAtKey,
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  type ApplyTerrainMapCommand,
  type EdgeMap,
  type EncounterState,
  type TerrainMap,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { squareSpace } from "@lancer-vtt/space";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { armBuildTool, gotoStage, loginAsGm, roundReadout, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "dtpreset";
const SHOT_DIR = shotDir();
const DANGEROUS_PRESET_SHOT = process.env.DANGEROUS_PRESET_SHOT ?? `${SHOT_DIR}/terrain-dangerous-preset.png`;
const SCENE_NAME = "dt-e2e-preset";
const CELL = 40;
const PAINT_CELL = { x: 5, y: 9 }; // low on the board, clear of the Tile panel beside the rail

/** A bare 12×12 square encounter — no terrain; the brush + preset round-trip author everything. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Preset Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  return s;
}

/** Poll a synchronous predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("terrain editor — Dangerous brush + preset save/load round-trip (Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's authoritative encounter state (the source the canvas + the preset both read from). */
  function serverState(): EncounterState {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state;
  }

  const cellKey = squareSpace.key(squareCell(PAINT_CELL.x, PAINT_CELL.y));

  test("paint Dangerous+burn → save preset → clear → reload preset → the hazard survives on the open page", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default

      // Capture the one-time board centring (the same pattern every terrain e2e flow uses).
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(serverState());
      const view = {
        x: Math.round((wrap.width - ext.width * CELL) / 2),
        y: Math.round((wrap.height - ext.height * CELL) / 2),
      };
      // The view (scale-1 local coords) is fixed at first PLAY measure and never re-centres, but
      // the WRAP's screen offset shifts when EDIT grows the wrap (loses the HUD) — so re-fetch the
      // wrap's bounding box fresh on every call, matching `room-autowall.e2e.ts`'s `cellCenter`.
      const cellCenter = async (cell: { x: number; y: number }) => {
        const w = await page.locator(".combat-stage-wrap").boundingBox();
        if (!w) throw new Error("combat-stage-wrap not found");
        return { x: w.x + view.x + cell.x * CELL + CELL / 2, y: w.y + view.y + cell.y * CELL + CELL / 2 };
      };

      // Flip to EDIT, arm the rail's Tile tool, open its ADVANCED fold (the custom-cell brushes live
      // there since terrain-tile-types Phase 4), arm Dangerous.
      await setBoardMode(page, "edit");
      const panel = await armBuildTool(page, "tile");
      await panel.getByRole("button", { name: /Advanced/ }).click();
      const dangerous = panel.locator('button[data-brush="dangerous"]');
      await dangerous.click();
      const armedBy = Date.now();
      while ((await dangerous.getAttribute("aria-pressed")) !== "true") {
        if (Date.now() - armedBy > 5000) throw new Error("Dangerous brush never armed");
        await page.waitForTimeout(50);
      }

      // Pick a NON-DEFAULT hazard off the sub-toggle the Dangerous brush reveals (default is kinetic).
      const burnChip = page.getByRole("button", { name: "burn", exact: true });
      await burnChip.waitFor({ timeout: 5000 });
      await burnChip.click();
      await page.waitForFunction(
        () => {
          const grp = document.querySelector('[aria-label="hazard type"]');
          const b = Array.from(grp?.querySelectorAll("button") ?? []).find((btn) => btn.textContent?.trim() === "burn");
          return b?.getAttribute("aria-pressed") === "true";
        },
        { timeout: 5000 },
      );

      // ── 1. PAINT: press the cell once (no drag = a one-cell box). ─────────────────
      const c = await cellCenter(PAINT_CELL);
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await page.mouse.up();
      await waitFor(() => propertiesAtKey(serverState().terrain, cellKey)?.dangerous === true);
      expect(propertiesAtKey(serverState().terrain, cellKey)?.hazard).toBe("burn");

      // ── 2. SAVE as a preset over the real scene-library REST route (GM host-key gated). ──
      const putRes = await page.request.put(`${stack.frontendUrl}/api/world/scenes/${SCENE_NAME}`, {
        headers: { "x-lvtt-host-key": "gm" },
        data: { name: SCENE_NAME, terrain: serverState().terrain, edges: serverState().edges, mapRadius: serverState().mapRadius },
      });
      expect(putRes.ok()).toBe(true);

      // ── 3. CLEAR: press the SAME armed cell again — the press-toggle clears it back to open. ──
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await page.mouse.up();
      await waitFor(() => serverState().terrain[cellKey] === undefined);

      // ── 4. RELOAD: fetch the saved preset back, then dispatch the ONE undoable ────────────
      //      `apply_terrain_map` it builds — the same command a GM client (CLI or a future "load
      //      preset" UI) would send over the encounter ws — directly against the SAME room the
      //      open page's live ws is subscribed to, so the broadcast lands on THIS page with no
      //      navigation/reload.
      const getRes = await page.request.get(`${stack.frontendUrl}/api/world/scenes/${SCENE_NAME}`);
      expect(getRes.ok()).toBe(true);
      const preset = (await getRes.json()) as { terrain: TerrainMap; edges: EdgeMap; mapRadius: number };
      expect(propertiesAtKey(preset.terrain, cellKey)).toMatchObject({ dangerous: true, hazard: "burn" });

      const loadCommand: ApplyTerrainMapCommand = {
        type: "apply_terrain_map",
        actorId: "gm",
        terrain: preset.terrain,
        edges: preset.edges,
        mapRadius: preset.mapRadius,
      };
      stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", { type: "encounter_command", seq: 1, command: loadCommand });

      // ── 5. CONFIRM: the cell's kind + hazard survived the round-trip, live on the open page. ──
      await waitFor(() => propertiesAtKey(serverState().terrain, cellKey)?.dangerous === true);
      expect(propertiesAtKey(serverState().terrain, cellKey)?.hazard).toBe("burn");

      await page.waitForTimeout(200); // let the broadcast's re-render settle before the shot
      await page.screenshot({ path: DANGEROUS_PRESET_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[terrain-dangerous-preset] board screenshot → ${DANGEROUS_PRESET_SHOT}`);
    } finally {
      await page.close();
    }
  }, 40000);
});
