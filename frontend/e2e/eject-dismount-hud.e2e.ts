/**
 * Flow — **Eject reaches the board, and the ejected pilot is a real drivable unit, not a dead end.**
 * A pre-ACTIVATED mech's command menu carries a real Eject row (Mech System → Eject), arming it puts
 * the board in targeting mode's cell pick ("Select a space to eject to"), and a board click fires
 * `buildEjectIntent` over the real `onCommitCell` closure in `CombatApp.tsx` — never a mock. The
 * ejected pilot acts from its own command menu too (`pilot-command-menu` Phase 3); its sheet
 * (the unit panel, expanded) has no action rows.
 *
 * **Half A (happy path)** — arm EJECT on a mech that is NOT locked out, click a cell within fly-6,
 * and assert on AUTHORITATIVE SERVER STATE (never a client-side echo) that: the mech is `Unpiloted`
 * + `Impaired`, the eject-lockout resource is set, and a pilot combatant exists at that cell. Then
 * click the ejected pilot and assert its command menu carries the RAW-correct `Fight` under Attack
 * and its one Frag Grenade row under Gear — a pilot lands as a drivable unit with its own actions,
 * never a generic fallback offering a mis-routed Skirmish — and that its sheet has no action rows.
 *
 * **Half B (REQUIRED, not optional) — the whole reason this file must exist.** `CombatApp.tsx`'s
 * `onCommitCell` dismount/eject branch deliberately carries **no** defensive `attackRange`/
 * out-of-range guard, unlike every sibling branch (Skirmish/Barrage/`activate_cell`/
 * `activate_sites`). `legalPilotBridgeCells` mirrors the WHOLE wall, including Eject's
 * position-INDEPENDENT preconditions (the lockout resource), so a locked-out mech's wash is the
 * EMPTY set — a defensive guard here would silently swallow every click with no message, which is
 * the lying-affordance dead end. `pilotBridge.flow.test.ts`'s locked-out test only drives a
 * test-local MIRROR of that closure (no CDP driver at that tier), so it would stay green even if
 * production regained the guard. **This flow is the only assertion that drives the REAL production
 * click path**, so it is what goes red if the guard ever returns. With a mech's Eject already locked
 * out, arm EJECT, click a cell, and assert the `RejectionToast` surfaces the real lockout reason.
 * (Red-greening this half needs a genuine rebuild — `E2E_SKIP_BUILD=1` would reuse a `dist` built on
 * the other side of the mutation and prove nothing.)
 *
 * Non-vacuity: both tests establish positive witnesses BEFORE the interesting assertion — the
 * mech's locked-out (or not) state is read off authoritative server state, never assumed from the
 * fixture; the Eject row's arm is confirmed by waiting for targeting mode's banner to actually show
 * with the eject cell-pick title; and the click's landing is confirmed by waiting for that SAME
 * banner to detach (`onCommitCell` always clears `aim` once it accepts a click, so a still-armed
 * pick after the click would mean the click missed the board/hit a panel, not that the server
 * rejected it). Only THEN is the `RejectionToast`'s content asserted — not merely its presence, but
 * that it carries the real server message.
 *
 * WIDE (2400px) viewport: the command menu docks at the canvas's top-left (and the pilot's UNIT
 * sheet opens there), and this flow clicks canvas tokens/cells, so the centred board has to clear it. SKIPs cleanly on a browserless machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  hasStatus,
  squareCell,
  EJECT_LOCKOUT_RESOURCE,
  UNPILOTED_STATUS,
  type EncounterState,
  type PilotData,
  freshActivation,
  perUnitState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { dismountedPilotIdFor } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, menuAction, menuCard, openCommandMenu, openUnitSheet, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const HAPPY_ENC = "eject-dismount-hud-happy";
const LOCKOUT_ENC = "eject-dismount-hud-lockout";
/** Half C's own encounter, so its Dismount can never be confused with Half A/B's Eject. */
const SHIELD_ENC = "eject-dismount-hud-black-thumb";
const EJECTED_SHOT = `${shotDir()}/eject-dismount-hud-ejected.png`;
const SHIELD_SHOT = `${shotDir()}/eject-dismount-hud-black-thumb-shield.png`;
/** Half D's own encounter: a Black Thumb rank-2 mech, for the Rodeo protocol. */
const RODEO_ENC = "eject-dismount-hud-rodeo";
const RODEO_SHOT = `${shotDir()}/eject-dismount-hud-rodeo.png`;
const RODEO_ROW = "t_black_thumb:2#Rodeo";

