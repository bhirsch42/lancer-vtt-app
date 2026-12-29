/**
 * Flow — **the LL1 drones at the table** (`ll1-drones` 9.1). The GM drives every surface the drone
 * work added, against the real core-rulebook sidecar:
 *
 *   1. Hive Drone: the deploy row lands a drone in Sensors and the board draws its aura ring; a
 *      hostile the GM drags into the swarm on its own turn takes 1 AP kinetic. On a later turn the
 *      same row asks Recall or Redeploy, and Redeploy is a board-cell pick the ring follows.
 *   2. PUPPETMASTER: Electropulse is a board multi-pick of the characters beside a drone (CONFIRM
 *      deals 2 energy each), and Guide the Flock asks one board-cell pick per drone in Sensors, an
 *      enemy drone included; the moved hive's ring follows it.
 *   3. Restock Drone: an ally beside a primed restock drone gets its Restock row, which clears the
 *      rolled heat and Jammed and disintegrates the drone.
 *
 * Encounters 2 and 3 seed their drones as plain combatants carrying the `deployedFrom` link a real
 * deploy stamps, so each leg starts at the surface under test. Dice are scripted per encounter.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState, type PilotData, type StatusInstance } from "@lancer-vtt/domain";
import { loadSidecarChain, mergeOverlays, parseSidecar, refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { boardCellPoint, clickMenuRow, endTurn, gotoStage, loginAsGm, menuAction, menuCard, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();
const EVEREST = "mf_standard_pattern_i_everest";
const HIVE_ENC = "drones-hive";
const PUPPET_ENC = "drones-puppetmaster";
const RESTOCK_ENC = "drones-restock";
const REDEPLOY_ENC = "drones-redeploy";
const HIVE = "hydra:hive_drone:0";

function pilot(id: string, systems: string[]): PilotData {
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: id === "hydra" ? "Hydra" : "Ally", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "gm",
  };
}

/** Deploy an Everest carrying `systems` at `at`, optionally already acting. */
function mech(s: EncounterState, args: { id: string; systems: string[]; at: { x: number; y: number }; activate?: boolean }): EncounterState {
  const d = deployMech({ actorId: "gm", pilot: pilot(args.id, args.systems), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: args.id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: squareCell(args.at.x, args.at.y) })).state;
  return args.activate ? unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: args.id })).state : next;
}

function goblin(id: string, at: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "npc",
    name: id === "g1" ? "Goblin" : "Goblin Two",
    base: { allegiance: "npc", maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(at.x, at.y),
  };
}

/** A deployed drone as a real deploy leaves it: Size ½, `deployedFrom` the carrier, a hive's aura when asked. */
function drone(args: { id: string; name: string; at: { x: number; y: number }; side: "pc" | "npc"; from?: { combatantId: string; entryId: string }; aura?: true }): Combatant {
  return {
    id: args.id,
    kind: "drone",
    name: args.name,
    base: { allegiance: args.side, maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, attackBonus: 0, weapons: [] },
    current: { hp: 5 },
    statuses: [],
    pos: squareCell(args.at.x, args.at.y),
    ...(args.from ? { deployedFrom: args.from } : {}),
    ...(args.aura ? { auraProfile: { radius: 2, facets: ["ally_soft_cover" as const] } } : {}),
  };
}

const add = (s: EncounterState, c: Combatant) => unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;

function board(id: string, name: string): EncounterState {
  return unwrap(applyEncounter(emptyEncounter(id, name, "2d-square"), { type: "resize_grid", actorId: "gm", width: 20, height: 12 })).state;
}

/** The Hydra (Hive Drone) acting at (3,5); a Goblin at (14,5), well outside any swarm. */
function hiveEncounter(): EncounterState {
  return add(mech(board(HIVE_ENC, "Hive Swarm"), { id: "hydra", systems: ["ms_hive_drone"], at: { x: 3, y: 5 }, activate: true }), goblin("g1", { x: 14, y: 5 }));
}

/** The overlay the server loads, so a seed can run a real deploy through the referee. */
const overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(readCoreRulebookSidecar())]));

/** The Hive encounter after a real deploy at (9,5) last turn: the Hydra is acting again, on a fresh turn. */
function redeployEncounter(): EncounterState {
  const s = mech(board(REDEPLOY_ENC, "Hive Redeploy"), { id: "hydra", systems: ["ms_hive_drone"], at: { x: 3, y: 5 }, activate: true });
  const plan = refereeIntent(s, { type: "request_activate", actor: "hydra", action: "ms_hive_drone:0", sites: [squareCell(9, 5)] } as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
  if (plan.rejection || !plan.finalState.combatants[HIVE]) throw new Error(`seed deploy failed: ${plan.rejection ?? "no hive"}`);
  const next = unwrap(applyEncounter(plan.finalState, { type: "set_activation", actorId: "gm", activation: freshActivation("pc") })).state;
  return unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: "hydra" })).state;
}

