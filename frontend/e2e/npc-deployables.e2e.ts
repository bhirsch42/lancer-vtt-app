/**
 * Flow — **NPC deployables and the honest GM marker** (`projects/npc-gaps.md` 1.2 and 1.7). Real
 * classes off the purchased v3 NPC pack and the shipped core-rulebook sidecar, one GM browser.
 *
 *   1. **Razor Swarms reads.** The Hive's sheet shows the Razor Swarms row with no GM marker (it is
 *      authored), and expanding it prints the deployable's own rule text, which only `deployables[]`
 *      carries.
 *   2. **Weapons carry the marker.** A Berserker fielding the Harpoon Cannon: its row carries the GM
 *      marker (the on-hit pull is unautomated); the Chain Axe's (its crit is authored) does not.
 *   3. **Razor Swarms deploys.** From the Hive's command menu the Razor Swarm row arms a board pick;
 *      a click within Sensors lands a swarm drone with its Blast 1 aura in server state, and the
 *      Hive's frozen Recharge 4+ affordance reads discharged.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, weaponInstanceKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, closeUnitSheet, loginAsGm, menuAction, openCombat, openUnitSheet, targetingBanner } from "./steps";

const chrome = resolveChrome();
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC = "npc-deployables";
const HIVE = { id: "hive", at: { x: 3, y: 5 } };
const ZERK = { id: "zerk", at: { x: 12, y: 2 } };
const SWARM_AT = { x: 6, y: 5 };
const RAZOR = "npcf_razor_swarms_hive";

function compendium() {
  return loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
}

function withNpc(s: EncounterState, args: { id: string; name: string; at: { x: number; y: number }; optional?: string[] }): EncounterState {
  const comp = compendium();
  const option = npcDeployOptions(comp).find((o) => o.name === args.name);
  if (!option) throw new Error(`fixture drift: no NPC class "${args.name}" in the v3 fixture`);
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium: comp, combatantId: args.id, optionalFeatureIds: args.optional ?? [] });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: args.id, to: { grid: "square", ...args.at } })).state;
}

function encounter(): EncounterState {
  let s = emptyEncounter(ENC, "NPC Deployables", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = withNpc(s, { id: HIVE.id, name: "Hive", at: HIVE.at });
  s = withNpc(s, { id: ZERK.id, name: "Berserker", at: ZERK.at, optional: ["npcf_harpoon_cannon_berserker"] });
  return unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — NPC deployables and the honest GM marker (npc-gaps 1.2, 1.7)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([]),
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;

  async function gmPage(): Promise<Page> {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });
    return gm;
  }

  test("the sheets: Razor Swarms prints its deployable's text unmarked; the Harpoon Cannon is marked and the Chain Axe is not", async () => {
    const gm = await gmPage();

    const hiveSheet = await openUnitSheet(gm, HIVE.id);
    const razor = hiveSheet.locator(`.unit-sheet-lrow[data-row="${RAZOR}"]`);
    await razor.waitFor({ timeout: 15000 });
    // The marker reads the world overlay the page fetched; wait for it to land on a marked row first.
    const zerkWeapons = serverState().combatants[ZERK.id]!.base.weapons!;
    await razor.locator(".unit-sheet-lrow-head").click();
    await razor.locator(".unit-sheet-lrow-text").getByText(/Deploy a Blast 1 razor swarm in a free area within Sensors/).waitFor({ timeout: 8000 });
    await closeUnitSheet(gm);

    const zerkSheet = await openUnitSheet(gm, ZERK.id);
    const key = (id: string) => weaponInstanceKey(zerkWeapons.find((w) => w.id === id)!);
    const harpoon = zerkSheet.locator(`.unit-sheet-lrow[data-row="${key("npcf_harpoon_cannon_berserker")}"]`);
    const axe = zerkSheet.locator(`.unit-sheet-lrow[data-row="${key("npcf_chain_axe_berserker")}"]`);
    await harpoon.locator(".unit-sheet-lrow-gm").waitFor({ timeout: 15000 });
    // The window is open (the Harpoon Cannon's marker rendered off the same overlay), so the Chain
    // Axe's and Razor Swarms' absences mean something.
    expect(await axe.count()).toBe(1);
    expect(await axe.locator(".unit-sheet-lrow-gm").count()).toBe(0);
    await closeUnitSheet(gm);
    const again = await openUnitSheet(gm, HIVE.id);
    await again.locator(`.unit-sheet-lrow[data-row="${RAZOR}"]`).waitFor({ timeout: 8000 });
    expect(await again.locator(`.unit-sheet-lrow[data-row="${RAZOR}"] .unit-sheet-lrow-gm`).count()).toBe(0);
    await closeUnitSheet(gm);
  });

  test("the Hive deploys a razor swarm from its command menu: a board pick lands the drone and discharges Razor Swarms", async () => {
    const gm = await gmPage();
    await menuAction(gm, HIVE.id, ["Features", `${RAZOR}:0`]);
    await targetingBanner(gm).waitFor({ timeout: 8000 });
    const p = await boardCellPoint(gm, SWARM_AT);
    await gm.mouse.click(p.x, p.y);
    const swarmId = "hive:razor_swarm:0:0";
    await waitFor(() => serverState().combatants[swarmId]?.pos != null, "the razor swarm lands", { timeoutMs: 15000 });
    const swarm: Combatant = serverState().combatants[swarmId]!;
    expect(swarm.pos).toEqual(squareCell(SWARM_AT.x, SWARM_AT.y));
    expect(swarm.auraProfile).toEqual({ radius: 1, facets: ["ally_soft_cover"] });
    expect(serverState().combatants[HIVE.id]!.current.affordanceState?.[`${RAZOR}:0`]?.discharged).toBe(true);
  });
});
