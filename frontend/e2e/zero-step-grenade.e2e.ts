/**
 * Flow — a grenade thrown at empty ground costs its action and says so
 * (`projects/failed-activation-costs-nothing.md` Phase 1.5, `decisions/0162`). The resolution emits
 * no steps; before the fix it cost nothing and reached no screen. Now the Quick action and the
 * once-per-turn slot are spent and COMMS shows the zero-step resolution's "No effect." card.
 *
 * The "No effect." line (now the narrator's closing row, `narration-ledger-retirement` 5.1) existed before this project and nothing fed it, so a component
 * test would pass without the fix. Only a browser flow shows the wiring reaches the screen.
 *
 * Sequence: GM login → the pre-activated thrower's command menu → Use Equipment → Frag Grenade (HEX
 * Charges' action) → click an empty cell → the server's budget drops to 1 with the slot stamped, and
 * a new COMMS resolution card reads "No effect.". Geometry mirrors `smoke-area.e2e.ts` (a 14×10 square
 * board, the thrower at (3,3)); the site (5,6) is inside range and nobody stands within its Blast 1.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, menuAction, openCommandMenu, openResultCard, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "zero-step-grenade";
const SHOT = process.env.ZERO_STEP_GRENADE_SHOT ?? `${shotDir()}/zero-step-grenade.png`;
const EVEREST = "mf_standard_pattern_i_everest";
const HEX = "ms_pattern_b_hex_charges";
const THROWER = "Hex Thrower";
const CELL = 40;

function throwerPilot(): PilotData {
  return {
    id: "thrower",
    callsign: "THROWER",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "thrower-m", name: THROWER, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [HEX] }] }],
    owner: "gm",
  };
}

/** An npc far from the site, so the npc side exists and nothing stands in the blast. */
function bystander(): Combatant {
  return { id: "far", kind: "npc", name: "Bystander", base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" }, current: { hp: 10 }, statuses: [], pos: squareCell(12, 1) };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Zero Step Grenade", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const d = deployMech({ actorId: "gm", pilot: throwerPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: "thrower" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "thrower", to: { grid: "square", x: 3, y: 3 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: bystander() })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "thrower" })).state;
}

const turnBudget = (stack: Stack) => {
  const turn = stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.turn;
  return turn.phase === "acting" ? turn.budget : undefined;
};

describe.skipIf(chrome === null)("a grenade at empty ground is charged and says 'No effect.' (decisions/0162)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("the throw spends the Quick action and the turn's slot, and COMMS shows the zero-step card", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 2400, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      await page.waitForTimeout(150);
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const px = (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });

      await openCommandMenu(page, "thrower");
      expect(turnBudget(stack)?.actions).toBe(2);

      await menuAction(page, "thrower", ["Use Equipment", "Frag Grenade"]);
      await targetingBanner(page).waitFor({ timeout: 8000 });

      const feed = page.locator(".comms-feed");
      const countBefore = await feed.locator(".comms-line-resolution").count();
      const site = px({ x: 5, y: 6 });
      await page.mouse.click(site.x, site.y);

      // Server: the throw was charged — the Quick action spent and the once-per-turn slot stamped.
      await waitFor(() => turnBudget(stack)?.actions === 1, "the empty-ground throw spends the Quick action server-side");
      expect(Object.keys(turnBudget(stack)?.actionUses ?? {})).toEqual([`${HEX}:0`]);

      // Browser: a new resolution card, and it says what the action bought.
      const card = await openResultCard(feed, countBefore);
      await card.locator(".ac-row", { hasText: "No effect." }).waitFor({ timeout: 10000 });

      await page.screenshot({ path: SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[zero-step-grenade] screenshot → ${SHOT}`);
    } finally {
      await page.close();
    }
  }, 45000);
});
