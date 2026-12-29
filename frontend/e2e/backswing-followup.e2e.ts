/**
 * Flow — the **Backswing Cut follow-up** browser affordance on the token command menu
 * (`token-command-menu` Phase 4 retired the mech sheet's action grid this flow used to drive): a
 * literal mech carrying the REAL `t_executioner:1` talent hits an adjacent NPC with a Heavy-mount
 * melee weapon (the on_hit clause plants "Backswing Cut Ready"), the spent Skirmish row on the
 * menu's Attack card re-lights (not `is-used`, not greyed, FREE in its cost slot), only the reserved
 * weapon's mount takes the follow-up (the other mount greys) and arms it into the fire card (ACC /
 * DIFF live), and firing at a DIFFERENT target lands a FREE, HALF-damage hit and consumes the
 * reservation — all proven against the server's own authoritative state, not just DOM presence.
 *
 * Fixture shape: a literal (non-`deployMech`) mech, the real entry loaded from
 * `packs/core-rulebook` and injected as a world-level sidecar (never touching the pack itself),
 * scripted dice for a guaranteed non-crit hit, and NPC-kind targets so Brace's
 * `target.kind === "mech"` eligibility gate never offers a reactive-defense round-trip to sidestep
 * (by construction, not by pre-declining it). The attacker is pre-ACTIVATED, so its menu shows
 * unasked; each Skirmish is Attack → Skirmish → the Heavy Blade's mount row (`menuAction`), which
 * arms targeting mode, and a board click fires. The reservation chip is read on the mech sheet
 * (double-click), which is closed again before the menu is driven.
 *
 * Three encounters, each independently seeded/diced (`bootStack`'s `diceFor` is keyed per
 * encounter id):
 *
 *   - **MAIN** — plant → row re-lights as FREE → the Side Rifle's mount greys, the blade's arms into the fire card → fire at a
 *     DIFFERENT target → half damage (derived from the SAME scripted damage roll as the opener, so
 *     the halving is unambiguous — `ceil(n/2)`), reservation consumed, row back to used-up.
 *   - **CONTROL** — an otherwise-identical mech that lacks `pilotEffectIds: ["t_executioner:1"]`:
 *     after its Skirmish is spent, no reservation is planted and the row stays used-up and greyed.
 *     The "row stays blocked" read is established AFTER the opener's own resolution lands (a
 *     positive event) — never a bare read right after firing, which would just be measuring
 *     un-rendered DOM (the hollow-negative trap).
 *   - **EXCLUDED** — the SAME real talent, but the follow-up fires back at the excluded partner
 *     (the very target the opener just hit) instead of a different target. Proven against SERVER
 *     state, not a missing DOM affordance — the client never dims the excluded token, so the
 *     round-trip is witnessed via the real `.combat-rejection-toast[role='alert']` the
 *     once-per-turn "illegal" wall raises when the reservation match fails (carrying the
 *     Backswing-specific "different character" reason, not the generic once-per-turn text), then the server's
 *     `retainedLog`/HP are asserted unchanged.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  weaponInstanceKey,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { shotDir } from "./artifacts";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { closeUnitSheet, commandMenu, firePanel, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openUnitSheet, targetingBanner } from "./steps";

/**
 * The re-lit row's PRESENTATION is human-eyeball territory, not an assertion: this PNG of the
 * menu's Attack card is how the developer judges whether the re-lit Skirmish row reads as an
 * invitation. Written from the MAIN test at the exact moment the row is lit and the reservation is
 * live.
 */
const READY_ROW_SHOT = process.env.BACKSWING_SHOT ?? `${shotDir()}/backswing-ready-row.png`;

const chrome = resolveChrome();

const MAIN_ENC = "backswing-followup-main";
const CONTROL_ENC = "backswing-followup-control";
const EXCLUDED_ENC = "backswing-followup-excluded";
const MECH_NAME = "Guvna";
const EXECUTIONER_ID = "t_executioner:1";
const RESERVATION = "Backswing Cut Ready";
const CELL = 40;

