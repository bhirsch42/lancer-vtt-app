/**
 * Flow — a mech's **Skirmish from the token command menu** (`token-command-menu` Phase 4; the
 * sheet's inline `SkirmishChooser` it used to drive is now the NPC sheet's and the fixed-target
 * shots').
 *
 * It boots ONE stack seeding several encounters, each a placed Everest: `arena` with a **weaponed**
 * mech (an Assault Rifle frozen into `base.weapons` via the production `deployMech` → `spawnMech`
 * path) and `solo` with a **weaponless** mech (empty loadout → `base.weapons === []`). It logs in as
 * the GM, drives the canonical `/combat/$encounterId` surface, opens each mech's command menu from
 * its token (`menuAction`), and asserts:
 *
 *   - **weaponed mech** — Attack → Skirmish lists one mount row per frozen weapon (the weapon's name
 *     "Assault Rifle" + a non-empty damage line); choosing the mount arms the weapon (targeting
 *     mode), and the menu's fire card lists it selected with the acc/diff `±` stepper, which
 *     steps `.skirmish-hud-acc-val` from `0` to `+1`. Screenshots the panel to `shotDir()`.
 *   - **weaponless mech** — Attack → Skirmish opens its card with no mount row.
 *
 * **The Skirmish Aux-rider surface** (the Barrage side is `barrage-hud.e2e.ts`). Two more encounters,
 * each a `deployMech`-seeded mech whose ONE mount carries a Main + a sibling Auxiliary-sized weapon
 * (`mw_assault_rifle` + `mw_pistol`), pre-activated so the menu shows unasked:
 *   - **`skirmish-rider`** — choose the mount (the Main arms), fire at the target: targeting mode
 *     STAYS ON (the `keepForRider` gate in `CombatApp.tsx`'s `fireAt`) and the fire card selects
 *     the ONE eligible Aux, marked as the free rider, with STOP FIRING as the exit. Firing the rider
 *     is a genuinely free continuation — the synced `turn.budget.actions` is unchanged from right
 *     after the primary — and the lock auto-closes (Skirmish caps at exactly one rider).
 *   - **`skirmish-decline`** — same primary shot, then STOP FIRING instead of the rider. Seeded with
 *     EXACTLY one Quick action, so the lock closes on its one fired weapon and the menu lands on
 *     Attack with Skirmish struck — proving the decline, not a fire.
 *   - **`flex-rider`** — two Aux weapons on one Flex mount both resolve in one Skirmish.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { randomDiceSource, scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, menuCard, menuRow, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ARMED_ENCOUNTER = "arena";
const UNARMED_ENCOUNTER = "solo";
const SKIRMISH_HUD_SHOT = `${shotDir()}/skirmish-hud.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const ARMED_NAME = "Everest One";
const UNARMED_NAME = "Everest Two";
/** The Assault Rifle (Kinetic 1d6, Reliable 2) — the weapon frozen onto the mech base (spawn.test model). */
const WEAPON_ID = "mw_assault_rifle";
const WEAPON_NAME = "Assault Rifle";

// --- The Skirmish Aux-rider surface ---
const SKIRMISH_RIDER = "skirmish-rider";
const SKIRMISH_DECLINE = "skirmish-decline";
const RIDER_MECH_NAME = "Rider Skirmisher";
const DECLINE_MECH_NAME = "Decline Skirmisher";
/** A Main weapon — a real compendium id, not a hand-rolled mirror. */
const RIDER_MAIN_ID = WEAPON_ID;
/** A genuinely Auxiliary-SIZED weapon (`WeaponProfile.mount === "Auxiliary"`), not just an Aux-typed mount. */
const RIDER_AUX_ID = "mw_pistol";

/** A level-2 Everest pilot; `mounts` decides whether the deployed mech freezes a weapon. */
function everestPilot(mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner: "gm",
  };
}

type EncounterSeed = { id: string; title: string; mechName: string; mounts: { type: string; slots: { weaponId: string }[] }[] };

/** A 12×12 square encounter with ONE real, placed Everest mech at (4, 4), armed per `mounts`. */
function seededEncounter({ id, title, mechName, mounts }: EncounterSeed): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(mechName, mounts), mechIdx: 0, compendium, combatantId: "mech1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mech1", to: { grid: "square", x: 4, y: 4 } })).state;
  return s;
}