/**
 * The Hydra (PUPPETMASTER) acting at (5,5) beside its own hive at (6,5); Goblin at (7,5) beside the
 * hive; Goblin Two at (12,5) beside nothing; an enemy drone at (3,8), inside the Hydra's Sensors.
 */
function puppetEncounter(): EncounterState {
  let s = mech(board(PUPPET_ENC, "Puppetmaster"), { id: "hydra", systems: ["ms_puppetmaster"], at: { x: 5, y: 5 }, activate: true });
  s = add(s, drone({ id: "hd", name: "Hive Drone", at: { x: 6, y: 5 }, side: "pc", from: { combatantId: "hydra", entryId: "ms_hive_drone" }, aura: true }));
  s = add(s, drone({ id: "ed", name: "Enemy Drone", at: { x: 3, y: 8 }, side: "npc" }));
  s = add(s, goblin("g1", { x: 7, y: 5 }));
  return add(s, goblin("g2", { x: 12, y: 5 }));
}

/** The Ally acting at (5,5) with 3 heat and Jammed, beside the Hydra's primed restock drone at (6,5). */
function restockEncounter(): EncounterState {
  let s = mech(board(RESTOCK_ENC, "Restock"), { id: "hydra", systems: ["ms_restock_drone"], at: { x: 2, y: 2 } });
  s = mech(s, { id: "ally", systems: [], at: { x: 5, y: 5 }, activate: true });
  const jammed: StatusInstance = { name: "Jammed", expiry: { kind: "until_removed" } };
  s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", kind: "manual", steps: [{ op: "heat_delta", target: "ally", delta: 3 }, { op: "status_add", target: "ally", status: jammed.name }] })).state;
  return add(s, drone({ id: "rd", name: "Restock Drone", at: { x: 6, y: 5 }, side: "pc", from: { combatantId: "hydra", entryId: "ms_restock_drone" } }));
}

