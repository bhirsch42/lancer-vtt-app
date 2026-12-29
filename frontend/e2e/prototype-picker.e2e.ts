/**
 * Flow — the Engineer's prototype weapon set in the browser (`ll1-readiness` 1.9): the MECH page's
 * EDIT carries a PROTOTYPE WEAPON block, and what it sets reaches the fielded weapon.
 *
 *   1. MECH · EDIT on an Engineer II pilot's Everest: CANNON and EXPLOSIVE, then TWEAKED OPTICS
 *      and TWEAKED COMPUTER (the first is a draft until the second), read back off the server.
 *   2. ROLL 1D6+2 posts a `PROTOTYPE LIMITED` card to COMMS; the server roster's `limitedUses` is
 *      that card's total. The block is screenshotted (`prototype-picker.png`).
 *   3. The GM deploys the mech; the spawned Prototype Weapon II is a Range 10 Explosive Cannon with
 *      the rolled Limited, +1 Accuracy and Smart, and the player's unit sheet shows its
 *      `N OF N LEFT` charges.
 *
 * The roll is the game room's real (unscripted) dice, so the flow reads the total off the card and
 * asserts the roster and the weapon agree with it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, freshActivation, squareCell, emptyEncounter, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, serverRoster, waitFor } from "./harness";
import { buildSheet, joinLiveCombat, loginAsGm, loginAsPlayer, openApp, openCombat, openUnitsPage, openUnitSheet, roundReadout, setBoardMode } from "./steps";

const chrome = resolveChrome();
const PILOT_ID = "engineer-pilot";
const MECH_ID = "engineer-mech";
const ENCOUNTER_ID = "prototype-fight";
const MECH_CELL = { x: 4, y: 4 };

/** An LL2 Engineer II pilot with an Everest, owned by the player slot, built through the real reducer. */
function seed(): RosterState {
  const history = new RosterHistory(emptyRoster(), loadCoreCompendium());
  const actorId = PLAYER_SLOT;
  const P = { actorId, pilotId: PILOT_ID };
  for (const cmd of [
    { type: "create_pilot", ...P, callsign: "Wrench", name: "Engineer", owner: actorId },
    { type: "set_level", ...P, level: 2 },
    { type: "set_talent_rank", ...P, talentId: "t_engineer", rank: 2 },
    { type: "create_mech", ...P, mechId: MECH_ID, loadoutId: "engineer-loadout", name: "Tinker" },
    { type: "select_frame", ...P, mechId: MECH_ID, frameId: "mf_standard_pattern_i_everest" },
  ] as Parameters<RosterHistory["applyCommand"]>[0][]) {
    const r = history.applyCommand(cmd, actorId);
    if (!r.ok) throw new Error(`seed apply failed: ${cmd.type}: ${r.error}`);
  }
  return history.state;
}

const prototypeOf = (stack: Stack) => (serverRoster(stack.world).pilots[PILOT_ID] as PilotData).mechs.find((m) => m.id === MECH_ID)!.prototype;

