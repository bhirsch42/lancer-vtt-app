/**
 * Flow — **`t_hunter:1`'s Lunge paints the movement overlay, not a bare crosshair.** When a
 * declared-phase magnitude-only direction prompt is pending (Hunter's shape — the direction is
 * engine-derived, only HOW FAR is picked), the board paints the exact ray-clamped, flight-aware
 * cells the engine would actually accept (`PromptRequest.reachableCells`, server-computed, via
 * `overlayModeFor`'s top-precedence `"movement"` branch), rather than a bare crosshair.
 *
 * `reaction-direction.e2e.ts` covers the underlying click-a-cell GESTURE for the `toward:"chosen"`
 * shape (Ace's Acrobatics, cross-actor, target-mover). This flow is deliberately the OTHER shape:
 * `t_hunter:1`'s `toward:"target"` + `upTo:true` + `as:"flying"` — attacker-mover, SAME-actor by
 * construction, so one page both fires and answers.
 *
 * Two assertions, each its own seeded encounter. Separate encounters avoid cross-test interference
 * and sidestep `t_hunter:1`'s authored `consumeResourceOnApply:{max:1}` cap, under which a SECOND
 * qualifying attack on the SAME combatant this round would silently no-op:
 *   - **`lunge-skirmish`** — an ordinary Skirmish with an Auxiliary Melee weapon. Establishes the
 *     window with the ORDINARY move-range wash first (the attacker's real Speed-based flood,
 *     necessarily > 3 cells on an open 12×12 board with Speed 4) — a discriminating BEFORE/AFTER
 *     pair, not a hollow assertion: the wash SWITCHES from the ordinary flood to EXACTLY the 3
 *     ray cells `travelReachableCells` computes the moment the halt lands, then clicking the
 *     NEARER of those 3 cells (not the farthest) lands the mech EXACTLY there — proving the
 *     magnitude pick is real, not a fixed distance.
 *   - **`lunge-barrage`** — the SAME Auxiliary Melee weapon fired via Barrage instead of Skirmish,
 *     proving the identical map-click gesture completes a `request_barrage`-shaped prompt, not just
 *     `request_attack`.
 *
 * Both arm from the attacker's docked token command menu (`menuAction`: Attack → Skirmish → the
 * weapon's mount row, or Attack → Barrage → both mount rows → confirm), which goes straight into
 * targeting mode; the target click fires. No sheet window opens.
 *
 * Real dice throughout (never scripted): the declared-phase halt fires BEFORE any dice draw
 * (`fireAttackDeclared` runs ahead of the to-hit roll), so neither assertion needs — or asserts
 * on — a hit/miss outcome, and no dice budget has to be derived.
 *
 * Real shipped content: `readCoreRulebookSidecar()` loads the ACTUAL `packs/core-rulebook/sidecar`.
 * `bootStack`'s `InMemoryWorldStore` fixture does NOT auto-load it, so without this `t_hunter:1`
 * would resolve against the bare `SEED_OVERLAY` (no authored content at all) and every assertion
 * below would pass or fail for the wrong reason. The expected 3-cell set was derived by running a
 * real `resolve()` against this exact shipped entry: `promptId: move_toward:atk`,
 * `answerKind: direction`, and a `reachableCells` ray of the first three cells toward the target.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { commandMenu, firePanel, gotoStage, loginAsGm, menuAction, targetingBanner } from "./steps";

const chrome = resolveChrome();

const CELL = 40;
const SKIRMISH_ENC = "lunge-skirmish";
const BARRAGE_ENC = "lunge-barrage";
const ATTACKER_NAME = "Hunter One";

/** Two Auxiliary Melee weapons, NO `range` field — `checkAttackRange`'s wall stands down for
 *  unknown reach data (`economy.ts`'s `checkAttackRange`, `reach <= 0` ⇒ `ok`), mirroring
 *  `talents/hunter.1.test.ts`'s own `AUX_MELEE` fixture and `cli/proofs/siege-specialist-lunge.test.ts`'s
 *  no-range-uncertainty convention. Needed so the target 5 cells away (chosen so the 3-cell
 *  authored Lunge distance can't reach it, isolating the ray-clamp from occupancy) doesn't get
 *  rejected before the declared-phase halt is ever reached. */
const AUX_MELEE = (id: string) => ({
  id,
  name: `Aux Melee ${id}`,
  type: "Melee" as const,
  mount: "Auxiliary" as const,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
});

