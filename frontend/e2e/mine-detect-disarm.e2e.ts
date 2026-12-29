/**
 * Flow — **Detect Mines and Disarm Mine from the token command menu** (`projects/mine-detect-disarm.md`
 * 1.3 and 2.3; Core p.106). Two real Chrome clients on one fight: the GM, and the player whose mech
 * does the work. The enemy's mine is seeded concealed and GM-owned, the state `spawnMine` gives a
 * deployed mine, so the fog-of-war projection keeps it off the player's client until it is detected.
 * What only a browser proves here:
 *
 *   1. **Hidden ⇒ nothing to disarm.** Before any sweep the player's Disarm Mine card shows its empty
 *      state: the card reads only the player's own projected state.
 *   2. **A passed sweep reveals the mine on the player's client**: Maneuver → Detect Mines (one click,
 *      no target) lands the reveal server-side, both COMMS feeds carry the Detect Mines card with its
 *      outcome line, and the player's Disarm Mine card now offers the mine.
 *   3. **A passed disarm removes it**: DISARM on the card, the mine leaves the server state.
 *   4. **A failed sweep reveals nothing**: the card reads "Detects nothing." and the mine stays
 *      concealed server-side.
 *   5. **A failed disarm detonates the mine on the disarmer** and, when the burst costs the disarmer a
 *      structure point, the System Trauma pick (Core p.80) comes to the player as a `PromptModal`;
 *      the system the player clicks is the one destroyed (2.2, through the client's answer path).
 *
 * Each case owns its own encounter so one case's spent actions and removed mine never reach the
 * next. Determinism rides the scripted dice (`diceFor`, per encounter).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource, spawnMine } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { loginAsGm, loginAsPlayer, menuAction, menuCard, openCombat, openResultCard } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const DETECT_ENC = "mines-detect-disarm";
const MISS_ENC = "mines-detect-miss";
const BLAST_ENC = "mines-disarm-blast";
const SHOT = `${shotDir()}/mine-detect-disarm.png`;

const MINE_NAME = "Bouncer";

/**
 * The player's mech ("Sapper", `pilot-1`'s): Systems 0, Sensors 5, and three ordinary systems so a
 * System Trauma pick has a real choice. `hp` 5 makes a failed save against the 5-damage burst lethal.
 */
function sapper(hp = 20): Combatant {
  return {
    id: "sapper",
    kind: "mech",
    name: "Sapper",
    controllerSlotId: "pilot-1",
    base: {
      maxHp: hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10,
      sensors: 5, systems: 0, maxStructure: 3, maxStress: 4, allegiance: "pc", weapons: [],
      coreActionIds: coreActionIdsFor("mech"),
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp, heat: 0, structure: 3, stress: 4 },
    statuses: [],
    pos: squareCell(3, 3),
  };
}

/** The enemy's mine, adjacent to the sapper: Burst 1, 1d6 kinetic, a Systems save DC 10. `concealed` is `spawnMine`'s default. */
function enemyMine(revealed = false): Combatant {
  const mine = unwrap(spawnMine({ combatantId: "mine", name: MINE_NAME, burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 }));
  return { ...mine, pos: squareCell(4, 3), ...(revealed ? { concealed: false } : {}) };
}

function encounter(id: string, opts: { hp?: number; revealed?: boolean } = {}): EncounterState {
  let s = emptyEncounter(id, "Minefield", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 8 })).state;
  for (const combatant of [sapper(opts.hp), enemyMine(opts.revealed)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant })).state;
  return s;
}

/**
 * The dice each encounter's room draws, in order:
 * - DETECT: the sweep's d20 `15` (pass), then the disarm's d20 `15` (pass).
 * - MISS: the sweep's d20 `2` (fail).
 * - BLAST: the disarm's d20 `2` (fail) → the burst's 1d6 `5` → the sapper's save d20 `1` (fail, the
 *   full 5 on 5 HP) → its structure pool d6 `3` (System Trauma) → category d6 `5` (a system) ⇒ the
 *   halt. The trailing `99`s would show up as a re-roll on the answered re-submit.
 */
const DICE: Record<string, number[]> = {
  [DETECT_ENC]: [15, 15],
  [MISS_ENC]: [2],
  [BLAST_ENC]: [2, 5, 1, 3, 5, 99, 99],
};

const commsFeed = (page: Page) => page.locator(".shell-comms-body .comms-feed");

/**
 * The mine check's COMMS card, found by its narrated story line (`Sapper sweeps for mines — PASS.`)
 * and the outcome row it closes on, then opened and that row awaited visible
 * (`narration-ledger-retirement` 5.3). The outcome is part of the match because the COMMS feed is
 * the table's: an earlier case's card for the same check is already in it, and a match on the story
 * alone finds that card until this case's lands. COMMS holds a roll's card until its dice land
 * (`feedHold.ts`), so where the browser gets a WebGL context and the dice really tumble, the new card
 * shows only after this has looked.
 */
async function openMineCard(page: Page, story: string, outcome: string): Promise<void> {
  const card = await openResultCard(commsFeed(page).locator(".comms-line-resolution", { hasText: story }).filter({ hasText: outcome }).last());
  await card.getByText(outcome).waitFor({ timeout: 10000 });
}
const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

