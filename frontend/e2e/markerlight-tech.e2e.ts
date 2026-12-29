/**
 * Flow — **a system-granted Full Tech attack fires from the mech's token command menu**. SSC
 * Markerlight (`ms_markerlight:0`) is a Full Tech system whose granted row (Use Equipment →
 * Markerlight) is a REAL fire row, not an advisory "GM adjudicates" row: choosing it sets the
 * `tech_attack` aim mode (targeting mode), and clicking an enemy token drives
 * `request_attack { tech: true, weapon: "ms_markerlight:0" }` over the wire — the target takes 2
 * heat and gains Lock On, authoritatively.
 *
 * **Real core-rulebook sidecar required.** `ms_markerlight`'s `{ add_heat, add_status }` clause
 * lives only in `packs/core-rulebook/sidecar/overlay/ms_markerlight.json`; without it the row's
 * `resolvable` reads false against the bare `SEED_OVERLAY` and the menu row is greyed ("GM adjudicates").
 *
 * **No license step.** `deployMech` (`frontend/src/lib/encounter/deploy.ts`) calls `spawnMech`
 * directly, which freezes `techAttackActions` off the loadout's `systems` list with no license
 * check (`packages/rules/src/encounter/spawn.ts`). `set-license` is a CLI-tier concern
 * (`equip_system`'s reducer gate), not something `deployMech` ever consults.
 *
 * **TWO separate encounters**, mirroring `cli/proofs/markerlight.test.ts`. Full Tech spends the whole
 * turn budget, so re-firing the same carrier a second time in one encounter would need round/
 * turn-order choreography this flow doesn't need:
 *   - `ML_FIRE_ENC` — the positive case: a Markerlight-equipped attacker fires the granted row at
 *     a fresh opposite-side NPC target. Proves the row is live, the crosshair arms
 *     (`combat-stage-targeting`), and the fire lands (2 heat + Lock On, server-authoritative).
 *   - `ML_NOFIRE_ENC` — the `AttackMatch.actionId` over-grant guard: a SEPARATE
 *     Markerlight-equipped attacker, ALSO carrying an ordinary Assault Rifle, fires an ORDINARY
 *     Skirmish shot (Attack → Skirmish → its mount) at a fresh target. The clause's `match.actionId: "ms_markerlight:0"` must not
 *     fire for a plain weapon attack — asserted only once a positive echo (the target's HP actually
 *     dropping) proves the ordinary attack really landed, so the "zero extra heat" read isn't hollow.
 *
 * Both carriers are pre-`activate_unit`ed in the seed so a live turn budget is never the blocker
 * being tested. Dice are scripted for a guaranteed hit in both encounters (`ms_markerlight`'s clause
 * only fires on `match.hit: true`, and a real-dice miss would make the fire-lands assertion
 * flaky/vacuous, per house rule). Tech attacks skip weapon damage entirely (`resolve/attack.ts`'s
 * `skipWeaponDamage = intent.tech || …`), so the tech attack needs exactly ONE d20 draw; the
 * ordinary rifle Skirmish needs a to-hit d20 plus its damage roll(s), generously padded so an
 * unexpected extra draw fails LOUD (an exhausted-dice crash) rather than silently falling back to
 * real random dice.
 *
 * Target: a hand-built NPC-side `Combatant` (not `deployMech` — there's no roster pilot behind it)
 * at `allegiance: "npc"`, non-Biological (no statuses at all, so `immuneToTechAction` never fires),
 * well within the Everest's frozen Sensors 10. **`refereeIntent.ts` hard-rejects ANY tech attack
 * (not just Invade) against a same-side unit, and two `spawnMech`-built pilot mechs would BOTH
 * freeze `allegiance: "pc"`** — so the target can never be a second roster mech.
 *
 * Both carriers are the acting unit, so the GM's page shows each one's command menu unasked; no
 * sheet window is opened (it would cover the board beside the menu). WIDE (2400px) viewport so the centred board
 * clears the menu at the canvas's top-left (attacker at (4,4), target at (12,4) — Chebyshev distance
 * 8, inside Sensors 10 and inside the rifle's Range 10). SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  hasStatus,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { coreActionIdsFor, randomDiceSource, scriptedDiceSource } from "@lancer-vtt/rules";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor as waitForHarness, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { clickMenuRow, commandMenu, gotoStage, loginAsGm, menuAction, menuCard, openUnitSheet, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";
import type { Page } from "playwright-core";

const chrome = resolveChrome();

const ML_FIRE_ENC = "markerlight-fire";
const ML_NOFIRE_ENC = "markerlight-no-overgrant";
const ML_HOT_ENC = "markerlight-overheat";
const FIRE_SHOT = `${shotDir()}/markerlight-fired.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const MARKERLIGHT_SYS = "ms_markerlight";
const MARKERLIGHT_ACTION_ID = `${MARKERLIGHT_SYS}:0`;
const RIFLE = "mw_assault_rifle";

const ATTACKER_NAME = "Spotter";
const ATTACKER2_NAME = "Spotter Rifle";
const TARGET_NAME = "Hostile Alpha";
const TARGET2_NAME = "Hostile Beta";

const ATTACKER_POS = { x: 4, y: 4 };
const TARGET_POS = { x: 12, y: 4 }; // Chebyshev distance 8 — inside Everest Sensors 10, inside rifle Range 10

const CELL = 40;

// ── Fixture builders ────────────────────────────────────────────────────────────────────────

type Mount = { type: string; slots: { weaponId: string }[] };

/** A level-2 Everest pilot; `systems`/`mounts` freeze the granted system / mounted weapon onto the mech base (`spawnMech`). */
function everestPilot(args: { id: string; mechName: string; systems: string[]; mounts?: Mount[] }): PilotData {
  const { id, mechName, systems, mounts = [] } = args;
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts, systems }] }],
    owner: "gm",
  };
}

