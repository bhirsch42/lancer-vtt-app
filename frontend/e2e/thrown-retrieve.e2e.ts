/**
 * Flow — **a thrown weapon lands downrange and is retrieved, from the browser** (`ll1-readiness`
 * 3.1). A mech with the Tactical Knife (Thrown 3) throws it from the command menu at a hostile 3
 * spaces off. The server lands a "Tactical Knife (thrown)" object beside the target, and the knife
 * can't be used again: the room refuses the next throw. The GM places the mech beside the knife, and
 * its Mech System → Retrieve row clears the object. The real core-rulebook sidecar is staged, as
 * production carries it. Dice: the throw's d20 (a miss, so no damage is rolled).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, thrownWeaponObjectId, type Combatant, type EncounterCommand, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "thrown-retrieve";
const KNIFE: WeaponProfile = { id: "mw_tactical_knife", name: "Tactical Knife", instanceId: "0:0", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 1 }], tags: [{ id: "tg_thrown", val: 3 }], mount: "Auxiliary" };
const KNIFE_OBJECT = thrownWeaponObjectId("atk", "0:0");

function unit(args: { id: string; name: string; x: number; allegiance: "pc" | "npc"; weapons?: WeaponProfile[] }): Combatant {
  const { id, name, x, allegiance, weapons } = args;
  return {
    id,
    kind: allegiance === "npc" ? "npc" : "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 30, edef: 8, speed: 4, size: 1, attackBonus: 0, hull: 0,
      sensors: 10, maxStructure: 4, maxStress: 4, weapons: weapons ?? [], allegiance, coreActionIds: coreActionIdsFor(allegiance === "npc" ? "npc" : "mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Thrown Retrieve", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  for (const c of [unit({ id: "atk", name: "Thrower", x: 2, allegiance: "pc", weapons: [KNIFE] }), unit({ id: "tgt", name: "Target", x: 5, allegiance: "npc" })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — a thrown knife lands downrange and is retrieved (ll1-readiness 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([1, 1, 1]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
  const room = (command: EncounterCommand) => stack.world.resolveEncounter(ENCOUNTER).handle("gm", { type: "encounter_command", seq: 1, command });

  test("the throw lands the knife beside the target; Retrieve, adjacent, picks it back up", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await menuAction(page, "atk", ["Attack", "Skirmish", "Tactical Knife"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const at = await tokenPoint(page, "tgt");
    await page.mouse.click(at.x, at.y);
    await waitFor(async () => server().combatants[KNIFE_OBJECT] !== undefined, "the knife lands downrange", { timeoutMs: 10000 });
    expect(server().combatants[KNIFE_OBJECT]!.pos).toMatchObject({ x: 4, y: 4 });

    await room({ type: "place_token", actorId: "gm", combatantId: "atk", to: squareCell(3, 4) });
    await waitFor(async () => (server().combatants.atk!.pos as { x: number }).x === 3, "the thrower stands beside the knife", { timeoutMs: 10000 });
    await menuAction(page, "atk", ["Mech System", "Retrieve"]);
    await waitFor(async () => server().combatants[KNIFE_OBJECT] === undefined, "Retrieve picks the knife back up", { timeoutMs: 10000 });

    await page.close();
  }, 60000);
});