describe.skipIf(chrome === null)("prototype-picker — the Engineer's Revisions and Limited roll on the MECH page, fielded", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seed(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: emptyEncounter(ENCOUNTER_ID, "Prototype Fight", "2d-square") } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("pick two Revisions, roll the Limited uses, deploy, and see the charges", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Wrench" }).click();

    // ---- 1. MECH · EDIT: the PROTOTYPE WEAPON block, two Revisions.
    await openApp(page, "MECH");
    const mech = buildSheet(page, "mech");
    await mech.getByRole("button", { name: "EDIT", exact: true }).click({ timeout: 15000 });
    const block = mech.locator('section[aria-label="prototype weapon"]');
    await block.waitFor({ timeout: 15000 });
    await block.getByText("NOT ROLLED · 1 USE IN PLAY").waitFor({ timeout: 5000 });
    await block.getByRole("button", { name: "CANNON" }).click();
    await waitFor(() => prototypeOf(stack)?.weaponType === "Cannon", "the weapon type reaches the server");
    await block.getByRole("button", { name: "EXPLOSIVE" }).click();
    await waitFor(() => prototypeOf(stack)?.damageType === "explosive", "the damage type reaches the server");
    await block.getByRole("button", { name: "TWEAKED OPTICS" }).click();
    await block.getByText("PICK ONE MORE").waitFor({ timeout: 5000 });
    expect(prototypeOf(stack)?.revisions).toBeUndefined();
    await block.getByRole("button", { name: "TWEAKED COMPUTER" }).click();
    await waitFor(() => prototypeOf(stack)?.revisions?.join(",") === "optics,computer", "the two Revisions reach the server");

    // ---- 2. ROLL: a COMMS card, and its total on the roster.
    const cards = page.locator(".comms-line-roll");
    const before = await cards.count();
    await block.getByRole("button", { name: "ROLL 1D6+2" }).click();
    await waitFor(async () => (await cards.count()) > before, "the Limited roll lands as a COMMS card");
    const card = cards.nth(before);
    expect(await card.innerText()).toContain("PROTOTYPE LIMITED · TINKER");
    const total = Number(((await card.locator(".comms-roll-total").textContent()) ?? "").replace(/[^0-9]/g, ""));
    expect(total).toBeGreaterThanOrEqual(3);
    expect(total).toBeLessThanOrEqual(8);
    await waitFor(() => prototypeOf(stack)?.limitedUses === total, "the rolled total reaches the server's roster");
    expect(prototypeOf(stack)).toEqual({ weaponType: "Cannon", damageType: "explosive", revisions: ["optics", "computer"], limitedUses: total });
    await block.locator(".be-stepval").getByText(String(total), { exact: true }).waitFor({ timeout: 5000 });
    await block.scrollIntoViewIfNeeded();
    await block.screenshot({ path: join(shotDir(), "prototype-picker.png") });
    await mech.getByRole("button", { name: "DONE" }).click();

    // ---- 3. The GM fields the mech; the frozen weapon carries the settings.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENCOUNTER_ID);
    await roundReadout(gm).waitFor({ timeout: 8000 });
    await setBoardMode(gm, "edit");
    await openUnitsPage(gm);
    await gm.getByRole("button", { name: "Add mech" }).click();
    const picker = gm.locator('[data-gms-window="deploy-picker"]');
    await picker.locator(".cw-deploy-hold").waitFor({ state: "detached", timeout: 10000 });
    await picker.locator(".cw-pick").filter({ hasText: "Tinker" }).filter({ hasText: "Wrench" }).click();
    await picker.waitFor({ state: "detached", timeout: 10000 });
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    let unitId = "";
    await waitFor(() => {
      unitId = Object.values(room.state.combatants).find((c) => c.name === "Tinker")?.id ?? "";
      return unitId !== "";
    }, "the deployed mech lands on the server's encounter");
    const weapon = room.state.combatants[unitId]!.base.weapons?.find((w) => w.id === "mw_prototype_2");
    expect([weapon?.type, weapon?.range, weapon?.damage.type]).toEqual(["Cannon", [{ kind: "range", val: 10 }], "explosive"]);
    expect(weapon?.limited).toBe(total);
    expect(weapon?.accuracy).toBe(1);
    expect(weapon?.smart).toBe(true);
    await gm.close();

    // Setup, not under test: place the mech and open its turn so the player's board shows it.
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: "gm", combatantId: unitId, to: squareCell(MECH_CELL.x, MECH_CELL.y) } });
    room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "set_activation", actorId: "gm", activation: freshActivation("pc", 1) } });
    room.handle("gm", { type: "encounter_command", seq: 3, command: { type: "activate_unit", actorId: "gm", combatantId: unitId } });
    await waitFor(() => {
      const turn = room.state.activation?.turn;
      return turn?.phase === "acting" && turn.actor === unitId;
    }, "the fielded mech's turn opens");

    // ---- 4. The player's unit sheet shows the charges.
    await joinLiveCombat(page);
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    const sheet = await openUnitSheet(page, unitId);
    const row = sheet.locator(".unit-sheet-lrow").filter({ hasText: "Prototype Weapon II" });
    await row.getByText(`${total} OF ${total} LEFT`).waitFor({ timeout: 8000 });
    expect(await row.innerText()).toContain("SMART");
  }, 60000);
});
