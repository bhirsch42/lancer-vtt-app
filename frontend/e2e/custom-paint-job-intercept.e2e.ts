/**
 * Flow — **Custom Paint Job's structure-loss interception, in a real browser**
 * (`projects/track-damage-event-family.md` Phase 2 step 9, the project's last build step).
 *
 * The defect this guards is the one the developer hit at his own table on 2026-08-27: a mech
 * carrying `ms_custom_paint_job` took structure damage and was asked **which system to destroy**
 * before it was ever asked whether the hit had merely *scratched the paint*. RAW's "you return to
 * 1 HP and ignore the damage" is an interception, so it has to be offered BEFORE the Structure
 * Damage table's System Trauma pick — and once it fires there is nothing left to destroy.
 *
 * **There is no pressable action-bar row for Custom Paint Job, by design.** The clause carries
 * `"activation": "reaction"`, every inspector body filters granted rows to
 * `route === "activate" || route === "attack"`, and that is a CLOSED question (the tracker's "Also
 * ruled"). The interception's OWN prompt is the player-facing surface, so this flow drives the
 * `PromptModal`, never a bar row. Do not read the absence of a CPJ row here as a gap.
 *
 * What only a real browser can prove, and therefore what this flow is for:
 *
 *   1. **The real DEPLOY picker freezes the charge.** The carrier is deployed through COMBAT.app's
 *      EDIT UNITS → ＋ Add mech picker — `DeployPickerBody` → `deployMech` → `spawnMech` with the
 *      client's OWN merged overlay (Phase 2 step 8's thread). The combatant that lands on
 *      server-authoritative state carries a frozen `{grain:"scene", max:1, limited:true}` cap on
 *      `ms_custom_paint_job:0`. `deploy.test.ts` pins that at the row-model tier against a
 *      hand-called `deployMech`; this is the witness that the picker a GM actually clicks passes
 *      the overlay through. The `.cw-deploy-hold` banner is settled first — while it is up every
 *      mech row is disabled and a deploy would freeze no cap at all, permanently.
 *   2. **The ORDER of Custom Paint Job vs. System Trauma, on screen.** `pre-activation-affordances`
 *      (Phase 1, merged 2026-08-28) made the room fold a real `activate_unit` in front of any
 *      intent whose source is ready and controlled, so Brace (RAW p.73, offered to any un-Braced
 *      mech target with its reaction available) is now the genuinely FIRST prompt the table sees
 *      on hit 1 — that is correct RAW timing, not a regression of the ordering this flow guards
 *      (measured 2026-09-03, `main-e2e-standing-reds-2026-09` item 1.1; see the owed Custom Paint
 *      Job eyeball). Once Brace is declined, the Custom Paint Job modal comes up NEXT,
 *      and only after IT is answered "Save it" does System Trauma's "choose a system to destroy"
 *      modal appear in the same window. Both are asserted by their rendered text, in sequence, on
 *      one page — the table-visible form of the defect above, with Brace's own real prompt now
 *      answered in front of it rather than fixtured out.
 *   3. **Answering moves the engine's real ledger.** Hit 2 answers "Scratch the paint", the d6
 *      replays a 6, and `affordanceState["ms_custom_paint_job:0"].uses` goes absent → 1 on server-authoritative state
 *      while `current.structure` does NOT move. Hit 3 is the non-vacuity control in the same page:
 *      the charge is spent, so no CPJ modal is offered at all and System Trauma comes straight
 *      through. Without hit 3, "the modal appeared" could not be distinguished from "a modal
 *      always appears".
 *   4. **The map tells the same story** (`resolution-step-beats` 3.1). Each hit's floats, read off
 *      `__combatBoardDebug.getFloatLog()`, name the interception between the structure loss and
 *      what followed it. On the save branch the map must never float `-1 STRUCTURE` without the
 *      `CUSTOM PAINT JOB: SAVED` and `+1 STRUCTURE` that undo it: before this project it did, and
 *      told the table the mech lost a point it kept.
 *
 * **The attacks are driven directly through the encounter room, not by a UI Skirmish gesture** —
 * the same seam `decision-card.e2e.ts`'s fog test drives, and for a comparable reason. Skirmish is
 * a once-per-turn RAW action, so three hits from the action bar would mean three turn advances
 * driven through the UI purely as setup. Each `fire()` auto-activates the attacker
 * (`pre-activation-affordances` D2), which both opens the Brace window (RAW timing — see item 2
 * above) and arms Skirmish's own once-per-turn cap, so a second `fire()` from the SAME un-ended
 * turn is rejected outright ("Attacker has already used this action this turn"), and there is no
 * room-driven `end_turn`/`end_round` walk in this flow to clear it (measured: a real walk finds
 * nobody mid-turn, since nothing here ever explicitly ends the attacker's turn). `nextRound()`
 * mints a fresh `ActivationState` via `set_activation` GM fiat — the same override idiom
 * `npc-inspector.e2e.ts` uses — clearing that ledger between hits exactly as three separate
 * rounds at a real table would, without walking a legal `end_turn`/`end_round` sequence through
 * both combatants. The room-driven intent is still the real authority path:
 * `sendActor` is keyed by SLOT, so a prompt addressed to the decider's slot reaches the browser's
 * own GM socket exactly as it would from any other client. The DEPLOY and every prompt ANSWER
 * (Brace included) are real browser gestures.
 *
 * **The dice script is budgeted for THIS fixture and pre-flighted headlessly** (a throwaway
 * `*.probe.ts`, deleted per this repo's convention) through the real `EncounterRoom` before a
 * browser was ever launched — draw-by-draw, not just "it doesn't throw". Never copy a neighbour's
 * count: the interception's own d6 is drawn ONLY on the "use" branch, and
 * `resolveStructureDamage`'s pool is `Math.max(1, marked)` d6 where `marked` is the CUMULATIVE
 * structure damage taken, so the third hit rolls a two-die pool where the first rolled one. See
 * {@link DICE} for the draw-by-draw ledger.
 */
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { findAffordance,
  applyEncounter,
  emptyEncounter,
  emptyRoster,
  freshActivation,
  type Combatant,
  type EncounterState,
  type PilotData,
  type RosterState,
} from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, openUnitsPage, roundReadout, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";
import type { RoomSocket } from "../../backend/src/commandRoom";

