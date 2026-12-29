/**
 * Flow — **a Rest from the player's own mech sheet** (`between-encounter-flow` 2.3): the WEAR &
 * REPAIRS block (`MechWearBlock.tsx`) on the MECH page's sheet.
 *
 *   1. The player spends 1 Repair to restore HP from their own sheet, and the server roster
 *      updates.
 *   2. With an encounter active, the Rest is closed: a still-affordable spend (+1 Stress) is
 *      disabled and says why.
 *   3. Once the fight ends, the player undoes the spend (the pilot's undo scope; roster undo is
 *      per-actor, so the undo is the spender's), the roster returns to its seed, and the GM's copy
 *      of the sheet shows the restored wear live.
 *
 * The encounter is made live and ended through the real `set_table_scene` game command (the
 * `player-combat-surface.e2e.ts` seam). SKIPs cleanly on a browserless machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { emptyEncounter, type PilotData, type RosterState } from "@lancer-vtt/domain";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome, serverRoster, waitFor } from "./harness";
import { loginAsGm, loginAsPlayer, openApp, railPage } from "./steps";
import type { Locator, Page } from "playwright-core";

/**
 * One rail page by its header title. Scoped to the page frame, not the persistent `.shell-panel`:
 * during a page swap the outgoing page lingers in the same panel for its exit frame, so a
 * panel-scoped locator can resolve inside both pages.
 */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}


const chrome = resolveChrome();
const ENCOUNTER_ID = "lz";
const CALLSIGN = "WHIZ";
const MECH_NAME = "Everest One";
const LIVE_REASON = "A fight is live — rest after END COMBAT";
const SEED_WEAR = { hp: 10, stress: 3, repairsRemaining: 4 };

function pilot(): PilotData {
  return {
    id: "p1",
    callsign: CALLSIGN,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: { m1: { ...SEED_WEAR } },
    mechs: [{ id: "m1", name: MECH_NAME, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: PLAYER_SLOT,
  };
}

function seedRoster(): RosterState {
  return { schemaVersion: 9, pilots: { p1: pilot() } };
}

async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

const printed = (stack: Stack) => serverRoster(stack.world).pilots.p1!.printedMechs.m1;

describe.skipIf(chrome === null)("a Rest from the player's own mech sheet (between-encounter-flow 2.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: emptyEncounter(ENCOUNTER_ID, "Landing Zone", "2d-square") } } },
    });
  }, 120000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the player spends a Repair on HP, the live fight closes the Rest, and the player's undo reaches the GM's sheet", async () => {
    await setActive(stack, null);
    const player = await stack.newPage();
    await player.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: `Select pilot ${CALLSIGN}` }).click();
    await openApp(player, "MECH");
    const mechWin = railFrame(player, "MECH —");
    await mechWin.waitFor({ timeout: 15000 });
    const block = mechWin.locator('[data-testid="mech-wear"]');
    await block.waitFor({ timeout: 15000 });

    // 1. Spend 1 Repair: HP back to full, Repairs 4 → 3.
    await block.locator('[data-control="hp"]').click();
    await waitFor(() => Bun.deepEquals(printed(stack), { stress: 3, repairsRemaining: 3 }), "server roster to carry the HP spend");

    // 2. A live encounter closes the Rest. The window: +1 Stress is enabled before the fight goes
    // live (still affordable at 3 Repairs), so its disabling is the gate, not the price.
    const stress = block.locator('[data-control="stress"]');
    expect(await stress.isEnabled()).toBe(true);
    await setActive(stack, ENCOUNTER_ID);
    // The table moving into an encounter closes the rail (`decisions/0203`); reopen the MECH page
    // (it opens on the active mech's sheet) to read the Rest controls during the fight.
    await railPage(player).waitFor({ state: "detached", timeout: 15000 });
    await openApp(player, "MECH");
    await waitFor(async () => !(await stress.isEnabled()), "+1 Stress to disable once the fight is live");
    expect(await stress.getAttribute("title")).toBe(LIVE_REASON);
    await setActive(stack, null);
    await waitFor(async () => await stress.isEnabled(), "+1 Stress to re-enable once the fight ends");

    // 3. The GM watches the same mech's sheet while the player undoes the spend.
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openApp(gm, "ROSTER");
    await gm.getByTitle(`Configure ${MECH_NAME}`).click();
    const gmMech = railFrame(gm, "MECH —");
    await gmMech.waitFor({ timeout: 15000 });
    const gmHp = gmMech.locator('[data-testid="mech-wear"] [data-track="HP"] .mwb-value');
    await gmHp.waitFor({ timeout: 15000 });
    const maxHp = (await gmHp.textContent())!.split("/")[1];
    expect(await gmHp.textContent()).toBe(`${maxHp}/${maxHp}`);
    expect(await gmMech.locator('[data-control="full"]').count()).toBe(1);

    await block.getByRole("button", { name: "Undo", exact: true }).click();
    await waitFor(() => Bun.deepEquals(printed(stack), SEED_WEAR), "server roster to return to the seeded wear");
    await waitFor(async () => (await gmHp.textContent()) === `10/${maxHp}`, "the GM's sheet to show the undone HP");
  }, 120000);
});
