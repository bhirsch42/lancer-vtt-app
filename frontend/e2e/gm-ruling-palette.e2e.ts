/**
 * Flow — **the GM's ad-hoc ruling palette fires in two clicks**.
 *
 * The two-click budget is a *testable acceptance criterion*, not an aspiration: from the GM's PLAY
 * view with a unit selected, a preset must fire in TWO clicks. More than that and the GM goes back
 * to saying it out loud, and the feature goes unused however correct its mechanics are. Only a real
 * browser can count clicks, so this is the tier that proves it — and it is the whole reason the flow
 * exists, over and above "the button works".
 *
 * The flow counts clicks by *instrumenting the page*, not by trusting the test's own call count: a
 * capture listener tallies every genuine mouse click between opening the inspector and the ruling
 * appearing in authoritative state, so an implementation that quietly needed a third click (a
 * confirm step, a dropdown) reddens here rather than passing on the author's memory of how many
 * clicks they wrote.
 *
 * It also proves the grant is REAL end to end — the assertion reads the server's own authoritative
 * encounter state, not the DOM, so a palette that renders a chip locally without reaching the
 * authority fails.
 *
 * **What this flow does NOT cover, stated rather than implied.** The divergent case for the band's
 * `isGm` gate is a player who *controls* the unit: `InspectorBody` routes on `isGm || canControl`,
 * so such a player mounts the SAME body the GM does, and only the gate keeps the band off their
 * screen. Proving it needs a player who can actually reach the board, which needs a roster-backed
 * pilot + a deployed mech they own — a materially bigger fixture than this flow's hand-built NPC
 * (measured: a player page against this fixture never renders `.combat-stage-wrap` at all). Left
 * uncovered deliberately, because the real wall is the SERVER gate — `grant_ruling` is `"gm-only"`
 * in `canIssueEncounter`, unit-tested — so a leaked button would be a dead button, not an
 * escalation.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { shotDir } from "./artifacts";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gmTray, gotoStage, loginAsGm, roundReadout, unitSheet, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "rulings";
const NPC_NAME = "Bare Hostile";
const NPC_CELL = { x: 4, y: 4 } as const;
/** The status the "+1 Accuracy · next attack" preset grants — must match `RulingPalette`'s own. */
const PRESET_STATUS = "Inspired";
/** How many code-shipped presets `RulingPalette` renders — the count a saved row is added ON TOP of. */
const PRESET_COUNT = 7;
/** The saved ruling this flow authors via KEEP. */
const SAVED_LABEL = "Flanking";
/** The id `mintSavedRulingId` slugs "Flanking" to — the palette mints it caller-side. */
const SAVED_ID = "flanking";
const RENAMED_LABEL = "Flanking (revised)";
const SAVED_REASON = "you got around behind them";
/**
 * The saved ruling is authored off the SECOND preset ("+1 Accuracy · until end of turn"), not the
 * first, so it carries a different status name from the one the two-click test above already
 * granted. `grant_ruling` REPLACES a same-named instance, so sharing a name would make this
 * flow's "establish the negative" step read the earlier test's grant and fail confusingly —
 * these tests share one `stack` across the whole describe.
 */
const SAVED_SOURCE_PRESET = 1;
const SAVED_STATUS = "Advantage";

/** The EDIT-manager test's own fixture row — seeded server-side so that test stands alone. */
const MANAGED_STATUS = "GM Ruling: Bad Footing";
const MANAGED_REASON = "the scree is giving way under you";
const MANAGED_ROW = {
  id: "bad-footing",
  label: "Bad footing",
  status: MANAGED_STATUS,
  defaultReason: MANAGED_REASON,
  ruling: { accuracy: -1 },
} as const;

