/**
 * Flow — **a player's watcher takes Overwatch with only the weapons that reach**
 * (`overwatch-mid-move` 4.2). The engine half (the Charged Blade rejected "3 away … threat range
 * (1)", the Shotgun resolving) is `backend/src/overwatchDeclinePersistence.integration.test.ts`'s
 * 1.2 case, and the chooser's greying is unit-tested in `overwatchTake.render.test.tsx`. This flow
 * drives the same fixture through two real Chrome clients:
 *
 *   1. The GM drags an NPC Assault that starts exactly 3 from the player's Little Red Bus (Shotgun
 *      Threat 3, Charged Blade Threat 1). The PLAYER's client gets the offer, whose text names the
 *      distance and the one reaching weapon (3.1). The GM's own client, the mover's, shows the hold
 *      banner naming Little Red Bus as the decider (3.3).
 *   2. Take Overwatch opens Little Red Bus's sheet with the Overwatch chooser. The Shotgun
 *      is listed first and preselected; the Charged Blade is disabled, reads "OUT OF THREAT", and
 *      its title says "Threat 1, target is 3 away" (3.2).
 *   3. FIRE resolves the shot against the Assault while it is still at its start cell. The
 *      server's retained log is the witness: the `attack` resolution comes before the `move_token`
 *      that finally moves the Assault, and the Assault's HP drops by the scripted damage. Then the
 *      held move applies and the Assault ends at its destination.
 *
 * The mover is an NPC, and NPCs cannot Brace (`reactionRegistry.ts`), so the shot needs no second
 * cross-actor prompt. Dice: `[19, 6]` → d20 19 against Evasion 8 (a hit, not a crit), then d6 6 →
 * 6 kinetic damage with no armor.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, unitSheet } from "./steps";

const chrome = resolveChrome();
const ENC = "overwatch-take-reach";

const LRB = "lrb";
const LRB_NAME = "Little Red Bus";
const ASSAULT = "assault";
const ASSAULT_NAME = "Assault";

const LRB_AT = squareCell(2, 2);
/** Exactly 3 from Little Red Bus: inside the Shotgun's Threat 3, outside the Charged Blade's Threat 1. */
const ASSAULT_FROM = squareCell(5, 2);
const ASSAULT_TO = squareCell(8, 2);
const ASSAULT_HP = 20;
const SHOT_DAMAGE = 6;

const OFFER_TEXT = `${LRB_NAME} may fire Overwatch at ${ASSAULT_NAME} (3 away; Shotgun, Threat 3) before it moves — take the shot?`;

const SHOTGUN: WeaponProfile = {
  id: "shotgun",
  name: "Shotgun",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};