/** Deploy one Everest via the REAL `deployMech` seam (no license check — see the file doc comment), place it, and pre-`activate_unit` it so a live turn budget is never the blocker under test. */
function deployAttacker(
  s: EncounterState,
  compendium: ReturnType<typeof loadCoreCompendium>,
  args: { id: string; name: string; pos: { x: number; y: number }; systems: string[]; mounts?: Mount[] },
): EncounterState {
  const d = deployMech({
    actorId: "gm",
    pilot: everestPilot({ id: args.id, mechName: args.name, systems: args.systems, mounts: args.mounts }),
    mechIdx: 0,
    compendium,
    combatantId: args.id,
  });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: { grid: "square", x: args.pos.x, y: args.pos.y } })).state;
  next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: args.id })).state;
  return next;
}

/**
 * A hand-built, weaponless, opposite-side NPC target (NOT `deployMech`: there's no roster pilot
 * behind an enemy target). No statuses ⇒ non-Biological, non-immune (`immuneToTechAction` reads off
 * statuses only). `allegiance: "npc"` — the opposite side from every `spawnMech`-built attacker
 * (`spawnMech` always freezes `"pc"`), so `refereeIntent.ts`'s same-side tech-attack rejection never
 * triggers.
 */
function npcTarget(args: { id: string; name: string; pos: { x: number; y: number } }): Combatant {
  const { id, name, pos } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      weapons: [],
      allegiance: "npc",
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(pos.x, pos.y),
  };
}

/** ML_FIRE_ENC — the positive case: a Markerlight-equipped attacker (no other weapons) and a fresh opposite-side target, both pre-placed/pre-activated. */
function markerlightFireEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ML_FIRE_ENC, "Markerlight Fire", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 10 })).state;
  s = deployAttacker(s, compendium, { id: "atk", name: ATTACKER_NAME, pos: ATTACKER_POS, systems: [MARKERLIGHT_SYS] });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "target", name: TARGET_NAME, pos: TARGET_POS }) })).state;
  return s;
}