/** Load the REAL Executioner entry (never a hand-rolled mirror) through the same schema gate the room's own end-to-end test (`encounterRoom.backswingFollowup.test.ts`) uses. */
function loadExecutioner(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_executioner-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`t_executioner:1 entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** The world-level fixture sidecar carrying the real Executioner entry — test-only injection, never a `packs/core-rulebook` edit. */
const EXECUTIONER_SIDECAR_FILES = exportSidecar([loadExecutioner()], { id: "test-executioner-e2e", enriches: "core-rulebook" });

/**
 * The one frozen weapon every attacker fixture carries — Heavy-mount Melee with a Threat 1 range
 * (RAW's "within Threat and line of sight"), matching the shape the real on_hit clause's `match`
 * gates on (`weaponType: "Melee"`, `mount: ["Heavy", "Superheavy"]`) and the room-test's own
 * `HEAVY_BLADE` fixture (`encounterRoom.backswingFollowup.test.ts`).
 */
const HEAVY_BLADE: WeaponProfile = {
  id: "mw_backswing_blade",
  name: "Heavy Blade",
  type: "Melee",
  mount: "Heavy",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/**
 * A SECOND weapon, deliberately NOT Heavy-mount Melee (`mount: "Main"`, `type: "Rifle"`). On the
 * retired sheet chooser it made the reservation filter discriminating (2 cards on the opener, 1 on
 * the follow-up). The menu does not filter its Skirmish mount rows under a live reservation — a
 * mount click pins the aim to the reserved weapon instead (`commandMenuAimFor`'s
 * `backswingWeaponId`) — so here it keeps the Skirmish card a real two-mount list and the
 * weapon choice explicit. It can never plant a competing reservation itself: the on_hit clause's
 * `match` requires `weaponType: "Melee"` + `mount: ["Heavy", "Superheavy"]`, which this Main-mount
 * Rifle never satisfies.
 */
const SIDE_RIFLE: WeaponProfile = {
  id: "mw_backswing_side_rifle",
  name: "Side Rifle",
  type: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A literal (non-`deployMech`) mech with the frozen Heavy-melee weapon + the non-qualifying `SIDE_RIFLE`, optionally carrying the real talent. `pos`/`opts` bundled (oxlint `max-params(3)`). */
function attacker(id: string, pos: { x: number; y: number }, opts: { talent: boolean }): Combatant {
  return {
    id,
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [HEAVY_BLADE, SIDE_RIFLE],
      ...(opts.talent ? { pilotEffectIds: [EXECUTIONER_ID] } : {}),
      // A literal fixture (not `deployMech`) needs the action bar's frozen composite list stamped
      // explicitly, or Skirmish never renders.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(pos.x, pos.y),
  };
}

/** An adjacent NPC-kind target — sidesteps Brace's `target.kind === "mech"` gate entirely, zero evasion so the scripted d20 always hits. `pos` bundled (oxlint `max-params(3)`). */
function target(id: string, name: string, pos: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(pos.x, pos.y),
  };
}

/** MAIN: the talent-carrying attacker at (4,4) + two NPC targets adjacent on either side, attacker pre-ACTIVATED. */
function mainEncounter(): EncounterState {
  let s = emptyEncounter(MAIN_ENC, "Backswing Main", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", { x: 4, y: 4 }, { talent: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("npc1", "Target One", { x: 5, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("npc2", "Target Two", { x: 3, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** CONTROL: an otherwise-identical mech WITHOUT the talent + one adjacent NPC target. */
function controlEncounter(): EncounterState {
  let s = emptyEncounter(CONTROL_ENC, "Backswing Control", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", { x: 4, y: 4 }, { talent: false }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("npc1", "Target One", { x: 5, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** EXCLUDED: the talent-carrying mech + ONE adjacent NPC target — the follow-up fires back at this SAME target (the excluded partner). */
function excludedEncounter(): EncounterState {
  let s = emptyEncounter(EXCLUDED_ENC, "Backswing Excluded", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", { x: 4, y: 4 }, { talent: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("npc1", "Target One", { x: 5, y: 4 }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/**
 * Drive to the combat surface as the GM. The mech is pre-ACTIVATED in the seed, so the turn start
 * selects it and its command menu shows unasked. Wide viewport: the docked menu covers the
 * canvas's top-left, and this flow clicks mid-board tokens.
 */
async function openBoard(stack: Stack, encounterId: string, boardTitle: string): Promise<{ page: Page; cellCenter: (gx: number, gy: number) => { x: number; y: number } }> {
  const page = await stack.newPage();
  await page.setViewportSize({ width: 2400, height: 1000 });
  await loginAsGm(page, stack.frontendUrl);
  await gotoStage(page, stack, encounterId);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

  await page.waitForTimeout(150); // let the one-time board centring settle
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

  // Already ACTIVATED by the seed: the active unit's menu shows without a click.
  await commandMenu(page, "atk").waitFor({ timeout: 15000 });
  return { page, cellCenter };
}

/** The Heavy Blade's Skirmish mount row id (no frozen mounts: each weapon is its own row, keyed by its instance key). */
const BLADE_MOUNT = weaponInstanceKey(HEAVY_BLADE);

/** Arm a Skirmish with the Heavy Blade from the menu (Attack → Skirmish → its mount row) and wait for targeting mode. Works for the opener and the re-lit Backswing arm alike. */
async function armBlade(page: Page): Promise<void> {
  await menuAction(page, "atk", ["Attack", "Skirmish", BLADE_MOUNT]);
  await targetingBanner(page).waitFor({ timeout: 8000 });
}

/** The Skirmish row on the menu's Attack card, drilled to afresh (the menu backs to its root, then opens Attack). */
async function skirmishRow(page: Page): Promise<Locator> {
  const menu = await menuAction(page, "atk", ["Attack"]);
  await menuCard(menu, "attack").waitFor({ timeout: 8000 });
  return menuRow(menu, "attack", "skirmish");
}

/** The row's class list. */
async function classesOf(row: Locator): Promise<string[]> {
  return ((await row.getAttribute("class").catch(() => "")) ?? "").split(/\s+/);
}

describe.skipIf(chrome === null)("COMBAT.app Backswing Cut follow-up (executioner-backswing-browser Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // Keyed per encounter id (`bootStack`'s `diceFor` contract) — MAIN needs two full attacks'
      // worth of dice (opener + follow-up); CONTROL and EXCLUDED each need only the opener's (the
      // once-per-turn wall rejects their second click BEFORE any dice are drawn, so a shorter
      // script is deliberate, not an oversight).
      //
      // First value of each pair = the to-hit d20 (attackBonus 2 + evasion 0 = total 17: a
      // comfortable hit, deliberately kept UNDER 20 — this engine crits whenever `total >= 20`,
      // not just on a natural 20, and a crit would double the damage-dice draw this fixed script
      // doesn't budget for). Second value = the 1d6 damage die — the SAME value (5) is scripted
      // for both MAIN attacks so the follow-up's half-damage (`ceil(5/2) = 3`) is unambiguously
      // derived from the opener's own full damage (5), not two independent rolls that happen to
      // divide evenly.
      diceFor: (encounterId: string) => (encounterId === MAIN_ENC ? scriptedDiceSource([15, 5, 15, 5]) : scriptedDiceSource([15, 5])),
      encounters: {
        [MAIN_ENC]: { snapshot: { state: mainEncounter() } },
        [CONTROL_ENC]: { snapshot: { state: controlEncounter() } },
        [EXCLUDED_ENC]: { snapshot: { state: excludedEncounter() } },
      },
      sidecars: [{ name: "test-executioner-e2e", files: EXECUTIONER_SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("plant via a real Heavy-melee hit → the Skirmish row re-lights → firing the reserved weapon at a DIFFERENT target lands free + half damage and consumes the reservation → row back to used-up", async () => {
    const { page, cellCenter } = await openBoard(stack, MAIN_ENC, "Backswing Main");

    // ── Opener: ordinary Skirmish at NPC-1 ──────────────────────────────────────────────────
    const menu = await menuAction(page, "atk", ["Attack", "Skirmish"]);
    await menuCard(menu, "skirmish").waitFor({ timeout: 8000 });
    await expectCount(menuCard(menu, "skirmish").locator(".tcm-row.is-mount"), 2); // BOTH weapons' mounts listed
    await armBlade(page);
    const opener = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    await opener.waitFor({ timeout: 8000 });
    expect(((await opener.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Heavy Blade");
    expect((await targetingBanner(page).locator(".tcm-tgt-title").textContent()) ?? "").toContain("Heavy Blade");
    const npc1 = cellCenter(5, 4);
    await page.mouse.click(npc1.x, npc1.y);

    const feed = page.locator(".comms-feed");
    await feed.locator(".comms-line-resolution").first().waitFor({ timeout: 15000 }); // the opener's hit resolved

    // ── The reservation is planted — assert it in SERVER state (the load-bearing proof) ─────
    await waitFor(
      () => stack.world.resolveEncounter(MAIN_ENC).state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION),
      "the real t_executioner:1 on_hit clause planting 'Backswing Cut Ready' on the attacker after the opener's hit",
    );
    const stateAfterOpener = stack.world.resolveEncounter(MAIN_ENC).state;
    const planted = stateAfterOpener.combatants["atk"]!.statuses.find((s) => s.name === RESERVATION);
    expect(planted?.weapon).toBe(weaponInstanceKey(HEAVY_BLADE));
    expect(planted?.partner).toBe("npc1");
    expect(stateAfterOpener.combatants["npc1"]!.current.hp).toBe(15); // full damage: 20 - 5
    // The turn budget right after the opener — the baseline the follow-up's own budget is diffed
    // against below to prove it spent NO action point (`Turn` is a discriminated union; narrow on
    // `phase` rather than casting).
    const turnAfterOpener = stateAfterOpener.activation.turn;
    if (turnAfterOpener.phase !== "acting") throw new Error("expected an acting turn after the opener");
    const actionsAfterOpener = turnAfterOpener.budget.actions;
    expect(turnAfterOpener.budget.actionUses?.skirmish ?? 0).toBe(1); // the ledger says Skirmish is spent — only the reservation can re-light it

    // ── The reservation renders as a chip on the unit (the mech sheet's status list) ─────────
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    const atk = cellCenter(4, 4);
    const sheet = await openUnitSheet(page, "atk", { at: atk });
    await sheet.locator(".unit-sheet-status", { hasText: RESERVATION }).waitFor({ timeout: 10000 });
    await closeUnitSheet(page);

    // ── The affordance assertion: the Skirmish row is live again, past its once-per-turn use ─
    const row = await skirmishRow(page);
    await waitFor(
      async () => {
        const cls = await classesOf(row);
        return !cls.includes("is-used") && !cls.includes("is-unavail");
      },
      "the Skirmish row re-lighting past its own once-per-turn 'usedUp' block once the reservation goes live",
    );
    // Live, not greyed: no reason label (the CONTROL test's spent row carries one).
    expect(await row.getAttribute("aria-label")).toBeNull();

    // Capture the lit row while the reservation is up. Not an assertion — its presentation is a
    // taste call no agent can make.
    await commandMenu(page, "atk").screenshot({ path: READY_ROW_SHOT });
    console.log(`[backswing-followup] re-lit Skirmish row screenshot → ${READY_ROW_SHOT}`);

    // ── The follow-up is FREE: the re-lit row's cost slot reads FREE, not a diamond ─────────
    expect(((await row.locator(".tcm-free").textContent()) ?? "").trim()).toBe("FREE");
    await expectCount(row.locator(".tcm-cost-dot"), 0);

    // ── Arm the follow-up: only the RESERVED weapon's mount takes it ─────────────────────────
    // The Side Rifle's mount is greyed (the reservation names the Heavy Blade; the retired sheet
    // chooser's filtered 1-card list), and the blade's mount arms the reserved instance into the
    // fire card, whose ACC / DIFF stepper works on the follow-up shot.
    const followupMenu = await menuAction(page, "atk", ["Attack", "Skirmish"]);
    const followupCard = menuCard(followupMenu, "skirmish");
    await followupCard.waitFor({ timeout: 8000 });
    await expectCount(followupCard.locator(".tcm-row.is-mount"), 2);
    const rifleMount = menuRow(followupMenu, "skirmish", weaponInstanceKey(SIDE_RIFLE));
    expect(await rifleMount.getAttribute("aria-disabled")).toBe("true");
    await menuRow(followupMenu, "skirmish", BLADE_MOUNT).click();
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await waitFor(async () => ((await targetingBanner(page).locator(".tcm-tgt-title").textContent().catch(() => "")) ?? "").includes("Heavy Blade"), "the follow-up's aim pins to the reserved Heavy Blade", { timeoutMs: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    expect(((await panel.locator(".tcm-row.is-weapon.is-selected .tcm-label").textContent()) ?? "").trim()).toBe("Heavy Blade");
    const accVal = panel.locator(".skirmish-hud-acc-val");
    expect(((await accVal.textContent()) ?? "").trim()).toBe("0");
    await panel.getByRole("button", { name: "increase accuracy" }).click();
    await panel.locator(".skirmish-hud-acc-val", { hasText: "+1" }).waitFor({ timeout: 5000 });
    await panel.getByRole("button", { name: "decrease accuracy" }).click();
    await panel.locator(".skirmish-hud-acc-val", { hasText: /^0$/ }).waitFor({ timeout: 5000 });

    // ── Fire at NPC-2 (a DIFFERENT target) ───────────────────────────────────────────────────
    const npc2 = cellCenter(3, 4);
    await page.mouse.click(npc2.x, npc2.y);
    await waitFor(async () => (await feed.locator(".comms-line-resolution").count()) >= 2, "the follow-up's own resolution landing in the COMMS feed (a SECOND resolution — a plain second Skirmish would have been refused with none)");

    // ── Assert in SERVER state: half damage, reservation gone, genuinely resolved ───────────
    const stateAfterFollowup = stack.world.resolveEncounter(MAIN_ENC).state;
    expect(stateAfterFollowup.combatants["npc2"]!.current.hp).toBe(17); // HALVED: 20 - ceil(5/2) = 20 - 3
    expect(stateAfterFollowup.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION)).toBe(false); // consumed
    const resolutionCount = stack.world.resolveEncounter(MAIN_ENC).retainedLog().filter((e) => e.tier === "resolution" && e.kind === "attack").length;
    expect(resolutionCount).toBe(2); // it RESOLVED where an ordinary 2nd Skirmish would be refused (see the EXCLUDED test)
    // The DIRECT free-ness proof (the resolutionCount above is the indirect one): the follow-up
    // spent NO action point — the room's cost-zero free-action path (`encounterRoom.ts` zeroing
    // the budget cost + `actionId: null` on a genuine reservation match), observed straight off
    // the turn budget rather than inferred from the once-per-turn wall's behavior.
    const turnAfterFollowup = stateAfterFollowup.activation.turn;
    if (turnAfterFollowup.phase !== "acting") throw new Error("expected an acting turn after the follow-up");
    expect(turnAfterFollowup.budget.actions).toBe(actionsAfterOpener);

    // ── The row is back to used-up ───────────────────────────────────────────────────────────
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    const spent = await skirmishRow(page);
    await waitFor(
      async () => {
        const cls = await classesOf(spent);
        return cls.includes("is-used") && cls.includes("is-unavail");
      },
      "the Skirmish row falling back to its ordinary used-up block once the reservation is consumed",
    );
    // The strike says it; the reason stays its accessible label (`menu-advisory-diet` R4).
    expect(((await spent.getAttribute("aria-label")) ?? "").length).toBeGreaterThan(0);

    await page.close();
  }, 60000);

  test("no-talent control: an otherwise-identical mech's spent Skirmish row stays blocked — no reservation is ever planted", async () => {
    const { page, cellCenter } = await openBoard(stack, CONTROL_ENC, "Backswing Control");

    await armBlade(page);
    const npc1 = cellCenter(5, 4);
    await page.mouse.click(npc1.x, npc1.y);

    // Establish the window FIRST: wait for the opener's own resolution to actually land (a
    // positive event) BEFORE asserting the row is still blocked — otherwise this would just be
    // measuring un-rendered DOM (the hollow-negative trap).
    const feed = page.locator(".comms-feed");
    await feed.locator(".comms-line-resolution").first().waitFor({ timeout: 15000 });

    // The hit still lands (ordinary attack) — full damage. Polled, not read once: the COMMS feed is
    // game-wide, so `.first()` above can match an EARLIER test's resolution line and return before
    // this opener resolves (read 20 under load in the 2026-09-25 sweep). This poll is the real window.
    await waitFor(
      async () => stack.world.resolveEncounter(CONTROL_ENC).state.combatants["npc1"]!.current.hp === 15,
      "the control opener's damage to commit on the server",
    );
    // No reservation exists anywhere on the server (there is no talent to plant one).
    const state = stack.world.resolveEncounter(CONTROL_ENC).state;
    expect(state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION)).toBe(false);

    // The row stays an ordinary blocked used-up row — never re-lights.
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    const row = await skirmishRow(page);
    await waitFor(
      async () => (await classesOf(row)).includes("is-used"),
      "the Skirmish row settling into its ordinary once-per-turn used-up block after the opener resolves",
    );
    // Greyed with a reason (its wording is not pinned while the menu's disabled-reason copy is
    // under review): the re-lit MAIN row above carries neither.
    expect(await classesOf(row)).toContain("is-unavail");
    expect(((await row.getAttribute("aria-label")) ?? "").length).toBeGreaterThan(0);

    await page.close();
  }, 45000);

  test("excluded partner: firing the follow-up back at the excluded partner is refused server-side, not merely un-dimmed in the DOM", async () => {
    const { page, cellCenter } = await openBoard(stack, EXCLUDED_ENC, "Backswing Excluded");

    // Opener at the only target present — plants the reservation, excluding THIS same target.
    await armBlade(page);
    const npc1 = cellCenter(5, 4);
    await page.mouse.click(npc1.x, npc1.y);

    const feed = page.locator(".comms-feed");
    await feed.locator(".comms-line-resolution").first().waitFor({ timeout: 15000 });

    await waitFor(
      () => stack.world.resolveEncounter(EXCLUDED_ENC).state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION),
      "the on_hit clause planting the reservation on the attacker, excluding this same target as its partner",
    );
    const planted = stack.world.resolveEncounter(EXCLUDED_ENC).state.combatants["atk"]!.statuses.find((s) => s.name === RESERVATION);
    expect(planted?.partner).toBe("npc1");
    const hpAfterOpener = stack.world.resolveEncounter(EXCLUDED_ENC).state.combatants["npc1"]!.current.hp;
    expect(hpAfterOpener).toBe(15); // full damage: 20 - 5

    // The row IS re-lit (the client never dims the excluded token — the partner exclusion is
    // server-side only) — arm it and fire back at the SAME target, npc1.
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    const row = await skirmishRow(page);
    await waitFor(
      async () => {
        const cls = await classesOf(row);
        return !cls.includes("is-used") && !cls.includes("is-unavail");
      },
      "the Skirmish row re-lighting on the excluded-partner encounter exactly as it does on MAIN (the client-side affordance doesn't know about the exclusion)",
    );
    await armBlade(page);
    await page.mouse.click(npc1.x, npc1.y);

    // Witness the round-trip completing via the REAL rejection toast — the reservation match
    // fails (target === the excluded partner), so
    // `stampBackswingFollowup` drops `consumeReservation` and this is treated as an ordinary
    // SECOND Skirmish, refused by the once-per-turn ledger wall (category "illegal") BEFORE any
    // dice — whose reason the gate ladder swaps for `backswingExcludedPartnerRefusal`'s copy. The toast is the positive event that proves the refused intent's round-trip actually
    // landed — a bare "nothing changed" read right after the click would be a hollow negative.
    const toast = page.locator(".combat-rejection-toast[role='alert']");
    await toast.waitFor({ timeout: 8000 });
    const toastText = ((await toast.textContent()) ?? "").toLowerCase();
    expect(toastText).toContain("backswing cut follow-up must target a different character");

    // SERVER state: no second resolution, npc1 untouched beyond the opener's own hit. No extra
    // settle sleep needed — the room processes an intent synchronously to completion (one
    // `room.handle()` call) before sending anything back, so a client-observed rejection and a
    // pending-but-not-yet-arrived resolution can't coexist: the toast above already proves the
    // round-trip finished, and it finished as a refusal, not a resolution.
    const resolutionCount = stack.world.resolveEncounter(EXCLUDED_ENC).retainedLog().filter((e) => e.tier === "resolution" && e.kind === "attack").length;
    expect(resolutionCount).toBe(1); // only the opener — the follow-up never resolved
    expect(stack.world.resolveEncounter(EXCLUDED_ENC).state.combatants["npc1"]!.current.hp).toBe(hpAfterOpener); // untouched by a 2nd hit
    expect(stack.world.resolveEncounter(EXCLUDED_ENC).state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION)).toBe(true); // NOT consumed — the non-match never reached the consume step

    await page.close();
  }, 45000);
});

/** `expect(await locator.count()).toBe(n)`, hoisted out of the several call sites above. */
async function expectCount(locator: Locator, n: number): Promise<void> {
  expect(await locator.count()).toBe(n);
}
