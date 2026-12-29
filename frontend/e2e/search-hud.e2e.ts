/**
 * Flow — the **Search** stealth-countering Quick action: the COMBAT.app surface for the RAW opposed
 * contest (`resolveContest` + `clearHiddenSteps`), driven from the searcher's docked **token command
 * menu** (`token-command-menu` Phase 4; the mech sheet's action grid and choosers are gone). Proves
 * the FUNCTIONAL behavior a human eyeball pass can't stand in for:
 *
 *   1. **Hidden ⇒ un-targetable.** With Skirmish armed (Attack → Skirmish → the rifle: targeting
 *      mode), clicking a Hidden token on the board does not fire (the shared `outOfRangeTargetIds`
 *      gate) — targeting mode stays on, no attack is sent.
 *   2. **The Search card's pick filters to Hidden + in-Sensors-range candidates.** Maneuver → Search
 *      (which replaces the Skirmish aim: one aim board-wide) lists ONLY a Hidden target within the
 *      searcher's frozen Sensors — a non-Hidden bystander and a Hidden-but-out-of-Sensors decoy are
 *      both absent from the select (`searchTargetReason`).
 *   3. **A won contest reveals the target.** Firing Search with a scripted dice source that guarantees
 *      the searcher's win clears the target's Hidden status server-side (the authoritative state, not
 *      just the optimistic UI); the menu lands on Maneuver with Search struck.
 *   4. **Revealed ⇒ targetable again.** Re-arming Skirmish and clicking the now-revealed token FIRES
 *      (targeting mode ends — `outOfRangeTargetIds` no longer excludes it), the mirror-image of (1).
 *
 * ONE GM page drives ONE encounter with four placed mechs: the searcher (carrying one hand-frozen
 * rifle, since a menu Skirmish needs a weapon to arm), a Hidden target within Sensors, a non-Hidden
 * bystander, and a Hidden decoy beyond Sensors range. The 2400px-wide viewport centres the board
 * clear of the menu at the canvas's top-left; canvas token clicks are OS-level mouse events at the
 * token's computed screen pixel. Determinism rides an injected scripted dice source (`diceFor`):
 * Search draws exactly 2 d20s (challenger then defender, no Bolster fold) per resolution, padded
 * with extra entries so the follow-up Skirmish attack (to-hit + damage) never exhausts the source
 * regardless of hit/miss. SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, HIDDEN_STATUS, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { firePanel, gotoStage, loginAsGm, menuAction, menuCard, menuRow, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER = "search-arena";
const SEARCH_HUD_SHOT = `${shotDir()}/search-hud.png`;

const SCOUT = "Scout One";
const GHOST = "Ghost Two"; // Hidden, within Sensors — the legal Search pick
const CLEAR = "Clear Three"; // not Hidden — filtered out of the dropdown
const FAR = "Ghost Four"; // Hidden, beyond Sensors — filtered out of the dropdown

const RIFLE = "Scout Rifle";

type MechArgs = { id: string; name: string; x: number; y: number; sensors?: number; systems?: number; agility?: number; hidden?: boolean; armed?: boolean };

/** A mech combatant (GM-controlled) carrying the frozen Sensors/Systems/Agility Search needs; `armed`
 *  freezes one Range 10 rifle, the weapon a menu Skirmish arms (a weaponless mech's Skirmish card has
 *  no mount to choose). */
function mech({ id, name, x, y, sensors = 10, systems = 0, agility = 0, hidden = false, armed = false }: MechArgs): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      sensors, systems, agility, maxStructure: 4, maxStress: 4, allegiance: "pc",
      weapons: armed
        ? [{ id: "mw_scout_rifle_e2e", name: RIFLE, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }]
        : [],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] : [],
    pos: squareCell(x, y),
  };
}

