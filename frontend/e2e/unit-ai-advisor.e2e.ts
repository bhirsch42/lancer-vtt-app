/**
 * Flow — the **unit-ai advisor panel** (`AdvisorPanel` in
 * `frontend/src/lib/encounter/CombatWindows.tsx`). The browser proof that the pure
 * `rankAdvisorPlans`/`planToArmedAction` plumbing actually reaches the table:
 * the GM opens a live NPC's own NPC sheet on its own turn, **expands the collapsed
 * advisor**, it renders ranked plans (`.unit-sheet-advisor`, one-line reasoning per row, a collapsed
 * per-term breakdown), clicking an attack-bearing plan arms the SAME `setAim` the action grid uses
 * (`.unit-sheet-advisor-plan`), and that arm makes the existing `SkirmishChooser` FIRE button appear
 * (`fixedTargetId`, the `startOverwatchTake` precedent, no board click needed) — pressing it fires
 * the real intent over real Chrome/real dice with zero rejections.
 *
 * **Three panel behaviours asserted here:**
 *   - **Collapsed by default.** The panel is a native `<details>`, closed on mount — so test 1 now
 *     asserts closed-on-open and clicks the panel's own `<summary>` before any row is reachable.
 *   - **Board-style cell names.** Every cell the panel names reads as a letter column + a number row
 *     (`G5`, via the `cellLabel` the board's own ruler shares), never the engine's raw `x,y` pair.
 *     Asserted over the panel's whole text, plus a panel+board screenshot — the board is canvas, so
 *     a human comparing the two is the only way to see they agree.
 *   - **GM-only.** Test 2 is the negative proof: the seeded attacker is deliberately
 *     `controllerSlotId: PLAYER_SLOT`, so the player **commands** it and it IS the acting unit —
 *     every precondition the panel used to need (`canControl && isActiveActor`) still holds, and
 *     `projectCombatantFor` hands its controller the UNMASKED combatant (`projection.ts` line 3:
 *     `controllerSlotId === viewerSlot` ⇒ identity), so the player really does render the same
 *     `NpcInspectorBody` the GM does. The advisor is nonetheless absent, which can only be the
 *     `isGm` gate. **Without the player-controlled seed this assertion would be vacuous** — a masked
 *     or uncontrolled unit renders no command chrome at all, and would "pass" for the wrong reason.
 *
 * It boots ONE stack seeding a 12×12 square encounter with a real, hand-built, ALREADY-ACTIVATED
 * NPC attacker (a frozen rifle-like weapon, `base.weapons` — the advisor only ever ranks
 * `state.activation.turn.actor`, so the seed pre-activates it) and a second, weaponless NPC target
 * well within the rifle's range — no move required, so the top attack-bearing row is unambiguous.
 * `add_combatant` accepts a raw combatant literal directly (a GM authoring tool), so no compendium
 * spawn is needed for this seam: the advisor reads off the frozen `base.weapons`, not the spawn
 * pipeline. The encounter is also set as the **active encounter** server-side, which is what lets
 * the player half reach `/combat/<id>` at all.
 *
 * **Firing is proven dice-blind**, not by asserting a hit landed: real dice can miss, so the
 * honesty check reads the authoritative `TurnBudget` (a Skirmish always charges its Quick action
 * regardless of hit/crit/miss) dropping by one, plus the absence of `.combat-rejection-toast` —
 * exactly the "zero rejections" bar `advisorPanel.test.ts`'s own real-ws honesty check uses.
 *
 * On-canvas konva double-click to open the panel (no per-token DOM node — the token's screen pixel
 * is computed from the board's one-time centred view). A **wide (2400px) viewport**, since the fixed
 * top-left panel would otherwise occlude the target token — unused here, since firing never needs a
 * board click, but kept for parity with the other panel-plus-canvas flows. SKIPs cleanly on a
 * browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, resolveChrome } from "./harness";
import { gmTray, gotoStage, loginAsGm, loginAsPlayer, openUnitSheet } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER = "advisor-arena";
const ADVISOR_PANEL_SHOT = `${shotDir()}/unit-ai-advisor-panel.png`;
/** Panel + board in ONE frame — the eyeball proof that the cell the panel names is the cell the ruler labels. */
const ADVISOR_BOARD_SHOT = `${shotDir()}/unit-ai-advisor-panel-and-board.png`;

