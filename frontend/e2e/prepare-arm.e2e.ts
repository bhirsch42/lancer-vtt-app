/**
 * Flow — **arming a hold from the browser** (the `prepare-hold-browser-arming` composer).
 *
 * Its sibling `prepare-release.e2e.ts` proves the telegraph and the RELEASE/DROP surface, but it
 * *seeds* its hold with a direct `prepare` command because, until this project, there was no
 * browser arming affordance at all. This flow is the other half: it drives the command menu's
 * Maneuver → Prepare row → the menu's Prepare card (the `PrepareChooser`'s form, `PrepareControls`)
 * → a real `prepare` on the wire, and then proves the three things only a real browser can:
 *
 *   1. **The composer assembles a legal `HeldAction` and sends it.** PREPARE is disabled until a
 *      verb, a weapon card (Skirmish needs one) and a non-empty trigger are all present; pressing it
 *      lands the hold in the *server's* `activation.heldActions`, asserted field by field on the
 *      authoritative state rather than off the DOM.
 *   2. **The hold telegraphs table-wide the moment it is armed.** A second, unrelated player client
 *      — which owns neither the preparer nor is GM — opens the same unit and sees the PREPARED
 *      badge, the trigger text and the D9 verb/weapon line, with no reload.
 *   3. **The menu shows the lockout (D8).** While the hold stands, the preparer's menu is compact
 *      (`menu-advisory-diet` F3): the line "Holding a prepared Skirmish" and no row at all, since a
 *      mech's hold controls live on its sheet. The window is established first: the Attack card is
 *      counted *before* arming, where it has live rows, so "no rows" is a measured change and not a
 *      DOM that was empty anyway. After RELEASE NOW the Ram row is live again, which is what makes
 *      the change attributable to the lockout rather than to anything permanent about the unit.
 *
 * The prepared-hold panel (PREPARED badge, RELEASE NOW / DROP) stays on the mech's sheet, so the GM
 * opens the sheet after the menu work and closes it before driving the menu again (a sheet opened
 * before the menu showed can cover it).
 *
 * The encounter is `prepare-release.e2e.ts`'s seed with ONE difference: the preparer is activated
 * but **holds nothing** — this flow arms it. Same rifle-armed Everest ("Prepper One", owner "gm" so
 * no player client controls it) and same deliberately-not-a-mech NPC target ("Hostile Two", so the
 * release raises no Brace prompt). Determinism rides the same scripted dice (`diceFor`): the
 * release draws [15, 5] → a d20 15 (hit vs evasion 5, attackBonus 0) then a d6 5 kinetic (NPC armor
 * 0, so the full 5 lands).
 *
 * The GM page uses a WIDE viewport (2400px) so the command menu and the mech sheet, both
 * docked top-left, can't occlude the target token it clicks at release. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { closeUnitSheet, loginAsGm, loginAsPlayer, menuAction, menuCard, menuRow, openCombat, openUnitSheet } from "./steps";

const chrome = resolveChrome();

const ENCOUNTER_ID = "prepare-arm-arena";
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const WEAPON_NAME = "Assault Rifle";
const CELL = 40;

const ATTACKER_NAME = "Prepper One";
const TARGET_NAME = "Hostile Two";
/** Typed into the composer's textarea — the RAW "when X, then Y" shape, stored unparsed (D2). */
const TRIGGER_TEXT = "When Hostile Two steps into the open, then fire the rifle.";

/** A level-2 Everest pilot, owned by "gm" (so no player slot controls the preparer). */
function preparerPilot(): PilotData {
  return {
    id: "p-atk",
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
    mechs: [
      {
        id: "m-atk",
        name: ATTACKER_NAME,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }],
      },
    ],
    owner: "gm",
  };
}

/** A raw NPC combatant (deliberately not a mech, so its resolution never raises a Brace prompt). */
function hostileNpc(): Combatant {
  return {
    id: "foe",
    kind: "npc",
    name: TARGET_NAME,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(5, 4),
  };
}

/**
 * A 12×12 square encounter: the rifle-armed preparer at (4,4), the NPC target at (5,4), the
 * preparer ACTIVATED and holding **nothing** — the composer is what arms it. That absence is the
 * whole difference from `prepare-release.e2e.ts`'s seed.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Prepare Arming Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: preparerPilot(), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostileNpc() })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** A page bound to one client driving the one seeded encounter — the context the pixel helper threads. */
type Driver = { page: Page; stack: Stack };

