/**
 * Flow — the **door inspector toggle**, the real-browser half. The engine/CLI layer is covered
 * elsewhere (`set_door_state`'s legality, the hide-cover chain, the room-level fog/LoS repaint), and
 * `objectAuthoring.test.ts` covers the pure Door preset (`objectPlacementCommand`). This flow guards
 * the ONE thing those can't reach — the actual GM-facing UI wiring: placing a Door from the OBJECTS tool,
 * the inspector's OPEN/SHUT button issuing `set_door_state` over the real ws, the group-wide toggle
 * landing on EVERY live section from ONE click, the open-door token's dimmed/dashed render
 * (`CombatStage.tsx`'s `tokenLook`), and the occupied-doorway reject surfacing verbatim in the UI.
 *
 * It boots a GM-seeded bare square encounter (plus one unplaced "Mover One" Everest — no roster/
 * DEPLOY-picker needed, `deployMech` mints it straight into encounter state), logs in as the GM,
 * opens `/combat/$id`, flips to EDIT, arms the rail's Objects tool, picks the **Door** preset (proving
 * the picker's own default-armor wiring: Armor reads 2 with NO stepper click), bumps Sections to 2 and
 * Orientation to vertical, and clicks the board once in column 1, clear of the Objects panel beside
 * the rail — a SINGLE click spawns + places TWO real door sections sharing one `objectGroupId`, both
 * carrying `objectProfile.door` and NO status (spawned SHUT). PLAY screenshots the shut pair, then EDIT
 * double-clicks one section to open its own per-unit inspector, clicks OPEN — asserting BOTH sections
 * carry the "Open" status server-side (the group-wide fan-out, from ONE click on ONE section) — and
 * PLAY screenshots the open pair (the dimmed/dashed token look). Finally it places the seeded mover on
 * a bare cell (EDIT's UNITS rail select + a board click — the ordinary first-placement gesture) and
 * DRAGS it into the now-passable doorway, and clicking SHUT from the OTHER section's inspector rejects
 * with the server's occupied-doorway message shown **verbatim** in the inspector — and the server
 * state stays unchanged (still Open).
 *
 * Screenshots: `DOORS_SHUT_SHOT` (PLAY, shut pair), `DOORS_OPEN_SHOT` (PLAY, open pair — the
 * dimmed/dashed cousin of the Destroyed-rubble look). SKIPs cleanly on a browserless machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { armBuildTool, boardCellPoint, closeScenePanel, gotoStage, loginAsGm, openUnitsPage, roundReadout, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "doors-toggle";
const SHOT_DIR = shotDir();
const DOORS_SHUT_SHOT = process.env.DOORS_SHUT_SHOT ?? `${SHOT_DIR}/doors-toggle-shut.png`;
const DOORS_OPEN_SHOT = process.env.DOORS_OPEN_SHOT ?? `${SHOT_DIR}/doors-toggle-open.png`;

/** An unplaced Everest pilot ("Mover One") — deployed straight into encounter state, no roster. */
function moverPilot(): PilotData {
  return {
    id: "p-mover",
    callsign: "MOVER",
    name: "Mover Pilot",
    level: 1,
    mechSkills: { hull: 1, agi: 1, sys: 1, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m-mover",
        name: "Mover One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

/** A bare, unresized square encounter (default 17×17) plus one UNPLACED mover mech. */
async function seededEncounter(): Promise<EncounterState> {
  const { loadCoreCompendium } = await import("@lancer-vtt/compendium");
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Doorway Range", "2d-square");
  const d = deployMech({ actorId: "gm", pilot: moverPilot(), mechIdx: 0, compendium, combatantId: "mover1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state; // stays unplaced (pos: null) — no move_token here
  return s;
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("doors: OBJECTS-tool placement + inspector OPEN/SHUT toggle (Phase 3.4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: await seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's authoritative combatants, live (the real source of truth — never the DOM). */
  function combatants(): Record<string, Combatant> {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants;
  }

  test("place a Door (2 sections, armor 2 default), toggle OPEN/SHUT from the inspector, shut rejects on an occupied doorway", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY default

      // Every cell click aims through `boardCellPoint`, which reads the LIVE camera at click time —
      // never an offset measured once in PLAY and carried across the EDIT/TERRAIN flips (the
      // suspected cause of `e2e-flake-doors-toggle`: under load the Door click placed nothing).
      const cellCenter = (cell: { x: number; y: number }) => boardCellPoint(page, cell);

      // ── Flip to EDIT, arm the rail's Objects tool, pick Door ──────────────────────────────
      await setBoardMode(page, "edit");
      const objects = await armBuildTool(page, "object");
      await objects.getByRole("button", { name: "Door", exact: true }).click();

      // The Door preset's own default-armor wiring (`objectAuthoring.ts`'s `defaultArmor`): picking
      // Door reads Armor 2 with NO stepper click — asserted via the stepper's live input value.
      const armorInput = page.locator(".cw-dim", { hasText: "Armor" }).locator("input");
      await armorInput.waitFor({ timeout: 5000 });
      expect(await armorInput.inputValue()).toBe("2");

      // Bump Sections 1 → 2, orientation VERTICAL (not the horizontal default) — the group-wide toggle
      // needs >1 section to prove "every LIVE section flips from ONE click", not just a single-section
      // coincidence; vertical keeps the pair on one column, which is all this small board needs.
      await page.getByRole("button", { name: "increase Sections" }).click();
      await page.getByRole("button", { name: "vertical", exact: true }).click();

      // Column 1 of this 17×17 board sits clear of the Objects panel beside the rail, the same cell
      // `terrain-objects-tool.e2e.ts` places on.
      const before = Object.keys(combatants()).length;
      const anchor = await cellCenter({ x: 1, y: 9 });
      await page.mouse.click(anchor.x, anchor.y);

      await waitFor(() => Object.keys(combatants()).length === before + 2);
      let sections = Object.values(combatants()).filter((c) => c.objectGroupId !== undefined);
      expect(sections.length).toBe(2);
      const groupId = sections[0]!.objectGroupId!;
      expect(sections.every((c) => c.objectGroupId === groupId)).toBe(true);
      expect(sections.every((c) => c.kind === "object")).toBe(true);
      expect(sections.every((c) => c.base.armor === 2)).toBe(true); // the picked Door default, not 0
      expect(sections.every((c) => c.base.objectProfile?.door === true)).toBe(true);
      expect(sections.every((c) => c.base.objectProfile?.blocksMovement === true)).toBe(true);
      expect(sections.every((c) => c.base.objectProfile?.blocksSight === true)).toBe(true);
      expect(sections.every((c) => c.base.objectProfile?.cover === "hard")).toBe(true);
      // Spawns SHUT — no status at all (shut is the absence of "Open").
      expect(sections.every((c) => c.statuses.length === 0)).toBe(true);
      expect(sections.map((c) => c.pos)).toEqual(
        expect.arrayContaining([
          { grid: "square", x: 1, y: 9 },
          { grid: "square", x: 1, y: 10 },
        ]),
      );
      // Let the spawn-in presentation beat fully settle before ANY further gesture — a mode-flip
      // mid-animation can leave a just-placed token's on-screen position lagging its final cell,
      // so a later double-click computed from the final cell coordinates would miss it.
      await page.waitForTimeout(400);

      // ── PLAY: screenshot the SHUT pair ────────────────────────────────────────────────────
      await setBoardMode(page, "play");
      await roundReadout(page).waitFor({ timeout: 10000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: DOORS_SHUT_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[doors-toggle] PLAY shut-pair screenshot → ${DOORS_SHUT_SHOT}`);

      // ── EDIT: double-click section (1,9), toggle OPEN, assert BOTH sections flip ──────────
      // The mode-flip reset the armed tool to Select, so there's nothing to re-arm; the double-click
      // gesture below is canvas-level.
      await setBoardMode(page, "edit");
      const first = await cellCenter({ x: 1, y: 9 });
      await page.mouse.dblclick(first.x, first.y);
      const editWindow = page.locator(".gms-window").filter({ hasText: "EDIT ·" });
      await editWindow.first().waitFor({ timeout: 10000 });

      const openButton = editWindow.getByRole("button", { name: /OPEN DOOR/ });
      await openButton.waitFor({ timeout: 5000 });
      await openButton.click();

      await waitFor(() =>
        Object.values(combatants())
          .filter((c) => c.objectGroupId === groupId)
          .every((c) => hasStatus(c.statuses, "Open")),
      );
      sections = Object.values(combatants()).filter((c) => c.objectGroupId === groupId);
      expect(sections.length).toBe(2);
      expect(sections.every((c) => hasStatus(c.statuses, "Open"))).toBe(true);
      await editWindow.getByRole("button", { name: /SHUT DOOR/ }).waitFor({ timeout: 5000 }); // the button flipped too

      // Close THIS inspector before opening the other section's — the per-unit inspector registry
      // keys by combatant id, so double-clicking section (2,9) later would otherwise open a SECOND
      // concurrent "EDIT · " window alongside this one (ambiguous `.gms-window` matches downstream).
      await editWindow.getByRole("button", { name: "Close window" }).click();
      await editWindow.first().waitFor({ state: "detached", timeout: 5000 });

      // ── PLAY: screenshot the OPEN pair (the dimmed/dashed cousin of the rubble look) ─────
      await setBoardMode(page, "play");
      await roundReadout(page).waitFor({ timeout: 10000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: DOORS_OPEN_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[doors-toggle] PLAY open-pair screenshot → ${DOORS_OPEN_SHOT}`);

      // ── EDIT: place the seeded mover, then DRAG it into the now-passable doorway (1,9) ───
      // A first-placement CLICK can't land exactly on (1,9) — the door section's OWN token already
      // covers that cell and would intercept the click (select the door, not place the mover). So
      // this places the mover on a bare empty cell first (an ordinary click-to-place, uncontested),
      // then DRAGS it onto the open door's cell — a Konva drag reads its OWN dropped screen position
      // to resolve the destination, not what's rendered underneath, so overlapping the door token
      // mid-drop is fine (the same mechanism a GM would use to walk a real unit through a doorway).
      // UNITS is closed again before EITHER canvas gesture, so its panel can't take a click meant for
      // the board.
      await setBoardMode(page, "edit");
      const unitsPage = await openUnitsPage(page);
      await unitsPage.getByRole("button", { name: /Mover One/ }).click(); // selects the unplaced mech ("placing")
      await closeScenePanel(page);

      const staging = await cellCenter({ x: 1, y: 12 }); // a bare cell, clear of the door
      await page.mouse.click(staging.x, staging.y);
      await waitFor(() => {
        const p = combatants()["mover1"]?.pos;
        return !!p && "x" in p && p.x === 1 && p.y === 12;
      });

      const doorway = await cellCenter({ x: 1, y: 9 });
      await page.mouse.move(staging.x, staging.y);
      await page.mouse.down();
      await page.mouse.move((staging.x + doorway.x) / 2, (staging.y + doorway.y) / 2);
      await page.mouse.move(doorway.x, doorway.y);
      await page.mouse.up();
      await waitFor(() => {
        const p = combatants()["mover1"]?.pos;
        return !!p && "x" in p && p.x === 1 && p.y === 9;
      });

      // ── EDIT: double-click the OTHER section (1,10) — uncontested — click SHUT, expect a reject ──
      const second = await cellCenter({ x: 1, y: 10 });
      await page.mouse.dblclick(second.x, second.y);
      const editWindow2 = page.locator(".gms-window").filter({ hasText: "EDIT ·" });
      await editWindow2.first().waitFor({ timeout: 10000 });
      const shutButton = editWindow2.getByRole("button", { name: /SHUT DOOR/ });
      await shutButton.waitFor({ timeout: 5000 });
      await shutButton.click();

      // The reject surfaces VERBATIM (the reducer's occupied-doorway message, naming the mover and
      // its cell) — not a generic failure banner. Scoped to THIS inspector, not the whole page.
      await editWindow2.getByText(/cannot shut/i).waitFor({ timeout: 5000 });
      await editWindow2.getByText(/mover1/).waitFor({ timeout: 5000 });

      // Server state is unchanged — still Open on both sections (the reject truly no-opped).
      sections = Object.values(combatants()).filter((c) => c.objectGroupId === groupId);
      expect(sections.every((c) => hasStatus(c.statuses, "Open"))).toBe(true);
    } finally {
      await page.close();
    }
  }, 60000);
});
