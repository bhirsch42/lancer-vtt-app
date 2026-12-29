/**
 * Flow — the **"play this activation" button** (`AutoplayControls` in
 * `frontend/src/lib/encounter/CombatWindows.tsx`). The browser proof that the `autoplayActivation`
 * policy (`@lancer-vtt/ai`) actually plays a real activation end-to-end over `BrowserMatchHandle`:
 * the GM opens a live, already-active NPC's own
 * NPC sheet and clicks "play this activation" — the bot closes distance, fires, and
 * ends the turn over real Chrome / real dice, with zero rejections, verified against the
 * AUTHORITATIVE state (`stack.world.resolveEncounter`), not just the DOM.
 *
 * **This is the single-client happy path only** — the two-client halt-for-humans case (a foreign
 * prompt pausing the run, the GM resuming after another human answers) is not exercised here.
 *
 * SCENARIO (reusing the geometry `cli/proofs/unit-ai-suggest.test.ts` already proves): an NPC attacker
 * (a rifle-shaped weapon, Range 10) opens 12 cells from an NPC-shaped target (`allegiance: "pc"` —
 * hostility is allegiance, not kind) — deliberately BEYOND Range 10, so the top-ranked macro-move is
 * a genuine move-THEN-attack, exercising the FULL receding-horizon loop (move leg, attack leg,
 * re-plan, `end_turn`), not just a stationary shot. The attacker is pre-activated by the seed
 * (`state.activation.turn.actor`) — the button's own `isActiveActor` gate needs that precondition.
 *
 * **Proven dice-blind** (real dice can miss/crit unpredictably): the honesty check is (1) the
 * attacker's position moved off its spawn cell (the move leg landed), (2) the COMMS.app feed
 * (`.comms-feed`, co-mounted on the combat surface) gained at least one `.comms-line-resolution`
 * card (the attack leg resolved, hit or miss), (3) the attacker's turn genuinely ended
 * (`activation.turn.actor !== ATTACKER_ID`), and (4) zero `.combat-rejection-toast`s ever appeared —
 * a "zero rejections" bar, never a hit-rate gamble.
 *
 * A **wide (2400px) viewport** so the fixed top-left panel doesn't occlude the attacker token for
 * the initial double-click. SKIPs cleanly on a browserless
 * machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { gmTray, gotoStage, loginAsGm, openUnitSheet } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "autoplay-arena";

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
const ATTACKER_NAME = "Autoplay Marksman";
const TARGET_ID = "tgt";
const TARGET_NAME = "Autoplay Target";

/** A rifle-shaped weapon (kinetic, range 10) — `unit-ai-suggest.test.ts`'s fixture. */
const RIFLE = {
  id: "auto_rifle",
  name: "Marksman Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  range: [{ kind: "range" as const, val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A hand-built NPC combatant (`unit-ai-advisor.e2e.ts`'s own `npc()` precedent, reproduced here
 * rather than imported to keep this flow self-contained). `allegiance` decides hostility, not
 * `kind` — both combatants stay `kind: "npc"`, no compendium spawn needed. */
