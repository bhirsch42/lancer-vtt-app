/**
 * Flow — **steering a Trample in the browser** (`landing-zone-full-automation` Phase 3, Q3 (a)).
 *
 * A Trampler (the Cataphract, Core p.297) may pass through characters but its engine route never
 * does (Q2), so the crossing has to be chosen. While a Trampler is dragged, its trail follows the
 * pointer: each cell the pointer enters joins the trail, and a gap left by a fast pointer fills with
 * the route that crosses nobody. The drop sends the trail as the move's `path`, and every client
 * walks the committed path rather than recomputing the engine's route.
 *
 *   1. The GM drags the Prince (a tier-1 Cataphract, Trampling) cell by cell from (2,5) across the
 *      Armiger's token at (3,5) to (5,5). Mid-drag the ghost's callout reads `TRAMPLE: Armiger` and
 *      the Armiger is outlined. The drop halts for the Armiger's Unarmed Overwatch; the player
 *      declines, the held move resends with its path, and it tramples him for 2 kinetic. The player's client walks the
 *      Prince straight along row 5, through the Armiger: a client recomputing the Trampler's own
 *      route would bend round him.
 *   2. With an ally Berserker at (3,5), the GM jumps the pointer from (2,5) to (5,5) in one move.
 *      The trail's gap fills around the Berserker, nobody is hit, and the player's client watches
 *      the Prince's walk leave row 5.
 *
 * Board animation is on (`motion: true`): the player-side walk is sampled mid-tween.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { TRAMPLING_STATUS, applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, loginAsGm, loginAsPlayer, openCombat } from "./steps";

const chrome = resolveChrome();
const CELL = 40;
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC_THROUGH = "trample-through";
const ENC_AROUND = "trample-around";
const PRINCE = "prince";
const FROM = { x: 2, y: 5 };
const OVER = { x: 3, y: 5 };
const TO = { x: 5, y: 5 };
const ARMIGER_HP = 20;

function npcCompendium() {
  return loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
}

function withNpc(s: EncounterState, args: { id: string; name: string; label: string; at: { x: number; y: number } }): EncounterState {
  const compendium = npcCompendium();
  const option = npcDeployOptions(compendium).find((o) => o.name === args.name);
  if (!option) throw new Error(`fixture drift: no NPC class "${args.name}" in the v3 fixture`);
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: args.id });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, { ...d.value, combatant: { ...d.value.combatant, name: args.label } })).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: args.id, to: squareCell(args.at.x, args.at.y) })).state;
}

/** The player's unit in the Prince's way: no weapons, so it offers no Overwatch. */
function armiger(): Combatant {
  return {
    id: "armiger",
    kind: "npc",
    name: "Armiger",
    base: { allegiance: "pc", maxHp: ARMIGER_HP, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: ARMIGER_HP, heat: 0 },
    statuses: [],
    pos: squareCell(OVER.x, OVER.y),
    controllerSlotId: PLAYER_SLOT,
  };
}

/**
 * A 16×10 board with the Prince at (2,5), mid-turn and Trampling (the marker its turn start
 * grants; seeded here because the reducer alone runs no turn-start trigger), and `blocker` in its way.
 */
function encounter(id: string, blocker: (s: EncounterState) => EncounterState): EncounterState {
  let s = emptyEncounter(id, id, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = withNpc(s, { id: PRINCE, name: "Cataphract", label: "Prince", at: FROM });
  s = blocker(s);
  const prince = s.combatants[PRINCE]!;
  s = { ...s, combatants: { ...s.combatants, [PRINCE]: { ...prince, statuses: [...prince.statuses, { name: TRAMPLING_STATUS, expiry: { kind: "until_removed" } }] } } };
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: PRINCE })).state;
}

