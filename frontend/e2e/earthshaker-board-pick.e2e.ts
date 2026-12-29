/**
 * Flow — **Earthshaker Shells' debris is placed on the board, never from a list** (`board-pick-prompts`
 * 2.3). The shipped entry deploys two Size-1 hard-cover segments anywhere free within Burst 3 of the
 * targeted space, one `"cell"` prompt per section. The GM fires the loaded Bombard Cannon from the
 * command menu, and the prompt arms a board pick instead of an option list:
 *
 *   - no prompt window opens: the board banner carries the question and the instruction
 *     (developer ruling 2026-09-30), with a CANCEL · ESC as the old window's ✕;
 *   - the wash is exactly the legal spaces, and an occupied or out-of-area click answers nothing;
 *   - the first section answers on its click; the second stages beside a ghost of the first and
 *     lands only on CONFIRM, after a re-click moves it.
 *
 * Real shipped content (`readCoreRulebookSidecar`) and a real v3 Bombard. The target is an npc-kind
 * PC-side unit, so a hit would offer no Brace. Every die is a 3, valid for any die the shot draws.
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
import { boardCellPoint, commandMenu, loginAsGm, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENC = "earthshaker-board-pick";
const BOSS = { id: "boss", at: { x: 1, y: 5 } };
const TGT = { id: "tgt", at: { x: 10, y: 5 } };
const MARKER = "Earthshaker Loaded";
const DEBRIS_PREFIX = "boss:earthshaker_debris:";

function target(): Combatant {
  return {
    id: TGT.id,
    kind: "npc",
    name: "Longshot",
    base: { allegiance: "pc", maxHp: 30, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(TGT.at.x, TGT.at.y),
  };
}

/** A 16×11 board: the Bombard, shell loaded, active on the NPC side's turn; the target 9 spaces east. */
function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Bombard");
  if (!option) throw new Error('fixture drift: no NPC class "Bombard" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: BOSS.id });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(ENC, "Earthshaker", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 11 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Bombard" } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: BOSS.id, to: squareCell(BOSS.at.x, BOSS.at.y) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target() })).state;
  s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", kind: "manual", steps: [{ op: "status_add", target: BOSS.id, status: MARKER }] })).state;
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: BOSS.id })).state;
}

describe.skipIf(chrome === null)("Earthshaker Shells' debris is placed on the board (board-pick-prompts 2.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource(Array.from({ length: 24 }, () => 3)),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const debris = () =>
    Object.values(serverState().combatants)
      .filter((c) => c.id.startsWith(DEBRIS_PREFIX))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((c) => c.pos);
  const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');
  const washKeys = (page: Page) => page.evaluate(() => window.__combatBoardDebug!.getDirectedDeployWashKeys().sort());
  const ghostCount = (page: Page) => page.evaluate(() => window.__combatBoardDebug!.getPendingDeployCount());
  async function clickCell(page: Page, cell: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, cell);
    await page.mouse.click(p.x, p.y);
  }

  test("the GM clicks two spaces, sees the second ghost beside the first, and CONFIRM lands both as hard cover", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    // Fire the loaded cannon: the Bombard is active, so its menu shows; a Barrage of the cannon alone.
    await commandMenu(gm, BOSS.id).waitFor({ timeout: 15000 });
    await menuAction(gm, BOSS.id, ["Attack", "Barrage", "mount:0", "confirm"]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    await clickCell(gm, TGT.at);

    // Section 1 of 2: no window opens; the banner asks, and the wash takes over the board.
    await targetingBanner(gm).getByText("place Debris 1 of 2").waitFor({ timeout: 15000 });
    expect(await targetingBanner(gm).textContent()).toContain("CLICK A HIGHLIGHTED SPACE · 48 SPACES");
    expect(await targetingBanner(gm).getByRole("button", { name: "CANCEL · ESC" }).count()).toBe(1);
    expect(await promptModal(gm).count()).toBe(0);
    await gm.waitForFunction(() => window.__combatBoardDebug!.getDirectedDeployWashKeys().length === 48, { timeout: 8000 });
    const wash = await washKeys(gm);
    expect(wash).not.toContain("10,5"); // the target's own space
    expect(wash).not.toContain("14,5"); // outside Burst 3
    expect(wash).toContain("13,3");

    // An occupied space and an out-of-area space take no click. The client never sends them
    // (`cellPickAnswerAt`, pinned in `cellPick.test.ts`); a sent one would come back within a round
    // trip as section 1 re-asked with the rejected site named in the prompt. The wait is that bound.
    await clickCell(gm, TGT.at);
    await clickCell(gm, { x: 14, y: 5 });
    await gm.waitForTimeout(500); // one round trip on a local socket; the negative's bound
    expect(await targetingBanner(gm).textContent()).toContain("place Debris 1 of 2");
    expect(await targetingBanner(gm).textContent()).not.toContain("not a free space");
    await clickCell(gm, { x: 13, y: 3 });
    await targetingBanner(gm).getByText("place Debris 2 of 2").waitFor({ timeout: 15000 });
    expect(await washKeys(gm)).not.toContain("13,3");
    // The first section ghosts; nothing has landed yet.
    await gm.waitForFunction(() => window.__combatBoardDebug!.getPendingDeployCount() === 1, { timeout: 8000 });
    expect(debris()).toEqual([]);

    // The last section stages: a second ghost, a CONFIRM, and still nothing on the server.
    await clickCell(gm, { x: 12, y: 7 });
    const confirm = targetingBanner(gm).getByRole("button", { name: "CONFIRM" });
    await confirm.waitFor({ timeout: 8000 });
    await gm.waitForFunction(() => window.__combatBoardDebug!.getPendingDeployCount() === 2, { timeout: 8000 });
    // A re-click moves the staged section rather than answering.
    await clickCell(gm, { x: 11, y: 7 });
    await targetingBanner(gm).getByRole("button", { name: "CONFIRM" }).waitFor({ timeout: 8000 });
    expect(await ghostCount(gm)).toBe(2);
    expect(debris()).toEqual([]);
    expect(serverState().combatants[BOSS.id]!.statuses.map((s) => s.name)).toContain(MARKER);

    await confirm.click();
    await waitFor(() => debris().length === 2, "both debris sections land", { timeoutMs: 15000 });
    expect(debris()).toEqual([squareCell(13, 3), squareCell(11, 7)]);
    for (const id of Object.keys(serverState().combatants).filter((k) => k.startsWith(DEBRIS_PREFIX))) {
      expect(serverState().combatants[id]!.base.objectProfile?.cover).toBe("hard");
    }
    expect(serverState().combatants[BOSS.id]!.statuses.map((s) => s.name)).not.toContain(MARKER);
    await targetingBanner(gm).waitFor({ state: "detached", timeout: 8000 });
    expect(await promptModal(gm).count()).toBe(0);
    await gm.waitForFunction(() => window.__combatBoardDebug!.getPendingDeployCount() === 0, { timeout: 8000 });
  }, 90000);
});