/** ML_NOFIRE_ENC — the negative case: a SEPARATE Markerlight-equipped attacker that ALSO carries an ordinary Assault Rifle, and a fresh opposite-side target, for the over-grant guard proof (`AttackMatch.actionId`). */
function markerlightNoOvergrantEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ML_NOFIRE_ENC, "Markerlight No Overgrant", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 10 })).state;
  s = deployAttacker(s, compendium, {
    id: "atk2",
    name: ATTACKER2_NAME,
    pos: ATTACKER_POS,
    systems: [MARKERLIGHT_SYS],
    mounts: [{ type: "Main", slots: [{ weaponId: RIFLE }] }],
  });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "target2", name: TARGET2_NAME, pos: TARGET_POS }) })).state;
  return s;
}

/**
 * ML_HOT_ENC — `ll1-readiness` 3.5: the same fire, at a target already at 5/6 heat. Markerlight's
 * +2 is effect heat (`add_heat`), which now runs the heat cascade: fill to the cap, mark 1 Stress,
 * roll the Overheating table, clear heat, re-take the 1 over.
 */
function markerlightOverheatEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ML_HOT_ENC, "Markerlight Overheat", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 10 })).state;
  s = deployAttacker(s, compendium, { id: "atk", name: ATTACKER_NAME, pos: ATTACKER_POS, systems: [MARKERLIGHT_SYS] });
  const target = npcTarget({ id: "target", name: TARGET_NAME, pos: TARGET_POS });
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...target, current: { ...target.current, heat: 5 } } })).state;
}

