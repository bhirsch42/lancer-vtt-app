/**
 * Flow — the reaction prompt's **multi-instance damage** (`incomingDamage.breakdown`). A rider
 * weapon (flat 5 Energy primary + 2 Burn rider — the Aegis Light Laser shape) fires at a
 * Brace-capable mech defender; the defender's PromptModal must name EVERY instance's type rather
 * than only the primary's. Since `comms-attack-reaction-cards` 4.2 the body is the shared
 * `ReactionStakes` tiles: each tile shows the summed figure and lists every instance's type code
 * (`7 ENG + BURN`).
 *
 * No shipping content pairs a rider weapon with a reactive defense, so the rider weapon is spliced
 * onto a deployed Everest's frozen base (a snapshot swap in the seed) — that synthetic pairing is
 * the only way to stage the breakdown branch against a real prompt round-trip.
 *
 * The GM arms the Skirmish from the attacker's command menu (`menuAction`).
 *
 * Screenshot: `audit-rider-breakdown.png` → `$E2E_SHOT_DIR`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { loginAsGm, loginAsPlayer, menuAction, openCombat, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const CELL = 40;
const ENC = "audit-rider";
const SHOT_DIR = shotDir();

const RIDER_WEAPON = {
  id: "mw_rider_audit",
  name: "Napalm (audit)",
  damage: { count: 0, sides: 0, bonus: 5, type: "energy" },
  riders: [{ count: 0, sides: 0, bonus: 2, type: "burn" }],
  ap: false,
  overkill: false,
  reliable: 0,
};

function everestPilot(owner: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id: `p-${owner}`,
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
    mechs: [{ id: `m-${owner}`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner,
  };
}

function seeded(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Rider Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot("pilot-2", "Attacker", [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const def = deployMech({ actorId: "gm", pilot: everestPilot("pilot-1", "Defender", []), mechIdx: 0, compendium, combatantId: "def" });
  if (!def.ok) throw new Error(def.error);
  s = unwrap(applyEncounter(s, def.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "def", to: { grid: "square", x: 5, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  // Swap the attacker's frozen weapon for the rider weapon (two damage instances).
  const a = s.combatants["atk"]!;
  return { ...s, combatants: { ...s.combatants, atk: { ...a, base: { ...a.base, weapons: [RIDER_WEAPON] } } } } as EncounterState;
}

async function tokenPixel(page: Page, stack: Stack, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(ENC).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

describe.skipIf(chrome === null)("audit: rider-weapon Brace prompt shows per-instance breakdown", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: () => scriptedDiceSource([15, 6, 6, 6]),
      encounters: { [ENC]: { snapshot: { state: seeded() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("breakdown branch renders on the defender's modal", async () => {
    const defender = await stack.newPage();
    const gm = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await gm.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, { encounterId: ENC, settleMs: 200 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, settleMs: 200 });

    // GM drives the attacker's Skirmish from its command menu (the weapon arms with the row) and
    // clicks the target. The spliced rider weapon sits on no frozen mount, so it is its own row.
    await menuAction(gm, "atk", ["Attack", "Skirmish", RIDER_WEAPON.name]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const px = await tokenPixel(gm, stack, [5, 4]);
    await gm.mouse.click(px.x, px.y);

    // The defender's PromptModal names both instances' types on each outcome tile (>1 damage
    // instance): TAKE IT sums the 5 energy and the 2 burn, and BRACE lists the same two types.
    const modal = defender.locator('[role="dialog"][aria-label="resolution prompt"]');
    await modal.waitFor({ timeout: 15000 });
    const stakes = modal.locator('[aria-label="incoming damage"]');
    await stakes.waitFor({ timeout: 5000 });
    expect(await stakes.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-value").textContent()).toBe("7 ENG + BURN");
    expect(await stakes.locator(".rs-tile-accept .rs-tile-value").textContent()).toMatch(/^\d+ ENG \+ BURN$/);
    await defender.screenshot({ path: `${SHOT_DIR}/audit-rider-breakdown.png` });

    await Promise.all([defender.close(), gm.close()]);
  }, 120000);
});
