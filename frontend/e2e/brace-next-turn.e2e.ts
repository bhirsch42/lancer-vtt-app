/**
 * Flow — a **full Brace round trip** in the browser (`ll1-readiness` 1.13): the hit, the Brace, and
 * the bracer's next turn, which RAW p.73 limits ("you cannot take reactions until the end of your
 * next turn and on that turn, you can only take one quick action – you cannot OVERCHARGE, move
 * normally, take full actions, or take free actions").
 *
 * `brace-reaction.e2e.ts` proves the prompt surface (who sees it, the stakes tiles, the GM's card).
 * This flow follows the same Brace past the answer, with two players:
 *   1. The attacker's Skirmish raises the defender's Brace prompt; Brace halves 6 to 3.
 *   2. The defender's own sheet shows the Braced chip.
 *   3. On the defender's next turn its menu greys a Full action (Stabilize) and Overcharge with the
 *      reason ("Braced: no Full actions this turn"). The server refusal behind it is
 *      `bracedTurn.test.ts`'s.
 *   4. When that turn ends, Braced is gone.
 *
 * Dice: one scripted source per room, `[15, 6]` (d20 15 hits evasion 8; d6 6). The refused actions
 * draw nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { activeActor, applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { endTurn, loginAsPlayer, menuAction, menuRow, openCombat, openUnitSheet, targetingBanner, tokenPoint } from "./steps";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const DEFENDER_SLOT = "pilot-1"; // the harness default player, "Pilot One"
const ATTACKER_SLOT = "pilot-2";
const ATTACKER_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ATTACKER_SLOT, name: ATTACKER_SLOT_NAME, role: "player", token: "tok-attacker-brace-turn" }];
const ENC = "brace-next-turn";

function everestPilot(owner: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id: `p-${owner}`,
    callsign: mechName.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `m-${owner}`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner,
  };
}

/** The attacker (pilot-2, armed) at (4,4), the defender (pilot-1, unarmed) at (5,4), the attacker acting. */
function seeded(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Brace Next Turn", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot(ATTACKER_SLOT, "Attacker", [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const def = deployMech({ actorId: "gm", pilot: everestPilot(DEFENDER_SLOT, "Defender", []), mechIdx: 0, compendium, combatantId: "def" });
  if (!def.ok) throw new Error(def.error);
  s = unwrap(applyEncounter(s, def.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "def", to: { grid: "square", x: 5, y: 4 } })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
}

const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

describe.skipIf(chrome === null)("Brace round trip: the hit, the Brace, and the bracer's limited next turn (ll1-readiness 1.13)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      diceFor: () => scriptedDiceSource([15, 6]),
      encounters: { [ENC]: { snapshot: { state: seeded() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("Brace halves the hit, shows on the sheet, then the next turn refuses a Full action and Overcharge with the reason, and Braced ends with that turn", async () => {
    const defender = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the docked menu must not cover the defender token
    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, ENC);
    const room = () => stack.world.resolveEncounter(ENC);
    const hp0 = room().state.combatants["def"]!.current.hp;

    // 1. The attacker's Skirmish at the defender raises the defender's Brace prompt; Brace halves 6 → 3.
    await menuAction(attacker, "atk", ["Attack", "Skirmish", "Assault Rifle"]);
    await targetingBanner(attacker).waitFor({ timeout: 8000 });
    const defPx = await tokenPoint(attacker, "def");
    await attacker.mouse.click(defPx.x, defPx.y);
    await promptModal(defender).waitFor({ timeout: 15000 });
    await promptModal(defender).getByRole("button", { name: "Brace" }).click();
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });
    await waitFor(() => room().state.combatants["def"]!.current.hp === hp0 - 3, "the braced hit lands halved", { timeoutMs: 10000 });
    expect(room().state.combatants["def"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // 2. The defender's own sheet shows the Braced chip.
    const sheet = await openUnitSheet(defender, "def");
    await sheet.getByText("Braced", { exact: true }).first().waitFor({ timeout: 10000 });

    // The attacker's turn ends and the defender's begins: its braced turn.
    room().handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: "atk" } });
    room().handle("gm", { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: "gm", combatantId: "def" } });
    await waitFor(() => activeActor(room().state.activation) === "def", "the defender's turn starts", { timeoutMs: 10000 });

    // 3. The menu greys what the braced turn refuses, with the reason (`bracedTurnLimit`, the reading
    // the server's `checkBudget` refuses with): a Full action (Stabilize) and a free one (Overcharge).
    const menu = await menuAction(defender, "def", ["Mech System"]);
    const stabilize = menuRow(menu, "system", "stabilize");
    const overcharge = menuRow(menu, "system", "overcharge");
    await stabilize.waitFor({ timeout: 8000 });
    expect(await stabilize.getAttribute("aria-disabled")).toBe("true");
    expect(await stabilize.textContent()).toContain("Braced: no Full actions this turn");
    expect(await overcharge.getAttribute("aria-disabled")).toBe("true");
    expect(await overcharge.textContent()).toContain("Braced: no free actions this turn");
    const turn = room().state.activation.turn;
    expect(turn.phase === "acting" && turn.budget.actions).toBe(2);

    // 4. The braced turn ends: Braced is gone.
    await endTurn(await openUnitSheet(defender, "def"));
    await waitFor(() => !room().state.combatants["def"]!.statuses.some((s) => s.name === "Braced"), "Braced expires at the end of the bracer's next turn", { timeoutMs: 10000 });

    await Promise.all([defender.close(), attacker.close()]);
  }, 120000);
});