describe.skipIf(chrome === null)("COMBAT.app Detect Mines / Disarm Mine (mine-detect-disarm)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: (id) => scriptedDiceSource(DICE[id] ?? []),
      encounters: {
        [DETECT_ENC]: { snapshot: { state: encounter(DETECT_ENC) } },
        [MISS_ENC]: { snapshot: { state: encounter(MISS_ENC) } },
        [BLAST_ENC]: { snapshot: { state: encounter(BLAST_ENC, { hp: 5, revealed: true }) } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The GM and the player on `encounterId`, made the live fight so the player is admitted. */
  async function openBoth(encounterId: string): Promise<{ gm: Page; player: Page }> {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId } }, "gm");
    const gm = await stack.newPage();
    const player = await stack.newPage();
    await gm.setViewportSize({ width: 1600, height: 1000 });
    await player.setViewportSize({ width: 1600, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, encounterId);
    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, encounterId);
    return { gm, player };
  }

  const serverMine = (encounterId: string) => stack.world.resolveEncounter(encounterId).state.combatants["mine"];

  test("a passed sweep reveals the enemy's mine on the player's client, and a passed disarm removes it", async () => {
    const { gm, player } = await openBoth(DETECT_ENC);

    // 1. Before the sweep the mine is not on the player's client, so the Disarm Mine card has nothing.
    let menu = await menuAction(player, "sapper", ["Maneuver", "Disarm Mine"]);
    const emptyCard = menuCard(menu, "disarm_mine");
    await emptyCard.getByText("NO DETECTED MINE ADJACENT").waitFor({ timeout: 10000 });

    // 2. Detect Mines: one click, no target.
    await menuAction(player, "sapper", ["Maneuver", "Detect Mines"]);
    await waitFor(() => serverMine(DETECT_ENC)?.concealed === false, "the passed sweep reveals the mine server-side", { timeoutMs: 10000 });
    for (const page of [player, gm]) {
      await openMineCard(page, "Sapper sweeps for mines", "Revealed 1 hidden mine.");
    }

    // The player's own client now holds the mine: the Disarm Mine card offers it.
    menu = await menuAction(player, "sapper", ["Maneuver", "Disarm Mine"]);
    const card = menuCard(menu, "disarm_mine");
    const select = card.locator("select[aria-label='mine to disarm']");
    await select.waitFor({ timeout: 10000 });
    expect((await select.locator("option").allTextContents()).map((t) => t.trim())).toEqual(["mine…", MINE_NAME]);
    await player.screenshot({ path: SHOT });
    // eslint-disable-next-line no-console
    console.log(`[mine-detect-disarm] Disarm Mine card screenshot → ${SHOT}`);

    // 3. DISARM: a pass removes the mine cleanly.
    await select.selectOption({ label: MINE_NAME });
    await card.locator("button[aria-label='disarm']").click();
    await waitFor(() => serverMine(DETECT_ENC) === undefined, "the passed disarm removes the mine", { timeoutMs: 10000 });
    await openMineCard(player, `Sapper disarms the ${MINE_NAME}`, "The mine is disarmed and removed.");
    expect(stack.world.resolveEncounter(DETECT_ENC).state.combatants["sapper"]!.current.hp).toBe(20);
  }, 60000);

  test("a failed sweep detects nothing and the mine stays hidden", async () => {
    const { player } = await openBoth(MISS_ENC);
    await menuAction(player, "sapper", ["Maneuver", "Detect Mines"]);
    await openMineCard(player, "Sapper sweeps for mines", "Detects nothing.");
    expect(serverMine(MISS_ENC)?.concealed).toBe(true);
    const menu = await menuAction(player, "sapper", ["Maneuver", "Disarm Mine"]);
    await menuCard(menu, "disarm_mine").getByText("NO DETECTED MINE ADJACENT").waitFor({ timeout: 10000 });
  }, 60000);

  test("a failed disarm detonates the mine on the disarmer, and the player picks the system it destroys", async () => {
    const { player } = await openBoth(BLAST_ENC);
    const menu = await menuAction(player, "sapper", ["Maneuver", "Disarm Mine"]);
    const card = menuCard(menu, "disarm_mine");
    const select = card.locator("select[aria-label='mine to disarm']");
    await select.waitFor({ timeout: 10000 });
    await select.selectOption({ label: MINE_NAME });
    await card.locator("button[aria-label='disarm']").click();

    // The burst drops the sapper to 0 HP: its owner picks which system System Trauma destroys.
    const modal = promptModal(player);
    await modal.waitFor({ timeout: 15000 });
    expect(serverMine(BLAST_ENC)).toBeDefined(); // halted: nothing applied yet
    await modal.getByRole("button", { name: "Personalizations" }).click();

    await waitFor(() => serverMine(BLAST_ENC) === undefined, "the answered disarm commits: the mine is spent", { timeoutMs: 10000 });
    const sapperNow = stack.world.resolveEncounter(BLAST_ENC).state.combatants["sapper"]!;
    expect(sapperNow.current.structure).toBe(2);
    expect(sapperNow.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(sapperNow.current.resources?.["destroyed:system:0"]).toBeUndefined();
    await openMineCard(player, `Sapper disarms the ${MINE_NAME}`, "The mine detonates.");
  }, 60000);
});
