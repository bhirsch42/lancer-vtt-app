/**
 * Flow — **a granted reaction taken out of turn from the browser: the Kraul Rifle's reel-in**
 * (`ll1-granted-reactions` 11.1). Whiz carries the Kraul Rifle; Ronin is the target.
 *
 *   1. Whiz fires the rifle at Ronin from its command menu (Attack → Skirmish → Kraul Rifle) and hits:
 *      the server plants `Kraul Impaled` on Ronin and `Kraul Line` on Whiz.
 *   2. Whiz ends its turn, and on Ronin's turn Ronin Locks On to Whiz (Hack → Quick Tech → Lock On),
 *      so it has acted.
 *   3. Whiz, out of turn, takes `Kraul Line#Reel In` from its sheet's REACTION column (its menu, which
 *      shows no groups off-turn, names it among the open reactions) and clicks Ronin: Whiz boosts toward
 *      Ronin, Ronin fails its Hull save and falls Prone, and both ends of the line come off.
 *
 * Dice are scripted: the rifle's d20, Inaccurate's d6 and the 1d6 damage, then the Hull save's d20,
 * one spare so an extra draw fails loud. The real core-rulebook sidecar is staged, as production
 * carries it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hasStatus, KRAUL_IMPALED_STATUS, KRAUL_LINE_STATUS, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor, freezeWeaponProfile, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { commandMenu, endTurn, gotoStage, loginAsGm, menuAction, openCommandMenu, openUnitSheet, targetingBanner, tokenPoint } from "./steps";
import type { Page } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "kraul-reel-in";
const WHIZ = "whiz";
const RONIN = "ronin";
const REEL_IN = `${KRAUL_LINE_STATUS}#Reel In`;

/** long-rim-data's `mw_kraul_rifle`, frozen the way a spawn freezes it. */
const KRAUL: WeaponProfile = freezeWeaponProfile(
  { id: "mw_kraul_rifle", name: "Kraul Rifle", mount: "Main", type: "CQB", damage: [{ type: "Kinetic", val: "1d6" }], range: [{ type: "Range", val: 8 }], tags: [{ id: "tg_inaccurate" }] },
  "fallback",
  "mount:0",
);

function mech(args: { id: string; name: string; x: number; allegiance: "pc" | "npc"; weapons?: WeaponProfile[] }): Combatant {
  const { id, name, x, allegiance, weapons } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, hull: 0,
      sensors: 10, maxStructure: 4, maxStress: 4, weapons: weapons ?? [], allegiance, coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Kraul Reel-In", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  for (const c of [mech({ id: WHIZ, name: "Whiz", x: 3, allegiance: "pc", weapons: [KRAUL] }), mech({ id: RONIN, name: "Ronin", x: 9, allegiance: "npc" })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

/** Open `unitId`'s menu by clicking its token, retrying a click that selected nothing (see `invade-options.e2e.ts`). */
async function openMenuByClick(page: Page, unitId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = await tokenPoint(page, unitId);
    await page.mouse.click(at.x, at.y);
    const shown = await commandMenu(page, unitId).waitFor({ timeout: 3000 }).then(() => true, () => false);
    if (shown) return;
  }
  throw new Error(`${unitId}'s menu did not open after three clicks on its token`);
}

async function clickToken(page: Page, unitId: string): Promise<void> {
  const at = await tokenPoint(page, unitId);
  await page.mouse.click(at.x, at.y);
}

describe.skipIf(chrome === null)("COMBAT.app — the Kraul Rifle's reel-in, a granted reaction out of turn (ll1-granted-reactions 11.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([18, 1, 3, 1, 1]),
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
  const statusOn = (id: string, name: string) => hasStatus(server().combatants[id]!.statuses, name);

  test("hit, Ronin acts, and Whiz reels in out of turn: Ronin falls Prone and the line comes off", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // 1. The hit impales Ronin and ties the line to Whiz.
    await menuAction(page, WHIZ, ["Attack", "Skirmish", "Kraul Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    await clickToken(page, RONIN);
    // The hit asks Ronin's side (the GM) about Brace; decline it so the full hit lands.
    const prompt = page.locator('[role="dialog"][aria-label="resolution prompt"]');
    await prompt.getByRole("button", { name: "Decline", exact: true }).click({ timeout: 10000 });
    await waitFor(async () => statusOn(RONIN, KRAUL_IMPALED_STATUS) && statusOn(WHIZ, KRAUL_LINE_STATUS), "the server plants both ends of the line", { timeoutMs: 10000 });

    // 2. Whiz ends its turn; Ronin acts.
    await endTurn(await openCommandMenu(page, WHIZ));
    await waitFor(async () => server().activation.turn.phase !== "acting", "Whiz's turn has ended", { timeoutMs: 10000 });
    await openMenuByClick(page, RONIN);
    await menuAction(page, RONIN, ["Hack", "Quick Tech", "lock_on"]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    await clickToken(page, WHIZ);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 10000 });
    await waitFor(async () => statusOn(WHIZ, "Lock On"), "Ronin's Lock On lands on Whiz", { timeoutMs: 10000 });

    // 3. Whiz reels in, out of turn: its menu names Reel In among its open reactions, and the row is
    //    on its sheet's REACTION column (the menu shows no groups off-turn).
    await openMenuByClick(page, WHIZ);
    expect(await commandMenu(page, WHIZ).getByTestId("tcm-reaction").innerText()).toContain("Reel In");
    const sheet = await openUnitSheet(page, WHIZ);
    const reelIn = sheet.locator(".unit-sheet-arow-take", { hasText: "Reel In" });
    await reelIn.click({ timeout: 8000 });
    await targetingBanner(page).waitFor({ timeout: 5000 });
    await clickToken(page, RONIN);
    await waitFor(async () => statusOn(RONIN, "Prone"), "Ronin fails its Hull save and falls Prone", { timeoutMs: 10000 });
    const after = server();
    expect(after.combatants[WHIZ]!.pos).toMatchObject({ x: 7, y: 4 });
    expect(statusOn(RONIN, KRAUL_IMPALED_STATUS)).toBe(false);
    expect(statusOn(WHIZ, KRAUL_LINE_STATUS)).toBe(false);
    expect(after.activation.reactionUses[WHIZ]).toMatchObject({ [REEL_IN]: 1 });

    await page.close();
  }, 60000);
});