/** The screen pixel of a combatant's token cell on a freshly-centred 12×12 board. */
async function tokenPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(ENCOUNTER_ID).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/** Double-click the preparer's token to open its mech sheet, and return that panel. */
async function openPreparerPanel(d: Driver): Promise<Locator> {
  const atkPx = await tokenPixel(d, [4, 4]);
  const panel = await openUnitSheet(d.page, "atk", { at: atkPx });
  await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
  return panel;
}

/** The preparer's command-menu Attack card, driven to (from the root) and settled. */
async function attackCard(page: Page): Promise<Locator> {
  const menu = await menuAction(page, "atk", ["Attack"]);
  const card = menuCard(menu, "attack");
  await card.waitFor({ timeout: 10000 });
  return card;
}

/** The live rows on a menu card: those not greyed (`is-unavail`; drilling rows grey by class, not `aria-disabled`). */
function liveRows(card: Locator): Locator {
  return card.locator(".tcm-row:not(.is-unavail)");
}

describe.skipIf(chrome === null)("arming a prepared hold from the browser (prepare-hold-browser-arming Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // The release draws [d20=15, d6=5] → hit (15 ≥ evasion 5), 5 kinetic damage (NPC armor 0).
      diceFor: () => scriptedDiceSource([15, 5]),
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  }, 120000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("the composer arms a Skirmish hold, it telegraphs to an unrelated player, the menu greys under the lockout, and RELEASE NOW clears it everywhere", async () => {
    const gm = await stack.newPage();
    const player = await stack.newPage();
    // WIDE: clicks the board AFTER opening the panel. The panel first opens in the free lane right of
    // the command menu (`windowLane.ts`, `decisions/0191`), about x 578-1258; at 3200 the centred
    // board starts right of it (at 2400 the foe at (5,4) sat under it).
    await gm.setViewportSize({ width: 3200, height: 1100 });
    await player.setViewportSize({ width: 1440, height: 900 });

    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, ENCOUNTER_ID);
    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, ENCOUNTER_ID);

    const gmDriver: Driver = { page: gm, stack };
    const playerDriver: Driver = { page: player, stack };

    // 0. The window for the lockout assertion in step 5b: BEFORE arming, the preparer's Attack card
    // has live rows. Without this count, "zero live rows" later would be satisfied by a card that
    // never rendered any (`CLAUDE.md`'s hollow-negative trap).
    const before = await attackCard(gm);
    await liveRows(before).first().waitFor({ timeout: 15000 });
    const liveBefore = await liveRows(before).count();
    expect(liveBefore).toBeGreaterThan(1);
    expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.heldActions["atk"]).toBeUndefined(); // nothing held yet

    // 1. Maneuver → Prepare opens the menu's Prepare card, the composer (no board click; every
    // declaration is collected here, D1).
    const menu = await menuAction(gm, "atk", ["Maneuver", "Prepare"]);
    const card = menuCard(menu, "prepare");
    await card.waitFor({ timeout: 10000 });
    const hud = card.locator(".tcm-panel");

    // 2. The affordance mirror of the engine's own walls: PREPARE stays disabled with nothing picked,
    // still disabled with a verb but no weapon card, still disabled with a card but no trigger.
    const fire = hud.getByRole("button", { name: "fire prepare" });
    expect(await fire.isDisabled()).toBe(true);

    // The verb list is derived from the bar's own descriptors (D4), so Skirmish is there by name and
    // the Full-action Improvised Attack is NOT (D5 — RAW's PREPARE readies a *quick* action).
    // Upper-cased here because the segment face is rendered through `text-transform: uppercase` —
    // the rendered text is the browser's, not the descriptor's.
    const verbLabels = (await hud.locator(".brutalist-rgroup-face").allInnerTexts()).map((t) => t.trim().toUpperCase());
    expect(verbLabels).toContain("SKIRMISH");
    expect(verbLabels).not.toContain("IMPROVISED ATTACK");

    await hud.locator("label.brutalist-rgroup-opt", { hasText: "Skirmish" }).click();
    expect(await hud.locator("input[aria-label='Skirmish']").isChecked()).toBe(true);
    expect(await fire.isDisabled()).toBe(true); // a held Skirmish must still name its weapon

    await hud.locator(".skirmish-hud-wpn", { hasText: WEAPON_NAME }).click();
    expect(await fire.isDisabled()).toBe(true); // …and still needs a trigger

    // 3. The trigger is ONE freeform field (D2) and the engine stores it unparsed.
    await hud.locator("textarea[aria-label='prepare trigger']").fill(TRIGGER_TEXT);
    expect(await fire.isDisabled()).toBe(false);
    await fire.click();

    // 4. The hold landed on the SERVER, field by field — the wire record, not the rendering of it.
    // `weapon` is the instance key (`"0:0"`), never the compendium id.
    await waitFor(
      () => stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.heldActions["atk"] !== undefined,
      "the prepare command to round-trip and arm the hold server-side",
    );
    expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.heldActions["atk"]).toEqual({
      readiedActionId: "skirmish",
      weapon: "0:0",
      triggerText: TRIGGER_TEXT,
    });

    // The composer closes on a sent gesture.
    await card.waitFor({ state: "detached", timeout: 10000 });

    // 5b. D8 — the lockout is an affordance, not a click that dies in a toast. The menu is compact
    // under it (`menu-advisory-diet` F3): one line naming the hold, and no row to click (against
    // `liveBefore` above; a mech's Release / Drop stay on its sheet).
    await waitFor(async () => ((await menu.locator(".tcm-notice").textContent().catch(() => "")) ?? "").trim() === "Holding a prepared Skirmish", "the menu says the unit holds a prepared Skirmish", { timeoutMs: 10000 });
    expect(await menu.locator(".tcm-row").count()).toBe(0);
    expect(await menu.locator(".tcm-card").count()).toBe(1);

    // The PREPARED panel (on the sheet) names what is held (D9) rather than just that something is. The banner
    // uppercases it in CSS, so read the text, not the rendered case.
    const gmPanel = await openPreparerPanel(gmDriver);
    await gmPanel.locator(".unit-sheet-hold-badge", { hasText: "PREPARED" }).waitFor({ timeout: 10000 });
    expect((await gmPanel.locator(".unit-sheet-hold-verb").textContent())?.trim()).toBe(`Skirmish · ${WEAPON_NAME}`);
    expect(await gmPanel.locator(".unit-sheet-hold-trigger").getAttribute("title")).toBe(TRIGGER_TEXT);

    // 5a. The telegraph: a SECOND, unrelated player client — owns neither the preparer nor is GM —
    // opens the same unit and sees the badge, the trigger and the verb/weapon line, no reload.
    const playerPanel = await openPreparerPanel(playerDriver);
    await playerPanel.locator(".unit-sheet-hold-badge", { hasText: "PREPARED" }).waitFor({ timeout: 15000 });
    expect((await playerPanel.locator(".unit-sheet-hold-verb").textContent())?.trim()).toBe(`Skirmish · ${WEAPON_NAME}`);
    expect(await playerPanel.locator(".unit-sheet-hold-trigger").getAttribute("title")).toBe(TRIGGER_TEXT);

    const foeHp0 = stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["foe"]!.current.hp;

    // 6. RELEASE NOW arms the board-wide release aim (the held record already pins the verb + weapon,
    // so there is no second chooser); clicking the target token fires it.
    await gmPanel.getByRole("button", { name: "RELEASE NOW" }).click();
    await gmPanel.getByRole("button", { name: "PICK TARGET…" }).waitFor({ timeout: 5000 });
    const foePx = await tokenPixel(gmDriver, [5, 4]);
    await gm.mouse.click(foePx.x, foePx.y);

    // 7. The release resolves (5 kinetic landed) and the PREPARED panel clears on BOTH clients.
    await gmPanel.locator(".unit-sheet-hold").waitFor({ state: "detached", timeout: 15000 });
    await playerPanel.locator(".unit-sheet-hold").waitFor({ state: "detached", timeout: 15000 });

    const after = stack.world.resolveEncounter(ENCOUNTER_ID).state;
    expect(after.combatants["foe"]!.current.hp).toBe(foeHp0 - 5);
    expect(after.activation.heldActions["atk"]).toBeUndefined();

    // 8. The greying was the LOCKOUT, not something permanent: with the hold gone, Ram is a live row
    // on the menu again. (Skirmish is not — the once-per-turn ledger was stamped at prepare time —
    // which is exactly why this witness is Ram.) Close the sheet first, so nothing can cover the menu.
    await closeUnitSheet(gm);
    const unlocked = await attackCard(gm);
    await waitFor(
      async () => (await unlocked.locator(".tcm-row[data-row-id='ram']").getAttribute("aria-disabled", { timeout: 1000 }).catch(() => "true")) === null,
      "Ram is a live row on the menu again once the hold is released",
      { timeoutMs: 10000 },
    );

    await Promise.all([gm.close(), player.close()]);
  }, 90000);
});