/** Poll a predicate (server-state / DOM settling) — bun:test's `expect` has no auto-retrying `.poll`. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const ATTACKER_ID = "atk";
const ATTACKER_NAME = "Marksman";
const TARGET_ID = "tgt";
const TARGET_NAME = "Target Drone";

/** A rifle-shaped weapon (kinetic, range 10) — well past the target's distance-2 placement below. */
const RIFLE = {
  id: "adv_rifle",
  name: "Marksman Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  range: [{ kind: "range" as const, val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A hand-built NPC combatant (mirrors `skirmish-hud.e2e.ts`'s `npcTarget`/`npc-inspector.e2e.ts`'s
 * `featurelessNpc` helpers) — no compendium spawn needed. `allegiance` (not `kind`) decides
 * hostility (`sideOf`, `capabilities-over-kinds`) — the target is deliberately `kind: "npc"` too,
 * but `allegiance: "pc"`, so it reads as the attacker's hostile without needing a real
 * mech/compendium spawn. `controllerSlotId` defaults to GM-controlled (absent); the attacker sets it
 * to the player slot so the GM-only assertion in test 2 is non-vacuous (see the file header). */
function npc(args: { id: string; name: string; x: number; y: number; weapons?: (typeof RIFLE)[]; allegiance?: "pc" | "npc"; controllerSlotId?: string }): Combatant {
  const { id, name, x, y, weapons = [], allegiance = "npc", controllerSlotId } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons, allegiance },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
    ...(controllerSlotId === undefined ? {} : { controllerSlotId }),
  };
}

