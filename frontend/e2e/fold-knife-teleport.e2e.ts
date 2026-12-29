/**
 * Flow — **a granted teleport's space is picked on the board** (`ll1-features` 6.1). The shipped
 * Fold Knife (`mw_fold_knife`) crits, and its "you may teleport 2 spaces" asks the attacker for a
 * space through the `teleport` atom's `"cell"` prompt:
 *
 *   - no prompt window opens: the board banner asks, and the wash is exactly the free spaces
 *     within 2 plus the attacker's own (stay), never the target's;
 *   - a click on a washed space teleports the mech there, with no confirm.
 *
 * Real shipped content (`readCoreRulebookSidecar`). The knife carries no tags, so the shot draws
 * the d20 and the crit's two d3s: 20, 3, 3.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, commandMenu, loginAsGm, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const ENC = "fold-knife-teleport";
const ATK = { id: "atk", at: { x: 4, y: 4 } };
const TGT = { id: "tgt", at: { x: 5, y: 4 } };
const FOLD_KNIFE: WeaponProfile = { id: "mw_fold_knife", name: "Fold Knife", type: "Melee", mount: "Auxiliary", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };

function encounter(): EncounterState {
  const attacker: Combatant = {
    id: ATK.id,
    kind: "mech",
    name: "Mourning Cloak",
    pos: squareCell(ATK.at.x, ATK.at.y),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc", weapons: [FOLD_KNIFE], coreActionIds: coreActionIdsFor("mech") },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
  const target: Combatant = {
    id: TGT.id,
    kind: "npc",
    name: "Target",
    pos: squareCell(TGT.at.x, TGT.at.y),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "npc", weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
  let s = emptyEncounter(ENC, "Fold Knife", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: ATK.id })).state;
}

describe.skipIf(chrome === null)("a granted teleport's space is picked on the board (ll1-features 6.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([20, 3, 3, 3, 3, 3]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');
  async function clickCell(page: Page, cell: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, cell);
    await page.mouse.click(p.x, p.y);
  }

  test("a Fold Knife crit washes the free spaces within 2, and a click teleports the mech there", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    await commandMenu(gm, ATK.id).waitFor({ timeout: 15000 });
    await menuAction(gm, ATK.id, ["Attack", "Skirmish", FOLD_KNIFE.id]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    await clickCell(gm, TGT.at);

    await targetingBanner(gm).getByText("CLICK A HIGHLIGHTED SPACE").waitFor({ timeout: 15000 });
    expect(await targetingBanner(gm).textContent()).toContain("teleport up to 2 spaces");
    expect(await promptModal(gm).count()).toBe(0);
    await gm.waitForFunction(() => window.__combatBoardDebug!.getDirectedDeployWashKeys().length > 0, { timeout: 8000 });
    const wash = await gm.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys());
    expect(wash).toContain("4,4"); // stay
    expect(wash).toContain("6,4");
    expect(wash).toContain("4,2");
    expect(wash).not.toContain("5,4"); // the target
    expect(wash).not.toContain("7,4"); // 3 away
    expect(serverState().combatants[TGT.id]!.current.hp).toBe(20);

    await clickCell(gm, { x: 4, y: 2 });
    await waitFor(() => JSON.stringify(serverState().combatants[ATK.id]!.pos) === JSON.stringify(squareCell(4, 2)), "the mech teleports to (4,2)", { timeoutMs: 15000 });
    expect(serverState().combatants[TGT.id]!.current.hp).toBeLessThan(20);
    await targetingBanner(gm).waitFor({ state: "detached", timeout: 8000 });
  }, 90000);
});