describe.skipIf(chrome === null)("System-granted Full Tech attack fires in the browser (system-granted-tech-attacks Phase 3 part 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ML_FIRE_ENC]: { snapshot: { state: markerlightFireEncounter() } },
        [ML_NOFIRE_ENC]: { snapshot: { state: markerlightNoOvergrantEncounter() } },
        [ML_HOT_ENC]: { snapshot: { state: markerlightOverheatEncounter() } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
      // ML_FIRE_ENC: the tech attack needs exactly ONE d20 draw (accuracy 0, tech attacks skip
      // weapon damage entirely — `resolve/attack.ts`'s `skipWeaponDamage`); 20 clears the target's
      // Evasion/E-Defense 8 comfortably. One spare so an unexpected extra draw fails LOUD instead
      // of silently falling through to real random dice.
      // ML_NOFIRE_ENC: an ORDINARY rifle Skirmish needs a to-hit d20 plus its damage roll(s); the
      // exact draw count isn't hand-derived, just generously padded.
      diceFor: (encId) =>
        encId === ML_FIRE_ENC
          ? scriptedDiceSource([20, 20])
          : encId === ML_NOFIRE_ENC
            ? scriptedDiceSource([20, 4, 4, 4, 4, 4])
            : encId === ML_HOT_ENC
              ? // the tech d20 20, then the Overheating table's 1d6 (1 Stress marked): 6, Emergency Shunt.
                scriptedDiceSource([20, 6, 6])
              : randomDiceSource(),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to a combat surface, centre the view, and return page/px for token-position math. */
  async function openBoard(enc: string, boardTitle: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, enc);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(enc).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const px = (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });
    return { page, px };
  }

  /** The pre-activated carrier's command menu shows unasked (it is the acting unit), reading YOUR TURN. */
  async function expectActing(page: Page, unitId: string): Promise<void> {
    const menu = commandMenu(page, unitId);
    await menu.waitFor({ timeout: 15000 });
    await waitForHarness(async () => ((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim() === "YOUR TURN", `${unitId}'s menu reads YOUR TURN (pre-activated in the seed)`, { timeoutMs: 8000 });
  }

  test("Markerlight: the granted row is LIVE under Use Equipment → arms targeting mode → firing on an enemy token lands 2 heat + Lock On", async () => {
    const { page, px } = await openBoard(ML_FIRE_ENC, "Markerlight Fire");
    await expectActing(page, "atk");

    // ── Assertion 1: the row is present and LIVE (not greyed as "GM adjudicates") — proves the
    // sidecar-overlay filter widening AND `techAttackResolvable` both work. This is also the flow's
    // first blocking wait (the row can't render before the client's own sidecar-overlay fetch
    // settles), so it's as early as this assertion can land. ──
    const menu = await menuAction(page, "atk", ["Use Equipment"]);
    const row = menuCard(menu, "equipment").locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Markerlight" }) });
    await row.waitFor({ timeout: 8000 });
    expect(await row.getAttribute("aria-disabled")).toBeNull();

    // Sanity, computed before the fire — the target starts clean.
    const before = stack.world.resolveEncounter(ML_FIRE_ENC).state;
    expect(before.combatants.target!.current.heat).toBe(0);
    expect(hasStatus(before.combatants.target!.statuses, "Lock On")).toBe(false);

    // ── Arm the `tech_attack` aim (the granted row's `route === "attack"` branch) — no chooser
    // step, the composite action id is already named at arm time. ──
    await clickMenuRow(row);

    // ── Assertion 2 (REQUIRED — the only proof of the `targetPicking` enumeration, which no
    // unit-test seam covers): the stage carries `combat-stage-targeting` the instant the row arms
    // (`CombatApp.tsx`'s `targetPicking` list → `CombatStage.tsx`), and targeting mode's banner shows. ──
    await page.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });
    await targetingBanner(page).waitFor({ timeout: 5000 });

    // ── Fire: click the enemy token — `fireAt`'s `tech_attack` branch sends
    // `request_attack { tech: true, weapon: "ms_markerlight:0" }`. ──
    const targetPx = px(TARGET_POS);
    await page.mouse.click(targetPx.x, targetPx.y);

    // ── Assertion 3: the fire lands — graded on AUTHORITATIVE server state, never the DOM. ──
    await waitForHarness(
      async () => stack.world.resolveEncounter(ML_FIRE_ENC).state.combatants.target!.current.heat === 2,
      "target's heat rises by exactly 2 after the Markerlight tech attack resolves",
      { timeoutMs: 10000 },
    );
    const after = stack.world.resolveEncounter(ML_FIRE_ENC).state;
    expect(after.combatants.target!.current.heat).toBe(2);
    expect(hasStatus(after.combatants.target!.statuses, "Lock On")).toBe(true);
    // The soft-cover denial's mark (`ll1-readiness` 2.7): while the Lock On holds, attacks on the
    // target ignore its soft cover (the cover fold itself is proven in the entry test).
    expect(hasStatus(after.combatants.target!.statuses, "Markerlit")).toBe(true);

    // The crosshair disarms once the one-shot tech attack resolves (aim clears on fire).
    await page.locator(".combat-stage-targeting").waitFor({ state: "detached", timeout: 5000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 5000 });

    await page.screenshot({ path: FIRE_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[markerlight-tech] Markerlight fired board screenshot → ${FIRE_SHOT}`);

    // ── Assertion 4 (`ll1-readiness` 3.7): "until the Lock On is cleared". The GM clears the
    // target's Lock On with its sheet's ×, and the mark goes with it on the server. ──
    const sheet = await openUnitSheet(page, "target", { at: px(TARGET_POS) });
    await sheet.locator(".unit-sheet-statuses").getByRole("button", { name: "remove Lock On", exact: true }).click({ timeout: 8000 });
    await waitForHarness(
      async () => !hasStatus(stack.world.resolveEncounter(ML_FIRE_ENC).state.combatants.target!.statuses, "Lock On"),
      "the GM's remove reaches the server",
      { timeoutMs: 10000 },
    );
    expect(hasStatus(stack.world.resolveEncounter(ML_FIRE_ENC).state.combatants.target!.statuses, "Markerlit")).toBe(false);

    await page.close();
  }, 45000);

  test("Markerlight: an ORDINARY Skirmish attack by the same equipped carrier applies ZERO extra heat (the AttackMatch.actionId over-grant guard)", async () => {
    const { page, px } = await openBoard(ML_NOFIRE_ENC, "Markerlight No Overgrant");
    await expectActing(page, "atk2");

    // Sanity, computed before the shot — the target starts clean and at full HP (so a real HP drop
    // below max is available as the positive echo below).
    const before = stack.world.resolveEncounter(ML_NOFIRE_ENC).state;
    expect(before.combatants.target2!.current.heat).toBe(0);
    expect(before.combatants.target2!.current.hp).toBe(20);

    // Fire the ORDINARY Assault Rifle via the normal Skirmish path (Attack → Skirmish → its mount
    // arms the rifle) — NOT the granted Markerlight row (that row stays untouched for this test).
    await menuAction(page, "atk2", ["Attack", "Skirmish", "Assault Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const targetPx = px(TARGET_POS);
    await page.mouse.click(targetPx.x, targetPx.y);

    // A DAMAGING attack opens the defender's Brace reaction window and PAUSES the resolution: no HP
    // moves, no action is spent, and no rejection is raised until it's answered. The POSITIVE test
    // never hits this because a tech attack deals no weapon damage (`resolve/attack.ts`'s
    // `skipWeaponDamage` is true for `intent.tech`), so there is nothing to react to. Decline so
    // the full hit lands; Decline also spends no reaction (only Brace does), which keeps this
    // fixture's ledger clean.
    const bracePrompt = page.locator(".combat-asks");
    await bracePrompt.waitFor({ timeout: 8000 });
    await bracePrompt.getByRole("button", { name: "Decline" }).click();

    // ── Establish the window BEFORE asserting the negative (a hollow-negative guard): the rifle's
    // real Kinetic damage must have actually landed — the target's HP drops below its starting 20
    // — before "zero extra heat" means anything. Graded on authoritative server state. ──
    await waitForHarness(
      async () => stack.world.resolveEncounter(ML_NOFIRE_ENC).state.combatants.target2!.current.hp < 20,
      "target2's HP drops below full after the ordinary rifle Skirmish resolves (the positive echo the shot really landed)",
      { timeoutMs: 10000 },
    );

    // ── The over-grant negative, now meaningfully windowed. `ms_markerlight`'s
    // clause matches `actionId: "ms_markerlight:0"` only; an ordinary weapon attack's `actionId`
    // never equals that, so the clause must not fire alongside it. ──
    const after = stack.world.resolveEncounter(ML_NOFIRE_ENC).state;
    expect(after.combatants.target2!.current.heat).toBe(0);
    expect(hasStatus(after.combatants.target2!.statuses, "Lock On")).toBe(false);

    await page.close();
  }, 45000);

  test("Markerlight's +2 heat overheats a target at 5/6: 1 Stress marked, the Overheating table rolled, heat cleared and the 1 over re-taken", async () => {
    const { page, px } = await openBoard(ML_HOT_ENC, "Markerlight Overheat");
    await expectActing(page, "atk");
    const menu = await menuAction(page, "atk", ["Use Equipment"]);
    const row = menuCard(menu, "equipment").locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Markerlight" }) });
    await row.waitFor({ timeout: 8000 });
    await clickMenuRow(row);
    await targetingBanner(page).waitFor({ timeout: 5000 });
    const targetPx = px(TARGET_POS);
    await page.mouse.click(targetPx.x, targetPx.y);

    await waitForHarness(
      async () => stack.world.resolveEncounter(ML_HOT_ENC).state.combatants.target!.current.stress === 3,
      "the overheat marks 1 Stress on the target",
      { timeoutMs: 10000 },
    );
    const after = stack.world.resolveEncounter(ML_HOT_ENC).state.combatants.target!;
    expect(after.current.heat).toBe(1);
    // Emergency Shunt (a 6 on the Overheating roll): Impaired.
    expect(hasStatus(after.statuses, "Impaired")).toBe(true);
    await page.close();
  }, 45000);
});
