/**
 * Flow — **Synthetic Muscle Netting's grapple from the browser** (`ll1-readiness` 2.6). A deployed
 * Everest carrying the Netting grapples a same-Size Everest from its command menu (Attack →
 * Grapple). The carrier counts as one Size larger: the server plants its `Grapple Size Edge` claim
 * and the defender is Immobilized, held by the carrier. The real core-rulebook sidecar is staged, as
 * production carries it. Dice: the grapple's to-hit d20, with spares.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, grappleDominantOf, hasStatus, squareCell, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { deployMech } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "netting-grapple";

function everest(id: string, systems: string[]): PilotData {
  return {
    id: `p-${id}`,
    callsign: id,
    name: id,
    level: 1,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: id, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "slot-1",
  } as unknown as PilotData;
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Netting Grapple", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const compendium = loadCoreCompendium();
  for (const [id, systems, x] of [["atk", ["ms_synthetic_muscle_netting"], 3], ["def", [], 4]] as const) {
    const d = deployMech({ actorId: "gm", pilot: everest(id, [...systems]), mechIdx: 0, compendium, combatantId: id });
    if (!d.ok) throw new Error(d.error);
    s = unwrap(applyEncounter(s, d.value)).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, 4) })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — Synthetic Muscle Netting holds a same-Size grapple (ll1-readiness 2.6)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([18, 18, 18]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;

  test("the carrier's Grapple from the menu leaves it dominant over a same-Size mech", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await menuAction(page, "atk", ["Attack", "Grapple"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, "def");
    await page.mouse.click(at.x, at.y);
    await waitFor(async () => hasStatus(server().combatants.def!.statuses, "Grappled"), "the grapple binds def", { timeoutMs: 10000 });

    const after = server();
    expect(after.combatants.atk!.statuses).toContainEqual(expect.objectContaining({ name: "Grapple Size Edge", partner: "def" }));
    expect(grappleDominantOf(after, "atk", "def")).toBe("atk");
    expect(hasStatus(after.combatants.def!.statuses, "Immobilized")).toBe(true);

    await page.close();
  }, 60000);
});