describe.skipIf(chrome === null)("LL1 drones at the table (ll1-drones 9.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [HIVE_ENC]: { snapshot: { state: hiveEncounter() } },
        [PUPPET_ENC]: { snapshot: { state: puppetEncounter() } },
        [RESTOCK_ENC]: { snapshot: { state: restockEncounter() } },
        [REDEPLOY_ENC]: { snapshot: { state: redeployEncounter() } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // Restock's heat clear rolls a 2; nothing else here rolls.
      diceFor: () => scriptedDiceSource([2, 2, 2, 2]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const state = (enc: string): EncounterState => stack.world.resolveEncounter(enc).state;
  const auraCount = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getDroneAuraCount() ?? -1);

  async function openBoard(enc: string): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, enc);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    return page;
  }

  async function clickCell(page: Page, cell: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, cell);
    await page.mouse.click(p.x, p.y);
  }

  test("Hive Drone: deploy in Sensors, its ring draws, and a hostile dragged into the swarm takes 1 AP", async () => {
    const page = await openBoard(HIVE_ENC);
    expect(await auraCount(page)).toBe(0);
    const menu = await menuAction(page, "hydra", ["Use Equipment"]);
    const card = menuCard(menu, "equipment");
    await clickMenuRow(card.locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: /^\s*Hive Drone\s*$/ }) }));
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await clickCell(page, { x: 9, y: 5 });
    const hive = HIVE;
    await waitFor(() => state(HIVE_ENC).combatants[hive]?.pos != null, "the hive lands", { timeoutMs: 8000 });
    await page.waitForFunction(() => window.__combatBoardDebug?.getDroneAuraCount() === 1, { timeout: 8000 });

    // The Hydra ends its turn; the GM drags the Goblin from (14,5) to (11,5), the swarm's edge.
    await endTurn(await openCommandMenu(page, "hydra"));
    await waitFor(() => state(HIVE_ENC).activation.activated.includes("hydra"), "the Hydra's turn ends", { timeoutMs: 5000 });
    const from = await boardCellPoint(page, { x: 14, y: 5 });
    const to = await boardCellPoint(page, { x: 11, y: 5 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await waitFor(() => { const g = state(HIVE_ENC).combatants.g1!; return g.pos != null && "x" in g.pos && g.pos.x === 11; }, "the Goblin's move lands", { timeoutMs: 10000 });
    await waitFor(() => state(HIVE_ENC).combatants.g1!.current.hp === 19, "the swarm deals 1 AP on entry", { timeoutMs: 5000 });
  }, 90000);

  test("Hive Drone, a later turn: the row asks Recall or Redeploy, and Redeploy is a board-cell pick the ring follows", async () => {
    const page = await openBoard(REDEPLOY_ENC);
    await page.waitForFunction(() => window.__combatBoardDebug?.getDroneAuraCount() === 1, { timeout: 8000 });
    await menuAction(page, "hydra", ["Use Equipment", "Hive Drone"]);
    const redeploy = page.getByRole("button", { name: "Redeploy it to a different space" });
    await redeploy.waitFor({ timeout: 15000 });
    expect(await page.getByRole("button", { name: "Recall the hive drone" }).count()).toBe(1);
    await redeploy.click();
    await targetingBanner(page).waitFor({ timeout: 15000 });
    await clickCell(page, { x: 9, y: 8 });
    await waitFor(() => JSON.stringify(state(REDEPLOY_ENC).combatants[HIVE]!.pos) === JSON.stringify(squareCell(9, 8)), "the hive redeploys", { timeoutMs: 10000 });
    expect(await auraCount(page)).toBe(1);
  }, 90000);

  test("PUPPETMASTER: Electropulse picks on the board; Guide the Flock moves each drone in Sensors by a board-cell pick", async () => {
    const page = await openBoard(PUPPET_ENC);
    await page.waitForFunction(() => window.__combatBoardDebug?.getDroneAuraCount() === 1, { timeout: 8000 });

    await menuAction(page, "hydra", ["Use Equipment", "Electropulse"]);
    await targetingBanner(page).getByText(/CLICK RINGED UNITS, THEN CONFIRM/).waitFor({ timeout: 15000 });
    await clickCell(page, { x: 7, y: 5 });
    await targetingBanner(page).getByText(/PICKED: GOBLIN$/).waitFor({ timeout: 8000 });
    await clickCell(page, { x: 12, y: 5 }); // Goblin Two is beside no drone: not ringed, no pick
    await targetingBanner(page).getByRole("button", { name: "CONFIRM" }).click();
    await waitFor(() => state(PUPPET_ENC).combatants.g1!.current.hp === 18, "Electropulse deals 2 energy to the Goblin", { timeoutMs: 10000 });
    expect(state(PUPPET_ENC).combatants.g2!.current.hp).toBe(20);
    expect(state(PUPPET_ENC).combatants.hydra!.current.hp).toBe(state(PUPPET_ENC).combatants.hydra!.base.maxHp);

    await menuAction(page, "hydra", ["Use Equipment", "Guide the Flock"]);
    // One cell pick per drone in Sensors, in id order: the enemy drone, then the hive.
    await targetingBanner(page).getByText(/Enemy Drone/).waitFor({ timeout: 15000 });
    await clickCell(page, { x: 3, y: 10 });
    await targetingBanner(page).getByText(/Hive Drone/).waitFor({ timeout: 15000 });
    await clickCell(page, { x: 6, y: 2 });
    await waitFor(() => JSON.stringify(state(PUPPET_ENC).combatants.hd!.pos) === JSON.stringify(squareCell(6, 2)), "the hive moves", { timeoutMs: 10000 });
    expect(state(PUPPET_ENC).combatants.ed!.pos).toEqual(squareCell(3, 10));
    expect(await auraCount(page)).toBe(1);
  }, 90000);

  test("Restock Drone: the adjacent ally's Restock row clears the rolled heat and Jammed, and the drone disintegrates", async () => {
    const page = await openBoard(RESTOCK_ENC);
    await menuAction(page, "ally", ["Mech System", "Restock"]);
    // The condition pick offers only what the ally carries: Jammed.
    const asks = page.getByRole("button", { name: /^Clear / });
    await asks.first().waitFor({ timeout: 15000 });
    expect(await asks.allTextContents()).toEqual(["Clear Jammed"]);
    await asks.first().click();
    await waitFor(() => state(RESTOCK_ENC).combatants.rd === undefined, "the restock drone disintegrates", { timeoutMs: 15000 });
    const ally = state(RESTOCK_ENC).combatants.ally!;
    expect(ally.current.heat).toBe(1);
    expect(ally.statuses.map((s) => s.name)).not.toContain("Jammed");
  }, 90000);
});
