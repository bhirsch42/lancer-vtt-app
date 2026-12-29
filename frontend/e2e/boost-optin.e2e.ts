/**
 * Flow — the **Boost action-family opt-in checkbox**: the real shipped
 * `ms_rapid_burst_jump_jet_system` (GMS Flight System, a mech SYSTEM) row-level checkbox genuinely
 * gates Boost's Flying grant end to end. This is the ACTION-FAMILY sibling of the weapon-side
 * opt-in rider (`optin-rider.e2e.ts`, `.skirmish-hud-optin`). On a mech the surface is the token
 * command menu's **Boost card** (`token-command-menu` Phase 4): while Boost carries opt-in riders,
 * Maneuver → Boost drills to a form card (`BoostRiderControls`, `unitActions.tsx`) holding the
 * checkboxes and a BOOST button (`fire boost`), which threads the resolved answer onto the `boost`
 * command's `choices` field via `resolveActionRiderChoices`.
 *
 * **Four things only the browser tier can prove, the fourth being the one it is easiest to
 * accidentally skip:**
 *   1. The checkbox **renders** on the real carrier's Boost card, keyed off the server projection
 *      (`ProjectedEncounterState.optInActionRiders`) — `input[aria-label={rider.label}]` inside a
 *      `role="group"` labeled "optional effects".
 *   2. **Ticked → Boost → Flying is applied** to the carrier (the authored default is `false`, so
 *      this is the deliberate per-shot deviation).
 *   3. **Left at the authored default (unticked) → Boost → Flying is NOT applied.**
 *   4. **The row's dispatch genuinely carries `choices` onto the `boost` command.**
 *      `actionRiderChoices.test.ts` proves the pure resolver's OUTPUT is correct in isolation — it
 *      says nothing about whether `BoostRiderControls`' BOOST closure wires that output into
 *      `onBoost`'s dispatch. Tests 2 and 3 together are the direct proof: the SAME card, the SAME
 *      clause, differing only in the checkbox state at click time. If the dispatch dropped
 *      `choices` (or ignored `deviations` and always sent the untouched default), ticking would
 *      produce the SAME "no Flying" outcome as leaving it unticked — the CONTRAST between tests 2
 *      and 3 is what a mis-wired dispatch closure cannot produce.
 *
 * The discrimination is mutation-established, and the three mutations redden three DIFFERENT
 * things — that spread, not any one red, is the evidence: ungating the content (dropping
 * `requiresOptIn` from the real entry) reddens BOTH tests at the RENDER assertion; making
 * the boost dispatch drop `choices` reddens test 1 only (measured on the retired sheet row; the
 * menu card shares `resolveActionRiderChoices` and the model's `boost`); making the engine gate
 * always accept (`triggerBus.ts`, rider still enumerated so the box still renders) reddens test 2
 * only. The last of those IS auto-Flying returning, so test 2 catching it is the point of the
 * whole flow.
 *
 * **Traps deliberately closed:**
 *   - **Hollow negative (test 3).** "No Flying" means nothing without a window. Before asserting
 *     the absence, this flow waits on `activation.turn.budget.actionUses.boost === 1` — a
 *     Boost-specific, independent, always-set-on-resolve ledger flag (RAW once-per-turn
 *     enforcement) that fires whether or not the rider was accepted. Only inside that window is
 *     "and Flying is absent" a claim about the opt-in gate rather than about nothing having
 *     happened yet.
 *   - **No feed/`<details>` read at all** — every assertion reads the AUTHORITATIVE server
 *     snapshot (`stack.world.resolveEncounter`), never `ResultCard`/COMMS feed text, so the
 *     collapsed COMBAT AUDIT `<details>` trap does not apply here.
 *   - **Dice budget derived for this fixture, not copied.** Boost is a pure reducer command (no
 *     `resolve()`, no dice draw — `systems/rapid-burst-jump-jet-system.test.ts` fires the
 *     identical trigger via `scriptedDiceSource([])`), and this flow never arms an attack, so
 *     `bootStack` is never given a `diceFor` override.
 *   - **`waitFor(pred, label)` for every websocket-settled read** — never a bare read right after
 *     a click, never a fixed sleep.
 *
 * **The drag (`move-family-opt-in-surface` 1.4).** A drag into the Boost ring folds the Boost
 * into the move, so the drop asks the same question: the ghost holds at the drop cell and a Boost
 * card offers the same checkbox with BOOST & MOVE and CANCEL. Ticked, the folded Boost flies the
 * move; unticked, it does not; cancelled, nothing is sent and Boost stays unspent. RBJJ's Flying
 * lasts "for the movement" and is gone once the drop commits, so the flight witness is the room's
 * forward log (the `status_add Flying` the accepted rider wrote), read inside the window the Boost
 * ledger flag and the landed position establish.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import { shotDir } from "./artifacts";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCombat, signInWithToken } from "./steps";

const chrome = resolveChrome();

const TICKED_ENC = "boost-optin-ticked";
const DEFAULT_ENC = "boost-optin-default";
const MECH_NAME = "Jetjock";
const MECH_ID = "atk";
const RBJJ = "ms_rapid_burst_jump_jet_system";
const RBJJ_SYSTEM_NAME = "Rapid Burst Jump Jet System";

/** Load the REAL `ms_rapid_burst_jump_jet_system` entry through the schema gate (never a hand-rolled mirror). */
function loadRbjj(): OverlayEntry {
  const path = join(import.meta.dir, `../../packs/core-rulebook/sidecar/overlay/${RBJJ}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`${RBJJ} entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** The world-level fixture sidecar carrying the real RBJJ entry — test-only injection, never a `packs/core-rulebook` edit. */
const RBJJ_SIDECAR_FILES = exportSidecar([loadRbjj()], { id: "test-rbjj-optin-e2e", enriches: "core-rulebook" });

/**
 * A literal mech carrying the real system in `base.equippedSystems` — the genuine carrier field
 * (mirrors `systems/rapid-burst-jump-jet-system.test.ts`'s `systemCarrier` fixture, never the
 * `pilotEffectIds`-hack shape).
 */
function rbjjMech(id: string, at: { x: number; y: number; controllerSlotId?: string }): Combatant {
  const { x, y, controllerSlotId } = at;
  return {
    id,
    ...(controllerSlotId !== undefined ? { controllerSlotId } : {}),
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [],
      equippedSystems: [{ id: RBJJ, instanceId: "system:0", name: RBJJ_SYSTEM_NAME }],
      // A literal fixture (not a real spawnMech) needs the action bar's frozen composite list
      // stamped explicitly, or Skirmish/Boost never renders.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: the RBJJ mech at (4,4), pre-ACTIVATED (so the flow never needs an extra ACTIVATE TURN click). */
function seededEncounter(id: string, title: string, controllerSlotId?: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: rbjjMech(MECH_ID, { x: 4, y: 4, ...(controllerSlotId !== undefined ? { controllerSlotId } : {}) }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Boost action-family opt-in checkbox — ms_rapid_burst_jump_jet_system (optional-effect-prompts Phase 4 Slice 3)", () => {
  let stack: Stack;

  const hasFlying = (enc: string): boolean =>
    (stack.world.resolveEncounter(enc).state.combatants[MECH_ID]?.statuses ?? []).some((s) => s.name === "Flying");

  const boostUsed = (enc: string): boolean => {
    const turn = stack.world.resolveEncounter(enc).state.activation.turn;
    return turn.phase === "acting" && turn.budget.actionUses?.boost === 1;
  };

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [TICKED_ENC]: { snapshot: { state: seededEncounter(TICKED_ENC, "Boost OptIn Ticked") } },
        [DEFAULT_ENC]: { snapshot: { state: seededEncounter(DEFAULT_ENC, "Boost OptIn Default") } },
      },
      sidecars: [{ name: "test-rbjj-optin-e2e", files: RBJJ_SIDECAR_FILES }],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface and open the pre-activated mech's Boost card from its command menu
   * (the active unit's menu shows unasked). Returns the card, with its rider group mounted.
   */
  async function openBoostCard(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The Boost row drills (it carries an opt-in rider), so the click opens its form card.
    const menu = await menuAction(page, MECH_ID, ["Maneuver", "Boost"]);
    const card = menuCard(menu, "boost");
    await card.waitFor({ timeout: 8000 });
    return { page, menu, card };
  }

  test("checkbox renders on the real carrier's Boost card (unticked — the authored default), ticking it then Boosting APPLIES Flying, and the card's dispatch genuinely carries choices", async () => {
    const { page, menu, card } = await openBoostCard(TICKED_ENC, "Boost OptIn Ticked");

    // 1. THE RENDER PROOF — the rider group is up on the Boost card (no weapon HUD involved),
    // enumerated off the real system by the server projection.
    const group = card.locator('[role="group"][aria-label="optional effects"]');
    await group.waitFor({ timeout: 8000 });
    const box = group.locator('input[aria-label="Rapid Burst Jump Jet Fly"]');
    await box.waitFor({ timeout: 5000 });

    // The authored `optInDefault` for this entry is `false` — confirms the render reads the
    // real entry's own default, not a hardcoded guess.
    expect(await box.isChecked()).toBe(false);

    // 2. The deliberate per-shot deviation: tick it, THEN take Boost.
    await box.check();
    expect(await box.isChecked()).toBe(true);
    await card.locator("button[aria-label='fire boost']").click();

    // AUTHORITATIVE outcome: Boost genuinely resolved (independent witness) AND Flying landed.
    await waitFor(() => boostUsed(TICKED_ENC), "Boost's once-per-turn ledger flag set", { timeoutMs: 10000 });
    // Contrasted against the default-path test below: the ticked checkbox's state made it onto the wire —
    // Flying only applies if `choices["optIn:rapid_burst_jump_jet_fly"] === "true"` reached the
    // engine gate, which only happens if the Boost card's dispatch closure actually threaded
    // the resolved `deviations` into the `boost` command.
    await waitFor(() => hasFlying(TICKED_ENC), "Flying applied by the accepted rider", { timeoutMs: 10000 });
    // Taking it lands the menu on Maneuver with Boost struck.
    await waitFor(async () => ((await menuRow(menu, "maneuver", "boost").getAttribute("class")) ?? "").includes("is-used"), "the menu lands on Maneuver with Boost used", { timeoutMs: 10000 });

    await page.close();
  }, 45000);

  test("left at the authored default (unticked) → Boost → Flying is NOT applied (the default path)", async () => {
    const { page, card } = await openBoostCard(DEFAULT_ENC, "Boost OptIn Default");

    const group = card.locator('[role="group"][aria-label="optional effects"]');
    await group.waitFor({ timeout: 8000 });
    const box = group.locator('input[aria-label="Rapid Burst Jump Jet Fly"]');
    await box.waitFor({ timeout: 5000 });
    expect(await box.isChecked()).toBe(false); // untouched — the authored default

    // 3. Fire WITHOUT touching the checkbox — the default path.
    await card.locator("button[aria-label='fire boost']").click();

    // ESTABLISH THE WINDOW before asserting any absence: Boost's own once-per-turn ledger flag
    // is set on ANY resolve, independent of the (declined) rider — proves the click really
    // resolved and execution reached the point where an accepted rider would have applied.
    // Without this wait, "no Flying" would also be true one millisecond after the click, before
    // anything had happened at all.
    await waitFor(() => boostUsed(DEFAULT_ENC), "Boost's once-per-turn ledger flag set (the window for the absence claim)", { timeoutMs: 10000 });

    // Inside that window: the declined default produced no Flying.
    expect(hasFlying(DEFAULT_ENC)).toBe(false);

    await page.close();
  }, 45000);
});

const DRAG_TICKED = "boost-optin-drag-ticked";
const DRAG_DEFAULT = "boost-optin-drag-default";
const DRAG_CANCEL = "boost-optin-drag-cancel";
const DRAG_FROM = { x: 4, y: 4 };
/** Distance 6: past Speed 4, inside Speed + Boost 8, so the drop folds a Boost. */
const DRAG_TO = { x: 10, y: 4 };

describe.skipIf(chrome === null)("a dragged Boost asks for its opt-ins (move-family-opt-in-surface 1.4)", () => {
  let stack: Stack;

  const room = (enc: string) => stack.world.resolveEncounter(enc);
  const landed = (enc: string): boolean => {
    const pos = room(enc).state.combatants[MECH_ID]?.pos;
    return !!pos && "x" in pos && pos.x === DRAG_TO.x && pos.y === DRAG_TO.y;
  };
  const boostUsed = (enc: string): boolean => {
    const turn = room(enc).state.activation.turn;
    return turn.phase === "acting" && turn.budget.actionUses?.boost === 1;
  };
  /** The accepted rider's grant, in the room's forward log (RBJJ's Flying ends with the movement). */
  const flew = (enc: string): boolean =>
    room(enc)
      .retainedLog()
      .some((e) => e.steps.some((step) => step.op === "status_add" && step.target === MECH_ID && step.status === "Flying"));

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [DRAG_TICKED]: { snapshot: { state: seededEncounter(DRAG_TICKED, "Drag Ticked", PLAYER_SLOT) } },
        [DRAG_DEFAULT]: { snapshot: { state: seededEncounter(DRAG_DEFAULT, "Drag Default", PLAYER_SLOT) } },
        [DRAG_CANCEL]: { snapshot: { state: seededEncounter(DRAG_CANCEL, "Drag Cancel", PLAYER_SLOT) } },
      },
      sidecars: [{ name: "test-rbjj-optin-e2e", files: RBJJ_SIDECAR_FILES }],
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The player drags the mech into the Boost ring and drops; returns the page with the Boost card open. */
  async function dropIntoBoostRing(enc: string): Promise<{ page: Page; sent: string[] }> {
    const page = await stack.newPage();
    const sent: string[] = [];
    page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
    await page.setViewportSize({ width: 2400, height: 1100 });
    await signInWithToken(page, "player");
    await openCombat(page, stack, { encounterId: enc, boardDebug: true });
    const from = await boardCellPoint(page, DRAG_FROM);
    const to = await boardCellPoint(page, DRAG_TO);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    // The hint rides the drag once the drop would fold a Boost with riders.
    await waitFor(
      async () => (await page.getByTestId("ghost-drag-callout-row").allTextContents()).includes("BOOST · RAPID BURST JUMP JET FLY available"),
      "the drag hint names the Boost's opt-in",
    );
    await page.mouse.up();
    await page.getByRole("dialog", { name: "boost card" }).waitFor({ timeout: 8000 });
    return { page, sent };
  }

  const MOVE_SEND = /"request_move"/;

  test("ticked: BOOST & MOVE folds the Boost with its rider, so the move flies", async () => {
    const { page, sent } = await dropIntoBoostRing(DRAG_TICKED);
    const card = page.getByRole("dialog", { name: "boost card" });
    // The drop sent nothing yet: the card asks first.
    expect(sent.filter((f) => MOVE_SEND.test(f))).toHaveLength(0);
    const box = card.locator('input[aria-label="Rapid Burst Jump Jet Fly"]');
    expect(await box.isChecked()).toBe(false); // the authored default
    await box.check();
    await card.screenshot({ path: `${shotDir()}/boost-drop-card.png` });
    await page.screenshot({ path: `${shotDir()}/boost-drop-card-board.png` });
    await card.getByRole("button", { name: "boost and move" }).click();

    await waitFor(() => landed(DRAG_TICKED) && boostUsed(DRAG_TICKED), "the drop Boosts and lands", { timeoutMs: 10000 });
    expect(flew(DRAG_TICKED)).toBe(true);
    await waitFor(() => sent.filter((f) => MOVE_SEND.test(f)).length === 1, "one request_move sent");
    expect(sent.find((f) => MOVE_SEND.test(f))).toContain('"optIn:rapid_burst_jump_jet_fly":"true"');
    await card.waitFor({ state: "detached", timeout: 5000 });
    await page.close();
  }, 45000);

  test("unticked: BOOST & MOVE folds a plain Boost, and the move does not fly", async () => {
    const { page } = await dropIntoBoostRing(DRAG_DEFAULT);
    await page.getByRole("dialog", { name: "boost card" }).getByRole("button", { name: "boost and move" }).click();
    // The window for the absence: the Boost resolved and the move landed.
    await waitFor(() => landed(DRAG_DEFAULT) && boostUsed(DRAG_DEFAULT), "the drop Boosts and lands", { timeoutMs: 10000 });
    expect(flew(DRAG_DEFAULT)).toBe(false);
    await page.close();
  }, 45000);

  test("cancelled: the ghost snaps back, nothing is sent, and Boost stays unspent", async () => {
    const { page, sent } = await dropIntoBoostRing(DRAG_CANCEL);
    const card = page.getByRole("dialog", { name: "boost card" });
    // The ghost holds at the drop cell while the card asks.
    expect(await page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MECH_ID)).not.toBeNull();
    await card.getByRole("button", { name: "CANCEL" }).click();
    await card.waitFor({ state: "detached", timeout: 5000 });
    await waitFor(async () => (await page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MECH_ID)) === null, "the ghost clears");
    await page.waitForTimeout(500);
    expect(sent.filter((f) => MOVE_SEND.test(f))).toHaveLength(0);
    expect(room(DRAG_CANCEL).state.combatants[MECH_ID]?.pos).toEqual(squareCell(DRAG_FROM.x, DRAG_FROM.y));
    expect(boostUsed(DRAG_CANCEL)).toBe(false);

    // The positive control for that silence, and the unchanged path: a drop inside base move sends
    // at once, with no card, through the same captured socket.
    const from = await boardCellPoint(page, DRAG_FROM);
    const near = await boardCellPoint(page, { x: 6, y: 4 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(near.x, near.y, { steps: 4 });
    await page.mouse.up();
    await waitFor(() => sent.filter((f) => MOVE_SEND.test(f)).length === 1, "a base-move drop sends one request_move");
    await waitFor(() => {
      const pos = room(DRAG_CANCEL).state.combatants[MECH_ID]?.pos;
      return !!pos && "x" in pos && pos.x === 6;
    }, "the base-move drop lands");
    expect(await card.count()).toBe(0);
    expect(boostUsed(DRAG_CANCEL)).toBe(false);
    await page.close();
  }, 45000);
});
