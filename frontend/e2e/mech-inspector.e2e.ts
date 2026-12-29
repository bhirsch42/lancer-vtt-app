/**
 * Flow — the **mech control surface**. It boots a seeded encounter with
 * one **real, placed mech** (an Everest, deployed via the production `deployMech` → `spawnMech` path),
 * logs in as the GM, drives the canonical `/combat/$encounterId` surface, double-clicks the mech token,
 * and asserts the new **`MechInspectorBody`** renders the shared brutalist control language — proving:
 *
 *   - **kind-gating** — a mech opens the `.unit-sheet-control` control surface (the shared design language; the
 *     class prefix is historical), NOT the generic inspector body, in the expanded unit panel.
 *   - **mech identity + vitals** — the panel shows the mech's name, its **frame** name (resolved off
 *     `sourceRef`), the stat grid (8 across, 4 in a narrow sheet), and a real HEAT vital (mechs
 *     always carry one) → two `.unit-sheet-vital` steppers, plus the two consequence tracks as pips
 *     (STRUCT + STRESS).
 *   - **REACTION column only** — since `token-command-menu` Phase 4 the sheet's action grid is the
 *     one REACTION column (in the loadout's `.unit-sheet-loadout-side`), data-driven from `MECH_ACTIONS`: Brace is a
 *     live-but-read-only row (passively fired, no take button), Overwatch an engine-pending reference.
 *     There is no QUICK / FULL column any more.
 *   - **the actions live on the command menu** — after the sheet is closed (one opened
 *     before the menu showed can cover it), the mech's command menu (opened by clicking its token) carries the 19 core action
 *     rows the retired QUICK / FULL grid held, each in its group card, including the PC-only
 *     Overcharge.
 *
 * (Screenshot `MECH_INSPECTOR_SHOT`.) On-canvas konva double-clicks compute the token's screen pixel
 * from the one-time centred view and dispatch a real OS-level `mouse.dblclick`. SKIPs cleanly on a
 * browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { closeUnitSheet, gotoStage, loginAsGm, menuAction, menuCard, openUnitSheet } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "arena";
// Portable, gitignored destination (`frontend/e2e/artifacts.ts`). Don't point this at a checked-in
// path: a live wall clock in the rendered UI rewrites the PNG with a 6-10% byte delta on EVERY run
// even when the flow passes, and nothing ever diffs it — so a committed "baseline" is pure noise
// every integrator has to `git checkout --` away.
const SHOT_DIR = process.env.MECH_SHOT_DIR ?? shotDir();
const MECH_INSPECTOR_SHOT = process.env.MECH_INSPECTOR_SHOT ?? `${SHOT_DIR}/mech-inspector.png`;

const MECH_NAME = "Everest One";
const MECH_ID = "mech1";
/**
 * The core action rows the retired sheet grid's 19 take buttons armed, by the menu group card that
 * now holds them (`commandMenu.ts`'s `CORE_GROUP`). Brace and Overwatch are not on the menu: they
 * are the sheet's REACTION column.
 */
const MENU_ROWS: readonly (readonly [string, readonly string[]])[] = [
  ["attack", ["skirmish", "barrage", "ram", "grapple", "improvised_attack"]],
  ["hack", ["quick_tech", "full_tech"]],
  ["maneuver", ["boost", "hide", "search", "prepare", "disengage"]],
  ["system", ["stabilize", "overcharge", "shut_down", "boot_up", "dismount", "self_destruct", "eject"]],
];
/** A couple of GM-applied conditions so the read-only chip styling renders. */
const SEED_STATUSES = ["lock on", "impaired"] as const;

/** A pilot flying an Everest (the frame resolves → the spawned combatant has HP + a heat track). */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: MECH_NAME,
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