const EVEREST = "mf_standard_pattern_i_everest";
const MECH_NAME = "Ranger";
const LOCKED_MECH_NAME = "Warden";
const PILOT_CALLSIGN = "SPARROW";
const BT_MECH_NAME = "Blue Fox";
const BT_PILOT_CALLSIGN = "BLUEFOX";
const SHIELD_STATUS = "Personal Shield";
/** Adjacent to `MECH_POS` — Dismount requires distance exactly 1. */
const DISMOUNT_TARGET = { x: 4, y: 5 };

const CELL = 40;
const MECH_POS = { x: 3, y: 5 };
/** Chebyshev distance 6 from `MECH_POS`, straight along y=5 — legal for Eject (fly 1..6), free. */
const EJECT_TARGET = { x: 9, y: 5 };

/**
 * A level-2 Everest pilot; `callsign` is what `spawnDismountedPilot` names the ejected pilot
 * combatant. `gear` defaults empty (the Half-B lockout fixture doesn't need it); the happy-path
 * fixture below carries `pg_frag_grenades` so the gear-row proof rides this SAME fixture rather
 * than a second flow.
 */
function everestPilot(args: { id: string; callsign: string; mechName: string; gear?: string[]; talents?: Record<string, number> }): PilotData {
  const { id, callsign, mechName, gear, talents } = args;
  return {
    id,
    callsign,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: talents ?? {},
    licenses: [],
    coreBonuses: [],
    gear: gear ?? [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [] }] }],
    owner: "gm",
  };
}

/** Deploy one Everest, force it onto `pos`, and ACTIVATE it (own turn — the Quick-cost Eject row is only live during it). */
function deployActivated(
  s: EncounterState,
  compendium: ReturnType<typeof loadCoreCompendium>,
  args: { id: string; callsign: string; mechName: string; pos: { x: number; y: number }; gear?: string[]; talents?: Record<string, number> },
): EncounterState {
  const d = deployMech({ actorId: "gm", pilot: everestPilot(args), mechIdx: 0, compendium, combatantId: args.id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: { grid: "square", x: args.pos.x, y: args.pos.y } })).state;
  next = unwrap(applyEncounter(next, { type: "activate_unit", actorId: "gm", combatantId: args.id })).state;
  return next;
}

/**
 * A 16×10 square encounter with a single pre-ACTIVATED Everest, Eject NOT locked out. The pilot
 * carries `pg_frag_grenades` so Half A's ejected-pilot inspector check also proves the gear reaches
 * a real, SINGLE, pressable row on the dismounted pilot.
 */
function happyEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(HAPPY_ENC, "Eject Happy", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = deployActivated(s, compendium, { id: "M", callsign: PILOT_CALLSIGN, mechName: MECH_NAME, pos: MECH_POS, gear: ["pg_frag_grenades"] });
  return s;
}

/**
 * The SAME layout, but the mech's Eject is ALREADY locked out — `EJECT_LOCKOUT_RESOURCE` seeded
 * directly onto `current.resources` after deploy (mirrors `deployables.e2e.ts`'s
 * `smokeDepletedEncounter`), so this is a real `checkEjectLegality` hard-reject the server will
 * enforce, not a client-only affordance dim. A SEPARATE encounter from the happy path so this
 * flow's server-side rejection can never be confused with the happy path's real spawn.
 */
function lockoutEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(LOCKOUT_ENC, "Eject Locked Out", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = deployActivated(s, compendium, { id: "L", callsign: "WARDEN-P", mechName: LOCKED_MECH_NAME, pos: MECH_POS });
  const mech = s.combatants["L"];
  if (!mech) throw new Error("lockoutEncounter: mech L missing after deployActivated");
  return {
    ...s,
    combatants: {
      ...s.combatants,
      L: { ...mech, current: { ...mech.current, resources: { ...mech.current.resources, [EJECT_LOCKOUT_RESOURCE]: 1 } } },
    },
  };
}

/**
 * The SAME layout, but the pilot holds `t_black_thumb:1` (Long Rim). The talent is seeded through
 * `PilotData.talents`, the field `deployMech`'s own `freezePilotEffectIds` reads, so the
 * `pilotEffectIds` this flow fires off are produced by the REAL freeze path — never injected.
 */
function shieldEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(SHIELD_ENC, "Black Thumb Shield", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = deployActivated(s, compendium, { id: "B", callsign: BT_PILOT_CALLSIGN, mechName: BT_MECH_NAME, pos: MECH_POS, talents: { t_black_thumb: 1 } });
  return s;
}

/** The SAME layout, the pilot at Black Thumb rank 2 (`t_black_thumb:2`, Rodeo), seeded through the real freeze path. */
function rodeoEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(RODEO_ENC, "Black Thumb Rodeo", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 10 })).state;
  s = deployActivated(s, compendium, { id: "R", callsign: BT_PILOT_CALLSIGN, mechName: BT_MECH_NAME, pos: MECH_POS, talents: { t_black_thumb: 2 } });
  return s;
}

