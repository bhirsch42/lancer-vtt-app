/**
 * Flow — the Engineer's prototype re-roll at a Full Repair (`ll1-readiness` 3.4; Core p.98, "each
 * time you perform a Full Repair, reroll 1d6+2 to determine this weapon's Limited uses").
 *
 *   1. The player's MECH page shows no re-roll band: the prototype is rolled (Limited 6).
 *   2. The GM's squad FULL REPAIR confirm names the mech as owing the re-roll (`ll1-readiness` 3.8),
 *      then the GM opens the mech from ROSTER and presses FULL REPAIR; the server's prototype is marked
 *      `rerollDue`, its roll and Revisions kept.
 *   3. The player's MECH page, out of EDIT, shows the band (screenshotted as
 *      `prototype-reroll.png`). ROLL 1D6+2 posts a COMMS card; the roster's Limited is that card's
 *      total, `rerollDue` is gone, and the band leaves.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, type PilotData, type RosterState } from "@lancer-vtt/domain";
import type { Locator, Page } from "playwright-core";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, serverRoster, waitFor } from "./harness";
import { buildSheet, loginAsGm, loginAsPlayer, openApp } from "./steps";

const chrome = resolveChrome();
const PILOT_ID = "engineer-pilot";
const MECH_ID = "engineer-mech";
const MECH_NAME = "Tinker";

/** An LL2 Engineer II with a damaged Everest whose prototype is rolled, built through the real reducer. */
function seed(): RosterState {
  const history = new RosterHistory(emptyRoster(), loadCoreCompendium());
  const P = { actorId: PLAYER_SLOT, pilotId: PILOT_ID };
  for (const cmd of [
    { type: "create_pilot", ...P, callsign: "Wrench", name: "Engineer", owner: PLAYER_SLOT },
    { type: "set_level", ...P, level: 2 },
    { type: "set_talent_rank", ...P, talentId: "t_engineer", rank: 2 },
    { type: "create_mech", ...P, mechId: MECH_ID, loadoutId: "engineer-loadout", name: MECH_NAME },
    { type: "select_frame", ...P, mechId: MECH_ID, frameId: "mf_standard_pattern_i_everest" },
    { type: "set_mech_prototype", ...P, mechId: MECH_ID, prototype: { revisions: ["optics", "computer"], limitedUses: 6 } },
    { type: "apply_printed_mech_state", ...P, mechId: MECH_ID, hp: 4 },
  ] as Parameters<RosterHistory["applyCommand"]>[0][]) {
    const r = history.applyCommand(cmd, PLAYER_SLOT);
    if (!r.ok) throw new Error(`seed apply failed: ${cmd.type}: ${r.error}`);
  }
  return history.state;
}

/** A rail page's frame by its title (the outgoing page lingers for its exit frame, so scope by title). */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}

describe.skipIf(chrome === null)("prototype-reroll — a Full Repair asks the Engineer to re-roll the prototype's Limited", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seed());
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const prototypeOf = () => (serverRoster(stack.world).pilots[PILOT_ID] as PilotData).mechs.find((m) => m.id === MECH_ID)!.prototype;

  test("GM FULL REPAIR → the player's MECH page asks → ROLL sets the new Limited", async () => {
    const player = await stack.newPage();
    await player.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: "Select pilot Wrench" }).click();
    await openApp(player, "MECH");
    const sheet = buildSheet(player, "mech");
    const band = sheet.locator('[aria-label="Prototype re-roll"]');

    // ---- 1. Rolled: no band (the sheet itself is the positive witness).
    await sheet.getByRole("button", { name: "EDIT", exact: true }).waitFor({ timeout: 15000 });
    expect(await band.count()).toBe(0);

    // ---- 2. The GM's FULL REPAIR.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openApp(gm, "ROSTER");
    // ll1-readiness 3.8: the squad FULL REPAIR confirm names the mech that will owe the re-roll.
    // Previewed and cancelled; the per-mech FULL REPAIR below is the one that lands.
    const squad = gm.getByTestId("squad-repair");
    await squad.locator('[data-control="squad-repair"]').click({ timeout: 15000 });
    const line = squad.locator(`[data-pilot="${PILOT_ID}"]`);
    await line.waitFor({ timeout: 8000 });
    expect(await line.textContent()).toBe(`WRENCH: ${MECH_NAME} repaired, owes its prototype re-roll; pilot HP full`);
    await squad.getByRole("button", { name: "CANCEL", exact: true }).click();
    await gm.getByTitle(`Configure ${MECH_NAME}`).click();
    const gmMech = railFrame(gm, "MECH —");
    await gmMech.locator('[data-control="full"]').click({ timeout: 15000 });
    await waitFor(() => prototypeOf()?.rerollDue === true, "the Full Repair marks the prototype's re-roll on the server");
    expect(prototypeOf()).toEqual({ revisions: ["optics", "computer"], limitedUses: 6, rerollDue: true });
    await gm.close();

    // ---- 3. The player's prompt, and the roll.
    await band.getByText("FULL REPAIR · RE-ROLL THE PROTOTYPE'S LIMITED (NOW 6)").waitFor({ timeout: 15000 });
    await band.screenshot({ path: join(shotDir(), "prototype-reroll.png") });
    const cards = player.locator(".comms-line-roll");
    const before = await cards.count();
    await band.getByRole("button", { name: "ROLL 1D6+2" }).click();
    await waitFor(async () => (await cards.count()) > before, "the re-roll lands as a COMMS card");
    const card = cards.nth(before);
    expect(await card.innerText()).toContain("PROTOTYPE LIMITED · TINKER");
    const total = Number(((await card.locator(".comms-roll-total").textContent()) ?? "").replace(/[^0-9]/g, ""));
    expect(total).toBeGreaterThanOrEqual(3);
    expect(total).toBeLessThanOrEqual(8);
    await waitFor(() => prototypeOf()?.limitedUses === total && prototypeOf()?.rerollDue === undefined, "the re-rolled total reaches the roster and clears the due mark");
    expect(prototypeOf()).toEqual({ revisions: ["optics", "computer"], limitedUses: total });
    await band.waitFor({ state: "detached", timeout: 8000 });
  }, 60000);
});
