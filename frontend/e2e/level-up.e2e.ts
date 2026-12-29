/**
 * Flow — level-up end to end (`ll1-features` 10.1, ruling 1.5 B): a complete LL0 pilot goes to LL1
 * on the PILOT sheet's EDIT, spends what LL1 grants, equips a rank-1 weapon on MECH's EDIT, and
 * fires it in a combat.
 *
 *   1. PILOT · EDIT reads BUILD COMPLETE at LL0. LICENSE LEVEL + makes it LL1, and the build line
 *      reads 4 UNSPENT (license, HASE, trigger, talent).
 *   2. Spend each: ADD LICENSE Monarch, Hull +1, Assault +2 → +4, Ace I → II. The line reads BUILD
 *      COMPLETE again, and each of the four gains wears the level-up outline (`is-gained`).
 *   3. MECH · EDIT: SWAP the Main mount's Assault Rifle for Sharanga Missiles, Monarch's rank-1
 *      weapon, which the license just unlocked.
 *   4. The GM deploys the mech from the live roster through the DEPLOY picker; the player arms
 *      Sharanga Missiles from the command menu's Skirmish and fires at a hostile. The result card
 *      names the weapon and the scripted hit's 3 Explosive reaches the hostile.
 *
 * Every spend is read back off the server's roster, not the DOM. The LL0 pilot is the FORGE seed's
 * complete Vanguard (`seed-forge.ts`): `forge-build` already walks a new pilot's creation, so this
 * flow starts at the build a player levels up from.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, serverRoster, waitFor } from "./harness";
import { seedForgeRoster, VANGUARD_ID } from "./seed-forge";
import { boardCellPoint, buildLine, buildSheet, explorerAdd, firePanel, joinLiveCombat, loginAsGm, loginAsPlayer, menuAction, mountRows, openApp, openCombat, openPilotEditor, openResultCard, openUnitsPage, roundReadout, targetingBanner, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "level-up-fight";
const MECH_ID = "vanguard-mech";
const HOSTILE_ID = "hostile";
const MECH_CELL = { x: 4, y: 4 };
const HOSTILE_CELL = { x: 8, y: 4 };

/** A GM-owned hostile inside the Sharanga Missiles' Range 15. */
function hostile(): Combatant {
  return {
    id: HOSTILE_ID,
    kind: "mech",
    name: "Raider",
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(HOSTILE_CELL.x, HOSTILE_CELL.y),
    controllerSlotId: null,
  };
}

function encounter(): EncounterState {
  const s = emptyEncounter(ENCOUNTER_ID, "Level-Up Fight", "2d-square");
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile() })).state;
}

const pilot = (stack: Stack): PilotData => serverRoster(stack.world).pilots[VANGUARD_ID]!;
const mainMountWeapon = (stack: Stack) => {
  const mech = pilot(stack).mechs.find((m) => m.id === MECH_ID)!;
  return mech.loadouts[mech.activeLoadoutIndex]!.mounts[0]!.slots[0]?.weaponId;
};

