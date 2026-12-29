/**
 * Flow — a Signature's damage type picked on the PILOT page (developer ruling 2026-10-10,
 * `ll1-readiness`): the PILOT sheet's EDIT carries a damage-type pick on a Set Damage Type weapon
 * row, and the attack uses it with no prompt.
 *
 *   1. PILOT · EDIT: the Light Signature row's pick reads PER ATTACK; ENERGY reaches the server's
 *      roster, and the row's damage reads NRG. The row is screenshotted
 *      (`signature-damage-type.png`).
 *   2. The pilot is deployed on foot from that roster (setup) with the player in control; the frozen
 *      Light Signature is Energy.
 *   3. Attack → Fight → Light Signature at a hostile: the hit lands with no damage-type prompt (the
 *      HP drop is the positive event a prompt would have halted).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyEncounter, emptyRoster, freshActivation, type Combatant, type EncounterCommand, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { deployPilot } from "../src/lib/encounter/deploy";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, serverRoster, waitFor } from "./harness";
import { boardCellPoint, buildSheet, menuAction, openCombat, openPilotEditor, loginAsPlayer, targetingBanner } from "./steps";

const chrome = resolveChrome();
const PILOT_ID = "signature-pilot";
const ENC = "signature-fight";
const ME = { id: "horse", at: { x: 3, y: 4 } };
const TGT = { id: "tgt", at: { x: 5, y: 4 }, hp: 20 };

/** An LL0 pilot holding Light Signature, owned by the player slot, built through the real reducer. */
function seed(): RosterState {
  const history = new RosterHistory(emptyRoster(), loadCoreCompendium());
  for (const cmd of [
    { type: "create_pilot", actorId: PLAYER_SLOT, pilotId: PILOT_ID, callsign: "Fire Horse", name: "Signature", owner: PLAYER_SLOT },
    { type: "add_pilot_gear", actorId: PLAYER_SLOT, pilotId: PILOT_ID, gearId: "pg_light_signature" },
  ] as Parameters<RosterHistory["applyCommand"]>[0][]) {
    const r = history.applyCommand(cmd, PLAYER_SLOT);
    if (!r.ok) throw new Error(`seed apply failed: ${cmd.type}: ${r.error}`);
  }
  return history.state;
}

/** A featureless hostile: no reaction of its own, so a hit halts on no GM prompt. */
const target: Combatant = {
  id: TGT.id,
  kind: "npc",
  name: "Drone",
  base: { allegiance: "npc", maxHp: TGT.hp, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
  current: { hp: TGT.hp, heat: 0 },
  statuses: [],
};

describe.skipIf(chrome === null)("signature-damage-type — the Signature's damage type picked on PILOT, used with no prompt", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seed(), {
      encounters: { [ENC]: { snapshot: { state: emptyEncounter(ENC, "Signature Fight", "2d-square") } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // The Fight's d20: a 15 hits Evasion 8. Light Signature deals a flat 1.
      diceFor: () => scriptedDiceSource([15]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const pilot = (): PilotData => serverRoster(stack.world).pilots[PILOT_ID]!;

  test("pick ENERGY on the PILOT page, then Fight with the Light Signature and see no prompt", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Fire Horse" }).click();

    // ---- 1. PILOT · EDIT: the pick on the Light Signature row.
    await openPilotEditor(page);
    const sheet = buildSheet(page, "pilot");
    const pick = sheet.getByRole("combobox", { name: "Light Signature damage type" });
    await pick.waitFor({ timeout: 15000 });
    expect(await pick.inputValue()).toBe("");
    await pick.selectOption("energy");
    await waitFor(() => pilot().gearDamageTypes?.["pg_light_signature"] === "energy", "the picked damage type reaches the server");
    const row = sheet.locator(".unit-sheet-lrow").filter({ has: page.locator(".unit-sheet-lrow-label", { hasText: /^Light Signature$/ }) });
    await row.locator(".unit-sheet-lrow-meta", { hasText: "NRG" }).waitFor({ timeout: 5000 });
    await row.scrollIntoViewIfNeeded();
    await row.screenshot({ path: join(shotDir(), "signature-damage-type.png") });

    // ---- 2. Setup, not under test: deploy that pilot on foot under the player's control, opposite a hostile.
    const room = stack.world.resolveEncounter(ENC);
    let seq = 1;
    const gm = (command: EncounterCommand) => room.handle("gm", { type: "encounter_command", seq: seq++, command });
    gm({ type: "resize_grid", actorId: "gm", width: 10, height: 8 });
    gm(unwrap(deployPilot({ actorId: "gm", pilot: pilot(), compendium: loadCoreCompendium(), combatantId: ME.id })));
    gm({ type: "add_combatant", actorId: "gm", combatant: target });
    for (const u of [ME, TGT]) gm({ type: "place_token", actorId: "gm", combatantId: u.id, to: { grid: "square", ...u.at } });
    gm({ type: "set_controller", actorId: "gm", combatantId: ME.id, controllerSlotId: PLAYER_SLOT });
    gm({ type: "set_activation", actorId: "gm", activation: freshActivation("pc") });
    await waitFor(() => room.state.combatants[ME.id]?.controllerSlotId === PLAYER_SLOT, "the pilot lands under the player's control");
    expect(room.state.combatants[ME.id]!.base.weapons!.find((w) => w.id === "pg_light_signature")!.damage.type).toBe("energy");
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");

    // ---- 3. The Fight: no prompt, and the hit lands.
    await openCombat(page, stack, { encounterId: ENC, boardDebug: true });
    await menuAction(page, ME.id, ["Attack", "Fight", "Light Signature"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const at = await boardCellPoint(page, TGT.at);
    await page.mouse.click(at.x, at.y);
    await waitFor(() => room.state.combatants[TGT.id]!.current.hp < TGT.hp, "the Light Signature hit lands with no damage-type prompt", { timeoutMs: 15000 });
    expect(await page.locator('[role="dialog"][aria-label="resolution prompt"]').count()).toBe(0);
  }, 60000);
});