/** A weaponless NPC target (no Brace round-trip — Brace is offered only to mech targets). */
function npcTarget(args: { id: string; name: string; x: number; y: number }): Combatant {
  const { id, name, x, y } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A 12×12 square encounter with a real, `deployMech`-seeded Skirmish-rider attacker (4,4) — ONE
 * mount carrying a Main + a sibling Auxiliary (Gotcha 3: `deployMech`/`spawnMech` is what actually
 * freezes `base.mounts`; a raw `add_combatant` literal would silently degrade `isRiderShot`
 * to the old flat cap) — plus a lone NPC target (5,4), already ACTIVATED (`activate_unit`).
 * `actionsOverride`, when given, pins `turn.budget.actions` directly, bypassing the fresh
 * `ACTIONS_PER_TURN` allotment `activate_unit` itself sets — the decline-path fixture uses this to
 * leave EXACTLY one Quick action, so firing the one Skirmish primary exhausts the budget and the
 * chooser genuinely reaches the `spent` render state once `END SKIRMISH` closes the lock.
 */
function riderEncounter(args: { id: string; title: string; mechName: string; actionsOverride?: number }): EncounterState {
  const { id, title, mechName, actionsOverride } = args;
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const mounts = [{ type: "Main/Aux", slots: [{ weaponId: RIDER_MAIN_ID }, { weaponId: RIDER_AUX_ID }] }];
  const d = deployMech({ actorId: "gm", pilot: everestPilot(mechName, mounts), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "d1", name: "Rider Target", x: 5, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  if (actionsOverride !== undefined) {
    const turn = s.activation.turn;
    if (turn.phase === "acting") {
      s = { ...s, activation: { ...s.activation, turn: { ...turn, budget: { ...turn.budget, actions: actionsOverride } } } };
    }
  }
  return s;
}

// --- Both Aux weapons on a Flex mount fire in one Skirmish activation. Extends THIS flow (the
// closest seeded combat surface) rather than authoring a new one: the fixture shape, the
// `openAndArmSkirmish` driver, and the rider-badge assertions above are reused verbatim — only the
// mount TYPE changes (Main/Aux → Flex), and the target's HP is read back to prove each shot
// actually RESOLVED (dice rolled, damage applied), not merely fired.
const FLEX_RIDER = "flex-rider";
const FLEX_MECH_NAME = "Flex Skirmisher";
/**
 * TWO Auxiliary weapons in one Flex mount's two slots, which `MOUNT_SLOT_SIZES.Flex` allows (RAW
 * core p.32: "up to two AUXILIARY weapons"). Distinct ids (Pistol + Hand Cannon, both plain
 * single-target Kinetic weapons, no Loading-state ambiguity at a fresh spawn — `isWeaponLoaded`'s
 * "absent key == loaded" default) so the two shots are trivially distinguishable below.
 */
const FLEX_AUX_PRIMARY_ID = RIDER_AUX_ID; // "mw_pistol" — Auxiliary, Kinetic 1d3, Reliable 1
const FLEX_AUX_RIDER_ID = "mw_hand_cannon"; // Auxiliary, Kinetic 1d6, Loading + Reliable 1

/** Deterministic dice for `FLEX_RIDER` only: `[15, 3, 15, 4]` — each shot draws d20 then its
 * damage die. d20=15 hits the target's Evasion 8 (no crit). Primary (Pistol, 1d3) rolls
 * damage=3, rider (Hand Cannon, 1d6) rolls damage=4, so the two shots are independently
 * distinguishable by the exact HP drop each one causes — proving BOTH resolved, not just that
 * the second didn't error. */
function diceForEncounter(id: string) {
  return id === FLEX_RIDER ? scriptedDiceSource([15, 3, 15, 4]) : randomDiceSource();
}

/** Mirrors `riderEncounter`, but the one mount is Flex-typed with two DISTINCT Aux weapons. */
function flexRiderEncounter(args: { id: string; title: string; mechName: string }): EncounterState {
  const { id, title, mechName } = args;
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const mounts = [{ type: "Flex", slots: [{ weaponId: FLEX_AUX_PRIMARY_ID }, { weaponId: FLEX_AUX_RIDER_ID }] }];
  const d = deployMech({ actorId: "gm", pilot: everestPilot(mechName, mounts), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "d1", name: "Flex Target", x: 5, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app inline skirmish chooser (quick-skirmish-hud)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: diceForEncounter,
      encounters: {
        [ARMED_ENCOUNTER]: { snapshot: { state: seededEncounter({ id: ARMED_ENCOUNTER, title: "Arena", mechName: ARMED_NAME, mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }) } },
        [UNARMED_ENCOUNTER]: { snapshot: { state: seededEncounter({ id: UNARMED_ENCOUNTER, title: "Solo", mechName: UNARMED_NAME, mounts: [] }) } },
        [SKIRMISH_RIDER]: { snapshot: { state: riderEncounter({ id: SKIRMISH_RIDER, title: "Skirmish Rider", mechName: RIDER_MECH_NAME }) } },
        [SKIRMISH_DECLINE]: { snapshot: { state: riderEncounter({ id: SKIRMISH_DECLINE, title: "Skirmish Decline", mechName: DECLINE_MECH_NAME, actionsOverride: 1 }) } },
        [FLEX_RIDER]: { snapshot: { state: flexRiderEncounter({ id: FLEX_RIDER, title: "Flex Rider", mechName: FLEX_MECH_NAME }) } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to a combat surface as the GM. The GM controls every mech, so each unit's command menu
   * opens by clicking its token (`openCommandMenu`); no sheet window is opened, since the sheet
   * would cover the board beside the menu. Wide viewport: the tests click mid-board tokens with the menu docked.
   */
  async function openBoard(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // Capture the one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cx: number, cy: number) => ({ x: wrap.x + view.x + cx * CELL + CELL / 2, y: wrap.y + view.y + cy * CELL + CELL / 2 });
    return { page, cellCenter };
  }

  test("a weaponed mech's Skirmish lists a mount per frozen weapon; the mount arms its weapon with the ACC / DIFF stepper", async () => {
    const { page } = await openBoard(ARMED_ENCOUNTER, "Arena");

    const menu = await menuAction(page, "mech1", ["Attack", "Skirmish"]);
    const skirmish = menuCard(menu, "skirmish");
    await skirmish.waitFor({ timeout: 8000 });

    // The weaponed branch: one mount row carrying the frozen weapon's name + damage.
    const mounts = skirmish.locator(".tcm-row.is-mount");
    expect(await mounts.count()).toBe(1);
    const weapon = mounts.first().locator(".tcm-weapon");
    expect(((await weapon.locator(".tcm-label").textContent()) ?? "").trim().toLowerCase()).toBe(WEAPON_NAME.toLowerCase());
    expect(((await weapon.locator(".tcm-stats").textContent()) ?? "").trim().length).toBeGreaterThan(0);

    // Choosing the mount arms its weapon (targeting mode): the fire card lists it, selected.
    expect(await targetingBanner(page).count()).toBe(0);
    await mounts.first().click();
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    expect(await panel.locator(".tcm-row.is-selected").count()).toBe(1);

    // The acc/diff ± stepper increments the read-out (0 → +1).
    const accVal = panel.locator(".skirmish-hud-acc-val");
    expect((await accVal.innerText()).trim()).toBe("0");
    await panel.getByRole("button", { name: "increase accuracy" }).click();
    await panel.locator(".skirmish-hud-acc-val", { hasText: "+1" }).waitFor({ timeout: 5000 });
    expect((await accVal.innerText()).trim()).toBe("+1");

    // Screenshot the armed shot's panel.
    await panel.screenshot({ path: SKIRMISH_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[skirmish-hud] armed Skirmish fire card screenshot → ${SKIRMISH_HUD_SHOT}`);

    await page.close();
  }, 30000);

  test("a weaponless mech's Skirmish lists no mounts", async () => {
    const { page } = await openBoard(UNARMED_ENCOUNTER, "Solo");

    // The Skirmish card still opens (the menu is always explorable), with no mount to choose.
    const menu = await menuAction(page, "mech1", ["Attack", "Skirmish"]);
    const skirmish = menuCard(menu, "skirmish");
    await skirmish.waitFor({ timeout: 8000 });
    // Window first: the card really mounted with its crumb, so the zero below is not a dead render.
    expect(((await skirmish.locator(".tcm-crumbs").textContent()) ?? "").replace(/\s+/g, " ").trim()).toBe("Attack/ Skirmish");
    expect(await skirmish.locator(".tcm-row.is-mount").count()).toBe(0);

    await page.close();
  }, 30000);

  /**
   * Drive to the combat surface and arm the attacker's Skirmish from its command menu: the one
   * mount (Main + Aux, or two Flex Aux) arms its first fireable weapon, and targeting mode's fire
   * panel lists both. `riderEncounter` pre-ACTIVATES the mech in the seed itself (so the decline
   * fixture's pinned one-action budget survives), and the active unit's menu shows unasked.
   */
  async function openAndArmSkirmish(encounterId: string, boardTitle: string) {
    const { page, cellCenter } = await openBoard(encounterId, boardTitle);
    const menu = await menuAction(page, "atk", ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    return { page, menu, panel, cellCenter };
  }

  test("Skirmish rider path: firing the primary keeps targeting mode on and selects the sibling Aux as a free rider (combat-aux-rider-surface Phase 2)", async () => {
    const { page, panel, cellCenter } = await openAndArmSkirmish(SKIRMISH_RIDER, "Skirmish Rider");

    // The opener: both the Main and the Aux are listed; the Main (first fireable) is armed.
    const rows = panel.locator(".tcm-row.is-weapon");
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(0).getAttribute("class")).toContain("is-selected");
    const target = cellCenter(5, 4);

    // Fire the PRIMARY (the Main weapon).
    await page.mouse.click(target.x, target.y);

    // Targeting mode stays on (`fireAt`'s `keepForRider` gate) and the panel auto-selects the ONE
    // eligible sibling Aux, marked as the free rider; the primary reads Fired; the exit is STOP FIRING.
    await waitFor(async () => (await rows.nth(1).getAttribute("class").catch(() => ""))?.includes("is-selected") ?? false, "the Aux rider is auto-selected after the primary", { timeoutMs: 8000 });
    expect(await rows.nth(0).getAttribute("class")).toContain("is-used");
    expect((await rows.nth(1).locator(".tcm-sub").textContent()) ?? "").toContain("Aux rider");
    expect((await panel.locator(".tcm-stop-btn").innerText()).trim()).toBe("STOP FIRING");

    const budgetOf = () => {
      const turn = stack.world.resolveEncounter(SKIRMISH_RIDER).state.activation.turn;
      if (turn.phase !== "acting") throw new Error("expected an acting turn after the primary shot");
      return turn.budget.actions;
    };
    await waitFor(() => activeAttack(stack.world.resolveEncounter(SKIRMISH_RIDER).state.activation) !== null, "the primary opened the Skirmish lock on the server", { timeoutMs: 8000 });
    const actionsAfterPrimary = budgetOf();

    // Fire the RIDER — a legal free continuation.
    await page.mouse.click(target.x, target.y);

    // A Skirmish caps at exactly one rider, so it ALWAYS auto-closes the lock — targeting mode ends.
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await waitFor(() => activeAttack(stack.world.resolveEncounter(SKIRMISH_RIDER).state.activation) === null, "the rider closes the Skirmish lock", { timeoutMs: 8000 });

    // The rider was FREE — the synced budget is unchanged from right after the primary (no extra
    // action charged for the continuation shot).
    expect(budgetOf()).toBe(actionsAfterPrimary);

    await page.close();
  }, 45000);

  test("Skirmish decline path: STOP FIRING closes the rider lock cleanly, no rider fired (combat-aux-rider-surface Phase 2)", async () => {
    const { page, menu, panel, cellCenter } = await openAndArmSkirmish(SKIRMISH_DECLINE, "Skirmish Decline");
    const state = () => stack.world.resolveEncounter(SKIRMISH_DECLINE).state;

    const rows = panel.locator(".tcm-row.is-weapon");
    expect(await rows.count()).toBe(2);
    const target = cellCenter(5, 4);

    // Fire the PRIMARY exactly as the rider-path test — the rider is offered identically.
    await page.mouse.click(target.x, target.y);
    await waitFor(async () => (await rows.nth(1).getAttribute("class").catch(() => ""))?.includes("is-selected") ?? false, "the Aux rider is offered after the primary", { timeoutMs: 8000 });
    await waitFor(() => activeAttack(state().activation)?.weapons.length === 1, "the primary is the lock's one fired weapon", { timeoutMs: 8000 });
    const stop = panel.locator(".tcm-stop-btn");
    expect((await stop.innerText()).trim()).toBe("STOP FIRING");

    // DECLINE the rider instead of firing it.
    await stop.click();

    // This encounter was seeded with EXACTLY one Quick action, so the primary alone exhausted the
    // budget: the lock closes with its ONE fired weapon (the rider never fired), targeting mode
    // ends, and the menu lands on Attack with Skirmish struck.
    await waitFor(() => activeAttack(state().activation) === null, "STOP FIRING closes the Skirmish lock", { timeoutMs: 8000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await menuCard(menu, "attack").waitFor({ timeout: 8000 });
    await waitFor(async () => (await menuRow(menu, "attack", "skirmish").getAttribute("class"))?.includes("is-used") ?? false, "Skirmish is struck on the Attack card", { timeoutMs: 8000 });
    const turn = state().activation.turn;
    expect(turn.phase === "acting" ? turn.budget.actions : null).toBe(0);

    await page.close();
  }, 45000);

  test("Flex mount rider path: BOTH Flex-mounted Auxiliary weapons RESOLVE in one Skirmish activation — dice rolled, damage applied (mount-model-fidelity Phase 2, task 2.3)", async () => {
    const { page, panel, cellCenter } = await openAndArmSkirmish(FLEX_RIDER, "Flex Rider");

    // The opener: Pistol (slot 0) + Hand Cannon (slot 1), both listed; the Pistol is armed.
    const rows = panel.locator(".tcm-row.is-weapon");
    expect(await rows.count()).toBe(2);
    expect(((await rows.nth(0).locator(".tcm-label").textContent()) ?? "").trim()).toBe("Pistol");
    expect(await rows.nth(0).getAttribute("class")).toContain("is-selected");
    const target = cellCenter(5, 4);

    const hpOf = () => {
      const c = stack.world.resolveEncounter(FLEX_RIDER).state.combatants["d1"];
      if (!c) throw new Error("target combatant d1 missing");
      return c.current.hp;
    };
    const hp0 = hpOf();

    // Fire the PRIMARY — slot 0's Pistol.
    await page.mouse.click(target.x, target.y);

    // The Flex mount's other weapon (slot 1's Hand Cannon) is the ONE eligible rider, now selected.
    await waitFor(async () => (await rows.nth(1).getAttribute("class").catch(() => ""))?.includes("is-selected") ?? false, "the Hand Cannon rider is auto-selected after the primary", { timeoutMs: 8000 });
    expect(((await rows.nth(1).locator(".tcm-label").textContent()) ?? "").trim()).toBe("Hand Cannon");

    // THE PRIMARY ALREADY RESOLVED, server-side: the scripted d20=15 hit the target's Evasion 8,
    // the scripted damage die rolled 3, and the room applied `hp_delta` — a real attack outcome,
    // not merely "the weapon fired." This is the load-bearing assertion: dice rolled, damage landed.
    await waitFor(async () => hpOf() === hp0 - 3, "the Flex primary's damage lands on the target (hp0 - 3)");

    const budgetOf = () => {
      const turn = stack.world.resolveEncounter(FLEX_RIDER).state.activation.turn;
      if (turn.phase !== "acting") throw new Error("expected an acting turn after the primary shot");
      return turn.budget.actions;
    };
    const actionsAfterPrimary = budgetOf();

    // Fire the RIDER — slot 1's Hand Cannon, a legal free continuation off the SAME Flex mount.
    await page.mouse.click(target.x, target.y);

    // THE RIDER ALSO RESOLVED — a SECOND, independently-scripted damage draw (4) lands on TOP of
    // the primary's 3, proving the rider is a genuinely distinct frozen weapon instance actually
    // firing its own attack. SERVER-AUTHORITATIVE (the room's own state, read off `stack.world`).
    await waitFor(async () => hpOf() === hp0 - 3 - 4, "the Flex rider's damage ALSO lands on the target (hp0 - 7 total)");

    // A Skirmish caps at exactly one rider — the SERVER closes the attack lock once the rider fires.
    expect(activeAttack(stack.world.resolveEncounter(FLEX_RIDER).state.activation)).toBeNull();

    // The rider was FREE — the synced budget is unchanged from right after the primary.
    expect(budgetOf()).toBe(actionsAfterPrimary);

    // TARGETING MODE ENDS. The client-staleness bug this guards: `fireAt`'s
    // `shouldKeepSkirmishAimForRider` is called a SECOND time on the rider's OWN fire, and a
    // re-evaluation with no memory that the PRIMARY already fired would, on this Aux/Aux Flex mount,
    // re-flag the already-fired Pistol as still rider-eligible and keep the aim armed past the
    // server's real one-rider close. The fix is `isSkirmishPrimaryFire` (`CombatApp.tsx`), which stops
    // `fireAt` re-asking the predicate once a lock is open for this actor. The banner detaching is
    // the proof the aim cleared.
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });

    await page.close();
  }, 45000);
});
