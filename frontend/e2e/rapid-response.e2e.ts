/**
 * Flow — **Rapid Response reaches the GM's table** (`npc-gaps` 1.1). A player drags their mech in
 * the line of sight of a real v3 Ace that picked Rapid Response ("an enemy character in line of
 * sight moves: you may Boost"):
 *
 *   - the player's move holds (one paused notice on the player's client), and the GM's client gets the Ace's reaction offer (Use / Decline),
 *     though the move was the player's (the observed-move window, `observedMove.ts`);
 *   - Use commits the player's move, then asks the GM where the Ace's Boost lands, on the board;
 *   - one click runs the Boost as the Ace's own move (`refereeMove`'s reaction Boost).
 *
 * The engine tier (eligibility: line of sight along the route, hostility, 1/round) is
 * `packs/core-rulebook/entries/npcs/rapid-response.test.ts`; this flow proves the browser path.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, loginAsGm, loginAsPlayer, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENC = "rapid-response";
const ACE = { id: "ace", at: { x: 1, y: 3 } };
const MOVER = { id: "mover", from: { x: 7, y: 3 }, to: { x: 7, y: 5 } };
const ACE_LANDS = { x: 1, y: 5 };

function mover(): Combatant {
  return {
    id: MOVER.id,
    kind: "mech",
    name: "Mover",
    pos: squareCell(MOVER.from.x, MOVER.from.y),
    controllerSlotId: PLAYER_SLOT,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A 12×8 board: the Ace (Rapid Response picked, fully disclosed) watching the player's mech, the mover's turn open. */
function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Ace");
  if (!option) throw new Error('fixture drift: no NPC class "Ace" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: ACE.id, optionalFeatureIds: ["npcf_rapid_response_ace"] });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(ENC, "Rapid Response", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 8 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Shai", disclosure: "full" } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: ACE.id, to: squareCell(ACE.at.x, ACE.at.y) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover() })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MOVER.id })).state;
}

describe.skipIf(chrome === null)("Rapid Response: the GM is offered the Ace's Boost when a hostile in sight moves (npc-gaps 1.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');
  const at = (id: string) => JSON.stringify(serverState().combatants[id]!.pos);

  test("the player's move halts on the GM's Rapid Response offer; Use, then a board click lands the Ace's Boost", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1000 });
    await gm.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    // The player drags their mech two spaces, in the Ace's line of sight.
    const from = await boardCellPoint(player, MOVER.from);
    const to = await boardCellPoint(player, MOVER.to);
    await player.mouse.move(from.x, from.y);
    await player.mouse.down();
    await player.mouse.move(from.x, (from.y + to.y) / 2, { steps: 4 });
    await player.mouse.move(to.x, to.y, { steps: 4 });
    await player.mouse.up();

    // The GM gets the Ace's offer; the player's move is held, not applied.
    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).innerText()).toContain("Rapid Response");
    expect(await promptModal(gm).getByRole("button", { name: "Decline" }).count()).toBe(1);
    // The player's one signal is the table's paused notice (no second "waiting on" banner).
    await player.locator(".combat-tablepaused").waitFor({ timeout: 15000 });
    expect(await player.locator(".combat-reactwait").count()).toBe(1);
    expect(at(MOVER.id)).toBe(JSON.stringify(squareCell(MOVER.from.x, MOVER.from.y)));

    // Use: the player's move commits and the Ace's reaction is spent; the Boost's landing is then
    // a board pick on the GM's client.
    await promptModal(gm).getByRole("button", { name: "Use", exact: true }).click();
    await waitFor(() => at(MOVER.id) === JSON.stringify(squareCell(MOVER.to.x, MOVER.to.y)), "the player's move lands", { timeoutMs: 15000 });
    expect(serverState().activation.reactionSlot[ACE.id]).toBe(0);
    await targetingBanner(gm).getByText(/CLICK A HIGHLIGHTED SPACE/).waitFor({ timeout: 15000 });
    const land = await boardCellPoint(gm, ACE_LANDS);
    await gm.mouse.click(land.x, land.y);

    // The Boost runs as the Ace's own move.
    await waitFor(() => at(ACE.id) === JSON.stringify(squareCell(ACE_LANDS.x, ACE_LANDS.y)), "the Ace's Boost lands", { timeoutMs: 15000 });
    expect(serverState().combatants[ACE.id]!.statuses.map((s) => s.name)).not.toContain("Reaction Boost");
    await targetingBanner(gm).waitFor({ state: "detached", timeout: 8000 });
  }, 90000);
});
