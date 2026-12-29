/**
 * Flow — **Covering Fire at a cell along the path** (`landing-zone-full-automation` 5.2, Q5). RAW,
 * Core p.97: "You can make this attack at any point during their movement (e.g., waiting until they
 * exit cover)."
 *
 * Two clients: the GM drives the Assault, which carries Beakman's Covering Fire Mark; the player
 * controls Beakman, whose Anti-Materiel Rifle (Heavy, ranged, Ordnance) is the shot.
 *
 *   1. The GM drags the Assault (6,4) → (10,4). The player's offer shows Take the shot, Decline and
 *      one "Pick where along the path" button, never a button per cell.
 *   2. Pick puts the player's board in a cell pick; Esc backs out to the offer, and Pick again arms it.
 *   3. The player clicks (8,4). The Assault walks there and holds, on both clients.
 *   4. The player's "Shot taken — finish the move" arms the reaction chooser on the Assault with the
 *      AMR preselected (Ordnance may fire Covering Fire). FIRE hits the held Assault for half damage,
 *      and only then does it walk on to (10,4), the Mark cleared.
 *
 * Dice: the shot draws a to-hit d20 (12, a hit) and the AMR's 2d6 (3, 3 = 6, halved to 3).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, loginAsGm, loginAsPlayer, openCombat } from "./steps";

const chrome = resolveChrome();
/** The board's cell size in world px (`combatCells.ts`' `CELL`). */
const CELL = 40;

const ENC = "covering-fire-mid-move";
const ASSAULT = { id: "assault", name: "Assault", at: { x: 6, y: 4 } };
const BEAK = { id: "beak", name: "Beakman", at: { x: 9, y: 8 } };
const SPLIT = { x: 8, y: 4 };
const TO = { x: 10, y: 4 };
const HP = 20;

function unit(args: { id: string; name: string; at: { x: number; y: number }; allegiance: "pc" | "npc" }): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.name,
    base: { allegiance: args.allegiance, maxHp: HP, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: HP, heat: 0 },
    statuses: [],
    pos: squareCell(args.at.x, args.at.y),
  };
}

/** Beakman: the player's unit, with the Anti-Materiel Rifle as its only weapon. */
function beakman(): Combatant {
  const b = unit({ ...BEAK, allegiance: "pc" });
  return {
    ...b,
    controllerSlotId: PLAYER_SLOT,
    base: {
      ...b.base,
      weapons: [
        {
          id: "mw_anti_materiel_rifle",
          name: "Anti-Materiel Rifle",
          mount: "Heavy",
          ordnance: true,
          damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
          range: [{ kind: "range", val: 20 }],
          ap: true,
          overkill: false,
          reliable: 0,
        },
      ],
    },
  };
}

/** The Assault mid-turn, Impaired and marked by Beakman's Covering Fire. */
function assault(): Combatant {
  const until = { kind: "turn", edge: "start", who: "source" } as const;
  return {
    ...unit({ ...ASSAULT, allegiance: "npc" }),
    statuses: [
      { name: "Impaired", source: BEAK.id, expiry: until },
      { name: "Covering Fire Mark", source: BEAK.id, expiry: until },
    ],
  };
}

function encounter(): EncounterState {
  let s = emptyEncounter(ENC, ENC, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: assault() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: beakman() })).state;
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: ASSAULT.id })).state;
}