/** A 24×12 square encounter: searcher (4,4), a Hidden in-range target (11,4), a non-Hidden bystander
 *  (5,4), and a Hidden out-of-Sensors decoy (20,4) — wide enough that the decoy is genuinely out of
 *  the searcher's Sensors (10) while staying on a modest board. */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Search Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 24, height: 12 })).state;
  const combatants = [
    mech({ id: "scout", name: SCOUT, x: 4, y: 4, sensors: 10, systems: 5, armed: true }),
    // x=11: inside Scout's Sensors 10 (|11-4| = 7) and the rifle's Range 10, while FAR at x=20 stays
    // outside Sensors, so the Search pick's filtering holds.
    mech({ id: "ghost", name: GHOST, x: 11, y: 4, hidden: true }),
    mech({ id: "clear", name: CLEAR, x: 5, y: 4, hidden: false }),
    mech({ id: "far", name: FAR, x: 20, y: 4, hidden: true }),
  ];
  for (const c of combatants) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Search — the stealth-countering opposed contest (opposed-check-primitive P3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // Search draws exactly 2 d20s (challenger=15+systems5=20, defender=1+agility0=1 — a clean win,
      // not even riding the tie rule). Padded so a follow-up Skirmish (to-hit + damage) never exhausts
      // the source regardless of hit/miss.
      diceFor: () => scriptedDiceSource([15, 1, 10, 6, 10, 6, 10, 6]),
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM (who controls every mech). The searcher's command menu
   * opens by clicking its token (`menuAction`); no sheet window is opened, since it would cover
   * the menu. Wide viewport: the test clicks mid-board tokens with the menu docked at
   * the canvas's top-left.
   */
  async function openBoard() {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cx: number, cy: number) => ({
      x: wrap.x + view.x + cx * CELL + CELL / 2,
      y: wrap.y + view.y + cy * CELL + CELL / 2,
    });
    return { page, cellCenter };
  }

  test("Hidden un-targetable → filtered Search pick → a won contest reveals it → targetable again", async () => {
    const { page, cellCenter } = await openBoard();
    const ghostCell = cellCenter(11, 4);

    // 1. Hidden ⇒ un-targetable: arm Skirmish (the rifle, targeting mode), click the Hidden Ghost
    // token — the click does not fire (the shared `outOfRangeTargetIds` gate), so the aim stays armed.
    await menuAction(page, "scout", ["Attack", "Skirmish", RIFLE]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    await firePanel(page).waitFor({ timeout: 8000 });
    await page.mouse.click(ghostCell.x, ghostCell.y);
    await page.waitForTimeout(300); // let a (wrongly) fired attack have time to disarm, if it did
    expect(await targetingBanner(page).count()).toBe(1); // still armed — the click did NOT fire

    // 2. Maneuver → Search (replaces the Skirmish aim board-wide) — the Search card's pick lists ONLY
    // the Hidden, in-Sensors-range candidate (Ghost); the non-Hidden bystander (Clear) and the
    // Hidden-but-out-of-Sensors decoy (Far) are both absent.
    const menu = await menuAction(page, "scout", ["Maneuver", "Search"]);
    const searchCard = menuCard(menu, "search");
    await searchCard.waitFor({ timeout: 10000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 }); // one aim board-wide

    const select = searchCard.locator("select[aria-label='search target']");
    await select.waitFor({ timeout: 5000 });
    const optionTexts = (await select.locator("option").allTextContents()).map((t) => t.trim());
    expect(optionTexts).toEqual(["target…", GHOST]);

    // A viewport screenshot (no element screenshot: its implicit auto-scroll would desync the Pixi
    // canvas from the `cellCenter` maths step 4 still clicks with).
    await page.screenshot({ path: SEARCH_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[search-hud] command menu Search card screenshot → ${SEARCH_HUD_SHOT}`);

    // 3. Pick Ghost and fire — the scripted dice guarantee the searcher wins the contest outright.
    // The commit lands the menu on Maneuver, the card holding Search. (Search is not struck: the
    // room routes `request_search` ahead of the once-per-turn ledger, so the engine books no
    // `actionUses.search` and the menu, mirroring it, keeps the row live.)
    await select.selectOption({ label: GHOST });
    await searchCard.locator("button[aria-label='search']").click();
    await menuCard(menu, "maneuver").waitFor({ timeout: 10000 });
    await menuRow(menu, "maneuver", "search").waitFor({ timeout: 5000 });

    // The server-authoritative outcome: Ghost's Hidden status is cleared (revealed).
    await waitFor(
      () => !stack.world.resolveEncounter(ENCOUNTER).state.combatants["ghost"]!.statuses.some((st) => st.name === HIDDEN_STATUS),
      "the won Search clears Ghost's Hidden status on the server",
      { timeoutMs: 8000 },
    );

    // 4. Revealed ⇒ targetable again: re-arm Skirmish, click Ghost's token — it now FIRES (targeting
    // mode ends), the mirror-image of step 1.
    await menuAction(page, "scout", ["Attack", "Skirmish", RIFLE]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    await page.mouse.click(ghostCell.x, ghostCell.y);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 }); // fired — disarmed

    await page.close();
  }, 45000);
});
