/**
 * Flow — **the reveal gate never wedges the board.**
 *
 * The board's damage float is held until that attack's dice have stopped rolling. The risk in any
 * such hold is not the hold — it is a hold that never releases, which costs the player the outcome
 * of their attack. The gate's answer is the claim protocol: a throw no visualizer claims is released
 * the instant it is emitted, so **no dice ⇒ no wait**, by construction rather than by timeout.
 *
 * **The flow refuses the dice canvas a WebGL context**, so it exercises exactly that path:
 * `DiceOverlay`'s `THREE.WebGLRenderer` throws, no stage exists, no batch id ever comes back, and
 * the ticket is never claimed. If the release were wrong the damage number would never reach the
 * screen and the encounter would look frozen — for every player on a machine whose browser refuses
 * a context. The refusal is an init script on `.lvtt-dice-canvas` alone, so the board's own
 * renderer is untouched. It used to be the host's: the harness Chrome on the Mac gets no context on
 * the board page, but Linux Chrome with a GPU (or SwiftShader) does, and there the dice stage came
 * up and the flow tested nothing it claims.
 *
 * **What this flow deliberately does NOT prove** is the ordering itself — that the float comes
 * after the settle — because there are no dice here to be airborne. Asserting an ordering in this
 * environment would be a negative that cannot fail (`CLAUDE.md`'s hollow-negative class (c)), so
 * it is not attempted; `presentationDirector.dice.test.ts` proves the pump genuinely blocks on the
 * gate, and the human eyeball at the table is the last word on the feel.
 *
 * The GM fires the Skirmish from the attacker's docked token command menu (`menuAction`) and a
 * click on the target token.
 *
 * The float is a Pixi node with no DOM, so the disclosure is read through the board's sanctioned
 * `__combatBoardDebug.getFloatLog()` diagnostic hook, and the dice side through
 * `__diceStageDebug.stageReady`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, menuAction, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "reveal-gate";
const MECH_NAME = "Gate Skirmisher";
const EVEREST = "mf_standard_pattern_i_everest";
/** The Assault Rifle (Kinetic 1d6) — a plain single-target weapon, no Loading ambiguity at spawn. */
const WEAPON_ID = "mw_assault_rifle";

/** d20=15 clears the target's Evasion 8 (no crit); 4 is the damage die. A HIT, so the outcome
 *  compiles to `[projectile, impact, dice, attack]` — the shape whose float is held. */
const DICE = scriptedDiceSource([15, 4]);

function everestPilot(): PilotData {
  return {
    id: "p1",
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
        id: "m1",
        name: MECH_NAME,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] }],
      },
    ],
    owner: "gm",
  };
}

/** A weaponless NPC target — no Brace round-trip (Brace is offered only to mech targets). */
function npcTarget(): Combatant {
  return {
    id: "d1",
    kind: "npc",
    name: "Gate Target",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(5, 4),
  };
}

/** A 12×12 board: an ACTIVATED, armed Everest at (4,4) and a lone NPC target at (5,4). */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER, "Reveal Gate", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** What the two diagnostic hooks say right now. */
type Probe = { stageReady: boolean; lastSettledAt: number | null; floats: { text: string; at: number }[] };

describe.skipIf(chrome === null)("the reveal gate releases the board when no dice are coming", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: () => DICE,
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("with no WebGL context, the attack's damage still reaches the board", async () => {
    const page = await stack.newPage();
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
        if (this.classList.contains("lvtt-dice-canvas") && id.startsWith("webgl")) return null;
        return (getContext as (id: string, ...rest: unknown[]) => RenderingContext | null).call(this, id, ...rest);
      } as typeof getContext;
    });
    const CELL = 40;
    // Wide viewport: the target token is clicked while the command menu is docked at the canvas's
    // top-left, so the centred board has to clear it.
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cx: number, cy: number) => ({ x: wrap.x + view.x + cx * CELL + CELL / 2, y: wrap.y + view.y + cy * CELL + CELL / 2 });

    const probe = async (): Promise<Probe> =>
      await page.evaluate(() => ({
        stageReady: window.__diceStageDebug?.stageReady ?? false,
        lastSettledAt: window.__diceStageDebug?.lastSettledAt ?? null,
        floats: window.__combatBoardDebug?.getFloatLog() ?? [],
      }));

    // The board is live and driveable: the attacker's command menu is up.
    await openCommandMenu(page, "atk");

    // Establish the window this whole flow depends on: there is genuinely NO dice stage here, so
    // the gate is about to take its unclaimed-ticket path. If the refusal above stops reaching the
    // dice canvas, `stageReady` flips true and this assertion fails loudly — which is correct,
    // because the flow would no longer be testing the path its name claims.
    const atRest = await probe();
    expect(atRest.stageReady).toBe(false);
    expect(atRest.floats).toEqual([]);

    // Fire the Skirmish at the NPC from the command menu: the rifle arms with the row (targeting
    // mode), then click the target.
    await menuAction(page, "atk", ["Attack", "Skirmish", "Assault Rifle"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const target = cellCenter(5, 4);
    await page.mouse.click(target.x, target.y);

    // The attack resolved server-side — the authoritative HP drop is the window's opening edge, and
    // it is what makes everything below a claim about ORDERING rather than about an empty board.
    await waitFor(
      () => (stack.world.resolveEncounter(ENCOUNTER).state.combatants["d1"]?.current?.hp ?? 20) < 20,
      "the NPC target's authoritative HP to drop (the attack resolved)",
      { timeoutMs: 20000 },
    );

    // THE CLAIM: the outcome still reaches the screen. The gate sits in front of this float, and
    // with no stage to claim the throw the wait has to be released rather than held forever.
    //
    // The budget is generous on purpose, and only discriminates "released" from "never released" —
    // NOT "released at emit" from "released on the 2.5s ceiling." Those two are only a couple of
    // seconds apart, and this box's own board-render latency under a software rasterizer varies by
    // about as much, so a tighter budget would be measuring the machine, not the gate. The
    // immediate-release path is pinned exactly, headlessly, in `DiceOverlay.throwQueue.test.tsx`.
    await waitFor(async () => (await probe()).floats.length > 0, "the board's damage float to reach the screen", { timeoutMs: 15000 });

    const after = await probe();
    // Still no stage, so nothing ever settled — this is the no-dice path start to finish, and the
    // float above cannot be attributed to a tumble that quietly happened after all.
    expect(after.stageReady).toBe(false);
    expect(after.lastSettledAt).toBeNull();
    expect(after.floats.length).toBeGreaterThan(0);

    // A throw really was requested — this is the window that makes the float above mean something.
    // The readout panel renders even with no stage (the overlay's "no dice, but the NUMBER is what
    // the table needs" path), so its presence is the evidence a roll went through the gate rather
    // than bypassing it. Without this the flow would still pass if `throwSteps` were never called
    // at all — e.g. if a resolution were skipped as if it were replayed history.
    expect(await page.locator(".lvtt-dice-value").count()).toBeGreaterThan(0);

    await page.close();
  }, 60000);
});
