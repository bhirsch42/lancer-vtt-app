/**
 * Flow — **an Elite Monstrosity rolls the Monstrosity Structure Damage table** (`npc-gaps` 1.5,
 * Core p.324). The v3 NPC pack's `tables.json` is ingested and Unique Physiology freezes its
 * table onto the Monstrosity, so a hit that takes it to 0 HP reads that table, not the mech one.
 *
 * The GM knocks a real v3 Elite Monstrosity (tier 1: 14 HP, Armor 1, 2 Structure) from full to 0
 * through the unit sheet's DAMAGE tray. The one structure die is scripted to 3: on the mech table
 * that is System Trauma, on the Monstrosity table it is **Powerful Hit — knocked PRONE**. The GM
 * sees it three ways: the map floats `STRUCTURE: POWERFUL HIT`, the COMMS result card names the
 * table and the row, and the board's authoritative state carries Prone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { gmTray, loginAsGm, openCombat, openResultCard, openUnitSheet } from "./steps";

const chrome = resolveChrome();

const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENC = "monstrosity-structure";
const MON = { id: "mon", at: { x: 4, y: 4 } };

function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Monstrosity");
  if (!option) throw new Error('fixture drift: no NPC class "Monstrosity" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: MON.id, templateIds: ["npct_elite"] });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(ENC, "Monstrosity", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 9 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Brute" } })).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: MON.id, to: squareCell(MON.at.x, MON.at.y) })).state;
}

describe.skipIf(chrome === null)("an Elite Monstrosity rolls the Monstrosity Structure Damage table (npc-gaps 1.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource(Array.from({ length: 8 }, () => 3)),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const mon = () => stack.world.resolveEncounter(ENC).state.combatants[MON.id]!;

  test("the GM's damage takes it to 0 HP and the board shows Powerful Hit: Prone", async () => {
    expect(mon().base.structureTable?.title).toBe("Monstrosity Structure Damage");
    expect(mon().current.structure).toBe(2);
    const toZero = mon().current.hp + mon().base.armor;

    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1600, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    const sheet = await openUnitSheet(gm, MON.id);
    const tray = await gmTray(sheet, "DAMAGE");
    await tray.getByLabel("damage amount").fill(String(toZero));
    const floatsBefore = await gm.evaluate(() => (window.__combatBoardDebug?.getFloatLog() ?? []).length);
    await tray.locator(".unit-sheet-damage-apply").click();

    await waitFor(() => mon().current.structure === 1, "the hit marks one structure on the server");
    expect(mon().statuses.map((s) => s.name)).toContain("Prone");
    expect(mon().current.hp).toBe(mon().base.maxHp);

    // The map: the table row floats over the Monstrosity.
    const floats = async () => (await gm.evaluate(() => (window.__combatBoardDebug?.getFloatLog() ?? []).map((f) => f.text))).slice(floatsBefore);
    await waitFor(async () => (await floats()).includes("STRUCTURE: POWERFUL HIT"), "the map floats the Monstrosity row", { timeoutMs: 20000 });
    expect(await floats()).not.toContain("STRUCTURE: SYSTEM TRAUMA");

    // COMMS: the result card names the table, the die and the row, then the Prone it applied.
    const card = await openResultCard(gm.locator(".comms-feed"), -1);
    const text = (await card.textContent()) ?? "";
    expect(text).toContain("Brute — Monstrosity Structure Damage");
    expect(text).toContain("→ Powerful Hit");
    expect(text).toContain("Prone");
    expect(text).not.toContain("System Trauma");
  }, 90000);
});