/** A 12×12 square encounter with ONE real, placed Everest mech at (4, 4) carrying two seed statuses. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: MECH_ID });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mech1", to: { grid: "square", x: 4, y: 4 } })).state;
  for (const status of SEED_STATUSES) {
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: "mech1", status })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app mech inspector (mech-control-pane-mvp)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("double-clicking a real mech token opens the mech sheet (shared brutalist design); its actions are the command menu's", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 }); // the PLAY canvas is up

      // Capture the one-time board centring (CombatStage computes it once in this PLAY layout).
      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + 4 * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + 4 * CELL + CELL / 2;

      // Double-click the mech token → its sheet: the unit panel, expanded (`projects/unit-panel.md`).
      const mech = await openUnitSheet(page, MECH_ID, { at: { x: tokenX, y: tokenY } });

      // KIND-GATING: the dedicated control surface (`.unit-sheet-control`), not the generic body.
      await mech.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

      // IDENTITY (the unit sheet's header): real name + the kind line led by the resolved frame name
      // (renders only when the frame lookup resolves), and the ALLY tag. No tier.
      expect((await mech.locator(".unit-sheet-name").innerText()).toLowerCase()).toBe(MECH_NAME.toLowerCase());
      await mech.locator(".unit-sheet-kindline").waitFor({ timeout: 10000 });
      expect((await mech.locator(".unit-sheet-kindline").innerText()).toLowerCase()).toContain("everest");
      expect(await mech.locator(".unit-sheet-side").innerText()).toBe("ALLY");
      expect(await mech.locator(".unit-sheet-tier").count()).toBe(0); // mechs carry no NPC tier badge

      // The stat grid's cells with the right labels. Scoped to the NON-HASE grid: the sheet renders
      // TWO `.unit-sheet-stats` rows — this one and the HASE row (`.is-hase`) beneath it — so a bare
      // `.unit-sheet-stats` matches two elements and dies on Playwright strict mode. Asserting the
      // HASE row's presence separately rather than loosening to `.first()`, so this reads as two
      // claims instead of one blurred one.
      const stats = mech.locator(".unit-sheet-stats:not(.is-hase)");
      const statText = await stats.innerText();
      for (const label of ["EVA", "E-DEF", "SPD", "ARM", "SAVE"]) expect(statText).toContain(label);

      // The HASE strip is its own row (`combat-sheet-completeness` Phase 2, answering gameplay-capture
      // item 9: pilot mech skills visible from the combat view).
      const haseText = await mech.locator(".unit-sheet-stats.is-hase").innerText();
      for (const label of ["HULL", "AGILITY", "SYSTEMS"]) expect(haseText).toContain(label);

      // The grid reflows on the SHEET's width (a container query), never the viewport's: 4 across
      // at the panel's 440px, 8 across once the sheet is 560px or wider (`unit-sheet-redesign` 3.2).
      // The sheet is widened in place; nothing else on the page moves.
      const statCols = () => stats.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
      expect(await statCols()).toBe(4);
      await mech.evaluate((el) => void ((el as HTMLElement).style.width = "700px"));
      await waitFor(async () => (await statCols()) === 8, "the stat grid reflows to 8 across in a 700px sheet");
      await mech.evaluate((el) => void ((el as HTMLElement).style.width = ""));
      await waitFor(async () => (await statCols()) === 4, "the stat grid returns to 4 across");

      // VITALS: a mech has a real heat track → TWO stepper vitals (HP + HEAT) = four step buttons, plus
      // the two consequence tracks as pips (STRUCT + STRESS) and the Repair Cap on one row.
      expect(await mech.locator(".unit-sheet-vital").count()).toBe(2);
      expect(await mech.locator(".unit-sheet-step").count()).toBe(4);
      expect(await mech.locator('.unit-sheet-pips [aria-label^="structure "]').count()).toBe(1);
      expect(await mech.locator('.unit-sheet-pips [aria-label^="stress "]').count()).toBe(1);
      expect(await mech.locator(".unit-sheet-pip").count()).toBeGreaterThan(0);

      // Read-only condition chips — status authoring stays in EDIT.
      const chips = (await mech.locator(".unit-sheet-status").allInnerTexts()).map((t) => t.trim().toLowerCase());
      for (const s of SEED_STATUSES) expect(chips).toContain(s);

      // THE LOADOUT, with the REACTION column alone in its side column (`token-command-menu` Phase 4
      // retired QUICK / FULL; `unit-sheet-redesign` 4.4 put the column in the loadout).
      expect(await mech.locator(".unit-sheet-loadout").count()).toBe(1);
      expect(await mech.locator(".unit-sheet-loadout-side .unit-sheet-col").count()).toBe(1);
      const colTitles = (await mech.locator(".unit-sheet-col-title").allInnerTexts()).map((t) => t.trim().toUpperCase());
      expect(colTitles).toEqual(["REACTION"]);
      expect(await mech.locator(".unit-sheet-col.is-quick, .unit-sheet-col.is-full").count()).toBe(0);
      const react = mech.locator(".unit-sheet-col.is-react");
      // The PC-only reaction the NPC set lacks is present on the mech surface.
      expect(await react.innerText()).toContain("Brace");
      // Brace is live but **passively fired**: a live row with NO take button (read-only). Nothing on
      // the reaction column is clickable; Overwatch stays an engine-pending reference.
      const brace = react.locator(".unit-sheet-arow", { has: page.locator(".unit-sheet-arow-name", { hasText: /^Brace$/ }) });
      expect(await brace.count()).toBe(1);
      expect(await brace.getAttribute("class")).toContain("is-live");
      expect(await brace.locator("button.unit-sheet-arow-take").count()).toBe(0);
      expect(await react.locator("button.unit-sheet-arow-take").count()).toBe(0);
      expect(await react.locator(".unit-sheet-arow.is-pending").count()).toBeGreaterThan(0);

      // No activate affordance (`token-command-menu` 2c): the ready mech's economy mirror is already
      // live through the pre-activation preview, and its first action would start its turn.
      expect(await mech.locator(".unit-sheet-activate").count()).toBe(0);
      expect(await mech.locator(".unit-sheet-col.is-unavail").count()).toBe(0);

      await mech.scrollIntoViewIfNeeded();
      await mech.screenshot({ path: MECH_INSPECTOR_SHOT });
      // eslint-disable-next-line no-console
      console.log(`[mech-inspector] mech sheet screenshot (${MECH_NAME}) → ${MECH_INSPECTOR_SHOT}`);

      // THE ACTIONS: the 19 core rows the retired QUICK / FULL grid held are the command menu's, each
      // in its group card. Close the sheet first, so nothing can cover the menu.
      await closeUnitSheet(page);
      for (const [group, rows] of MENU_ROWS) {
        const menu = await menuAction(page, MECH_ID, [group]);
        const card = menuCard(menu, group);
        await card.waitFor({ timeout: 8000 });
        const ids = await card.locator(".tcm-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowId ?? ""));
        for (const id of rows) expect(ids).toContain(id);
      }
    } finally {
      await page.close();
    }
  }, 45000);
});