describe.skipIf(chrome === null)("Eject reaches the board, and the ejected pilot is a real drivable unit (eject-pilot-bridge-browser Phase 4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [HAPPY_ENC]: { snapshot: { state: happyEncounter() } },
        [LOCKOUT_ENC]: { snapshot: { state: lockoutEncounter() } },
        [SHIELD_ENC]: { snapshot: { state: shieldEncounter() } },
        [RODEO_ENC]: { snapshot: { state: rodeoEncounter() } },
      },
      // The real shipped core-rulebook sidecar — see `readCoreRulebookSidecar`'s doc. Without it,
      // the gear-row assertion below resolves against the bare SEED_OVERLAY (no authored
      // pg_frag_grenades action clause) and passes vacuously.
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      packs: [npcPack()],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to a combat surface, centre the view, and return page/px for token-position math. */
  async function openBoard(enc: string, boardTitle: string): Promise<{ page: Page; px: (a: { x: number; y: number }) => { x: number; y: number } }> {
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

  /**
   * Arm a pre-ACTIVATED mech's Mech System cell pick (`"Eject"` / `"Dismount"`) from its command
   * menu — the active unit's menu shows unasked, its turn line YOUR TURN (the seed's
   * pre-activation) — and wait for targeting mode's banner to show the pick's own title. Returns
   * the banner.
   */
  async function armCellPick(page: Page, args: { unitId: string; row: "Eject" | "Dismount"; title: RegExp }) {
    const menu = await openCommandMenu(page, args.unitId);
    expect((await menu.locator(".tcm-turn-line").innerText()).trim()).toBe("YOUR TURN");
    await menuAction(page, args.unitId, ["Mech System", args.row]);
    const banner = targetingBanner(page);
    await banner.waitFor({ timeout: 5000 });
    expect(await banner.locator(".tcm-tgt-title").innerText()).toMatch(args.title);
    return banner;
  }

  test("Half A — EJECT on an unlocked mech lands Unpiloted+Impaired+lockout, spawns a pilot combatant at the cell, and the pilot's own inspector shows a populated action bar (Fight, not a mis-routed Skirmish)", async () => {
    const { page, px } = await openBoard(HAPPY_ENC, "Eject Happy");

    // Positive witness: the mech genuinely is NOT locked out before we start — read off
    // authoritative server state, never assumed from the fixture.
    const mechBefore = stack.world.resolveEncounter(HAPPY_ENC).state.combatants["M"]!;
    expect(mechBefore.current.resources?.[EJECT_LOCKOUT_RESOURCE] ?? 0).toBe(0);
    expect(hasStatus(mechBefore.statuses, UNPILOTED_STATUS)).toBe(false);

    const pilotId = dismountedPilotIdFor("M");
    expect(stack.world.resolveEncounter(HAPPY_ENC).state.combatants[pilotId]).toBeUndefined();

    // Arm EJECT from the menu — positive witness: the cell pick is genuinely armed (targeting
    // mode's banner shows the eject title), not a silent no-op.
    const chooser = await armCellPick(page, { unitId: "M", row: "Eject", title: /eject to/i });

    // Click a cell within fly-6 — positive witness: the pick disarms, proving the click reached
    // the board and `onCommitCell` accepted it (not swallowed by a panel/off-canvas).
    const target = px(EJECT_TARGET);
    await page.mouse.click(target.x, target.y);
    await chooser.waitFor({ state: "detached", timeout: 5000 });

    // The real pin: AUTHORITATIVE server state, not a client-side echo.
    await waitFor(
      () => stack.world.resolveEncounter(HAPPY_ENC).state.combatants[pilotId] !== undefined,
      "the ejected pilot combatant lands on state.combatants after the commit",
      { timeoutMs: 8000 },
    );
    const state = stack.world.resolveEncounter(HAPPY_ENC).state;
    const mech = state.combatants["M"]!;
    expect(hasStatus(mech.statuses, UNPILOTED_STATUS)).toBe(true);
    expect(hasStatus(mech.statuses, "Impaired")).toBe(true);
    expect(mech.current.resources?.[EJECT_LOCKOUT_RESOURCE]).toBe(1);
    const pilot = state.combatants[pilotId]!;
    expect(pilot.kind).toBe("pilot");
    expect(pilot.pos).toEqual(squareCell(EJECT_TARGET.x, EJECT_TARGET.y));
    expect(pilot.name).toBe(PILOT_CALLSIGN);

    await page.screenshot({ path: EJECTED_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[eject-dismount-hud] ejected pilot board screenshot → ${EJECTED_SHOT}`);

    // The ejected pilot is a DRIVABLE unit, not a dead end: a click on it opens its own command
    // menu, whose Attack group carries the RAW-correct Fight (a pilot's own attack, never the mech's
    // Skirmish). It lands having taken its turn this round, and a DONE menu is compact
    // (`menu-advisory-diet` F1: no rows), so the check opens on the next PC pick, where it is READY.
    expect(perUnitState(stack.world.resolveEncounter(HAPPY_ENC).state)[pilotId]).toBe("activated");
    stack.world.resolveEncounter(HAPPY_ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: "gm", activation: freshActivation("pc") } });
    await waitFor(() => perUnitState(stack.world.resolveEncounter(HAPPY_ENC).state)[pilotId] === "ready", "a fresh PC pick readies the ejected pilot", { timeoutMs: 8000 });
    const menu = await menuAction(page, pilotId, ["Attack"]);
    const fight = menuCard(menu, "attack").locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: /^\s*Fight\s*$/ }) });
    await fight.waitFor({ timeout: 8000 });

    // The ejected pilot's carried gear (Frag Grenades, seeded on this fixture's pilot) reaches
    // EXACTLY ONE real row under Gear — one row, never a correct composite plus a bare uncapped
    // duplicate.
    //
    // Matched by the row's REAL COMPENDIUM NAME ("Use Frag Grenade" — `pilot_gear.json`'s
    // `pg_frag_grenades.actions[0].name`), which `lookupGranted`'s pilot_gear arm resolves, NOT the
    // raw composite id `"pg_frag_grenades"`. Matching the id here would go stale silently.
    const gear = menuCard(await menuAction(page, pilotId, ["Gear"]), "equipment");
    const gearRows = gear.locator(".tcm-row").filter({ has: page.locator(".tcm-label", { hasText: "Use Frag Grenade" }) });
    await gearRows.first().waitFor({ timeout: 8000 });
    expect(await gearRows.count()).toBe(1);

    // Its sheet (the unit panel, expanded) has no action rows: the menu is a pilot's one action surface
    // (`pilot-command-menu` Phase 3).
    // Drive the sheet's double-click AT the token's own live rendered position — its canvas-relative Pixi
    // global position (`__combatBoardDebug.getTokenScreenPos`) plus the canvas's own screen offset —
    // rather than reconstructing it from the wrap-centering formula: a fixed side panel can size the
    // PIXI canvas differently from the DOM wrap, silently mis-locating a computed token position.
    const pilotCanvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!pilotCanvas) throw new Error("combat canvas not found");
    // Settle race, not a geometry problem: `getTokenScreenPos` returns undefined until the RENDERER has
    // built the token's node, and the server-state assertions above prove only that the spawn landed on
    // the authority — a different event from Pixi registering the sprite. Reading it bare failed 2 of 3
    // full-suite sweeps (never in isolation), so wait for the node to exist before reading its position.
    await waitFor(
      async () => (await page.evaluate((id) => !!window.__combatBoardDebug?.getTokenScreenPos(id), pilotId)) === true,
      `the renderer to build a token node for ${pilotId}`,
      { timeoutMs: 10000 },
    );
    const pilotScreen = await page.evaluate((id) => window.__combatBoardDebug?.getTokenScreenPos(id) ?? null, pilotId);
    if (!pilotScreen) throw new Error(`token screen position unavailable for ${pilotId}`);
    const pilotPx = { x: pilotCanvas.x + pilotScreen.x + CELL / 2, y: pilotCanvas.y + pilotScreen.y + CELL / 2 };
    const pilotPanel = await openUnitSheet(page, pilotId, { at: pilotPx });
    // Positive witness first: the sheet's vitals rendered, so the absence below is read off a mounted sheet.
    await pilotPanel.locator(".unit-sheet-vitals").first().waitFor({ timeout: 8000 });
    expect(await pilotPanel.locator(".unit-sheet-arow").count()).toBe(0);

    await page.close();
  }, 60000);

  /**
   * **Half C — Black Thumb rank 1's personal shield reaches the board**: a real player can reach it
   * by pressing DISMOUNT, not merely that an entry test passes.
   *
   * **What this half is and is NOT proving.** The genuinely browser-gated question is whether the
   * DISMOUNT row exists on the mech's real rendered command menu, arms a real cell pick, and reaches
   * `onCommitCell` → the server — a chain no engine-tier test observes. The nullify arithmetic
   * itself is server-side and tier-independent, proven end-to-end at the entry test
   * (`packs/core-rulebook/entries/talents/black-thumb.1.test.ts` asserts 0 on the first hit
   * AND full damage on the second, through the real `resolve()` over the shipped sidecar). This test
   * deliberately does NOT re-drive two attack gestures through the UI to restate that.
   *
   * The sidecar `bootStack` loads is the REAL shipped `packs/core-rulebook/sidecar/` (see
   * `readCoreRulebookSidecar`'s doc), so `t_black_thumb:1` here is the shipped entry — delete it
   * from the pack and this test goes red.
   */
  test("Half C — DISMOUNT on a Black Thumb pilot's mech spawns the on-foot pilot ALREADY carrying Personal Shield, and the shield is visible on the pilot's own inspector", async () => {
    const { page, px } = await openBoard(SHIELD_ENC, "Black Thumb Shield");

    // Witness #1: the talent really rode the REAL freeze path onto the mech's gather vector.
    // Read off authoritative server state — a fixture that silently failed to seed the talent
    // must not be able to pass this test.
    const mechBefore = stack.world.resolveEncounter(SHIELD_ENC).state.combatants["B"]!;
    expect(mechBefore.base.pilotEffectIds ?? []).toContain("t_black_thumb:1");

    const pilotId = dismountedPilotIdFor("B");
    expect(stack.world.resolveEncounter(SHIELD_ENC).state.combatants[pilotId]).toBeUndefined();

    // Witness #2 + #3: DISMOUNT is a real, live row on the mech's command menu (`menuAction` throws
    // on a greyed one), and it ARMS — targeting mode's cell pick genuinely shows its dismount title.
    const chooser = await armCellPick(page, { unitId: "B", row: "Dismount", title: /dismount into/i });

    // Witness #4: the click LANDS ON THE BOARD — the pick disarming (banner detaching) is the tell (see Half B's
    // note on why that, not the outcome, is what proves `onCommitCell` accepted the click).
    const target = px(DISMOUNT_TARGET);
    await page.mouse.click(target.x, target.y);
    await chooser.waitFor({ state: "detached", timeout: 5000 });

    await waitFor(
      () => stack.world.resolveEncounter(SHIELD_ENC).state.combatants[pilotId] !== undefined,
      "the dismounted pilot combatant lands on state.combatants after the commit",
      { timeoutMs: 8000 },
    );

    // THE PAYOFF, on authoritative server state: the shield is on the PILOT, planted by the MECH's
    // own talent clause — and it is NOT on the mech, which is what the `primaryTarget` binding buys.
    const state = stack.world.resolveEncounter(SHIELD_ENC).state;
    const pilot = state.combatants[pilotId]!;
    expect(pilot.kind).toBe("pilot");
    expect(hasStatus(pilot.statuses, SHIELD_STATUS)).toBe(true);
    expect(hasStatus(state.combatants["B"]!.statuses, SHIELD_STATUS)).toBe(false);
    expect(pilot.statuses.find((st) => st.name === SHIELD_STATUS)?.expiry).toEqual({ kind: "scene" });

    // …and the GM can SEE it. A status the server holds but nothing renders is not reachable at
    // the table, so this is the render-site half.
    const pilotCanvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!pilotCanvas) throw new Error("combat canvas not found");
    // Settle race, not a geometry problem: `getTokenScreenPos` returns undefined until the RENDERER has
    // built the token's node, and the server-state assertions above prove only that the spawn landed on
    // the authority — a different event from Pixi registering the sprite. Reading it bare failed 2 of 3
    // full-suite sweeps (never in isolation), so wait for the node to exist before reading its position.
    await waitFor(
      async () => (await page.evaluate((id) => !!window.__combatBoardDebug?.getTokenScreenPos(id), pilotId)) === true,
      `the renderer to build a token node for ${pilotId}`,
      { timeoutMs: 10000 },
    );
    const pilotScreen = await page.evaluate((id) => window.__combatBoardDebug?.getTokenScreenPos(id) ?? null, pilotId);
    if (!pilotScreen) throw new Error(`token screen position unavailable for ${pilotId}`);
    const pilotPanel = await openUnitSheet(page, pilotId, { at: { x: pilotCanvas.x + pilotScreen.x + CELL / 2, y: pilotCanvas.y + pilotScreen.y + CELL / 2 } });
    await pilotPanel.locator(".unit-sheet-control").first().waitFor({ timeout: 8000 });
    await pilotPanel.getByText(SHIELD_STATUS, { exact: false }).first().waitFor({ timeout: 8000 });

    await page.screenshot({ path: SHIELD_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[eject-dismount-hud] black thumb shielded pilot screenshot → ${SHIELD_SHOT}`);

    await page.close();
  }, 60000);

  test("Half D — RODEO is offered on a Black Thumb 2 mech's command menu, and pressing it puts the shielded pilot on the mech's own space", async () => {
    const { page } = await openBoard(RODEO_ENC, "Black Thumb Rodeo");
    expect(stack.world.resolveEncounter(RODEO_ENC).state.combatants["R"]!.base.pilotEffectIds ?? []).toContain("t_black_thumb:2");
    const pilotId = dismountedPilotIdFor("R");

    await openCommandMenu(page, "R");
    await menuAction(page, "R", ["Mech System", RODEO_ROW]);
    await waitFor(
      () => stack.world.resolveEncounter(RODEO_ENC).state.combatants[pilotId] !== undefined,
      "the rodeo rider lands on state.combatants after the protocol",
      { timeoutMs: 8000 },
    );
    const state = stack.world.resolveEncounter(RODEO_ENC).state;
    expect(state.combatants[pilotId]!.pos).toEqual(state.combatants["R"]!.pos);
    expect(hasStatus(state.combatants[pilotId]!.statuses, SHIELD_STATUS)).toBe(true);
    expect(hasStatus(state.combatants["R"]!.statuses, "Black Thumb Rodeo")).toBe(true);

    // The menu mirrors the idle wall: the unit line says so, and only the rodeo's own rows stay.
    await waitFor(
      async () => (await page.locator(".tcm-notice").first().textContent().catch(() => ""))?.includes("Black Thumb Rodeo") === true,
      "the command menu's unit line names the rodeo",
      { timeoutMs: 8000 },
    );
    const menu = await openCommandMenu(page, "R");
    for (const live of ["End Rodeo", "Field Repair"]) await menu.locator(`.tcm-row[data-row-id='t_black_thumb:2#${live}']`).first().waitFor({ timeout: 5000 });
    expect(await menu.locator(".tcm-row[data-row-id='stabilize']").count()).toBe(0);

    await page.screenshot({ path: RODEO_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[eject-dismount-hud] rodeo screenshot → ${RODEO_SHOT}`);
    await page.close();
  }, 60000);

  test("Half B (REQUIRED) — EJECT on an ALREADY-locked-out mech: the click reaches the real production onCommitCell path, and the RejectionToast surfaces the server's actual lockout reason", async () => {
    const { page, px } = await openBoard(LOCKOUT_ENC, "Eject Locked Out");

    // Witness #1: the mech genuinely IS locked out — read off authoritative server state, never
    // assumed from the fixture. A setup that silently didn't apply must not be able to pass.
    const mechBefore = stack.world.resolveEncounter(LOCKOUT_ENC).state.combatants["L"]!;
    expect(mechBefore.current.resources?.[EJECT_LOCKOUT_RESOURCE]).toBe(1);
    expect(hasStatus(mechBefore.statuses, UNPILOTED_STATUS)).toBe(false);

    // Witness #2: the EJECT row really ARMED — targeting mode's cell pick is genuinely armed. (The
    // menu mirrors no lockout wall, so the row is live and the server is the one that refuses.)
    const chooser = await armCellPick(page, { unitId: "L", row: "Eject", title: /eject to/i });

    expect(await page.locator(".combat-rejection-toast").count()).toBe(0);

    // Witness #3: the click really LANDED ON THE BOARD. The pick disarming (banner detaching) is the
    // tell — `onCommitCell` clears `aim` unconditionally once it accepts a click for this mode (see
    // the module doc: it sends regardless of the wash), so a pick still armed after this click
    // would mean the click missed the board/hit a panel, not that the server rejected it. THIS is
    // the assertion that drives the real production click path — a defensive guard restored here
    // would make this same click a silent no-op instead (the pick would stay armed, no toast, no
    // send at all). See the header doc.
    const target = px(EJECT_TARGET);
    await page.mouse.click(target.x, target.y);
    await chooser.waitFor({ state: "detached", timeout: 5000 });

    // The interesting assertion: the server's own rejection surfaces, with its actual reason text
    // (not merely "a toast appeared").
    const toast = page.locator(".combat-rejection-toast[role='alert']");
    await toast.waitFor({ timeout: 8000 });
    const toastText = (await toast.textContent()) ?? "";
    expect(toastText).toContain(LOCKED_MECH_NAME);
    expect(toastText).toContain("locked out until Full Repair");

    // The board is UNCHANGED — the refused intent spawned no pilot and landed no Unpiloted/Impaired.
    await page.waitForTimeout(400); // let any (erroneous) resolution round-trip before asserting
    const pilotId = dismountedPilotIdFor("L");
    const state = stack.world.resolveEncounter(LOCKOUT_ENC).state;
    expect(state.combatants[pilotId]).toBeUndefined();
    const mechAfter = state.combatants["L"]!;
    expect(hasStatus(mechAfter.statuses, UNPILOTED_STATUS)).toBe(false);
    expect(mechAfter.current.resources?.[EJECT_LOCKOUT_RESOURCE]).toBe(1);

    await page.close();
  }, 45000);
});
