/**
 * Flow — **Impale pauses for Overwatch** (`landing-zone-full-automation` Phase 4, Q7).
 *
 * Impale (Cataphract, Core p.297) has no "ignoring reactions" clause, and the Cataphract "still
 * provoke[s] reactions when [it] move[s]". So once the GM aims Impale, the activation halts before
 * the walk on the Overwatch offer a move from the Cataphract's start cell would raise, and nothing
 * commits until the watcher answers.
 *
 * Two clients: the GM drives the Prince (a tier-1 Cataphract) from the command menu, and the player
 * controls Little Red Bus, whose Shotgun (Threat 3) covers the Prince's start cell 2 spaces away.
 *
 *   1. Take: the player's client shows Take Overwatch / Decline while the Prince stands still. Take
 *      opens the Overwatch chooser fixed on the Prince; FIRE hits him on his start cell, and only
 *      then does Impale walk him to (13,5).
 *   2. Decline: Impale walks at once, and nobody shoots.
 *
 * Dice: the shot draws a to-hit d20 (19, a hit) and the Shotgun's 1d6 (4). Impale's walk ends beside
 * nobody, so it draws nothing.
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
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, loginAsGm, loginAsPlayer, menuAction, openCombat } from "./steps";

const chrome = resolveChrome();
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC_TAKE = "impale-take";
const ENC_DECLINE = "impale-decline";
const PRINCE = { id: "prince", at: { x: 5, y: 5 } };
const LRB = { id: "lrb", name: "Little Red Bus", at: { x: 5, y: 3 } };
const TOWARD = { x: 13, y: 5 };

/** Little Red Bus: the player's unit, a Shotgun (Threat 3) on a PC-side stat block. */
function littleRedBus(): Combatant {
  return {
    id: LRB.id,
    kind: "npc",
    name: LRB.name,
    base: {
      allegiance: "pc",
      maxHp: 20,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      saveTarget: 10,
      weapons: [{ id: "mw_shotgun", name: "Shotgun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(LRB.at.x, LRB.at.y),
    controllerSlotId: PLAYER_SLOT,
  };
}

/** A 16×10 board: the Prince at (5,5) mid-turn, Little Red Bus 2 above him. */
function encounter(id: string): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Cataphract");
  if (!option) throw new Error('fixture drift: no NPC class "Cataphract" in the v3 fixture');
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: PRINCE.id });
  if (!d.ok) throw new Error(d.error);
  let s = emptyEncounter(id, id, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: "Prince" } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: PRINCE.id, to: squareCell(PRINCE.at.x, PRINCE.at.y) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: littleRedBus() })).state;
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: PRINCE.id })).state;
}

function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("Impale halts for the Overwatch its walk provokes (landing-zone-full-automation 4.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENC_TAKE]: { snapshot: { state: encounter(ENC_TAKE) } },
        [ENC_DECLINE]: { snapshot: { state: encounter(ENC_DECLINE) } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([19, 4]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const prince = (enc: string) => stack.world.resolveEncounter(enc).state.combatants[PRINCE.id]!;

  /** Both clients on `enc`; the GM aims Impale toward (13,5), and the player is offered Overwatch. */
  async function impaleOffered(enc: string): Promise<{ gm: Page; player: Page }> {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: enc } }, "gm");
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 900 });
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: enc, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: enc, boardDebug: true });

    await menuAction(gm, PRINCE.id, ["Features", "Impale"]);
    await promptModal(gm).locator(".pm-direction-hint").waitFor({ timeout: 15000 });
    const p = await boardCellPoint(gm, TOWARD);
    await gm.mouse.click(p.x, p.y);

    await promptModal(player).getByRole("button", { name: "Take Overwatch" }).waitFor({ timeout: 15000 });
    expect(await promptModal(player).getByRole("button", { name: "Decline" }).count()).toBe(1);
    expect(prince(enc).pos).toEqual(squareCell(PRINCE.at.x, PRINCE.at.y));
    return { gm, player };
  }

  test("take: the Shotgun hits the Prince on his start cell, then Impale walks him", async () => {
    const { player } = await impaleOffered(ENC_TAKE);
    const hp = prince(ENC_TAKE).current.hp;

    await promptModal(player).getByRole("button", { name: "Take Overwatch" }).click();
    const fire = player.locator(".skirmish-hud").getByRole("button", { name: "fire overwatch at Prince" });
    await fire.waitFor({ timeout: 15000 });
    await fire.click();

    await waitFor(() => prince(ENC_TAKE).current.hp < hp, "the Overwatch shot lands on the Prince", { timeoutMs: 15000 });
    await waitFor(() => {
      const pos = prince(ENC_TAKE).pos;
      return pos?.grid === "square" && pos.x === TOWARD.x && pos.y === TOWARD.y;
    }, "Impale walks the Prince to (13,5) after the shot", { timeoutMs: 15000 });
    expect(prince(ENC_TAKE).current.affordanceState?.["npcf_impale_cataphract:0"]?.discharged).toBe(true);
    await promptModal(player).waitFor({ state: "detached", timeout: 15000 });
  }, 90000);

  test("decline: Impale walks at once and nobody shoots", async () => {
    const { player } = await impaleOffered(ENC_DECLINE);
    const hp = prince(ENC_DECLINE).current.hp;

    await promptModal(player).getByRole("button", { name: "Decline" }).click();

    await waitFor(() => {
      const pos = prince(ENC_DECLINE).pos;
      return pos?.grid === "square" && pos.x === TOWARD.x && pos.y === TOWARD.y;
    }, "Impale walks the Prince to (13,5)", { timeoutMs: 15000 });
    expect(prince(ENC_DECLINE).current.hp).toBe(hp);
  }, 90000);
});
