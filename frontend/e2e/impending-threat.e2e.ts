/**
 * Flow — **Impending Threat interrupts a player's move** (`npc-gaps` 2.1, `moveInterrupts.ts`). A
 * player drags their mech 6 spaces from a real v3 Archer that picked Impending Threat:
 *
 *   - the GM is offered the interrupt before the mech moves (Use / Decline);
 *   - Use asks the PLAYER: give up the move, or continue and be attacked;
 *   - Continue asks the GM for the shot; "Take the shot" arms the Archer's reaction attack at the
 *     fixed mover, with the Light Machine Gun preselected although the mover is outside its Threat
 *     (the granted shot is Range-gated, `reactionShotGrant`), and FIRE resolves it;
 *   - the move then lands, and the Archer's reaction is spent on Impending Threat, not Overwatch;
 *   - the shot's COMMS card names Impending Threat (`about.reaction`/`about.item`, npc-gaps 2.17).
 *
 * The engine tier (give up, the reload, eligibility) is
 * `packs/core-rulebook/entries/npcs/impending-threat-archer.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commsColumn, loginAsGm, loginAsPlayer, openCombat, unitSheet } from "./steps";

const chrome = resolveChrome();

const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENC = "impending-threat";
const ARCHER = { id: "archer", at: { x: 1, y: 3 } };
const MOVER = { id: "mover", name: "Mover", from: { x: 7, y: 3 }, to: { x: 7, y: 5 } };

function mover(): Combatant {
  return {
    id: MOVER.id,
    kind: "mech",
    name: MOVER.name,
    pos: squareCell(MOVER.from.x, MOVER.from.y),
    controllerSlotId: PLAYER_SLOT,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A 12×8 board: the Archer (Impending Threat picked, fully disclosed) 6 spaces from the player's mech, the mover's turn open. */
function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Archer");
  if (!option) throw new Error('fixture drift: no NPC class "Archer" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: ARCHER.id, optionalFeatureIds: ["npcf_impending_threat_archer"] });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(ENC, "Impending Threat", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 8 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Archer", disclosure: "full" } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: ARCHER.id, to: squareCell(ARCHER.at.x, ARCHER.at.y) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover() })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MOVER.id })).state;
}

describe.skipIf(chrome === null)("Impending Threat: the mover chooses, the Archer shoots, the move lands (npc-gaps 2.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // The shot's d20 is a 1: a miss, so no Brace offer holds it.
      diceFor: () => scriptedDiceSource([1, 1, 1, 1]),
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');
  const at = (id: string) => JSON.stringify(serverState().combatants[id]!.pos);

  test("Use → the player continues → the GM takes the shot → the move lands", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1000 });
    await gm.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });

    const from = await boardCellPoint(player, MOVER.from);
    const to = await boardCellPoint(player, MOVER.to);
    await player.mouse.move(from.x, from.y);
    await player.mouse.down();
    await player.mouse.move(from.x, (from.y + to.y) / 2, { steps: 4 });
    await player.mouse.move(to.x, to.y, { steps: 4 });
    await player.mouse.up();

    // The GM is offered the interrupt; nothing has moved.
    await promptModal(gm).getByRole("button", { name: "Use", exact: true }).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).innerText()).toContain("Impending Threat");
    expect(at(MOVER.id)).toBe(JSON.stringify(squareCell(MOVER.from.x, MOVER.from.y)));
    await promptModal(gm).getByRole("button", { name: "Use", exact: true }).click();

    // The player chooses.
    await promptModal(player).getByRole("button", { name: "Continue, be attacked" }).waitFor({ timeout: 15000 });
    expect(await promptModal(player).getByRole("button", { name: "Give up the move" }).count()).toBe(1);
    await promptModal(player).getByRole("button", { name: "Continue, be attacked" }).click();

    // The GM takes the shot: the Archer's chooser, the LMG preselected though the mover is 6 away.
    await promptModal(gm).getByRole("button", { name: "Take the shot" }).waitFor({ timeout: 15000 });
    expect(serverState().combatants[MOVER.id]!.statuses.map((s) => s.name)).toContain("Impending Threat Shot");
    const cardsBefore = await commsColumn(gm).locator(".comms-line-resolution").count();
    await promptModal(gm).getByRole("button", { name: "Take the shot" }).click();
    const hud = unitSheet(gm).locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });
    await hud.getByRole("button", { name: `fire overwatch at ${MOVER.name}` }).click();

    // The move lands; the reaction spent is Impending Threat's, and the shot marker is gone.
    await waitFor(() => at(MOVER.id) === JSON.stringify(squareCell(MOVER.to.x, MOVER.to.y)), "the held move lands after the shot", { timeoutMs: 15000 });
    const after = serverState();
    expect(after.activation.reactionUses[ARCHER.id]?.["npcf_impending_threat_archer"]).toBe(1);
    expect(after.activation.reactionUses[ARCHER.id]?.["overwatch"]).toBeUndefined();
    expect(after.combatants[MOVER.id]!.statuses.map((s) => s.name)).not.toContain("Impending Threat Shot");

    // The shot's COMMS card names the reaction (npc-gaps 2.17): its breakdown carries an IMPENDING THREAT row.
    const card = commsColumn(gm).locator(".comms-line-resolution").nth(cardsBefore);
    await card.locator(".ac-toggle").first().click();
    await waitFor(async () => /IMPENDING THREAT/.test(await card.innerText()), "the shot's card names Impending Threat", { timeoutMs: 10000 });
  }, 90000);
});