const chrome = resolveChrome();

const ENC = "cpj-intercept";
const ENC_TITLE = "Paint Job Arena";
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";

const PAINT_JOB = "ms_custom_paint_job";
/** The OVERLAY-MINTED composite action id — the only id the frozen cap is ever keyed under. */
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const CONSUMED_KEY = PAINT_JOB_ACTION;

const FIRE_HORSE = "Fire Horse";
const ATTACKER_ID = "atk";

/** Ordinary, destroyable systems — System Trauma's whole target set (Custom Paint Job is `tg_indestructible`). */
const FLIGHT_SYSTEM = "ms_type_i_flight_system";
const COMPARTMENT = "ms_expanded_compartment";
const FLIGHT_SYSTEM_NAME = "Type-I Flight System";
const COMPARTMENT_NAME = "Expanded Compartment";

/**
 * A level-2 Everest's frozen `maxHp` — what a survived structure hit resets HP to. The flow asserts
 * it rather than trusting it, so a frame/HASE change that moved it fails loudly here.
 */
const FIRE_HORSE_MAX_HP = 15;
/** A level-2 Everest's frozen `maxStructure` — the value `marked` is counted against below. */
const FIRE_HORSE_MAX_STRUCTURE = 4;

/**
 * The scripted dice for this fixture's three hits, draw by draw. Pre-flighted headlessly through
 * the real `EncounterRoom` (see the file header). Trailing `99`s are the re-draw tripwire: nothing
 * on any of the three paths should ever reach them, so a `99` surfacing in an outcome means a draw
 * shifted — the exact silent failure `recordingDiceSource`'s strictly-positional model allows.
 *
 * ```
 * Hits 1 and 2 first GM-set the mech to {@link PRE_HIT_HP} so the Assault Rifle's 1d6 can land it
 * on exactly 0 — a d6 cannot reach full HP in one roll (`scriptedDiceSource` rejects an impossible
 * face since 2c83dd18; this script used to "roll" a 15 on the d6).
 *
 * hit 1 — "Save it", so the Structure Damage table runs
 *   [0] d20 15  attack roll (+1 grit vs the target's Evasion 9 — a hit, not a crit)
 *   [1] d6   6  Assault Rifle damage: 6 HP → exactly 0, no excess ⇒ 1 structure point
 *               ── the interception prompt is raised HERE, drawing NOTHING (the offer's own d6 is
 *                  rolled only after its answer is known) ──
 *   [2] d6   3  Structure Damage pool, marked = 4 - 3 = 1 die. Lowest 3 ⇒ System Trauma
 *   [3] d6   4  System Trauma category: 4-6 ⇒ destroy a SYSTEM (prompted)
 * hit 2 — "Scratch the paint", so the table never runs
 *   [4] d20 15  attack roll
 *   [5] d6   6  damage: 6 → 0 ⇒ 1 structure point, interception prompt raised (no draw)
 *   [6] d6   6  the interception's OWN d6, drawn only now ⇒ 6 ⇒ back to 1 HP, damage ignored
 * hit 3 — the charge is spent, so NO interception is offered at all
 *   [7] d20 15  attack roll
 *   [8] d6   1  damage: floored to 2 by the Assault Rifle's Reliable 2 (session-stable 1.7). The
 *               mech is on 1 HP after hit 2, so 2 takes it to 0 with 1 excess, which lands after
 *               the HP reset (Core, STRUCTURE) ⇒ max HP - 1; no draw of its own
 *   [9] d6   3  Structure Damage pool, marked = 4 - 2 = 2 dice…
 *  [10] d6   4  …the second of them. Lowest 3 ⇒ System Trauma
 *  [11] d6   5  System Trauma category ⇒ destroy a SYSTEM (prompted)
 * ```
 */