/** A 12×12 square encounter: an armed, ALREADY-ACTIVATED NPC attacker (4,4) and a weaponless NPC
 * target (6,4) — distance 2, well inside the rifle's range 10, so the top attack-bearing advisor
 * row never needs to move first (keeps the arm/fire assertions unambiguous). The attacker is
 * **player-controlled** (`PLAYER_SLOT`) — see the file header: it makes test 2's "the player who
 * commands this very unit still gets no advisor" a real gate proof rather than a vacuous one, and
 * costs test 1 nothing (a GM commands every unit regardless of `controllerSlotId`). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Advisor Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc({ id: ATTACKER_ID, name: ATTACKER_NAME, x: 4, y: 4, weapons: [RIFLE], controllerSlotId: PLAYER_SLOT }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc({ id: TARGET_ID, name: TARGET_NAME, x: 6, y: 4, allegiance: "pc" }) })).state;
  // Open the round on the NPC side — a fresh round opens players-first
  // (`openingSide(null) === "pc"`), and `activate_unit` is hard-gated to the active side, so a
  // lone-NPC encounter would otherwise sit on the PC's turn and the NPC couldn't self-activate.
  s = unwrap(
    applyEncounter(s, {
      type: "set_activation",
      actorId: "gm",
      activation: { round: s.activation.round, activeSide: "npc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 },
    }),
  ).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: ATTACKER_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app unit-ai advisor panel (unit-ai Phase 5.1b)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
    // The player half needs the active-encounter pointer set (a player reaches COMBAT.app through
    // it, not by URL alone) — `player-combat-surface.e2e.ts`'s own precedent. No-op for the GM.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER } }, "gm");
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM opens the acting NPC's inspector, expands the collapsed advisor, it ranks plans, clicking one arms the aim, and firing lands the shot with zero rejections", async () => {
    const page = await stack.newPage();
    const CELL = 40;
    // Wide viewport: the fixed top-left panel would otherwise
    // occlude board tokens once open — kept for parity even though this flow never needs a board click.
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // Capture the one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const attackerX = wrap.x + view.x + 4 * CELL + CELL / 2;
    const attackerY = wrap.y + view.y + 4 * CELL + CELL / 2;

    // Open the attacker's NPC sheet (`npc-inspector.e2e.ts`'s own convention).
    const panel = await openUnitSheet(page, null, { at: { x: attackerX, y: attackerY } });
    await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

    // Already ACTIVATED by the seed — confirm the panel agrees (END TURN, not ACTIVATE TURN), the
    // same precondition `rankAdvisorPlans`/`generateMacroMoves` need (`state.activation.turn.actor`).
    await panel.locator("button.unit-sheet-activate.is-active").waitFor({ timeout: 5000 });

    // The advisor lives in the GM strip's MORE tray.
    await gmTray(panel, "MORE");
    // The advisor panel renders ranked plans for THIS unit's own activation — but it is COLLAPSED
    // on mount (a native `<details>`, no `open` prop), so its rows aren't reachable until the GM
    // opens it. Assert the collapsed default, then click the panel's OWN `<summary>` — by its
    // `.unit-sheet-advisor-summary` class, since each row carries a nested terms `<summary>` too.
    const advisor = panel.locator(".unit-sheet-advisor");
    await advisor.waitFor({ timeout: 10000 });
    // Collapsed for real, not just closed-looking: the `<details>` reports `open === false` AND its
    // content is genuinely not shown (a `<details>` with, say, an always-visible content box would
    // pass the first check and fail the table). Both, because either alone is satisfiable by a
    // panel that isn't actually collapsed.
    expect(await advisor.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    expect(await advisor.locator(".unit-sheet-advisor-list").isVisible()).toBe(false);

    await advisor.locator(".unit-sheet-advisor-summary").click();
    await waitFor(async () => advisor.evaluate((el) => (el as HTMLDetailsElement).open), 5000);
    // Expanding yields LIVE content, not an empty or stale shell: the list is visible and the first
    // row carries the advisor's real per-plan numbers (a hit% and a score it can only have gotten
    // from `rankAdvisorPlans` running against this encounter).
    await advisor.locator(".unit-sheet-advisor-list").waitFor({ state: "visible", timeout: 5000 });

    // An attack-bearing row is `.unit-sheet-advisor-row` (not `-inert`) — the button AND its per-term
    // `<details>` are BOTH children of the row, siblings of each other (`AdvisorPanel`'s own doc),
    // so scope lookups off the row, not the button.
    const attackRows = advisor.locator(".unit-sheet-advisor-row:not(.unit-sheet-advisor-row-inert)");
    await attackRows.first().waitFor({ timeout: 5000 });
    expect(await attackRows.count()).toBeGreaterThan(0);
    const firstRow = attackRows.first();
    const planBtn = firstRow.locator(".unit-sheet-advisor-plan");
    // Every clickable row's reasoning names hit%/E[dmg] (`advisor.ts`'s own reasoning string, an
    // attack-bearing plan's shape) — a real number, not a placeholder.
    const reasoning = (await planBtn.locator(".unit-sheet-advisor-reason").innerText()).trim();
    expect(reasoning.length).toBeGreaterThan(0);
    // Live numbers, not a shell: a real hit% and a real score, computed for THIS encounter.
    expect(reasoning).toMatch(/\d+% to hit/);
    expect(reasoning).toMatch(/score=-?\d+\.\d\d/);

    // The per-term breakdown is collapsed by default — a native `<details>`, closed until toggled.
    const terms = firstRow.locator(".unit-sheet-advisor-terms");
    expect(await terms.count()).toBe(1);
    expect(await terms.first().evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await terms.first().locator("summary").click();
    await waitFor(async () => terms.first().evaluate((el) => (el as HTMLDetailsElement).open), 5000);

    // Cells are named the way the BOARD's ruler names them — a letter column + a number row
    // (`cellLabel`, shared with `pixiCombatBoard.ts`), never the engine's raw `x,y` pair. Asserted
    // over the whole panel's text so it holds no matter which plans rank into the top-k: no raw
    // pair survives anywhere, and every destination the panel names is in board-label shape. The
    // label's absolute values are pinned in `cellLabel.test.ts` (this tier proves it REACHES the
    // rendered panel; that one proves it's the right cell).
    const advisorText = await advisor.innerText();
    expect(advisorText).not.toMatch(/\d+,\d+/);
    // Stop the capture at a comma: the headline's shape is `Move to F5, attack …` (mirroring
    // `generator.ts`'s label), so a `\S+` capture would swallow the sentence's own punctuation.
    for (const m of advisorText.matchAll(/[Mm]ove to ([^\s,]+)/g)) {
      expect(m[1]).toMatch(/^[A-Z]+\d+$/);
    }

    // Screenshot the fully expanded advisor (panel opened above, this row's terms opened just now)
    // — the human-eyeball layer: density + both collapse affordances.
    await panel.scrollIntoViewIfNeeded();
    await advisor.screenshot({ path: ADVISOR_PANEL_SHOT });
    // …plus the whole surface, panel AND board in one frame: the only way a human can confirm the
    // cell the panel NAMES is the cell the ruler LABELS (the board is canvas — no DOM to assert on).
    await page.screenshot({ path: ADVISOR_BOARD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[unit-ai-advisor] advisor panel screenshot → ${ADVISOR_PANEL_SHOT}`);
    // eslint-disable-next-line no-console
    console.log(`[unit-ai-advisor] panel+board screenshot → ${ADVISOR_BOARD_SHOT}`);

    // Click the plan — arms `setAim` with a fixed-target Skirmish draft (`planToArmedAction`), which
    // makes the SAME `SkirmishChooser` the action grid uses render, with its `fixedTargetId` FIRE
    // button — no board click needed (`startOverwatchTake`'s own precedent).
    await planBtn.click();
    const hud = panel.locator(".skirmish-hud[aria-label='Skirmish']");
    await hud.waitFor({ timeout: 10000 });
    const fireBtn = hud.getByRole("button", { name: new RegExp(`fire at ${TARGET_NAME}`, "i") });
    await fireBtn.waitFor({ timeout: 5000 });

    const budgetOf = () => {
      const turn = stack.world.resolveEncounter(ENCOUNTER).state.activation.turn;
      if (turn.phase !== "acting") throw new Error("expected an acting turn while armed");
      return turn.budget.actions;
    };
    const actionsBefore = budgetOf();

    await fireBtn.click();

    // Dice-blind honesty check: a Skirmish always charges its Quick action, hit or miss — this is
    // the authoritative proof the intent was accepted (zero rejections), not a hit-rate gamble.
    await waitFor(() => budgetOf() !== actionsBefore, 10000);
    expect(budgetOf()).toBe(actionsBefore - 1);
    expect(await page.locator(".combat-rejection-toast").count()).toBe(0);

    await page.close();
  }, 45000);

  test("the player who CONTROLS the acting unit gets its full command panel but NO advisor (GM-only)", async () => {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };

    const panel = await openUnitSheet(page, null, { at: { x: wrap.x + view.x + 4 * CELL + CELL / 2, y: wrap.y + view.y + 4 * CELL + CELL / 2 } });
    await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

    // The witnesses that make the negative assertion below MEAN something — without these, an
    // absent advisor could just as well be a masked/dossier render or a not-yet-acting unit:
    //   1. THE REAL CONTROL SHEET, NOT THE PLAYER'S MASKED CARD. The regression this witness must
    //      catch: `npc-inspector-player-view` D1's routing gate reverting to bare
    //      `isGm`, which would route this controlling-but-non-GM player to
    //      `PlayerNpcInspectorBody`'s masked card (`.unit-sheet-dossier`) instead of the real control panel
    //      `panel.locator(".unit-sheet-control")` already waited for above. Assert that surface is ABSENT.
    //   2. `canControl && isActiveActor` BOTH hold for this viewer — an ENABLED "END TURN" is
    //      exactly `canActivate` (`!!actorId && canControl && isActiveActor`) rendered.
    expect(await panel.locator(".unit-sheet-dossier").count()).toBe(0);
    await panel.locator("button.unit-sheet-activate.is-active:not([disabled])").waitFor({ timeout: 10000 });

    // …and the advisor is nonetheless absent. Its old gate (`canControl && isActiveActor`) is
    // satisfied above, so the ONLY thing suppressing it is the `isGm` gate: the whole GM strip,
    // whose MORE tray holds the advisor, is missing. The GM case above opened that tray through
    // the same `.unit-sheet-gm` strip, so the selector is proven live.
    expect(await panel.locator(".unit-sheet-gm").count()).toBe(0);
    expect(await panel.locator(".unit-sheet-advisor").count()).toBe(0);

    await page.close();
  }, 45000);
});
