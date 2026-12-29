/**
 * Flow — **an NPC multi-attack weapon from the command menu** (`npc-gaps` 1.3). A tier-3 Goliath off
 * the purchased v3 NPC pack fields the Drum Shotgun, Core p.299: "[rules text omitted]
 *
 * ."
 *
 * The GM opens the Goliath's menu, Attack → Skirmish → the Drum Shotgun's mount, and clicks targets:
 *   1. The first click resolves an attack, opens the lock, and targeting stays on with the shotgun
 *      re-armed, its fire-card row reading "Attack 2 of 3".
 *   2. The second click, at the same unit, is a free continuation (the action budget is unchanged).
 *   3. The third click, at the other unit, closes the lock, and targeting mode ends.
 * The server's state carries every step: three attack rolls, one Quick action, 10 damage on the
 * first unit and 5 on the second.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commandMenu, firePanel, loginAsGm, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC = "npc-multi-attack";
const GOLIATH = { id: "gol", at: { x: 2, y: 4 } };
const ONE = { id: "one", name: "First Mark", at: { x: 6, y: 4 } };
const TWO = { id: "two", name: "Second Mark", at: { x: 6, y: 6 } };
const HP = 30;

/** d20 15 hits Evasion 8 (+6 at T3). The NPC's damage is flat, so no other dice. */
const DICE = [15, 15, 15, 15];

/** A PC-side target: npc-kind, so a hit halts on no Brace offer. */
function mark(args: { id: string; name: string; at: { x: number; y: number } }): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.name,
    base: { allegiance: "pc", maxHp: HP, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: HP, heat: 0 },
    statuses: [],
    pos: squareCell(args.at.x, args.at.y),
  };
}

function encounter(): EncounterState {
  let s = emptyEncounter(ENC, "NPC Multi-Attack", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Goliath");
  if (!option) throw new Error("fixture drift: no Goliath in the v3 fixture");
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 3, compendium, combatantId: GOLIATH.id, optionalFeatureIds: [] });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: GOLIATH.id, to: { grid: "square", ...GOLIATH.at } })).state;
  for (const m of [ONE, TWO]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mark(m) })).state;
  return unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — a T3 Drum Shotgun makes three attacks in one Skirmish (npc-gaps 1.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([...DICE]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const hpOf = (id: string) => serverState().combatants[id]!.current.hp;
  const fired = () => activeAttack(serverState().activation)?.weapons.length ?? 0;
  const actionsLeft = () => {
    const turn = serverState().activation.turn;
    return turn.phase === "acting" ? turn.budget.actions : -1;
  };

  async function clickUnit(page: Page, at: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, at);
    await page.mouse.click(p.x, p.y);
  }

  test("three clicks, three attacks, one Quick action; targeting ends on the third", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    await clickUnit(gm, GOLIATH.at);
    await commandMenu(gm, GOLIATH.id).waitFor({ timeout: 15000 });
    await menuAction(gm, GOLIATH.id, ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const shotgun = firePanel(gm).locator(".tcm-row.is-weapon").first();
    expect(((await shotgun.locator(".tcm-sub").textContent()) ?? "")).toContain("Attack 1 of 3");

    // (1) The first attack: the lock opens, one Quick action spent, the shotgun is re-armed for attack 2.
    await clickUnit(gm, ONE.at);
    await waitFor(() => fired() === 1, "the first attack opens the lock", { timeoutMs: 15000 });
    const actionsAfterFirst = actionsLeft();
    expect(hpOf(ONE.id)).toBe(HP - 5);
    await waitFor(async () => ((await shotgun.locator(".tcm-sub").textContent().catch(() => "")) ?? "").includes("Attack 2 of 3"), "the shotgun re-arms for its second attack", { timeoutMs: 8000 });
    await waitFor(async () => (await shotgun.getAttribute("class").catch(() => ""))?.includes("is-selected") ?? false, "the shotgun is armed again", { timeoutMs: 8000 });
    expect(await targetingBanner(gm).count()).toBe(1);

    // (2) The second attack, at the same unit: a free continuation.
    await clickUnit(gm, ONE.at);
    await waitFor(() => fired() === 2, "the second attack lands on the lock", { timeoutMs: 15000 });
    expect(actionsLeft()).toBe(actionsAfterFirst);
    expect(hpOf(ONE.id)).toBe(HP - 10);
    await waitFor(async () => ((await shotgun.locator(".tcm-sub").textContent().catch(() => "")) ?? "").includes("Attack 3 of 3"), "the shotgun re-arms for its third attack", { timeoutMs: 8000 });

    // (3) The third attack, at the other unit: the lock closes and targeting mode ends.
    await clickUnit(gm, TWO.at);
    await waitFor(() => hpOf(TWO.id) === HP - 5, "the third attack lands on the second unit", { timeoutMs: 15000 });
    expect(activeAttack(serverState().activation)).toBeNull();
    expect(actionsLeft()).toBe(actionsAfterFirst);
    await targetingBanner(gm).waitFor({ state: "detached", timeout: 8000 });

    await gm.close();
  }, 60000);
});