const DICE = [15, 6, 3, 4, 15, 6, 6, 15, 1, 3, 4, 5, 99, 99, 99];
/** The HP hits 1 and 2 start from: the top face of the Assault Rifle's 1d6, so one roll lands on exactly 0. */
const PRE_HIT_HP = 6;

/** A GM-owned pilot flying a level-2 Everest — `owner: "gm"` ⇒ the deployed mech's `controllerSlotId`
 *  is the GM's own slot, so the GM's browser is a DECIDER slot and its `PromptModal` renders. */
function everestPilot(args: { id: string; mechName: string; systems: string[]; mounts?: { type: string; slots: { weaponId: string }[] }[] }): PilotData {
  const { id, mechName, systems, mounts = [] } = args;
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts, systems }] }],
    owner: "gm",
  };
}

/**
 * The roster the DEPLOY picker reads. The Fire Horse is **only** here — it is never seeded into
 * the encounter, because deploying it through the real picker is assertion 1.
 */
function seededRoster(): RosterState {
  const roster = emptyRoster();
  const pilot = everestPilot({ id: "fh", mechName: FIRE_HORSE, systems: [PAINT_JOB, FLIGHT_SYSTEM, COMPARTMENT] });
  roster.pilots[pilot.id] = pilot;
  return roster;
}

/** A 12×12 arena holding only the attacker, at (4,4). The Fire Horse arrives via the picker. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, ENC_TITLE, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({
    actorId: "gm",
    pilot: everestPilot({ id: ATTACKER_ID, mechName: "Attacker", systems: [], mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }),
    mechIdx: 0,
    compendium,
    combatantId: ATTACKER_ID,
  });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: ATTACKER_ID, to: { grid: "square", x: 4, y: 4 } })).state;
}

/** A room socket that drops everything — the setup/attack driver (see the file header). */
class SinkSocket implements RoomSocket {
  send(): void {}
}

/** The floating resolution prompt window — generic, keyed only by role (same locator `decision-card.e2e.ts` uses). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

/** The Fire Horse on server-authoritative encounter state, found by name (the picker mints its id). */
function fireHorse(stack: Stack): Combatant | undefined {
  return Object.values(stack.world.resolveEncounter(ENC).state.combatants).find((c) => c.name === FIRE_HORSE);
}

