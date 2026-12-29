/**
 * Flow — the tool rail's **OBJECTS tool** (BUILD section, `board-tool-rail` Phase 5). The pure command-building (preset →
 * `spawnObjectGroup` → `add_combatant`+`place_token` batch, atomic rejection, group listing) is
 * unit-tested in `objectAuthoring.test.ts`; this flow guards the UI wiring those tests can't reach —
 * arming the rail's Objects tool, the preset/SIZE/armor picker, the click-to-place gesture landing
 * on the canonical board, and the group-delete list.
 *
 * It flips to EDIT, arms Objects (key 8), bumps Armor to 2, and clicks the board
 * once — a SINGLE click must spawn + place THREE real `object`-kind combatants (a SIZE-3 Wall's
 * sections) sharing one `objectGroupId`, at the three expected cells, with the picked armor, asserted
 * against the server's authoritative state rather than DOM appearance. It then double-clicks the
 * middle section and adds a `Destroyed` status through the free-text `StatusEditor` — a real GM
 * override affordance, not a test backdoor; the attack→0-HP→Destroyed path is proven end-to-end by
 * `cli/proofs/destructible-objects.test.ts`. Flipping to PLAY then shows two live wall sections beside
 * one destroyed one, so a terrain-authored object visibly feeds the same destroyed-render path as any
 * other combatant. Finally it deletes the whole group from the OBJECTS panel's placed-groups list and
 * asserts the server drops all three sections (including the already-destroyed one) in one action.
 * The first Wall is placed at its default FULL height and must carry `blocksFlight`; a last leg flips
 * the Wall preset's Height toggle to LOW, places again, and asserts the flyable low profile
 * (flight-relevant-terrain Phase 4).
 *
 * A second case picks the Great tree from the panel's map-asset presets (`map-assets` Phase 4), places it
 * with one click and reads the server's tree back: `assetId`, the catalogue's 30 HP and Armor 1, rooted,
 * centred on the clicked cell. Its delete in the placed-objects list removes it. That the click builds the
 * same batch as `lvtt encounter add --asset` is unit-tested in `objectAuthoring.test.ts`.
 *
 * Screenshots: `OBJECTS_PLACED_SHOT` (EDIT, 3 sections on the board), `OBJECTS_DESTROYED_SHOT` (PLAY,
 * one rubble section beside two live ones), `OBJECTS_ASSET_SHOT` (EDIT, the asset presets and a placed tree).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { armBuildTool, boardCellPoint, gotoStage, loginAsGm, roundReadout, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "objects-tool";
const SHOT_DIR = shotDir();
const OBJECTS_PLACED_SHOT = process.env.OBJECTS_PLACED_SHOT ?? `${SHOT_DIR}/terrain-objects-placed.png`;
const OBJECTS_DESTROYED_SHOT = process.env.OBJECTS_DESTROYED_SHOT ?? `${SHOT_DIR}/terrain-objects-destroyed.png`;
const OBJECTS_ASSET_SHOT = process.env.OBJECTS_ASSET_SHOT ?? `${SHOT_DIR}/terrain-objects-asset.png`;

/** A bare, unresized square encounter (default 17×17 via `mapRadius` 8) — the board shape on which
 *  cell (1,9) sits clear of the Objects panel beside the rail. */