describe.skipIf(chrome === null)("level-up — LL0 to LL1 on the sheets, then a rank-1 pick in combat", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedForgeRoster().state, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: encounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // One d20 for the to-hit: a 15 hits EVA 8. Sharanga Missiles deal a flat 3, so no damage die.
      diceFor: () => scriptedDiceSource([15]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("advance to LL1, spend license/HASE/trigger/talent, equip Sharanga Missiles, fire them in combat", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Vanguard" }).click();

    // ---- 1. LL0 → LL1.
    await openPilotEditor(page);
    const line = buildLine(page, "pilot");
    await line.getByText("BUILD COMPLETE").waitFor({ timeout: 15000 });
    expect(pilot(stack).level).toBe(0);
    await page.getByRole("button", { name: "increment License Level" }).click();
    await waitFor(() => pilot(stack).level === 1, "LL1 reaches the server");
    await line.getByText("4 UNSPENT").waitFor({ timeout: 10000 });

    // ---- 2. Spend LL1's grants on the sheet.
    await page.getByRole("button", { name: "Add license" }).click();
    await explorerAdd(page, "ADD LICENSE", { query: "monarch", rowText: "Monarch" });
    await waitFor(() => pilot(stack).licenses.some((l) => l.id === "monarch" && l.rank === 1), "Monarch I reaches the server");
    await page.getByRole("button", { name: "increment Hull" }).click();
    await waitFor(() => pilot(stack).mechSkills.hull === 2, "Hull 2 reaches the server");
    await page.getByRole("button", { name: "increment Assault" }).click();
    await waitFor(() => pilot(stack).skills["sk_assault"] === 2, "Assault rank 2 reaches the server");
    await page.getByRole("button", { name: "increment Ace" }).click();
    await waitFor(() => pilot(stack).talents["t_ace"] === 2, "Ace II reaches the server");

    await line.getByText("BUILD COMPLETE").waitFor({ timeout: 10000 });
    const sheet = buildSheet(page, "pilot");
    const gained = await sheet.locator(".unit-sheet-lrow.is-gained").allInnerTexts();
    expect(gained.length).toBe(3);
    for (const name of ["Monarch", "Assault", "Ace"]) expect(gained.some((t) => t.toLowerCase().includes(name.toLowerCase()))).toBe(true);
    expect(await sheet.locator(".unit-sheet-hase-cell.is-gained").allInnerTexts()).toEqual([expect.stringContaining("HULL")]);

    // ---- 3. MECH · EDIT: swap the Main mount's weapon for Monarch's rank-1 Sharanga Missiles.
    await openApp(page, "MECH");
    const mech = buildSheet(page, "mech");
    await mech.getByRole("button", { name: "EDIT", exact: true }).click({ timeout: 15000 });
    await mech.locator(".unit-sheet-editbar").waitFor({ timeout: 15000 });
    await mountRows(page, 0).getByRole("button", { name: "swap Assault Rifle" }).click();
    await explorerAdd(page, "SWAP · MAIN", { query: "sharanga", rowText: "Sharanga Missiles" });
    await waitFor(() => mainMountWeapon(stack) === "mw_sharanga_missiles", "Sharanga Missiles reach the server's Main mount");

    // ---- 4. The GM fields the mech from the live roster.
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
    await picker.locator(".cw-pick").filter({ hasText: "Mech 1" }).filter({ hasText: "Vanguard" }).click();
    await picker.waitFor({ state: "detached", timeout: 10000 });
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    let unitId = "";
    await waitFor(() => {
      unitId = Object.values(room.state.combatants).find((c) => c.name === "Mech 1")?.id ?? "";
      return unitId !== "";
    }, "the deployed mech lands on the server's encounter");
    expect(room.state.combatants[unitId]!.base.weapons?.some((w) => w.name === "Sharanga Missiles")).toBe(true);
    await gm.close();

    // Setup, not under test: place the mech and open its turn. The Raider has used its Brace this round, so a hit asks
    // no Brace. A spent slot would not do: every turn start reopens every slot (decisions/0056), and only the Raider's own
    // activation refreshes its named-reaction uses.
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: "gm", combatantId: unitId, to: squareCell(MECH_CELL.x, MECH_CELL.y) } });
    room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "set_activation", actorId: "gm", activation: freshActivation("pc", 1, { uses: { [HOSTILE_ID]: { brace: 1 } } }) } });
    room.handle("gm", { type: "encounter_command", seq: 3, command: { type: "activate_unit", actorId: "gm", combatantId: unitId } });
    await waitFor(() => {
      const turn = room.state.activation?.turn;
      if (!turn) return false;
      return turn.phase === "acting" && turn.actor === unitId;
    }, "the fielded mech's turn opens");

    // ---- 5. The player fires Sharanga Missiles.
    await joinLiveCombat(page);
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    await menuAction(page, unitId, ["Attack", "Skirmish", "Sharanga Missiles"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await firePanel(page).waitFor({ timeout: 8000 });
    const feed = page.locator(".comms-feed");
    const before = await feed.locator(".comms-line-resolution").count();
    const at = await boardCellPoint(page, HOSTILE_CELL);
    await page.mouse.click(at.x, at.y);
    // Sharanga Missiles attack up to 2 targets (multi-target-pick): one pick waits for CONFIRM.
    await targetingBanner(page).locator(".tcm-tgt-confirm").click();
    const card = await openResultCard(feed, before);
    expect(await card.innerText()).toContain("Sharanga Missiles");
    await waitFor(() => room.state.combatants[HOSTILE_ID]!.current.hp === 27, "the hit's 3 Explosive reaches the Raider");
  }, 60000);
});