describe.skipIf(chrome === null)("Custom Paint Job structure-loss interception in the browser (track-damage-event-family Phase 2 step 9)", () => {
  let stack: Stack;
  /** The room-side driver socket: places the deployed mech and fires each attack. */
  let driverId: string;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seededRoster(), {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource(DICE),
    });
    driverId = stack.world.resolveEncounter(ENC).join(new SinkSocket(), "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("deploying a Custom Paint Job carrier through the real picker freezes its charge; a structure-losing hit asks 'scratch the paint?' BEFORE 'which system do you destroy?'; and answering it moves the engine's own affordanceState ledger", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    // ── 1. DEPLOY THE CARRIER THROUGH THE REAL PICKER ────────────────────────────────────────
    await gotoStage(page, stack, ENC);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
    await roundReadout(page).waitFor({ timeout: 15000 });
    await setBoardMode(page, "edit");
    await openUnitsPage(page);
    await page.getByRole("button", { name: "Add mech" }).click();

    const picker = page.locator('[data-gms-window="deploy-picker"]');
    await picker.waitFor({ timeout: 15000 });
    const mechRow = picker.locator(".cw-pick", { hasText: FIRE_HORSE });
    await mechRow.waitFor({ timeout: 15000 });
    // Settle the OVERLAY-PENDING HOLD (Phase 2 step 8). While `.cw-deploy-hold` is up every mech
    // row is disabled, and a deploy in that window would freeze NO limited-use cap — permanently,
    // with nothing on screen to say so. Playwright's `.click()` auto-waits for enabled, so this
    // wait is what makes the cap assertion below a real witness of the hold rather than a race.
    await picker.locator(".cw-deploy-hold").waitFor({ state: "detached", timeout: 15000 });
    expect(fireHorse(stack)).toBeUndefined(); // nothing deployed yet — the count below means something
    await mechRow.click();
    await picker.waitFor({ state: "detached", timeout: 15000 });

    await waitFor(async () => fireHorse(stack) !== undefined, "the Fire Horse deploy to land on server-authoritative encounter state");
    const deployed = fireHorse(stack)!;
    const fhId = deployed.id;

    // The BROWSER-DEPLOY witness for the overlay thread: the picker passed its merged overlay into
    // `spawnMech`, so the overlay-MINTED action id picked up a Full-Repair-grain cap. Without the
    // thread this map has no `ms_custom_paint_job:0` entry at all and the interception can never
    // be eligible (its whole eligibility read is this cap).
    expect(findAffordance(deployed.base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
    // The ledger is UNSPENT before anything happens — the "before" half of assertion 3.
    expect(deployed.current.affordanceState?.[CONSUMED_KEY]?.uses ?? 0).toBe(0);
    // The fixture facts the whole dice script is calibrated against (see `DICE`).
    expect(deployed.base.maxHp).toBe(FIRE_HORSE_MAX_HP);
    expect(deployed.base.maxStructure).toBe(FIRE_HORSE_MAX_STRUCTURE);
    expect(deployed.current.structure).toBe(FIRE_HORSE_MAX_STRUCTURE);

    // Place it adjacent to the attacker so the attacks below are in range. A room command, not a
    // UI drag — placement is not this flow's subject and `ghost-drag.e2e.ts` owns that gesture.
    const room = stack.world.resolveEncounter(ENC);
    room.handle(driverId, {
      type: "encounter_command",
      seq: 1,
      command: { type: "move_token", actorId: "gm", combatantId: fhId, to: { grid: "square", x: 5, y: 4 } },
    });
    await waitFor(async () => fireHorse(stack)?.pos !== null && fireHorse(stack)?.pos !== undefined, "the Fire Horse to be placed on the board");

    const fire = () =>
      room.handle(driverId, {
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: ATTACKER_ID, target: { kind: "unit", id: fhId }, accuracy: 0 },
      });

    let seq = 1;
    /**
     * A GM-fiat round advance, the same `set_activation` override idiom `npc-inspector.e2e.ts`
     * uses to seed an in-progress activation state directly. Each `fire()` auto-activates the
     * attacker (`pre-activation-affordances` D2) and never explicitly ends its turn (there is no
     * UI/room step in this flow that would), so a real `end_turn`/`end_round` walk finds nobody
     * mid-turn and is rejected — measured on this tree (`end_turn: no turn is in progress`). What
     * hit 2/3 actually need is Skirmish's once-per-turn ledger (`actionRoundUses`) cleared so the
     * SAME attacker can fire again; `freshActivation`'s `round + 1` does exactly that (mirrors
     * `endRound`'s own mint) without needing a full legal walk through both combatants' turns.
     */
    const nextRound = () => {
      const round = stack.world.resolveEncounter(ENC).state.activation.round;
      room.handle(driverId, { type: "encounter_command", seq: ++seq, command: { type: "set_activation", actorId: "gm", activation: freshActivation("pc", round + 1) } });
    };

    /** GM fiat, like `nextRound` — puts the mech where one d6 of damage exactly zeroes its HP. */
    const setHp = (hp: number) =>
      room.handle(driverId, { type: "encounter_command", seq: ++seq, command: { type: "set_hp", actorId: "gm", combatantId: fhId, hp } });

    const modal = promptModal(page);

    /** Every float the GM's board has shown, in order. */
    const floatLog = () => page.evaluate(() => (window.__combatBoardDebug?.getFloatLog() ?? []).map((f) => f.text));
    /**
     * The floats a hit showed: everything logged after `from`, read once its LAST expected float has
     * landed (the beats play serially behind the dice gate, so the last one marks the end).
     */
    const hitFloats = async (from: number, last: string, label: string): Promise<string[]> => {
      await waitFor(async () => (await floatLog()).slice(from).includes(last), `${label}: the map to float "${last}"`, { timeoutMs: 20000 });
      return (await floatLog()).slice(from);
    };
    /**
     * Wait for the resolution prompt and, if it is Brace's (`pre-activation-affordances` auto-
     * activates the attacker in front of every `fire()`, so RAW timing puts Brace ahead of any
     * on-hit interception — see the rewritten file-header paragraph), decline it and wait for
     * whatever comes next. Declining never spends the reaction (`gatherReaction`'s decline leg,
     * `BRACE_OFFER.outcome` returns `NO_REACTION` with no dice draw), so EVERY hit re-offers it —
     * this is expected, not fought. Returns the settled (post-Brace, if offered) prompt text.
     */
    const settlePastBrace = async (label: string): Promise<string> => {
      await modal.waitFor({ timeout: 15000 });
      // A damage reaction (Brace) renders its question + outcome tiles (`.pm-question`) in place of
      // an authored sentence; every other prompt (Custom Paint Job, System Trauma) keeps its
      // `.pm-prompt` sentence. Wait for one or the other body before deciding which this is.
      const body = modal.locator(".pm-question, .pm-prompt");
      await body.first().waitFor({ timeout: 15000 });
      // (A Brace prompt without rolled damage would still carry the sentence, "Brace? …"; both count.)
      const isBrace = async () => {
        const [question] = await modal.locator(".pm-question").allInnerTexts();
        const [sentence] = await modal.locator(".pm-prompt").allInnerTexts();
        return (question?.startsWith("Brace") ?? false) || (sentence?.startsWith("Brace?") ?? false);
      };
      if (await isBrace()) {
        await modal.getByRole("button", { name: "Decline" }).click();
        // A modal count > 0 alone can be satisfied by the still-attached Brace modal before the
        // next prompt replaces it (Playwright's visibility check ignores which content is
        // currently painted), so wait for a modal whose OWN body has actually moved past Brace's
        // (a non-Brace `.pm-prompt` sentence) before reading it — otherwise this can
        // read the stale Brace body back out.
        await waitFor(
          async () => (await modal.count()) > 0 && (await modal.locator(".pm-prompt").count()) > 0 && !(await isBrace()),
          `${label}: the next prompt after declining Brace`,
          { timeoutMs: 15000 },
        );
      }
      return (await body.first().innerText());
    };

    // ── 2. HIT 1 — Brace → Custom Paint Job → System Trauma ─────────────────────────────────
    // The single most valuable assertion in this flow, and the exact defect the developer hit at
    // the table on 2026-08-27: once Brace is answered, the Custom Paint Job question is asked
    // BEFORE System Trauma's "which system do you destroy" — the ordering claim this flow guards.
    setHp(PRE_HIT_HP);
    const floatsBeforeOne = (await floatLog()).length;
    fire();
    const cpjText = await settlePastBrace("hit1");
    expect(cpjText).toContain("Custom Paint Job");
    expect(cpjText).toContain(FIRE_HORSE);
    // NOT System Trauma — the negative half of the ordering claim, stated on the same read.
    expect(cpjText).not.toContain("System Trauma");
    expect(await modal.getByRole("button", { name: /Scratch the paint/ }).count()).toBe(1);
    expect(await modal.getByRole("button", { name: "Save it" }).count()).toBe(1);
    // A GM reading this at the table has to be able to tell what it costs and what it does.
    await page.screenshot({ path: join(shotDir(), "custom-paint-job-prompt.png"), fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[custom-paint-job-intercept] interception prompt screenshot → ${join(shotDir(), "custom-paint-job-prompt.png")}`);

    // Decline it — the structure point stands, and NOW the system-destruction question arrives in
    // the same window. The transition from one prompt text to the other is the ordering witness.
    await modal.getByRole("button", { name: "Save it" }).click();
    await waitFor(
      async () => (await modal.count()) > 0 && (await modal.locator(".pm-prompt").innerText()).includes("System Trauma"),
      "the System Trauma prompt to replace the Custom Paint Job prompt after it is answered",
      { timeoutMs: 15000 },
    );
    const traumaText = await modal.locator(".pm-prompt").innerText();
    expect(traumaText).toContain("choose a system to destroy");
    expect(traumaText).not.toContain("Custom Paint Job");
    await modal.getByRole("button", { name: FLIGHT_SYSTEM_NAME }).click();
    await modal.waitFor({ state: "detached", timeout: 15000 });

    await waitFor(async () => fireHorse(stack)!.current.structure === FIRE_HORSE_MAX_STRUCTURE - 1, "the declined hit's structure point to commit");
    const afterOne = fireHorse(stack)!;
    expect(afterOne.current.hp).toBe(FIRE_HORSE_MAX_HP); // survived a structure hit ⇒ HP resets to full
    // "Save it" costs nothing — the charge is untouched, which is what makes hit 2 possible.
    expect(afterOne.current.affordanceState?.[CONSUMED_KEY]?.uses ?? 0).toBe(0);
    // The decline branch on the map: the loss, the interception declined, then the table result.
    expect(await hitFloats(floatsBeforeOne, "STRUCTURE: SYSTEM TRAUMA", "hit1")).toEqual([
      "HIT -6", "-1 STRUCTURE", "CUSTOM PAINT JOB: DECLINED", "STRUCTURE: SYSTEM TRAUMA",
    ]);

    // ── 3. HIT 2 — Brace → Custom Paint Job; answering 'use' moves the engine's real ledger ──
    nextRound();
    setHp(PRE_HIT_HP);
    const floatsBeforeTwo = (await floatLog()).length;
    fire();
    const secondText = await settlePastBrace("hit2");
    expect(secondText).toContain("Custom Paint Job");
    await modal.getByRole("button", { name: /Scratch the paint/ }).click();
    await modal.waitFor({ state: "detached", timeout: 15000 });

    // The d6 replays a 6: "you return to 1 HP and ignore the damage". Server-authoritative, and
    // read only after the modal settled (the resolution broadcast is what tears it down).
    await waitFor(async () => (fireHorse(stack)!.current.affordanceState?.[CONSUMED_KEY]?.uses ?? 0) === 1, "the interception's charge spend to commit");
    const afterTwo = fireHorse(stack)!;
    expect(afterTwo.current.hp).toBe(1);
    expect(afterTwo.current.structure).toBe(FIRE_HORSE_MAX_STRUCTURE - 1); // UN-taken — the structure point did not move
    // System Trauma was never reached on this hit, so the second ordinary system survived.
    expect(afterTwo.current.resources?.["destroyed:system:2"]).toBeUndefined();
    // The save branch on the map: the structure loss is followed by the save and the point coming
    // back, and no table result is floated.
    expect(await hitFloats(floatsBeforeTwo, "+1 STRUCTURE", "hit2")).toEqual([
      "HIT -6", "-1 STRUCTURE", "CUSTOM PAINT JOB: SAVED", "+1 STRUCTURE",
    ]);

    // ── 4. HIT 3 — Brace → System Trauma directly: the non-vacuity control ───────────────────
    // Without this, "a Custom Paint Job modal appeared" could not be told apart from "a modal
    // always appears". Here the SAME hit on the SAME carrier raises System Trauma's prompt
    // directly once Brace is answered, with no interception question in front of it — the charge
    // is spent.
    nextRound();
    const floatsBeforeThree = (await floatLog()).length;
    fire();
    const thirdText = await settlePastBrace("hit3");
    expect(thirdText).toContain("System Trauma");
    expect(thirdText).not.toContain("Custom Paint Job");
    await modal.getByRole("button", { name: COMPARTMENT_NAME }).click();
    await modal.waitFor({ state: "detached", timeout: 15000 });

    await waitFor(async () => fireHorse(stack)!.current.structure === FIRE_HORSE_MAX_STRUCTURE - 2, "the third hit's structure point to commit");
    const afterThree = fireHorse(stack)!;
    expect(afterThree.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1); // still exactly one use, never refunded
    expect(afterThree.current.resources?.["destroyed:system:2"]).toBe(1);
    // The d6's 1 is floored to Reliable 2: one point zeroes the mech, the excess one lands after the reset.
    expect(afterThree.current.hp).toBe(FIRE_HORSE_MAX_HP - 1);
    // The spent charge offers nothing, so the map names no interception.
    expect(await hitFloats(floatsBeforeThree, "STRUCTURE: SYSTEM TRAUMA", "hit3")).toEqual([
      "HIT -2", "-1 STRUCTURE", "STRUCTURE: SYSTEM TRAUMA",
    ]);

    await page.close();
  }, 120000);
});