function hostile(id: string): Combatant {
  return {
    id,
    kind: "npc",
    name: NPC_NAME,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(NPC_CELL.x, NPC_CELL.y),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Rulings", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile("npc1") })).state;
  return s;
}

/** The live instance of `PRESET_STATUS` on `npc1` in the SERVER's authoritative state. */
function rulingOnServer(stack: Stack) {
  return grantedStatus(stack, PRESET_STATUS);
}

/** Any granted status on `npc1`, by name, read off the SERVER's authoritative state. */
function grantedStatus(stack: Stack, name: string) {
  const c = stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"];
  return c?.statuses.find((s) => s.name === name);
}

/**
 * A saved-ruling library entry in authoritative `GameState`, by id. Keyed rather than
 * "the first one", because the library is GAME-scoped and every test in this describe shares one
 * `stack` — so more than one row is live by the time the management test runs.
 */
function savedOnServer(stack: Stack, id: string) {
  return stack.world.game.state.savedRulings[id];
}

/**
 * Log in, open the encounter, optionally flip to EDIT, and double-click `npc1` to open its
 * inspector — the common prologue of every test in this file. Returns the unit's window locator.
 *
 * PLAY's sheet is the unit panel, expanded; EDIT's is the `EditInspectorBody` window
 * ({@link openEditInspector}), so each mode opens the unit fresh.
 */
async function openInspector(page: Page, stack: Stack) {
  await loginAsGm(page, stack.frontendUrl);
  await gotoStage(page, stack, ENCOUNTER_ID);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
  await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY is the default
  await dblclickToken(page, stack);
  // PLAY's sheet is the unit panel, expanded (`projects/unit-panel.md`).
  const panel = unitSheet(page);
  await gmTray(panel, "RULE");
  await panel.locator(".unit-sheet-rulings").first().waitFor({ timeout: 15000 });
  return panel;
}

/**
 * Flip an already-open COMBAT.app to the EDIT desktop and open `npc1`'s definition inspector.
 * Separate from {@link openInspector} because the desktops keep separate window registries (a
 * mode flip PARKS the other desktop's windows rather than carrying them over), so the unit has
 * to be re-opened on this side of the flip.
 */
async function openEditInspector(page: Page, stack: Stack) {
  await setBoardMode(page, "edit");
  await page.locator('.combat-tool-rail [data-tool-id="wall"]').waitFor({ timeout: 10000 }); // the rail's BUILD section (EDIT)
  await dblclickToken(page, stack);
  const panel = page.locator(".gms-window").filter({ hasText: NPC_NAME });
  await panel.locator(".npc-ctl-ruling-library").first().waitFor({ timeout: 15000 });
  return panel;
}

/**
 * The board's centring offset, captured ONCE per page while still in the PLAY layout.
 *
 * `CombatStage` computes its centring a single time and never re-runs it, so the offset stays
 * the PLAY one even after a flip to EDIT shrinks the stage wrap. Recomputing it from the EDIT
 * wrap's width therefore aims at the wrong place and the double-click lands on empty board —
 * which is a silent miss, not an error: no window opens and the next `waitFor` times out somewhere
 * unrelated. Capture once, reuse.
 */
const viewByPage = new WeakMap<Page, { x: number; y: number }>();

/** Double-click `npc1`'s token, using the PLAY-captured centring offset (see {@link viewByPage}). */
async function dblclickToken(page: Page, stack: Stack) {
  const CELL = 40;
  await page.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  let view = viewByPage.get(page);
  if (view === undefined) {
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    viewByPage.set(page, view);
  }
  await page.mouse.dblclick(wrap.x + view.x + NPC_CELL.x * CELL + CELL / 2, wrap.y + view.y + NPC_CELL.y * CELL + CELL / 2);
}

describe.skipIf(chrome === null)("COMBAT.app — the GM ruling palette (ad-hoc-gm-rulings D9)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a preset fires in TWO clicks and the ruling lands in authoritative state, with its reason", async () => {
    const page = await stack.browser.newPage();
    try {
      const CELL = 40;
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 }); // PLAY mode is the default

      await page.waitForTimeout(150); // the one-time board centring CombatStage computes
      const wrap = await page.locator(".combat-stage-wrap").boundingBox();
      if (!wrap) throw new Error("combat-stage-wrap not found");
      const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
      const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
      const tokenX = wrap.x + view.x + NPC_CELL.x * CELL + CELL / 2;
      const tokenY = wrap.y + view.y + NPC_CELL.y * CELL + CELL / 2;

      // Open the unit's PLAY inspector and its RULE tray. Opening the inspector is the GM selecting
      // the unit, and the sheet remembers the open tray per window, so a GM who rules keeps RULE
      // open — the two-click budget is counted from HERE, on the palette itself.
      await page.mouse.dblclick(tokenX, tokenY);
      const panel = unitSheet(page);
      await gmTray(panel, "RULE");
      await panel.locator(".unit-sheet-rulings").first().waitFor({ timeout: 15000 });

      // Establish the negative BEFORE arming, so "the ruling appeared" means this interaction
      // produced it rather than the fixture having carried it all along.
      expect(rulingOnServer(stack)).toBeUndefined();

      // Instrument the page's own click count. Capture phase, so it tallies every click
      // regardless of whether a handler stops propagation.
      await page.evaluate(() => {
        (window as unknown as { __clicks: number }).__clicks = 0;
        window.addEventListener("click", () => { (window as unknown as { __clicks: number }).__clicks += 1; }, true);
      });

      // CLICK 1 — arm the preset. The reason field focuses with a default reason pre-filled,
      // which is what keeps "a reason is required" from costing a third click.
      await panel.locator(".unit-sheet-ruling-preset").first().click();
      const reason = panel.locator(".unit-sheet-ruling-reason");
      await reason.waitFor({ timeout: 5000 });
      const prefilled = await reason.inputValue();
      expect(prefilled.trim()).not.toBe(""); // the pre-fill IS the two-click affordance

      // CLICK 2 — grant.
      await panel.locator(".unit-sheet-ruling-grant").click();

      // The assertion reads the SERVER's authoritative state, so a palette that renders a chip
      // locally without reaching the authority fails here.
      await waitFor(() => rulingOnServer(stack) !== undefined, "the ruling reaches authoritative state");
      const landed = rulingOnServer(stack);
      expect(landed?.ruling?.reason).toBe(prefilled);
      expect(landed?.ruling?.accuracy).toBe(1);
      expect(landed?.ruling?.consumeOnAttack).toBe(true);

      // THE ACCEPTANCE CRITERION. Counted by the page, not by this test's memory of how many
      // clicks it wrote — a confirm step or a dropdown added later reddens this line.
      const clicks = await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
      expect(clicks).toBe(2);

      // The player-facing half: the granted chip renders on the unit's status rail, and its
      // tooltip body carries the GM's stated reason (why the player has it) — an unexplained
      // chip reads as a bug.
      const chips = (await panel.locator(".unit-sheet-status").allInnerTexts()).map((t) => t.trim().toLowerCase());
      expect(chips).toContain(PRESET_STATUS.toLowerCase());

      // Firing the same preset again STACKS it: one chip, "Inspired 2", worth +2 accuracy.
      await panel.locator(".unit-sheet-ruling-preset").first().click();
      await panel.locator(".unit-sheet-ruling-grant").click();
      await waitFor(() => rulingOnServer(stack)?.ruling?.stacks === 2, "the second grant stacks on the server");
      const stacked = panel.locator(".unit-sheet-status", { hasText: PRESET_STATUS });
      await waitFor(async () => (await stacked.innerText()).trim().toLowerCase() === `${PRESET_STATUS} 2`.toLowerCase(), "the chip reads the count");
      expect(await stacked.count()).toBe(1);
      // Close RULE first: the open tray docks over the middle of the sheet, statuses row included.
      await panel.getByRole("button", { name: "RULE", exact: true }).click();
      await panel.locator('.unit-sheet-tray[data-tray="rule"]').waitFor({ state: "detached", timeout: 5000 });
      await panel.locator(".unit-sheet-statuses").screenshot({ path: `${shotDir()}/gm-ruling-stacked.png` });
    } finally {
      await page.close();
    }
    // 60s, not bun's 5s default: login + navigation + the board's one-time centring alone eat
    // several seconds before the first click.
  }, 60000);

  /**
   * **The saved-ruling half of the same acceptance criterion.**
   *
   * The palette renders `[...PRESETS, ...savedRulings]` through ONE row component into ONE
   * `grant_ruling` dispatch, so the test above already exercises the unified path — but it
   * exercises it with a PRESET row. This proves the other kind reaches the same place, in the
   * same two clicks, because "one path" is a claim about behaviour that only a run can settle:
   * a regression that split the paths would leave the preset test green and redden only here.
   *
   * It drives the real creation gesture (KEEP on the PLAY arm) rather than seeding a library
   * fixture, so the authoring path is covered by the same run — there is no composer to test
   * instead (a deliberate cut), which makes KEEP the only way a saved ruling comes into being.
   */
  test("a ruling saved with KEEP joins the palette and fires in the SAME two clicks", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const panel = await openInspector(page, stack);

      // ── author: arm a preset, retitle the reason, and KEEP it ────────────────────────
      await panel.locator(".unit-sheet-ruling-preset").nth(SAVED_SOURCE_PRESET).click();
      const reason = panel.locator(".unit-sheet-ruling-reason");
      await reason.waitFor({ timeout: 5000 });
      await reason.fill(SAVED_REASON);
      await panel.getByRole("button", { name: "save this ruling" }).click();
      const nameField = panel.getByLabel("saved ruling name");
      await nameField.waitFor({ timeout: 5000 });
      await nameField.fill(SAVED_LABEL);
      await panel.locator(".unit-sheet-ruling-saveok").click();

      // The library reaches AUTHORITATIVE state, not just the local component — a KEEP that
      // rendered a row without reaching the server would pass a DOM-only assertion.
      await waitFor(() => savedOnServer(stack, SAVED_ID) !== undefined, "the saved ruling reaches GameState");
      expect(savedOnServer(stack, SAVED_ID)?.label).toBe(SAVED_LABEL);
      // The typed reason became the entry's default, so firing it stays a two-click gesture.
      expect(savedOnServer(stack, SAVED_ID)?.defaultReason).toBe(SAVED_REASON);

      // ── the saved row is now IN the palette, beside the presets ──────────────────────
      const savedRow = panel.locator(".unit-sheet-ruling-preset.is-saved").filter({ hasText: SAVED_LABEL });
      await savedRow.waitFor({ timeout: 10000 });
      // Same control, same list — the marker class is the ONLY difference, and it is cosmetic.
      // If a future change gave saved rows their own component or their own row list, the
      // shared `.unit-sheet-ruling-preset` selector here stops matching and this line reddens.
      // `:not(.is-budget)` excludes the two BUDGET GRANT buttons, which share the row class but
      // are a different kind of control entirely (one click, no reason field, `grant_move`/
      // `grant_action_allowance` rather than `grant_ruling`) and are not part of this list.
      expect(await panel.locator(".unit-sheet-ruling-preset:not(.is-budget)").count()).toBe(PRESET_COUNT + 1);

      // Establish the negative before firing, so the grant below is attributable to these clicks.
      expect(grantedStatus(stack, SAVED_STATUS)).toBeUndefined();

      await page.evaluate(() => {
        (window as unknown as { __clicks: number }).__clicks = 0;
        window.addEventListener("click", () => { (window as unknown as { __clicks: number }).__clicks += 1; }, true);
      });

      // CLICK 1 — arm the saved row. Its stored `defaultReason` pre-fills, exactly as a preset's does.
      await savedRow.click();
      await reason.waitFor({ timeout: 5000 });
      expect((await reason.inputValue()).trim()).toBe(SAVED_REASON);
      // CLICK 2 — grant.
      await panel.locator(".unit-sheet-ruling-grant").click();

      await waitFor(() => grantedStatus(stack, SAVED_STATUS) !== undefined, "the saved ruling reaches authoritative state");
      const landed = grantedStatus(stack, SAVED_STATUS);
      expect(landed?.ruling?.reason).toBe(SAVED_REASON);
      expect(landed?.ruling?.accuracy).toBe(1);

      // THE ACCEPTANCE CRITERION, for the saved kind — the same budget the presets are held to.
      expect(await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks)).toBe(2);

      /**
       * **The snapshot invariant.** The granted status carries an INLINE COPY of the spec — nothing
       * on the board points back at the library row. A `savedRulingId` on the instance would be the
       * forbidden reference; its absence is what lets the next test delete the row mid-fight
       * without changing what this status means.
       */
      expect(landed).not.toHaveProperty("savedRulingId");
    } finally {
      await page.close();
    }
  }, 60000);

  /**
   * **The management surface** — rename and delete live on EDIT, not on the PLAY palette, so a GM
   * mid-encounter is never shown controls that could unmake their library by misclick.
   *
   * The delete here happens while a status granted from that row is LIVE on the board, and the
   * status is asserted unchanged afterwards — the table-facing consequence of the snapshot
   * invariant: a GM tidying their library mid-session cannot silently rewrite a ruling a player is
   * currently carrying.
   */
  test("EDIT: the library manager renames and deletes, and a live granted status is untouched", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      // Seed this test's OWN preconditions server-side rather than inheriting the previous
      // test's side effects: a library row, and a live status granted from it. Test order is
      // not a contract, and a flow that silently depends on it fails confusingly when run alone
      // (`bun test -t`) or reordered. The seed goes through the real trusted command path, so
      // the fixture is a genuine `save_ruling`/`grant_ruling`, not a hand-poked state blob.
      await stack.world.game.applyGameCommand(
        { type: "save_ruling", actorId: "gm", savedRuling: { ...MANAGED_ROW } },
        "gm",
      );
      // Fire it from the PLAY palette so the live status is granted through the real path (the
      // encounter room's `applyCommand` is protected — and driving the UI is the better fixture
      // anyway, since it is exactly how a GM would have a ruling live when they tidy the library).
      const playPanel = await openInspector(page, stack);
      const seededRow = playPanel.locator(".unit-sheet-ruling-preset.is-saved").filter({ hasText: MANAGED_ROW.label });
      await seededRow.waitFor({ timeout: 15000 });
      await seededRow.click();
      await playPanel.locator(".unit-sheet-ruling-grant").click();
      await waitFor(() => grantedStatus(stack, MANAGED_STATUS) !== undefined, "the seeded ruling is granted");
      const liveBefore = grantedStatus(stack, MANAGED_STATUS);
      expect(liveBefore).toBeDefined();

      // The manager lives on the EDIT inspector — flip the desktop and reopen the unit there.
      const panel = await openEditInspector(page, stack);

      // The presets are structurally ABSENT from this surface — the deletability rule, and the
      // reason they stay code-shipped: a GM must not be able to delete their own zero-setup floor.
      // Asserted two ways, both order-independent (the library is game-scoped and shared across
      // this describe's tests, so a fixed row count would be a test-order dependency):
      //   1. the manager lists exactly what `GameState` holds, no more;
      //   2. no preset label appears among the rows at all.
      const savedCount = Object.keys(stack.world.game.state.savedRulings).length;
      expect(await panel.locator(".npc-ctl-ruling-library-row").count()).toBe(savedCount);
      const rowText = (await panel.locator(".npc-ctl-ruling-library-row").allInnerTexts()).join(" ");
      expect(rowText).not.toContain("+1 Accuracy · next attack"); // a preset's face, never manageable
      expect(rowText).toContain(MANAGED_ROW.label);

      // ── rename — a save onto the same id, not a separate command ─────────────────────
      await panel.getByRole("button", { name: `rename ${MANAGED_ROW.label}` }).click();
      const renameField = panel.getByLabel(`rename ${MANAGED_ROW.label}`);
      await renameField.waitFor({ timeout: 5000 });
      await renameField.fill(RENAMED_LABEL);
      await panel.locator(".npc-ctl-ruling-saveok").click();
      await waitFor(() => savedOnServer(stack, MANAGED_ROW.id)?.label === RENAMED_LABEL, "the rename reaches GameState");
      // Renamed IN PLACE — `save_ruling` on the same id overwrites, so the row count is
      // unchanged: a rename that minted a new id would leave the old row behind and this grows.
      expect(Object.keys(stack.world.game.state.savedRulings).length).toBe(savedCount);

      // ── delete, behind its misclick confirm ──────────────────────────────────────────
      await panel.getByRole("button", { name: `delete ${RENAMED_LABEL}` }).click();
      await panel.getByRole("button", { name: `confirm delete ${RENAMED_LABEL}` }).click();
      await waitFor(() => savedOnServer(stack, MANAGED_ROW.id) === undefined, "the delete reaches GameState");
      expect(stack.world.game.state.savedRulings[MANAGED_ROW.id]).toBeUndefined();

      // THE POINT: the status granted from that row, still live on the board, is byte-identical.
      expect(grantedStatus(stack, MANAGED_STATUS)).toEqual(liveBefore!);
    } finally {
      await page.close();
    }
  }, 60000);

  test("the GM damage band applies real, mitigated damage through the engine — not an HP write", async () => {
    // `gm-adjudicated-damage` Phase 2. The band's whole justification is that it runs the REAL
    // damage path, so the assertion has to be one an HP write could not produce. Armor is what
    // gives us that for free: this NPC has Armor 0 here, so instead of leaning on mitigation the
    // proof leans on the OTHER thing only the engine does — a heat-typed adjudication must land on
    // the heat track and leave HP alone. A control that "sets HP" cannot pass both halves.
    const page = await stack.newPage();
    try {
      const panel = await openInspector(page, stack);
      await gmTray(panel, "DAMAGE");
      const before = stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"]!;

      // ── half 1: a physical hit lands on HP ────────────────────────────────────────────
      await panel.getByLabel("damage amount").fill("6");
      await panel.locator(".unit-sheet-damage-apply").click();
      await waitFor(
        () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"]!.current.hp === before.current.hp - 6,
        "the kinetic adjudication reaches authoritative state",
      );

      // ── half 2: HEAT routes somewhere else entirely ───────────────────────────────────
      // This is the discriminating half. Same band, same button, one different select value, and
      // the damage must NOT touch HP. The window is established by half 1 having already landed,
      // so "HP did not move" here is a real absence rather than a read against a board nothing
      // ever reached (the hollow-negative shape this file's siblings warn about).
      const afterKinetic = stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"]!.current.hp;
      await panel.getByLabel("damage type").selectOption("heat");
      await panel.getByLabel("damage amount").fill("3");
      await panel.locator(".unit-sheet-damage-apply").click();
      await waitFor(
        () => (stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"]!.current.heat ?? 0) === (before.current.heat ?? 0) + 3,
        "the heat adjudication reaches the HEAT track",
      );
      expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["npc1"]!.current.hp).toBe(afterKinetic);

      // The AP control is genuinely inert for heat — the affordance the model pins, rendered.
      expect(await panel.getByLabel("armor piercing").isDisabled()).toBe(true);
    } finally {
      await page.close();
    }
  }, 60000);
});
