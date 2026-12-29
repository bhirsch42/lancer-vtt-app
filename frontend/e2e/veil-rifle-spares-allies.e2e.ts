/**
 * Flow — **the Veil Rifle spares allies in its Line, from the browser** (`ll1-readiness` 1.2). The
 * wielder fires the Line toward an adjacent hostile; an ally stands further along the same Line.
 * The server attacks the hostile and not the ally, and the ally gains Soft Cover until the end of
 * its next turn. The weapon is frozen off the real compendium entry, and the real core-rulebook
 * sidecar is staged, as production carries it. Dice are scripted: the shared damage pool's two d3s,
 * the hostile's d20 and Accurate's d6, with spares.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, hasStatus, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, freezeWeaponProfile, scriptedDiceSource, type RawWeapon } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "veil-rifle-spares-allies";
const VEIL_RIFLE: WeaponProfile = freezeWeaponProfile(loadCoreCompendium().getById("weapon", "mw_veil_rifle") as RawWeapon, "mw_veil_rifle", "0:0");

function unit(args: { id: string; name: string; x: number; allegiance: "pc" | "npc"; weapons?: WeaponProfile[] }): Combatant {
  const { id, name, x, allegiance, weapons } = args;
  return {
    id,
    kind: allegiance === "npc" ? "npc" : "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 2, hull: 0,
      sensors: 10, maxStructure: 4, maxStress: 4, weapons: weapons ?? [], allegiance, coreActionIds: coreActionIdsFor(allegiance === "npc" ? "npc" : "mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Veil Rifle", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  for (const c of [
    unit({ id: "dusk", name: "Dusk", x: 3, allegiance: "pc", weapons: [VEIL_RIFLE] }),
    unit({ id: "hostile", name: "Hostile", x: 4, allegiance: "npc" }),
    unit({ id: "ally", name: "Ally", x: 6, allegiance: "pc" }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "dusk" })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — the Veil Rifle's Line spares an ally and shrouds it (ll1-readiness 1.2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([2, 3, 15, 1, 15, 1]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;

  test("the hostile in the Line takes the hit; the ally behind it loses nothing and gains Soft Cover", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await menuAction(page, "dusk", ["Attack", "Skirmish", "Veil Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, "hostile");
    await page.mouse.click(at.x, at.y);
    await waitFor(async () => server().combatants.hostile!.current.hp < 20, "the hostile in the Line is hit", { timeoutMs: 10000 });

    const after = server();
    expect(after.combatants.ally!.current.hp).toBe(20);
    expect(hasStatus(after.combatants.ally!.statuses, "Soft Cover")).toBe(true);
    expect(hasStatus(after.combatants.hostile!.statuses, "Soft Cover")).toBe(false);

    await page.close();
  }, 60000);
});
