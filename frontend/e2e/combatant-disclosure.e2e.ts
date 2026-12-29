/**
 * Flow — **combatant information disclosure**: the GM+player browser-pair proof for the
 * *information* sibling of fog-of-war's *spatial* axis, showing the redaction/reveal machinery
 * client-renders. Same GM+player-pair template as `fog-of-war.e2e.ts` (`bootStack`/`loginAsGm`/
 * `loginAsPlayer`/on-canvas-dblclick-to-inspect).
 *
 *   1. **Masked default** — a player double-clicking an un-Scanned, un-disclosed hostile NPC's
 *      token opens `PlayerNpcInspectorBody`'s masked card (`.unit-sheet-dossier`): the unit sheet
 *      header's class·role line, tier badge, and applied-template badge are present (RAW p.283's
 *      always-public floor), but the vitals are hatched (`.unit-sheet-vitals.is-masked`), the
 *      stats read `??`, and the loadout is one locked row (`N FEATURES NOT SEEN · HACK › SCAN
 *      REVEALS`, `.unit-sheet-lrow-locked`) — **locked, never omitted**. A GM-side
 *      positive witness at the same moment proves this is real masking rather than a
 *      wrong-selector false negative: the GM's OWN inspector on the identical hostile keeps its
 *      REACTION column (`.unit-sheet-loadout-side .unit-sheet-col.is-react`; its other actions are the command menu's,
 *      `npc-command-menu` 3.2) throughout.
 *   2. **GM 3-state DISCLOSURE control** (`.cw-disclosure`, in the GM strip's REVEAL tray) — the GM
 *      opens the SAME hostile's inspector (never masked for the GM, and never routed to the player's dossier — `isGm` gates
 *      `NpcInspectorBody` vs `PlayerNpcInspectorBody`) and clicks LOADOUT then FULL. The player's
 *      already-open card (no reload — the live encounter-state subscription) updates in place:
 *      LOADOUT turns the locked row into the weapon and feature rows while the vitals stay
 *      masked; FULL unmasks the vitals and stats too, with current HP still hidden (a hatched
 *      "?? / max" — `showEnemyHp` defaults off).
 *   3. **Scan earns the reveal mechanically** — the player drives their OWN mech's docked token
 *      command menu (Hack → Quick Tech → Scan, which arms targeting mode; the mech sheet's action
 *      grid is gone, `token-command-menu` Phase 4) and clicks a SECOND, still-masked hostile. The authoritative server state
 *      flips that target's `disclosure` to `"full"` (`act_scan`'s `reveal` effect, Sensors+LoS
 *      gated, economy-charged, undoable; `packages/rules/src/encounter/scan.test.ts` proves the
 *      pure mechanics, this proves the PLAYER-driven browser path lands the same
 *      server-authoritative flip and that the player's own client renders the reveal). Current HP
 *      stays hidden immediately after — **Scan reveals the frozen base, not the live number**.
 *   4. **`showEnemyHp` toggle** — the GM flips Map setup's Disclosure section SHOW/HIDE
 *      pair (`.cw-terrain`'s `[aria-label="show enemy hp"]`) to SHOW. The player's now-full
 *      hostile's HP row switches from the locked `?? / max` placeholder to the real live number,
 *      with no reload (the per-encounter `showEnemyHp` policy on `EncounterState` is itself a
 *      projection input the same broadcast already carries).
 *
 * Every assertion reads the rendered DOM, gated behind a positive witness before any `count()`
 * negative — never the wire payload — so the flow pins where masking *renders*, not merely where
 * it is computed. It is measured non-tautological: a deliberate leak at the render chokepoint
 * (`CombatApp.tsx`'s `projectForDisplay` call, cast to bypass the `DisplayCombatant` brand) turns
 * it genuinely red.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  gridExtent,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { gmTray, gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, menuAction, openMapSetup, roundReadout, targetingBanner, unitSheet } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "disclosure-drill";
const CELL = 40;
/** WIDE viewport: a fixed top-left combat panel must never occlude a canvas token a later
 *  double-click targets — the board centers in the extra width instead. */
const VIEWPORT = { width: 2400, height: 1000 } as const;

const PLAYER_CELL = { x: 4, y: 4 } as const;
/** GM-manual-reveal target (steps 1–2) — adjacent to the player's mech, well within Sensors + clear LoS. */
const ENEMY_A_CELL = { x: 5, y: 4 } as const;
/** Scan target (step 3) — a SEPARATE hostile so Scan's mechanical reveal is observably distinct from
 *  the GM's own manual control exercised on enemy A. */