/** The Hunter attacker: `t_hunter:1` as a frozen pilot effect (the carrier vector, the same shape `talents/hunter.1.test.ts` uses), GM-owned — Lunge is a SELF-lunge, same-actor by construction, so no cross-actor routing is needed to exercise the gesture. */
function hunterAttacker(id: string, pos: NonNullable<Combatant["pos"]>): Combatant {
  return {
    id,
    kind: "mech",
    name: ATTACKER_NAME,
    pos,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "pc",
      pilotEffectIds: ["t_hunter:1"],
      weapons: [AUX_MELEE("w1"), AUX_MELEE("w2")],
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A weaponless NPC target — no Brace round-trip (Brace is offered only to mech targets, mirrors `barrage-hud.e2e.ts`'s own target shape). */
function npcTarget(id: string, pos: NonNullable<Combatant["pos"]>): Combatant {
  return {
    id,
    kind: "npc",
    name: "Target",
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance: "npc", weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A 12×12 square encounter: the Hunter attacker at (4,4), ACTIVATED, ORTHOGONALLY 5 cells from
 *  the target (4,9) — straight line south, so the ray's first 3 cells (`dist:3`) are
 *  (4,5)/(4,6)/(4,7), well short of the target's own occupied cell (avoiding the "can't END on
 *  an ally/hostile" occupancy complication `spatialAnswerer.test.ts`'s own capped-by-ray-length
 *  test found — irrelevant here, but keeping the target well outside dist:3 avoids it by
 *  construction). */
function seededEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hunterAttacker("atk", squareCell(4, 4)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget("tgt", squareCell(4, 9)) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds — never a client echo (mirrors `ace-flight-reachability.e2e.ts`'s own `waitForServer`). */
async function waitForServer(args: { stack: Stack; encounterId: string; pred: (s: EncounterState) => boolean; timeoutMs?: number }): Promise<EncounterState> {
  const { stack, encounterId, pred, timeoutMs = 8000 } = args;
  let last: EncounterState | undefined;
  await waitFor(
    () => {
      last = stack.world.resolveEncounter(encounterId).state as EncounterState;
      return pred(last);
    },
    `authoritative encounter ${encounterId} state matches predicate`,
    { timeoutMs },
  );
  return last!;
}

describe.skipIf(chrome === null)("COMBAT.app — t_hunter:1's Lunge paints the movement overlay (granted-movement-allowances Phase 3.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [SKIRMISH_ENC]: { snapshot: { state: seededEncounter(SKIRMISH_ENC, "Lunge Skirmish") } },
        [BARRAGE_ENC]: { snapshot: { state: seededEncounter(BARRAGE_ENC, "Lunge Barrage") } },
      },
      // Real dice throughout — the declared-phase halt fires BEFORE any dice draw, so neither
      // assertion below needs (or asserts on) a hit/miss outcome.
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

  /**
   * Drive to the combat surface as the GM. The attacker is pre-ACTIVATED in the seed, so the turn
   * start selects it and its command menu shows unasked (the menu shows exactly the selected unit).
   * Wide viewport: the docked menu covers the canvas's top-left, and this flow clicks the board.
   * Returns page + cell-pixel helper.
   */
  async function openAttackerBoard(encounterId: string, boardTitle: string) {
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
    const px = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

    // Pre-ACTIVATED in the seed: the active unit's menu shows (selected) without a click.
    await commandMenu(page, "atk").waitFor({ timeout: 15000 });

    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 8000 });
    return { page, px };
  }

  /** The CURRENT movement-range wash's exact `"x,y"` cell-key set — `getMoveRangeCount` alone is a
   *  0/1 "anything painted" indicator (`drawCellDots` merges every dot into ONE Pixi child), so the
   *  key-set twin is what a flow needs to assert an exact COUNT or CONTENT, not just presence. */
  const moveRangeKeys = (page: Page) => page.evaluate(() => window.__combatBoardDebug!.getMoveRangeKeys());
  const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

  test("Skirmish: the ordinary move-range wash SWITCHES to exactly the 3 Lunge-reachable ray cells the moment the halt lands, and clicking the NEARER cell lands the mech there (not the full authored distance)", async () => {
    const { page, px } = await openAttackerBoard(SKIRMISH_ENC, "Lunge Skirmish");

    // Establish the window: the turn start SELECTED the attacker (its command menu shows, and the
    // menu shows exactly the selected unit), so the ORDINARY
    // move-range wash (Speed 4, open 12×12 board) is already painting BEFORE anything is armed —
    // necessarily well more than 3 cells. This is the BEFORE half of the discriminating pair: if
    // the halt's own painting were a no-op, the key set would just stay at this larger one instead
    // of shrinking to exactly the 3 Lunge ray cells.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getMoveRangeKeys().length ?? 0) > 0, { timeout: 5000 });
    const beforeArm = await moveRangeKeys(page);
    expect(beforeArm.length).toBeGreaterThan(3);

    // Arm Skirmish with the first weapon (no frozen mounts: each weapon is its own mount row, keyed
    // by its instance key `w1`), fire at the target — the declared-phase Lunge halts BEFORE any
    // dice draw.
    await menuAction(page, "atk", ["Attack", "Skirmish", "w1"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const tgtPx = px(4, 9);
    await page.mouse.click(tgtPx.x, tgtPx.y);

    // The direction prompt: same-actor (mover = attacker), so it lands on THIS page. The click-a-
    // cell crosshair cursor is live (the pre-existing affordance, unchanged), AND the board is in
    // click-a-cell mode.
    await promptModal(page).waitFor({ timeout: 15000 });
    expect(await promptModal(page).locator(".pm-direction-hint").count()).toBe(1);
    await page.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });

    // AFTER half of the discriminating pair: EXACTLY the 3 ray cells — the ray-clamped,
    // flight-aware set `travelReachableCells` computes server-side for this fixture — not the
    // ordinary Speed flood.
    await page.waitForFunction(() => window.__combatBoardDebug!.getMoveRangeKeys().length === 3, { timeout: 5000 });
    const afterHalt = await moveRangeKeys(page);
    expect(new Set(afterHalt)).toEqual(new Set(["4,5", "4,6", "4,7"]));

    // Click the NEARER of the 3 ray cells — (4,6), 2 spaces from the mover, not the full
    // authored dist:3 — proving the magnitude pick is real.
    const posBefore = stack.world.resolveEncounter(SKIRMISH_ENC).state.combatants["atk"]!.pos;
    expect(posBefore).toEqual(squareCell(4, 4));
    const nearCellPx = px(4, 6);
    await page.mouse.click(nearCellPx.x, nearCellPx.y);

    await promptModal(page).waitFor({ state: "detached", timeout: 15000 });

    // AUTHORITATIVE outcome, read after the resolution broadcast settles: the mech landed EXACTLY
    // at the clicked cell — 2 spaces, not the authored ceiling of 3, and not the target's cell.
    const after = await waitForServer({
      stack,
      encounterId: SKIRMISH_ENC,
      pred: (s) => !!s.combatants["atk"]?.pos && JSON.stringify(s.combatants["atk"]!.pos) !== JSON.stringify(posBefore),
    });
    expect(after.combatants["atk"]!.pos).toEqual(squareCell(4, 6));

    await page.close();
  }, 60000);

  test("Barrage: the SAME map-click gesture answers a barrage-shot's identical direction prompt (Phase 3 addendum's unproven half)", async () => {
    const { page, px } = await openAttackerBoard(BARRAGE_ENC, "Lunge Barrage");

    // Pick both weapons' mount rows and confirm: targeting mode arms the first (w1).
    await menuAction(page, "atk", ["Attack", "Barrage", "w1", "w2", "confirm"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await firePanel(page).locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 8000 });
    const tgtPx = px(4, 9);
    await page.mouse.click(tgtPx.x, tgtPx.y);

    // The Barrage shot's declared-phase Lunge halts identically to the Skirmish case — the shape
    // `RequestBarrage.reactionToward` exists for. Without that wiring the echoed intent has no slot
    // to answer into and this prompt hangs forever; the backend-seam twin is
    // `barrageDirectionRoundtrip.integration.test.ts`.
    await promptModal(page).waitFor({ timeout: 15000 });
    expect(await promptModal(page).locator(".pm-direction-hint").count()).toBe(1);
    await page.locator(".combat-stage-targeting").waitFor({ timeout: 5000 });
    await page.waitForFunction(() => window.__combatBoardDebug!.getMoveRangeKeys().length === 3, { timeout: 5000 });
    expect(new Set(await moveRangeKeys(page))).toEqual(new Set(["4,5", "4,6", "4,7"]));

    const posBefore = stack.world.resolveEncounter(BARRAGE_ENC).state.combatants["atk"]!.pos;
    expect(posBefore).toEqual(squareCell(4, 4));
    const nearCellPx = px(4, 5); // the NEAREST ray cell — 1 space — the far end of the magnitude range from the Skirmish test above
    await page.mouse.click(nearCellPx.x, nearCellPx.y);

    await promptModal(page).waitFor({ state: "detached", timeout: 15000 });

    // The barrage shot completed (not hung): the mech landed exactly at the clicked cell —
    // AUTHORITATIVE, server-confirmed, the same positive witness the Skirmish test above uses.
    //
    // NOT asserted here, on purpose: whether targeting mode carries on to the second weapon once
    // the direction prompt resolves. The "a pending direction prompt supersedes any armed attack
    // aim" effect (`CombatApp.tsx`) nulls `aim` the moment the halt arrives; on the retired sheet
    // chooser nothing re-armed Barrage afterward (the player had to re-arm to fire a second
    // weapon). The menu's fire sequence re-arms from the synced lock, but this flow does not pin
    // that either way. The SHOT still resolves correctly (the assertion below proves it).
    const after = await waitForServer({
      stack,
      encounterId: BARRAGE_ENC,
      pred: (s) => !!s.combatants["atk"]?.pos && JSON.stringify(s.combatants["atk"]!.pos) !== JSON.stringify(posBefore),
    });
    expect(after.combatants["atk"]!.pos).toEqual(squareCell(4, 5));

    await page.close();
  }, 60000);
});
