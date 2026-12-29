/**
 * Flow — **the Assault Cannon's Spin-Up Mode from the browser** (`ll1-readiness` 1.1). A real
 * deployed Drake carries `mw_assault_cannon` on its Main mount; the target is an NPC with Evasion 30,
 * so every shot misses and only Reliable can deal damage.
 *
 *   1. Before spinning up, the fire card's profile pills show Standard live and Spin-Up Mode locked.
 *   2. Use Equipment → Spin Up Assault Cannon (Quick): the server plants the spin-up marker and
 *      Slowed on the Drake.
 *   3. The fire card now shows Spin-Up Mode live and Standard locked, and a missed shot deals the
 *      Reliable 3.
 *   4. The target takes its turn and the GM ends the round (room commands, the fixture transition
 *      `overwatch-decline-holds.e2e.ts` uses). On the Drake's next turn, Use Equipment → Cease
 *      Spin-Up (a Protocol, so start of turn) lifts both statuses.
 *
 * The real core-rulebook sidecar is staged, as production carries it. Dice are scripted: the miss's
 * d20 and the damage die, with spares.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, hasStatus, squareCell, type Combatant, type EncounterCommand, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import { deployMech } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { endTurn, firePanel, gotoStage, loginAsGm, menuAction, openCommandMenu, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "assault-cannon-spin-up";
const DRAKE = "drake";
const TARGET = "tgt";
const SPUN_UP = "Assault Cannon Spun Up";

function drakePilot(): PilotData {
  return {
    id: "p-drake",
    callsign: "Bulwark",
    name: "Bulwark",
    level: 1,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "drake-m", name: "Bulwark", frameId: "mf_drake", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_cannon", modId: null }] }], systems: [] }] }],
    owner: "slot-1",
  } as unknown as PilotData;
}

function target(): Combatant {
  return {
    id: TARGET,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 30, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 30, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(7, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Assault Cannon Spin-Up", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const drake = deployMech({ actorId: "gm", pilot: drakePilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: DRAKE });
  if (!drake.ok) throw new Error(drake.error);
  s = unwrap(applyEncounter(s, drake.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: DRAKE, to: squareCell(3, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: DRAKE })).state;
  return s;
}

/** The profile pill named `name` in the fire card. */
const pill = (page: Page, name: string) => firePanel(page).locator(".skirmish-hud-prof", { hasText: name });

describe.skipIf(chrome === null)("COMBAT.app — the Assault Cannon spins up, fires Reliable 3, and ceases (ll1-readiness 1.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([2, 3, 3, 3, 3]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
  const statusOn = (name: string) => hasStatus(server().combatants[DRAKE]!.statuses, name);

  test("Spin Up locks the profile to Spin-Up Mode and a miss deals Reliable 3; Cease Spin-Up lifts it next turn", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // 1. Spun down: Standard is live, Spin-Up Mode is locked.
    await menuAction(page, DRAKE, ["Attack", "Skirmish", "Assault Cannon"]);
    await pill(page, "Standard").waitFor({ timeout: 8000 });
    expect(await pill(page, "Standard").getAttribute("aria-pressed")).toBe("true");
    expect(await pill(page, "Spin-Up Mode").isDisabled()).toBe(true);
    expect(await firePanel(page).locator(".skirmish-hud-prof", { hasText: "(default)" }).count()).toBe(0);

    // 2. Spin up from Use Equipment.
    await menuAction(page, DRAKE, ["Use Equipment", "Spin Up Assault Cannon"]);
    await waitFor(async () => statusOn(SPUN_UP) && statusOn("Slowed"), "the server plants the spin-up marker and Slowed", { timeoutMs: 10000 });

    // 3. Spun up: Spin-Up Mode is live, Standard is locked, and the missed shot deals Reliable 3.
    await menuAction(page, DRAKE, ["Attack", "Skirmish", "Assault Cannon"]);
    await waitFor(async () => (await pill(page, "Spin-Up Mode").getAttribute("aria-pressed")) === "true", "Spin-Up Mode is the live pill", { timeoutMs: 8000 });
    expect(await pill(page, "Standard").isDisabled()).toBe(true);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, TARGET);
    await page.mouse.click(at.x, at.y);
    await waitFor(async () => server().combatants[TARGET]!.current.hp === 27, "the missed shot deals Reliable 3", { timeoutMs: 10000 });

    // 4. Next turn, Cease Spin-Up (a Protocol, so start of turn) lifts both.
    await endTurn(await openCommandMenu(page, DRAKE));
    await waitFor(async () => server().activation.turn.phase !== "acting", "the Drake's turn has ended", { timeoutMs: 10000 });
    for (const command of [
      { type: "activate_unit", actorId: "gm", combatantId: TARGET },
      { type: "end_turn", actorId: "gm", combatantId: TARGET },
      { type: "end_round", actorId: "gm" },
    ] satisfies EncounterCommand[]) {
      await stack.world.resolveEncounter(ENCOUNTER).handle("gm", { type: "encounter_command", seq: 1, command });
    }
    await waitFor(async () => server().activation.round === 2, "round 2 begins", { timeoutMs: 10000 });
    await menuAction(page, DRAKE, ["Use Equipment", "Cease Spin-Up"]);
    await waitFor(async () => !statusOn(SPUN_UP) && !statusOn("Slowed"), "Cease Spin-Up lifts the marker and Slowed", { timeoutMs: 10000 });

    await page.close();
  }, 60000);
});