function npc(args: { id: string; name: string; x: number; y: number; weapons?: (typeof RIFLE)[]; allegiance?: "pc" | "npc" }): Combatant {
  const { id, name, x, y, weapons = [], allegiance = "npc" } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons, allegiance },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 20x20 square encounter: an armed, ALREADY-ACTIVATED NPC attacker (0,0) and an NPC-shaped
 * hostile target (12,0) — 12 cells apart, deliberately beyond the rifle's Range 10, so the top
 * macro-move is a genuine move-then-attack (`unit-ai-suggest.test.ts`'s own proven geometry). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Autoplay Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 20 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc({ id: ATTACKER_ID, name: ATTACKER_NAME, x: 0, y: 0, weapons: [RIFLE] }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc({ id: TARGET_ID, name: TARGET_NAME, x: 12, y: 0, allegiance: "pc" }) })).state;
  // Open the round on the NPC side (`unit-ai-advisor.e2e.ts`'s own precedent) — a fresh round
  // opens players-first, and `activate_unit` is hard-gated to the active side, so a lone-NPC
  // encounter would otherwise sit on the PC's turn and the attacker couldn't self-activate.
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

describe.skipIf(chrome === null)("COMBAT.app unit-ai autoplay — play this activation (unit-ai Phase 5.2b)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM clicks 'play this activation' on a seeded, already-active NPC — it moves, attacks, and ends its turn with zero rejections", async () => {
    const page = await stack.newPage();
    const CELL = 40;
    // Wide viewport: the fixed top-left panel would otherwise
    // occlude the attacker token for the initial double-click.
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
    const attackerX = wrap.x + view.x + 0 * CELL + CELL / 2;
    const attackerY = wrap.y + view.y + 0 * CELL + CELL / 2;

    // Open the attacker's NPC sheet (`unit-ai-advisor.e2e.ts`'s own convention).
    const panel = await openUnitSheet(page, null, { at: { x: attackerX, y: attackerY } });
    await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });

    // Already ACTIVATED by the seed — confirm the panel agrees (END TURN, not ACTIVATE TURN), the
    // same precondition the "play this activation" button's own `isActiveActor` gate needs.
    await panel.locator("button.unit-sheet-activate.is-active").waitFor({ timeout: 5000 });

    await gmTray(panel, "MORE"); // autoplay lives in the GM strip's MORE tray
    const playBtn = panel.getByRole("button", { name: "play this activation" });
    await playBtn.waitFor({ timeout: 10000 });
    expect(await playBtn.isDisabled()).toBe(false);

    // No resolution has landed yet — the comms feed is our attack-leg honesty check below.
    const feed = page.locator(".comms-feed");
    const resolutionsBefore = await feed.locator(".comms-line-resolution").count();

    const attackerPosOf = () => stack.world.resolveEncounter(ENCOUNTER).state.combatants[ATTACKER_ID]?.pos ?? null;
    const posBefore = attackerPosOf();

    await playBtn.click();

    // Wait for the whole receding-horizon loop to finish: the attacker's turn genuinely ends
    // (control leaves `ATTACKER_ID` — `end_turn` fired) — the authoritative signal, not a DOM
    // read. No intermediate "RUNNING" assertion: on a fast localhost round trip the whole
    // move+attack+end_turn loop can complete well inside a poll interval, so asserting the
    // transient running state is a race, not a proof — the FINAL banner state (checked below) is.
    await waitFor(() => {
      const turn = stack.world.resolveEncounter(ENCOUNTER).state.activation.turn;
      return turn.phase !== "acting" || turn.actor !== ATTACKER_ID;
    }, 30000);

    // (1) The move leg landed — the attacker's position moved off its spawn cell.
    const posAfter = attackerPosOf();
    expect(posAfter).not.toBeNull();
    expect(posAfter).not.toEqual(posBefore);

    // (2) The attack leg resolved — a fresh resolution card landed in the COMMS.app feed (hit or
    // miss, dice-blind — a Skirmish always produces a resolution log entry once it fires).
    await waitFor(async () => (await feed.locator(".comms-line-resolution").count()) > resolutionsBefore, 10000);

    // (3) Zero rejections anywhere in the run.
    expect(await page.locator(".combat-rejection-toast").count()).toBe(0);

    // (4) The bot's own status banner agrees: no halt, no failure — it ran clean to completion
    // (`useAutoplayBot` resets to `{phase:"idle"}` on a clean finish, so neither banner renders).
    expect(await panel.locator(".unit-sheet-autoplay-status.is-halted").count()).toBe(0);
    expect(await panel.locator(".unit-sheet-autoplay-status.is-failed").count()).toBe(0);

    await page.close();
  }, 60000);
});