function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("Covering Fire lands at a cell along the path (landing-zone-full-automation 5.2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      diceFor: () => scriptedDiceSource([12, 3, 3]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const assaultAt = (cell: { x: number; y: number }) => {
    const pos = server().combatants[ASSAULT.id]?.pos;
    return pos?.grid === "square" && pos.x === cell.x && pos.y === cell.y;
  };

  /** Wait until `page` renders the Assault at rest on `cell`. */
  async function restsAt(page: Page, cell: { x: number; y: number }, label: string): Promise<void> {
    await waitFor(
      async () => {
        const p = await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, ASSAULT.id);
        return p !== null && p.x === cell.x * CELL && p.y === cell.y * CELL;
      },
      label,
      { timeoutMs: 10000 },
    );
  }

  test("the player picks (8,4): the Assault holds there, takes the AMR's halved shot, then walks on to (10,4)", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 900 });
    await gm.setViewportSize({ width: 2400, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });
    await restsAt(gm, ASSAULT.at, "GM sees the Assault at (6,4)");

    // 1. The GM drags the Assault along row 4 to (10,4).
    const start = await boardCellPoint(gm, ASSAULT.at);
    await gm.mouse.move(start.x, start.y);
    await gm.mouse.down();
    for (const x of [7, 8, 9, 10]) {
      const p = await boardCellPoint(gm, { x, y: ASSAULT.at.y });
      await gm.mouse.move(p.x, p.y, { steps: 4 });
    }
    await gm.mouse.up();

    const offer = promptModal(player);
    const pick = offer.getByRole("button", { name: "Pick where along the path" });
    await pick.waitFor({ timeout: 15000 });
    expect(await offer.getByRole("button", { name: "Take the shot", exact: true }).count()).toBe(1);
    expect(await offer.getByRole("button", { name: "Decline", exact: true }).count()).toBe(1);
    expect(await offer.getByRole("button", { name: /^Shoot at / }).count()).toBe(0);
    expect(assaultAt(ASSAULT.at)).toBe(true);

    // 2. Pick arms the board; Esc backs out to the offer.
    await pick.click();
    const banner = player.locator(".tcm-tgt-banner");
    await banner.waitFor({ timeout: 10000 });
    expect((await banner.innerText()).toLowerCase()).toContain("covering fire along assault's path");
    await offer.waitFor({ state: "detached", timeout: 10000 });
    await player.keyboard.press("Escape");
    await pick.waitFor({ timeout: 10000 });
    await banner.waitFor({ state: "detached", timeout: 10000 });

    // 3. Pick again: the path cells carry the shooter's sightlines (the board's cover read), and
    // nothing else does. Click (8,4): the Assault walks there and holds.
    await pick.click();
    await banner.waitFor({ timeout: 10000 });
    const coverAt = (key: string) => player.evaluate((k) => window.__combatBoardDebug?.getCoverAt(k) ?? null, key);
    await waitFor(async () => (await coverAt("8,4")) === "none", "the pick paints (8,4) with Beakman's sightline", { timeoutMs: 10000 });
    expect(await coverAt("10,4")).toBe("none");
    expect(await coverAt("6,4")).toBeNull(); // the start is "take the shot", not a pick
    expect(await coverAt("8,5")).toBeNull();
    const at = await boardCellPoint(player, SPLIT);
    await player.mouse.click(at.x, at.y);
    await waitFor(() => assaultAt(SPLIT), "the Assault holds at (8,4)", { timeoutMs: 15000 });
    expect(server().activation.splitMove).toMatchObject({ moverId: ASSAULT.id, shooterId: BEAK.id });
    await restsAt(gm, SPLIT, "GM watches the Assault stop at (8,4)");
    await restsAt(player, SPLIT, "the player sees it stop at (8,4)");

    // 4. The shot: the AMR is preselected and fires at the held Assault; then the move finishes.
    await offer.getByRole("button", { name: "Shot taken — finish the move" }).click({ timeout: 15000 });
    const fire = player.locator(".skirmish-hud").getByRole("button", { name: "fire overwatch at Assault" });
    await fire.waitFor({ timeout: 15000 });
    // The AMR is preselected and live: as Overwatch, Ordnance would grey it.
    const amr = player.locator(".skirmish-hud button", { hasText: "Anti-Materiel Rifle" });
    expect(await amr.getAttribute("aria-pressed")).toBe("true");
    expect(await amr.isDisabled()).toBe(false);
    await fire.click();

    await waitFor(() => server().combatants[ASSAULT.id]!.current.hp === HP - 3, "the AMR hits the held Assault for 3 (6, halved)", { timeoutMs: 15000 });
    await waitFor(() => assaultAt(TO), "the Assault walks on to (10,4) after the shot", { timeoutMs: 15000 });
    const done = server();
    expect(done.activation.splitMove).toBeUndefined();
    expect(done.activation.reactionUses[BEAK.id]).toEqual({ covering_fire: 1 });
    expect(done.combatants[ASSAULT.id]!.statuses.map((s) => s.name)).not.toContain("Covering Fire Mark");
    await restsAt(gm, TO, "GM watches the Assault walk on to (10,4)");
  }, 90000);
});
