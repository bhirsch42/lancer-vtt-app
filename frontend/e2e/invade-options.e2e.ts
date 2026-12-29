/**
 * Flow — **an invade option granted by a talent, from the Quick Tech card** (`ll1-invade-options`
 * 10.1). Whiz carries SAFE_CRACKER (`t_hacker:2` in `base.pilotEffectIds`), so its Quick Tech card
 * lists "Invade › Hack/Slash" after the four built-ins:
 *
 *   1. Hack → Quick Tech shows the talent's three option rows, by their `<entityId>#<key>` ids.
 *   2. Picking Hack/Slash arms targeting; a click on Ronin's token fires the Invade with the option
 *      pre-answered, and the server plants Hack/Slash on Ronin.
 *   3. Whiz ends its turn. Ronin's menu lists the status's "Reboot core computer" row under Mech
 *      System; firing it rolls the SYSTEMS check (a scripted 20) and the server clears Hack/Slash.
 *   4. With Hack/Slash gone, the reboot row is gone from Ronin's menu.
 *
 * Wrong carrier: Ronin, without the talent, sees only the four built-ins on its own Quick Tech card.
 *
 * Dice are scripted: the Invade's d20 and the reboot's d20, one spare each so an extra draw fails
 * loud. The real core-rulebook sidecar is staged, as production carries it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hasStatus, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { commandMenu, endTurn, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, targetingBanner, tokenPoint } from "./steps";
import type { Page } from "playwright-core";

const chrome = resolveChrome();
const ENCOUNTER = "invade-options";
const WHIZ = "whiz";
const RONIN = "ronin";
const HACK_SLASH = "t_hacker:2#hack_slash";
const REBOOT = "Hack/Slash#Reboot core computer";
const SAFE_CRACKER = ["t_hacker:2#jam_cockpit", "t_hacker:2#disable_life_support", HACK_SLASH];
const BUILT_INS = ["scan", "lock_on", "invade", "bolster"];

function mech(args: { id: string; name: string; x: number; allegiance: "pc" | "npc"; pilotEffectIds?: string[] }): Combatant {
  const { id, name, x, allegiance, pilotEffectIds } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      sensors: 10, maxStructure: 4, maxStress: 4, weapons: [], allegiance, coreActionIds: coreActionIdsFor("mech"),
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Invade Options", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  for (const c of [mech({ id: WHIZ, name: "Whiz", x: 4, allegiance: "pc", pilotEffectIds: ["t_hacker:2"] }), mech({ id: RONIN, name: "Ronin", x: 9, allegiance: "npc" })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

/**
 * Open `unitId`'s menu by clicking its token, clicking again if the first click right after a turn
 * change selected nothing. One click in three or so lands with no menu here (friction logged); the
 * retry keeps the flow about the invade option, not that.
 */
async function openMenuByClick(page: Page, unitId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = await tokenPoint(page, unitId);
    await page.mouse.click(at.x, at.y);
    const shown = await commandMenu(page, unitId).waitFor({ timeout: 3000 }).then(() => true, () => false);
    if (shown) return;
  }
  throw new Error(`${unitId}'s menu did not open after three clicks on its token`);
}

describe.skipIf(chrome === null)("COMBAT.app — a talent's invade option from the Quick Tech card (ll1-invade-options 10.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([20, 20]),
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const server = () => stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
  const hacked = () => hasStatus(server().combatants[RONIN]!.statuses, "Hack/Slash");
  const rowIds = (card: ReturnType<typeof menuCard>) => card.locator(".tcm-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowId));

  test("Invade › Hack/Slash from the Quick Tech card lands the status, and Ronin's reboot row clears it", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2000, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // 1. The talent's three options follow the built-ins.
    const menu = await menuAction(page, WHIZ, ["Hack", "Quick Tech"]);
    const card = menuCard(menu, "quick_tech");
    await waitFor(async () => (await card.locator(".tcm-row").count()) === 7, "the Quick Tech card lists seven rows", { timeoutMs: 10000 });
    expect(await rowIds(card)).toEqual([...BUILT_INS, ...SAFE_CRACKER]);
    expect(await menuRow(menu, "quick_tech", HACK_SLASH).innerText()).toMatch(/invade › hack\/slash/i);

    // 2. Arm Hack/Slash and click Ronin.
    await menuAction(page, WHIZ, ["Hack", "Quick Tech", HACK_SLASH]);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const ronin = await tokenPoint(page, RONIN);
    await page.mouse.click(ronin.x, ronin.y);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 10000 });
    await waitFor(async () => hacked(), "the server plants Hack/Slash on Ronin", { timeoutMs: 10000 });

    // 3. Whiz ends its turn; Ronin reboots.
    await endTurn(await openCommandMenu(page, WHIZ));
    await waitFor(async () => server().activation.turn.phase !== "acting", "Whiz's turn has ended", { timeoutMs: 10000 });
    await openMenuByClick(page, RONIN);
    await menuAction(page, RONIN, ["Mech System", REBOOT]);
    await waitFor(async () => !hacked(), "the server clears Hack/Slash after the reboot", { timeoutMs: 10000 });

    // 4. The reboot row went with the status; and Ronin, without the talent, has only the built-ins.
    const roninMenu = await menuAction(page, RONIN, ["Mech System"]);
    await waitFor(async () => (await menuRow(roninMenu, "system", REBOOT).count()) === 0, "the reboot row leaves Ronin's menu", { timeoutMs: 8000 });
    const roninTech = menuCard(await menuAction(page, RONIN, ["Hack", "Quick Tech"]), "quick_tech");
    await waitFor(async () => (await roninTech.locator(".tcm-row").count()) === 4, "Ronin's Quick Tech card lists four rows", { timeoutMs: 8000 });
    expect(await rowIds(roninTech)).toEqual(BUILT_INS);

    await page.close();
  }, 45000);
});