describe.skipIf(chrome === null)("a Trampler's drag trail follows the pointer (landing-zone-full-automation 3.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ENC_THROUGH]: { snapshot: { state: encounter(ENC_THROUGH, (s) => unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: armiger() })).state) } },
        [ENC_AROUND]: { snapshot: { state: encounter(ENC_AROUND, (s) => withNpc(s, { id: "berserker", name: "Berserker", label: "Berserker", at: OVER })) } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      motion: true,
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const serverState = (enc: string): EncounterState => stack.world.resolveEncounter(enc).state;

  /** Open `enc` on a GM page and a player page, both with the board debug bridge. */
  async function openBoth(enc: string): Promise<{ gm: Page; player: Page }> {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: enc } }, "gm");
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 900 });
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: enc, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: enc, boardDebug: true });
    return { gm, player };
  }

  /** Record the Prince's rendered position on `page` every 5 ms until {@link stopSampling}. */
  async function startSampling(page: Page): Promise<void> {
    await page.evaluate((id) => {
      const w = window as unknown as { __princeSamples: { x: number; y: number }[]; __princeTimer: number };
      w.__princeSamples = [];
      w.__princeTimer = window.setInterval(() => {
        const p = window.__combatBoardDebug?.getTokenPos(id);
        if (p) w.__princeSamples.push({ x: p.x, y: p.y });
      }, 5);
    }, PRINCE);
  }

  async function stopSampling(page: Page): Promise<{ x: number; y: number }[]> {
    return page.evaluate(() => {
      const w = window as unknown as { __princeSamples: { x: number; y: number }[]; __princeTimer: number };
      window.clearInterval(w.__princeTimer);
      return w.__princeSamples;
    });
  }

  /** Wait until `page` renders the Prince at rest on `cell`. */
  async function princeRestsAt(page: Page, cell: { x: number; y: number }, label: string): Promise<void> {
    await waitFor(
      async () => {
        const p = await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, PRINCE);
        return p !== null && p.x === cell.x * CELL && p.y === cell.y * CELL;
      },
      label,
      { timeoutMs: 10000 },
    );
  }

  test("a drag across the Armiger names him, tramples him for 2, and the player's client walks the chosen line", async () => {
    const { gm, player } = await openBoth(ENC_THROUGH);
    await princeRestsAt(player, FROM, "player sees the Prince at (2,5)");

    const start = await boardCellPoint(gm, FROM);
    await gm.mouse.move(start.x, start.y);
    await gm.mouse.down();
    for (const x of [3, 4, 5]) {
      const p = await boardCellPoint(gm, { x, y: FROM.y });
      await gm.mouse.move(p.x, p.y, { steps: 4 });
    }

    // Mid-drag: the chip on the trail's callout, and the Armiger outlined.
    const trampleRow = gm.locator('[data-testid="ghost-drag-callout-row"][data-kind="trample"]');
    await trampleRow.waitFor({ timeout: 8000 });
    expect(await trampleRow.innerText()).toBe("TRAMPLE: Armiger");
    expect(await gm.evaluate(() => window.__combatBoardDebug?.getTargetRingIds() ?? [])).toEqual(["armiger"]);
    expect(await gm.evaluate(() => window.__combatBoardDebug?.getMovePathRefused() ?? true)).toBe(false);

    await startSampling(player);
    await gm.mouse.up();
    // The Armiger stands in the Prince's Threat, so its player is offered an Unarmed Overwatch first;
    // the decline resends the held move, path and all.
    await player.getByRole("button", { name: "Decline", exact: true }).first().click({ timeout: 10000 });

    await waitFor(() => serverState(ENC_THROUGH).combatants.armiger?.current.hp === ARMIGER_HP - 2, "the drop tramples the Armiger for 2 kinetic");
    const prince = serverState(ENC_THROUGH).combatants[PRINCE]!;
    expect(prince.pos).toMatchObject(TO);
    await princeRestsAt(player, TO, "player's walk ends at (5,5)");
    const samples = await stopSampling(player);

    // The walk was sampled mid-tween, and never left row 5: the committed path, not a bend round the Armiger.
    expect(samples.some((p) => p.x > FROM.x * CELL && p.x < TO.x * CELL)).toBe(true);
    expect(samples.filter((p) => p.y !== FROM.y * CELL)).toEqual([]);
    expect(await gm.evaluate(() => window.__combatBoardDebug?.getTargetRingIds() ?? [])).toEqual([]);
  }, 60000);

  test("a fast drag past an ally fills the gap around him; nobody is hit and the player's client watches the bend", async () => {
    const { gm, player } = await openBoth(ENC_AROUND);
    await princeRestsAt(player, FROM, "player sees the Prince at (2,5)");
    const berserkerHp = serverState(ENC_AROUND).combatants.berserker!.current.hp;

    const start = await boardCellPoint(gm, FROM);
    const end = await boardCellPoint(gm, TO);
    await gm.mouse.move(start.x, start.y);
    await gm.mouse.down();
    await gm.mouse.move(start.x + 6, start.y + 3); // the drag starts; the pointer is still on (2,5)
    await gm.mouse.move(end.x, end.y); // one jump to (5,5): the trail's gap

    await gm.locator('[data-testid="ghost-drag-callout-row"][data-kind="moves_left"]').waitFor({ timeout: 8000 });
    expect(await gm.locator('[data-testid="ghost-drag-callout-row"][data-kind="trample"]').count()).toBe(0);

    await startSampling(player);
    await gm.mouse.up();

    await waitFor(() => {
      const pos = serverState(ENC_AROUND).combatants[PRINCE]!.pos;
      return pos?.grid === "square" && pos.x === TO.x && pos.y === TO.y;
    }, "the Prince lands on (5,5)");
    await princeRestsAt(player, TO, "player's walk ends at (5,5)");
    const samples = await stopSampling(player);
    expect(serverState(ENC_AROUND).combatants.berserker!.current.hp).toBe(berserkerHp);
    expect(samples.some((p) => p.y !== FROM.y * CELL)).toBe(true);
  }, 60000);
});