const ENEMY_B_CELL = { x: 4, y: 5 } as const;

const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

/** The compendium the seed AND the browser's world-packs channel both resolve NPC classes from. */
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
const npcOptions = npcDeployOptions(compendium);
const ENEMY_A = npcOptions[0];
const ENEMY_B = npcOptions[1];
if (!ENEMY_A || !ENEMY_B) throw new Error("v3 NPC fixture resolved fewer than 2 npc_class entries");

/** A pilot OWNED BY THE PLAYER SLOT flying an Everest (Sensors 10 — plenty for the adjacent Scan below). */
function playerPilot(): PilotData {
  return {
    id: "seed-pilot-1",
    callsign: "Recon",
    name: "Ada Vasquez",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [
      {
        id: "seed-mech-1",
        name: "Recon One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

/**
 * A 12×12 square encounter: the player's Everest at (4,4), a GM-owned hostile NPC (enemy A —
 * templated so the badge assertion is real, not vacuous) at (5,4) for the GM-manual-reveal steps,
 * and a second GM-owned hostile (enemy B, untouched — the Scan target) at (4,5). Neither enemy is
 * ever explicitly `set_disclosure`d, so both start at the RAW default floor (`disclosureOf`
 * undefined → `"class"`) — genuinely masked from the player's very first welcome frame.
 */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Disclosure Drill", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;

  const mech = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!mech.ok) throw new Error(mech.error);
  s = unwrap(applyEncounter(s, mech.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: PLAYER_CELL.x, y: PLAYER_CELL.y } }),
  ).state;

  const a = deployNpc({
    actorId: "gm",
    npcClass: ENEMY_A!.npcClass,
    tier: 2,
    compendium,
    templateIds: ["npct_veteran"],
    combatantId: "enemyA",
  });
  if (!a.ok) throw new Error(a.error);
  s = unwrap(applyEncounter(s, a.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "enemyA", to: { grid: "square", x: ENEMY_A_CELL.x, y: ENEMY_A_CELL.y } }),
  ).state;

  const b = deployNpc({ actorId: "gm", npcClass: ENEMY_B!.npcClass, tier: 2, compendium, combatantId: "enemyB" });
  if (!b.ok) throw new Error(b.error);
  s = unwrap(applyEncounter(s, b.value)).state;
  s = unwrap(
    applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "enemyB", to: { grid: "square", x: ENEMY_B_CELL.x, y: ENEMY_B_CELL.y } }),
  ).state;

  return { ...s, activation: freshActivation() };
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Drive a logged-in player onto the live combat surface (picker → desktop → menubar COMBAT tab). */
async function joinAsPlayer(page: Page, frontendUrl: string): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await loginAsPlayer(page, frontendUrl);
  await page.getByRole("button", { name: "Select pilot Recon" }).click();
  await joinLiveCombat(page);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
}

/** Double-click a board cell open — the shared on-canvas technique every combat e2e flow uses (konva
 *  has no per-token DOM node, so compute the screen pixel from the one-time centred view). */
async function dblclickCell(page: Page, stack: Stack, cell: { x: number; y: number }): Promise<void> {
  await page.waitForTimeout(150); // let the one-time board centring settle
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  await page.mouse.dblclick(wrap.x + view.x + cell.x * CELL + CELL / 2, wrap.y + view.y + cell.y * CELL + CELL / 2);
}

/** Single-click a board cell — the board-click aim gesture: with a Quick Tech option armed,
 *  clicking a token's cell fires `quickTechIntent` at that combatant. */
async function clickCell(page: Page, stack: Stack, cell: { x: number; y: number }): Promise<void> {
  await page.waitForTimeout(150); // let the one-time board centring settle
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  await page.mouse.click(wrap.x + view.x + cell.x * CELL + CELL / 2, wrap.y + view.y + cell.y * CELL + CELL / 2);
}

/** Open a unit's sheet by double-clicking its board cell: PLAY's sheet is the unit panel, expanded
 *  (`openUnitSheet`), the same for the GM and a player. */