const CHARGED_BLADE: WeaponProfile = {
  id: "charged_blade",
  name: "Charged Blade",
  damage: { count: 1, sides: 3, bonus: 0, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};
const SWORD: WeaponProfile = {
  id: "sword",
  name: "Carbon Fiber Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 2 }],
};

/**
 * The player's watcher. The Charged Blade is listed FIRST in the loadout on purpose: the chooser
 * must reorder it below the Shotgun, so "the reaching card is first" can't pass on loadout order.
 */
function littleRedBus(): Combatant {
  return {
    id: LRB,
    kind: "mech",
    name: LRB_NAME,
    pos: LRB_AT,
    controllerSlotId: PLAYER_SLOT,
    base: {
      maxHp: 30,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 6,
      size: 1,
      attackBonus: 0,
      allegiance: "pc",
      maxStructure: 4,
      maxStress: 4,
      weapons: [CHARGED_BLADE, SHOTGUN],
    },
    current: { hp: 30, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** The GM's NPC mover. `disclosure: "full"` keeps the player's projection from masking it. */
function assault(): Combatant {
  return {
    id: ASSAULT,
    kind: "npc",
    name: ASSAULT_NAME,
    pos: ASSAULT_FROM,
    disclosure: "full",
    base: {
      maxHp: ASSAULT_HP,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "npc",
      maxStructure: 1,
      maxStress: 1,
      weapons: [SWORD],
    },
    current: { hp: ASSAULT_HP, heat: 0, structure: 1, stress: 1 },
    statuses: [],
  };
}

/** Little Red Bus has already acted this round, so it is the Assault's turn (the 1.2 fixture). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Overwatch Reach", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 6 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: littleRedBus() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: assault() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: LRB })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: LRB })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: ASSAULT })).state;
  return s;
}

const serverState = (stack: Stack): EncounterState => stack.world.resolveEncounter(ENC).state;

function assaultAt(stack: Stack, cell: Cell): boolean {
  const pos = serverState(stack).combatants[ASSAULT]?.pos;
  return !!pos && "x" in pos && "x" in cell && pos.x === cell.x && pos.y === cell.y;
}

/** A cell's centre in page pixels once the camera has settled (see `overwatch-decline-holds.e2e.ts`). */
async function cellPoint(page: Page, cell: Cell): Promise<{ x: number; y: number }> {
  if (!("x" in cell)) throw new Error("square cell expected");
  const key = `${cell.x},${cell.y}`;
  type Point = { x: number; y: number };
  const seen: { last: Point | null; stable: Point | null } = { last: null, stable: null };
  await waitFor(
    async () => {
      const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, key);
      if (p && seen.last && p.x === seen.last.x && p.y === seen.last.y) seen.stable = p;
      seen.last = p;
      return seen.stable !== null;
    },
    `a settled screen position for cell ${key}`,
  );
  const canvas = await page.locator(".combat-stage-wrap canvas").first().boundingBox();
  if (!canvas || !seen.stable) throw new Error("no canvas bounding box");
  return { x: canvas.x + seen.stable.x, y: canvas.y + seen.stable.y };
}

async function drag(page: Page, from: Cell, to: Cell): Promise<void> {
  const a = await cellPoint(page, from);
  const b = await cellPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

describe.skipIf(chrome === null)("a player's watcher takes Overwatch with only the weapons that reach (overwatch-mid-move 4.2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: () => scriptedDiceSource([19, 6]),
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("out-of-threat weapons are greyed, the reaching one is preselected, and the shot lands before the Assault leaves its start cell", async () => {
    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 2400, height: 1100 }); // wide: no panel over the Assault's token.

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true, settleMs: 0 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true, settleMs: 0 });

    const logBefore = stack.world.resolveEncounter(ENC).retainedLog().length;

    // 1. The GM moves the Assault, starting inside the Shotgun's Threat.
    await drag(gm, ASSAULT_FROM, ASSAULT_TO);

    // The offer reaches the player, naming the distance and the one weapon that reaches.
    await promptModal(player).waitFor({ timeout: 15000 });
    expect(await promptModal(player).locator(".pm-prompt").innerText()).toBe(OFFER_TEXT);
    expect(assaultAt(stack, ASSAULT_FROM)).toBe(true);
    // The GM is the mover's client: its hold banner names the decider.
    const gmDecider = gm.locator(".combat-reactwait:not(.combat-tablepaused) .combat-reactwait-decider");
    await waitFor(
      async () => (await gmDecider.allInnerTexts()).includes(`${LRB_NAME} threatens your start square`),
      "the GM's hold banner naming Little Red Bus as the decider",
    );

    // 2. Take it: the Overwatch chooser opens on Little Red Bus's sheet.
    await promptModal(player).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(player); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    expect(await hud.locator(".skirmish-hud-title").innerText()).toContain("OVERWATCH");

    const cards = hud.locator(".skirmish-hud-wpn");
    await waitFor(async () => (await cards.count()) === 2, "both weapon cards rendering");
    // Reaching card first, despite the loadout listing the Charged Blade first.
    expect(await cards.nth(0).locator(".skirmish-hud-wpn-name").innerText()).toBe("Shotgun");
    expect(await cards.nth(1).locator(".skirmish-hud-wpn-name").innerText()).toBe("Charged Blade");

    const shotgun = cards.filter({ hasText: "Shotgun" });
    const blade = cards.filter({ hasText: "Charged Blade" });
    // The only weapon that reaches is preselected and live.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });
    expect(await shotgun.getAttribute("aria-pressed")).toBe("true");
    expect(await shotgun.isDisabled()).toBe(false);
    // The one that doesn't is greyed with the reason.
    expect(await blade.isDisabled()).toBe(true);
    expect(await blade.getAttribute("aria-pressed")).toBe("false");
    expect(await blade.locator(".skirmish-hud-wpn-dmg").innerText()).toBe("OUT OF THREAT");
    expect(await blade.getAttribute("title")).toBe("Threat 1, target is 3 away");
    expect(await shotgun.locator(".skirmish-hud-wpn-dmg").innerText()).not.toBe("OUT OF THREAT");

    // 3. Fire at the fixed target. The Assault has not moved yet.
    expect(assaultAt(stack, ASSAULT_FROM)).toBe(true);
    const fire = hud.getByRole("button", { name: `fire overwatch at ${ASSAULT_NAME}` });
    await fire.waitFor({ timeout: 5000 });
    await fire.click();

    await promptModal(player).waitFor({ state: "detached", timeout: 15000 });
    await hud.waitFor({ state: "detached", timeout: 15000 });

    // The held move re-gathers and applies once the take is re-submitted.
    await waitFor(() => assaultAt(stack, ASSAULT_TO), "the Assault's held move applying after the shot", { timeoutMs: 15000 });
    const after = serverState(stack);
    expect(after.combatants[ASSAULT]!.current.hp).toBe(ASSAULT_HP - SHOT_DAMAGE);
    expect(after.activation.reactionUses[LRB]?.["overwatch"]).toBe(1);

    // The shot landed while the Assault was still at its start cell: in the retained log, the
    // attack resolution comes before the move_token, and nothing moved it before the attack.
    const added = stack.world.resolveEncounter(ENC).retainedLog().slice(logBefore);
    const attackAt = added.findIndex((e) => e.tier === "resolution" && e.kind === "attack");
    const moveAt = added.findIndex((e) => e.kind === "move_token");
    expect({ attackAt: attackAt >= 0, moveAt: moveAt >= 0 }).toEqual({ attackAt: true, moveAt: true });
    expect(attackAt).toBeLessThan(moveAt);
    expect(added.slice(0, attackAt).map((e) => e.kind)).not.toContain("move_token");
  }, 90000);
});
