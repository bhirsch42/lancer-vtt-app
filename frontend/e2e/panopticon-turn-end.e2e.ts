/**
 * Flow — **Spotter 2's Panopticon turn-end prompts in the browser** (`ll1-features` 9.5; the browser
 * check `ll1-features` 3.2 left undone). A Spotter that Locked On and did not move is asked at End
 * Turn whether to Lock On again for free (`panopticon`, a `choose` in the prompt window), then picks
 * the target on the board (`panopticon_target`, `answerKind: "combatant"`): the candidates within
 * Sensors and line of sight ring, and a click on one answers it.
 *
 * Seeded with the Spotter already `Panopticon Ready` (the marker its Lock On plants when it has not
 * moved) and the real shipped `t_spotter:2` on its pilot effects; Bandit and Brute stand in Sensors.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, endTurn, loginAsGm, openCombat, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();
const ENC = "panopticon-turn-end";
const SPOTTER = { id: "spotter", at: { x: 2, y: 4 } };
const BANDIT = { id: "bandit", at: { x: 5, y: 4 } };
const BRUTE = { id: "brute", at: { x: 8, y: 4 } };

function mech(args: { id: string; name: string; at: { x: number; y: number }; hostile: boolean }): Combatant {
  const { id, name, at, hostile } = args;
  return {
    id,
    kind: hostile ? "npc" : "mech",
    name,
    base: { allegiance: hostile ? "npc" : "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 10, weapons: [], ...(hostile ? {} : { pilotEffectIds: ["t_spotter:2"] }) },
    current: { hp: 20, heat: 0 },
    statuses: hostile ? [] : [{ name: "Panopticon Ready", expiry: { kind: "until_removed" } }],
    pos: squareCell(at.x, at.y),
  };
}

/** A 12×8 board: the ready Spotter on its own turn, Bandit and Brute in its Sensors. */
function encounter(): EncounterState {
  let s = emptyEncounter(ENC, "Panopticon", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 8 })).state;
  for (const c of [mech({ ...SPOTTER, name: "Spotter", hostile: false }), mech({ ...BANDIT, name: "Bandit", hostile: true }), mech({ ...BRUTE, name: "Brute", hostile: true })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("pc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: SPOTTER.id })).state;
}

describe.skipIf(chrome === null)("Spotter 2's Panopticon prompts at End Turn (ll1-features 9.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([]),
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
  const lockedOn = (id: string) => serverState().combatants[id]!.statuses.some((s) => s.name === "Lock On");

  test("End Turn asks Lock On or Skip; Lock On then rings the two hostiles, and a click on Brute Locks it On", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    await endTurn(await openCommandMenu(gm, SPOTTER.id), { gone: false });

    // The first prompt: a choose in the prompt window.
    const modal = promptModal(gm);
    await modal.getByRole("button", { name: "Lock On (Panopticon, free)" }).waitFor({ timeout: 15000 });
    expect(await modal.getByRole("button", { name: "Skip" }).count()).toBe(1);
    await modal.getByRole("button", { name: "Lock On (Panopticon, free)" }).click();

    // The second: a board pick among the hostiles in Sensors and line of sight.
    await targetingBanner(gm).getByText("CLICK A RINGED UNIT · 2 UNITS").waitFor({ timeout: 15000 });
    await gm.waitForFunction(() => window.__combatBoardDebug!.getTargetRingIds().length === 2, { timeout: 8000 });
    expect((await gm.evaluate(() => window.__combatBoardDebug!.getTargetRingIds())).sort()).toEqual([BANDIT.id, BRUTE.id]);
    const p = await boardCellPoint(gm, BRUTE.at);
    await gm.mouse.click(p.x, p.y);

    await waitFor(() => lockedOn(BRUTE.id), "Brute is Locked On", { timeoutMs: 15000 });
    expect(lockedOn(BANDIT.id)).toBe(false);
    await waitFor(() => serverState().activation.turn.phase !== "acting", "the Spotter's turn ends", { timeoutMs: 15000 });
  }, 90000);
});