async function openInspector(page: Page, stack: Stack, args: { cell: { x: number; y: number }; unitId: string }): Promise<Locator> {
  await dblclickCell(page, stack, args.cell);
  const sheet = unitSheet(page);
  await waitFor(async () => (await sheet.getAttribute("data-unit-id").catch(() => null)) === args.unitId, 15000);
  return sheet;
}

/** Collapse an expanded unit panel with its collapse control, and wait for the sheet to go (a
 *  sheet can cover clicks meant for the command menu). */
async function closePanel(panel: Locator): Promise<void> {
  await panel.locator(".uic-sheet-collapse").click();
  await panel.waitFor({ state: "detached", timeout: 8000 });
}

/** Poll a predicate (server-state / DOM settling) instead of a fixed sleep — the shared idiom every
 *  combat e2e flow uses (bun:test's `expect` has no auto-retrying `.poll`, unlike Playwright's own). */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("Combatant information disclosure: masked render + GM control + Scan + showEnemyHp (Phase 5.1)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
    await setActive(stack, ENCOUNTER_ID);
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("masked default → GM 3-state reveal pops in loadout then full → player Scan reveals a second hostile → showEnemyHp reveals its HP", async () => {
    // ── GM browser ────────────────────────────────────────────────────────────────────────────
    const gm = await stack.newPage();
    await gm.setViewportSize(VIEWPORT);
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(gm).waitFor({ timeout: 8000 }); // PLAY default

    // ── player browser ───────────────────────────────────────────────────────────────────────
    const player = await stack.newPage();
    await joinAsPlayer(player, stack.frontendUrl);

    // ── Step 1 — class-tier default: the header and ABOUT revealed (RAW p.283 floor); the vitals,
    //     the stats and the loadout present but LOCKED — never omitted. ──────────────────────────
    const playerEnemyA = await openInspector(player, stack, { cell: ENEMY_A_CELL, unitId: "enemyA" });
    await playerEnemyA.locator(".unit-sheet-dossier").waitFor({ timeout: 15000 }); // positive witness before any negative below
    await playerEnemyA.locator(".unit-sheet-kindline").waitFor({ timeout: 15000 }); // class · role (RAW p.283 floor)
    await playerEnemyA.locator(".unit-sheet-tier", { hasText: "T2" }).waitFor({ timeout: 15000 });
    await playerEnemyA.locator(".unit-sheet-tmpl").waitFor({ timeout: 15000 }); // applied Veteran template badge
    const lockedRow = playerEnemyA.locator(".unit-sheet-lrow-locked");
    await lockedRow.waitFor({ timeout: 15000 });
    // The count is the projection's `redactedCounts` (weapons + features), never their names.
    expect(await lockedRow.textContent()).toMatch(/^[1-9]\d* FEATURES? NOT SEEN · HACK › SCAN REVEALS$/);
    expect(await lockedRow.locator('[data-icon="lock"]').count()).toBe(1);
    expect(await playerEnemyA.locator(".unit-sheet-vitals.is-masked").count()).toBe(1); // hatched ?? / ??
    expect(await playerEnemyA.locator(".unit-sheet-vital-num", { hasText: /\d/ }).count()).toBe(0); // no HP or HEAT number
    expect(await playerEnemyA.locator('.unit-sheet-lgroup[aria-label="weapons"]').count()).toBe(0); // no weapon rows
    expect(await playerEnemyA.locator(".unit-sheet-stats.is-masked .unit-sheet-stat-value", { hasText: "??" }).count()).toBe(6); // every cell but SIZE
    await playerEnemyA.screenshot({ path: join(shotDir(), "masked-npc-class.png") });

    // ── GM-side positive witness: the SAME hostile's GM sheet keeps its REACTION column (in the
    //     loadout's side column) throughout, while the player's dossier above has none — scoped to
    //     the NPC's sheet (MechInspectorBody/PilotInspectorBody share the same class). A
    //     player-side absence alone would pass even with a wrong selector. ────────────
    const gmEnemyA = await openInspector(gm, stack, { cell: ENEMY_A_CELL, unitId: "enemyA" });
    await gmEnemyA.locator(".unit-sheet-loadout-side .unit-sheet-col.is-react").waitFor({ timeout: 15000 }); // positive witness before the negative below
    expect(await gmEnemyA.locator(".unit-sheet-loadout-side .unit-sheet-col.is-react").count()).toBe(1);
    expect(await playerEnemyA.locator(".unit-sheet-col").count()).toBe(0);

    // ── Step 2 — the GM's 3-state DISCLOSURE control: LOADOUT unlocks THREAT/TRAITS/SYSTEMS/
    //     REACTIONS/TECH together (they share one tier); VITALS stays locked until FULL. The GM's
    //     own inspector is never masked (identity always). ────────────────────────────────────────
    const gmDisclosure = (await gmTray(gmEnemyA, "REVEAL")).locator('[aria-label="disclosure level"]');
    await gmDisclosure.waitFor({ timeout: 15000 });

    await gmDisclosure.getByRole("button", { name: "LOADOUT" }).click();
    // The player's SAME open card updates live (no reload — the encounter-state subscription every
    // other flow's "pops in" proof rides): the weapon rows replace the locked row; the vitals stay masked.
    await playerEnemyA.locator('.unit-sheet-lgroup[aria-label="weapons"] .unit-sheet-lrow').first().waitFor({ timeout: 15000 });
    expect(await lockedRow.count()).toBe(0);
    expect(await playerEnemyA.locator(".unit-sheet-vitals.is-masked").count()).toBe(1); // vitals STILL masked

    await gmDisclosure.getByRole("button", { name: "FULL" }).click();
    // The vitals and stats unmask, HP hidden by the default (`showEnemyHp` off) as a hatched "?? / max".
    await playerEnemyA.locator(".unit-sheet-vitals:not(.is-masked)").waitFor({ timeout: 15000 });
    expect(await playerEnemyA.locator(".unit-sheet-stats.is-masked").count()).toBe(0);
    const enemyAHp = playerEnemyA.locator(".unit-sheet-vital[data-vital='hp'] .unit-sheet-vital-num");
    await enemyAHp.waitFor({ timeout: 15000 });
    expect(await enemyAHp.textContent()).toMatch(/^\?\? \/ \d+$/);
    await playerEnemyA.screenshot({ path: join(shotDir(), "masked-npc-full.png") });

    await closePanel(playerEnemyA);
    await closePanel(gmEnemyA);

    // ── Step 3 — the player's OWN mech Scans enemy B (still masked) → the reveal is mechanical,
    //     server-authoritative, and lands on the player's own client. ───────────────────────────
    // Board-click aim: Hack → Quick Tech → Scan on the player's own menu arms targeting mode, then
    // a click on enemy B's token on the canvas fires.
    await menuAction(player, "c1", ["Hack", "Quick Tech", "scan"]);
    await targetingBanner(player).waitFor({ timeout: 15000 });
    await clickCell(player, stack, ENEMY_B_CELL);

    // Authoritative server state first (never trust the DOM alone for the mechanical claim).
    await waitFor(() => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["enemyB"]?.disclosure === "full", 8000);

    await targetingBanner(player).waitFor({ state: "detached", timeout: 10000 }); // firing disarms: targeting mode ends

    // The player's OWN client renders the reveal: enemy B's card is now fully unmasked, but
    // its current HP is STILL hidden — Scan reveals the frozen base, never the live number.
    const playerEnemyB = await openInspector(player, stack, { cell: ENEMY_B_CELL, unitId: "enemyB" });
    await playerEnemyB.locator(".unit-sheet-vitals:not(.is-masked)").waitFor({ timeout: 15000 });
    expect(await playerEnemyB.locator(".unit-sheet-lrow-locked").count()).toBe(0);
    const enemyBHp = playerEnemyB.locator(".unit-sheet-vital[data-vital='hp'] .unit-sheet-vital-num");
    await enemyBHp.waitFor({ timeout: 15000 });
    expect(await enemyBHp.textContent()).toMatch(/^\?\? \/ \d+$/);

    // ── Step 4 — the GM flips the encounter-wide `showEnemyHp` toggle (Map setup's
    //     Disclosure section) → the now-full enemy B's live current HP appears for the player. ──
    await openMapSetup(gm);
    const showHp = gm.locator('[aria-label="show enemy hp"]');
    await showHp.waitFor({ timeout: 10000 });
    await showHp.getByRole("button", { name: "SHOW ENEMY HP" }).click();

    // The player's already-open enemy-B window updates live — no reload, no re-inspect.
    await waitFor(async () => !(await enemyBHp.textContent())?.includes("??"), 15000);
    const hpText = (await enemyBHp.textContent())?.trim();
    expect(hpText).toMatch(/^\d+ \/ \d+$/);
  }, 90000);
});
