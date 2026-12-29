/**
 * Flow — **Impale's victim and its tied landing space are picked on the board** (`board-pick-prompts`
 * 3.3). The shipped Cataphract Impale walks 8 spaces in a straight line through one character and
 * ends beside another, so its `impale_target` prompt (`answerKind: "combatant"`) has two candidates:
 *
 *   - the candidates ring, every other unit dims, and no prompt window opens: the board banner
 *     asks (developer ruling 2026-09-30);
 *   - a click on a dimmed unit answers nothing; a click on a ringed one answers the pick;
 *   - the pulled victim's nearest spaces beside the endpoint tie three ways, so `place_adjacent`'s
 *     `"cell"` prompt washes those three and a click on one lands it there, with no confirm.
 *
 * Real shipped content and a real v3 Cataphract, given `Trampling` so its walk clears the occupied
 * space in its path (the marker Trample's turn-start clause grants, which a seeded board never
 * fires). The Hull save's d20 and difficulty d6 are 5 and 6: a failure, so the pull happens.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, loginAsGm, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENC = "impale-board-pick";
const PRINCE = { id: "prince", at: { x: 0, y: 8 } };
/** On the walk's straight line, passed through. */
const GRUNT = { id: "grunt", at: { x: 4, y: 8 } };
/** Beside the walk's end at (8,8). */
const FOE = { id: "foe", at: { x: 9, y: 8 } };
const TOWARD = { x: 8, y: 8 };

function character(id: string, name: string, at: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { allegiance: "pc", maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(at.x, at.y),
  };
}

/** A 16×11 board (the walk runs along row 8, below the direction prompt's window): the Prince, Trampling, active on the NPC side's turn; Grunt on its line, Foe past the end. */
function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Cataphract");
  if (!option) throw new Error('fixture drift: no NPC class "Cataphract" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: PRINCE.id });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(ENC, "Impale", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 11 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Prince" } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: PRINCE.id, to: squareCell(PRINCE.at.x, PRINCE.at.y) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: character(GRUNT.id, "Grunt", GRUNT.at) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: character(FOE.id, "Foe", FOE.at) })).state;
  s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", kind: "manual", steps: [{ op: "status_add", target: PRINCE.id, status: "Trampling" }] })).state;
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: PRINCE.id })).state;
}

describe.skipIf(chrome === null)("Impale's victim and tied landing are picked on the board (board-pick-prompts 3.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([5, 6, 5, 6, 5, 6, 5, 6]),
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

  test("the GM clicks the ringed Grunt, then one of the three tied spaces, and Grunt is pulled there", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const gm = await stack.newPage();
    // Wide: the prompt window opens into the free lane; at 2400 the centred board sits right of it.
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    await menuAction(gm, PRINCE.id, ["Features", "Impale"]);
    await promptModal(gm).locator(".pm-direction-hint").waitFor({ timeout: 15000 });
    await clickCell(gm, TOWARD);

    // The victim pick: a ringed-unit instruction and no list; the candidates ring.
    await targetingBanner(gm).getByText("CLICK A RINGED UNIT · 2 UNITS").waitFor({ timeout: 15000 });
    await promptModal(gm).waitFor({ state: "detached", timeout: 8000 });
    await gm.waitForFunction(() => window.__combatBoardDebug!.getTargetRingIds().length === 2, { timeout: 8000 });
    expect((await gm.evaluate(() => window.__combatBoardDebug!.getTargetRingIds())).sort()).toEqual([FOE.id, GRUNT.id]);

    // The dimmed Prince takes no click. A sent answer would come back within a round trip as the
    // next prompt (the tie), so the wait is that bound.
    await clickCell(gm, PRINCE.at);
    await gm.waitForTimeout(500);
    expect(await targetingBanner(gm).getByText("CLICK A RINGED UNIT · 2 UNITS").count()).toBe(1);

    // Grunt answers the pick. Its pull ties three ways beside the (8,8) endpoint: a cell pick.
    await clickCell(gm, GRUNT.at);
    await targetingBanner(gm).getByText("CLICK A HIGHLIGHTED SPACE · 3 SPACES").waitFor({ timeout: 15000 });
    expect(await promptModal(gm).count()).toBe(0);
    await gm.waitForFunction(() => window.__combatBoardDebug!.getDirectedDeployWashKeys().length === 3, { timeout: 8000 });
    expect((await gm.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys())).sort()).toEqual(["7,7", "7,8", "7,9"]);
    expect(serverState().combatants[GRUNT.id]!.pos).toEqual(squareCell(GRUNT.at.x, GRUNT.at.y));

    // One click, no confirm: Grunt lands on the clicked space, the Prince at the walk's end.
    await clickCell(gm, { x: 7, y: 9 });
    await waitFor(() => JSON.stringify(serverState().combatants[GRUNT.id]!.pos) === JSON.stringify(squareCell(7, 9)), "Grunt is pulled to (7,9)", { timeoutMs: 15000 });
    expect(serverState().combatants[PRINCE.id]!.pos).toEqual(squareCell(8, 8));
    expect(serverState().combatants[GRUNT.id]!.statuses.map((s) => s.name)).toContain("Grappled");
    await targetingBanner(gm).waitFor({ state: "detached", timeout: 8000 });
  }, 90000);
});
