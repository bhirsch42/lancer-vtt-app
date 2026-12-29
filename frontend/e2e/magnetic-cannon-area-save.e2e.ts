/**
 * Flow — **the Magnetic Cannon's Line pulls a character it missed, from the browser**
 * (`ll1-readiness` 2.3). The wielder fires the Line at a far hostile B and hits; a nearer hostile C
 * in the same Line is missed. Once the attack hits anyone, every character in the area makes a Hull
 * save, so C fails and is pulled toward the wielder too. The weapon is frozen off the real compendium
 * entry, and the real core-rulebook sidecar is staged, as production carries it. Dice are scripted:
 * the shared pool's two d3s, B's d20 (hit), C's d20 (miss), then each save and its pull dice in id
 * order (B, then C).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, freezeWeaponProfile, scriptedDiceSource, type RawWeapon } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "magnetic-cannon-area-save";
const CANNON: WeaponProfile = freezeWeaponProfile(loadCoreCompendium().getById("weapon", "mw_magnetic_cannon") as RawWeapon, "mw_magnetic_cannon", "0:0");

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
  let s = emptyEncounter(ENCOUNTER, "Magnetic Cannon", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  for (const c of [
    unit({ id: "witch", name: "Witch", x: 3, allegiance: "pc", weapons: [CANNON] }),
    unit({ id: "b", name: "Far Hostile", x: 9, allegiance: "npc" }),
    unit({ id: "c", name: "Near Hostile", x: 6, allegiance: "npc" }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "witch" })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — the Magnetic Cannon's Line pulls a character it missed (ll1-readiness 2.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([2, 2, 15, 1, 5, 1, 1, 5, 1, 1, 1, 1]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;

  test("B is hit, C is missed, and both fail their Hull saves and are pulled toward the wielder", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await menuAction(page, "witch", ["Attack", "Skirmish", "Magnetic Cannon"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, "b");
    await page.mouse.click(at.x, at.y);
    await waitFor(async () => server().combatants.b!.current.hp < 20, "B in the Line is hit", { timeoutMs: 10000 });

    const after = server();
    expect(after.combatants.c!.current.hp).toBe(20);
    expect(after.combatants.c!.pos).toMatchObject({ x: 4, y: 4 });
    expect(after.combatants.b!.pos).toMatchObject({ x: 7, y: 4 });

    await page.close();
  }, 60000);
});