function seededEncounter(): EncounterState {
  return emptyEncounter(ENCOUNTER_ID, "Object Range", "2d-square");
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("tool rail OBJECTS tool (destructible-objects Phase 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's authoritative combatants, live (the real source of truth — never the DOM). */
  function combatants(): Record<string, Combatant> {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants;
  }

  test("arm Objects, place a Wall (3 sections, armor 2) with ONE click, destroy one section, delete the group", async () => {
    const page = await stack.newPage();
    const CELL = 40;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default

      // Capture the one-time board centring (computed by CombatStage in PLAY; never re-run) so later
      // cell clicks can be translated to real screen pixels regardless of which desktop is active.
      await page.waitForTimeout(150);
      const wrap0 = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap0) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = {
        x: Math.round((wrap0.width - ext.width * CELL) / 2),
        y: Math.round((wrap0.height - ext.height * CELL) / 2),
      };
      const cellCenter = async (cell: { x: number; y: number }): Promise<{ x: number; y: number }> => {
        const wrap = await page.locator(".combat-stage-wrap").boundingBox();
        if (!wrap) throw new Error("combat-stage-wrap not found");
        return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
      };

      // Flip to EDIT and arm the rail's Objects tool (key 8). The default preset is Wall (3 sections):
      // its panel shows the preset picker + Sections/Armor steppers.
      await setBoardMode(page, "edit");
      await armBuildTool(page, "object");
      await page.getByText("Preset").first().waitFor({ timeout: 5000 });

      // Bump Armor 0 → 2 (proving the picker's own value, not just a default, reaches the spawned
      // combatants) via the −/+ stepper's accessible label.
      const increaseArmor = page.getByRole("button", { name: "increase Armor" });
      await increaseArmor.click();
      await increaseArmor.click();

      // Click the board ONCE at (1,9) — clear of the Objects panel.
      // One click ⇒ one atomic batch spawning + placing all 3 SIZE-1 sections in a horizontal line.
      const before = Object.keys(combatants()).length;
      const anchor = await cellCenter({ x: 1, y: 9 });
      await page.mouse.click(anchor.x, anchor.y);

      await waitFor(() => Object.keys(combatants()).length === before + 3);
      const sections = Object.values(combatants()).filter((c) => c.objectGroupId !== undefined);
      expect(sections.length).toBe(3);
      const groupId = sections[0]!.objectGroupId!;
      expect(sections.every((c) => c.objectGroupId === groupId)).toBe(true);
      expect(sections.every((c) => c.kind === "object")).toBe(true);
      expect(sections.every((c) => c.base.armor === 2)).toBe(true); // the picked Armor, not the 0 default
      expect(sections.map((c) => c.pos)).toEqual(
        expect.arrayContaining([
          { grid: "square", x: 1, y: 9 },
          { grid: "square", x: 2, y: 9 },
          { grid: "square", x: 3, y: 9 },
        ]),
      );
      // The SAME `objectProfile` the Wall preset picks at its default FULL height — including
      // `blocksFlight`, so a Flying mover can't pass over it (flight-relevant-terrain Phase 4).
      for (const s of sections) {
        expect(s.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true });
      }

      await page.waitForTimeout(200); // let the newly-drawn tokens settle before the shot
      await page.screenshot({ path: OBJECTS_PLACED_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[terrain-objects-tool] EDIT placed-sections screenshot → ${OBJECTS_PLACED_SHOT}`);

      // Destroy the MIDDLE section (2,9) through the genuine EDIT-inspector StatusEditor free-text
      // add (`apply_status`) — a real GM affordance, not a raw state seed. Double-click opens its
      // "EDIT · …" inspector (mode-agnostic — same gesture PLAY's per-unit inspectors use).
      const middle = await cellCenter({ x: 2, y: 9 });
      await page.mouse.dblclick(middle.x, middle.y);
      const editWindow = page.locator(".gms-window").filter({ hasText: "EDIT ·" });
      await editWindow.first().waitFor({ timeout: 10000 });
      const middleId = Object.values(combatants()).find((c) => !!c.pos && "x" in c.pos && c.pos.x === 2 && c.pos.y === 9)!.id;

      const statusField = editWindow.getByPlaceholder("add status…");
      await statusField.fill("Destroyed");
      await statusField.press("Enter");
      await waitFor(() => (combatants()[middleId]?.statuses ?? []).some((s) => s.name === "Destroyed"));

      // Flip to PLAY — the destroyed section renders as inert rubble beside the two still-live ones
      // (`CombatStage.tsx`'s `tokenLook`), proving the TERRAIN-authored object is an ordinary
      // combatant feeding that same path, not a special case. The EDIT inspector belongs to the EDIT
      // desktop's window registry — it parks (not closes) on the mode-flip, so it needn't be closed.
      await setBoardMode(page, "play");
      await roundReadout(page).waitFor({ timeout: 10000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: OBJECTS_DESTROYED_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[terrain-objects-tool] PLAY destroyed-section screenshot → ${OBJECTS_DESTROYED_SHOT}`);

      // Back to EDIT — a mode-flip TO PLAY resets the armed tool to Select (`CombatApp`'s
      // `switchViewMode`, so a stale authoring gesture never survives into a fight); re-arm Objects to
      // bring its panel and the placed-groups list back.
      // Delete the whole group (`removeObjectGroupCommand`) and confirm the server drops ALL THREE
      // sections — including the already-destroyed one — as one undoable action, back to baseline.
      await setBoardMode(page, "edit");
      await armBuildTool(page, "object");
      await page.getByText("Placed objects").first().waitFor({ timeout: 10000 });
      await page.getByRole("button", { name: /delete wall/i }).click();

      await waitFor(() => Object.keys(combatants()).length === before);
      expect(Object.values(combatants()).some((c) => c.objectGroupId === groupId)).toBe(false);

      // Height leg (flight-relevant-terrain Phase 4): the Wall preset's full | low toggle, the object
      // twin of the Wall tool's. Arm LOW and place again one row lower. A low wall's sections must
      // carry the flyable low profile (blocks ground movement, soft cover, no sight block, no
      // `blocksFlight`) on the server's authoritative state, not just a pressed chip in the DOM.
      const heightGroup = page.getByRole("group", { name: "object wall height" });
      await heightGroup.getByRole("button", { name: "low", exact: true }).click();
      await page.getByText("Click the board to place a low Wall (3 sections).").waitFor({ timeout: 5000 });
      const lowAnchor = await cellCenter({ x: 1, y: 11 });
      await page.mouse.click(lowAnchor.x, lowAnchor.y);
      await waitFor(() => Object.keys(combatants()).length === before + 3);
      const lowSections = Object.values(combatants()).filter((c) => c.objectGroupId !== undefined);
      expect(lowSections.length).toBe(3);
      expect(lowSections.map((c) => c.pos)).toEqual(
        expect.arrayContaining([
          { grid: "square", x: 1, y: 11 },
          { grid: "square", x: 2, y: 11 },
          { grid: "square", x: 3, y: 11 },
        ]),
      );
      for (const s of lowSections) {
        expect(s.base.objectProfile).toEqual({ blocksMovement: true, cover: "soft" });
      }
    } finally {
      await page.close();
    }
  }, 45000);

  test("pick the Great tree map-asset preset, place it with one click, read it back, delete it", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 });

      await setBoardMode(page, "edit");
      await armBuildTool(page, "object");
      await page.getByRole("group", { name: "map asset" }).getByRole("button", { name: "Great tree", exact: true }).click();
      await page.getByText("Click the board to place a Great tree.").waitFor({ timeout: 5000 });

      // A Size-3 footprint centres on its anchor: (8,14) covers x 7-9, y 13-15, clear of the first case's walls.
      const anchor = await boardCellPoint(page, { x: 8, y: 14 });
      await page.mouse.click(anchor.x, anchor.y);
      const placedTree = (): Combatant | undefined => Object.values(combatants()).find((c) => c.assetId === "scale-tree");
      await waitFor(() => placedTree() !== undefined);
      const tree = placedTree()!;
      expect(tree.kind).toBe("object");
      expect(tree.name).toBe("Tree");
      expect(tree.pos).toEqual({ grid: "square", x: 8, y: 14 });
      expect(tree.current.hp).toBe(30);
      expect(tree.base.size).toBe(3);
      expect(tree.base.armor).toBe(1);
      expect(tree.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" });

      await page.waitForTimeout(200); // let the sprite settle before the shot
      await page.screenshot({ path: OBJECTS_ASSET_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[terrain-objects-tool] EDIT asset-preset screenshot → ${OBJECTS_ASSET_SHOT}`);

      await page.getByRole("button", { name: "delete Tree", exact: true }).click();
      await waitFor(() => combatants()[tree.id] === undefined);
    } finally {
      await page.close();
    }
  }, 45000);
});
