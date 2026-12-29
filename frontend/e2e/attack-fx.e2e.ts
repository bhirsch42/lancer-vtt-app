/**
 * Flow — **every attack plays the animation its weapon's own data picks** (`attack-animations` 4.1).
 *
 * One attacker per family carries one real compendium weapon, frozen the way spawn freezes it, and
 * the GM fires each through `gm_force` (the economy and the choosers are not under test; the
 * resolver, the room, the director and the board are). For each one the board's attack-fx log
 * (`__combatBoardDebug.getAttackFxLog`, a Pixi scene has no DOM) must show the family the weapon's
 * data picks: travel, then the outcome at each target, then for a Blast its detonation before the
 * dice. Volley and heavy also fire a miss, the two whiffs the prototype left too subtle.
 *
 * **The outcome waits for the dice.** This headless browser cannot draw the 3D dice, so with no
 * stand-in every gate would release at once and an ordering check could not fail
 * (`dice-land-before-reveal.e2e.ts`). The flow therefore asks the board's debug hook to stand in
 * for the dice (`simulateDice`): every resolution throw is claimed and lands 400 ms later. The
 * window is established before the absence is asserted: each attack's travel must play BEFORE its
 * dice land, and then no outcome look and no HIT/MISS float may come before that landing.
 *
 * Screenshots of each family mid-flight and at impact go to `$E2E_SHOT_DIR` (`attack-fx-<family>-*`)
 * for the human pass (4.2).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type AttackFamily, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { freezeWeaponProfile, type DiceSource } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { loginAsGm, openCombat } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER = "attack-fx";
const DICE_MS = 400;

/** Every d20 a 12 (a hit against Evasion 8, a miss against 30), every other die a 3. */
const STEADY_DICE: DiceSource = { roll: (sides) => (sides === 20 ? 12 : Math.min(3, sides)) };

type Case = {
  name: string;
  family: AttackFamily;
  /** The weapon's compendium id, or `act_invade` for the tech attack. */
  weapon: string;
  /** The attacker's cell, its targets' cells, and (for an area) the aimed cell. */
  at: [number, number];
  targets: [number, number][];
  aim?: [number, number];
  blast?: true;
  /** Fire at a target it cannot hit. */
  miss?: true;
};

const CASES: Case[] = [
  { name: "strike", family: "strike", weapon: "mw_chain_axe", at: [2, 2], targets: [[3, 2]] },
  { name: "tracer", family: "tracer", weapon: "mw_assault_rifle", at: [2, 5], targets: [[8, 5]] },
  { name: "volley", family: "volley", weapon: "mw_shotgun", at: [2, 8], targets: [[6, 8]] },
  { name: "volley-miss", family: "volley", weapon: "mw_shotgun", at: [2, 11], targets: [[6, 11]], miss: true },
  { name: "heavy", family: "heavy", weapon: "mw_autogun", at: [2, 14], targets: [[8, 14]] },
  { name: "heavy-miss", family: "heavy", weapon: "mw_autogun", at: [12, 14], targets: [[18, 14]], miss: true },
  { name: "lobbed", family: "lobbed", weapon: "mw_mortar", at: [12, 2], targets: [[18, 2], [19, 3]], aim: [18, 2], blast: true },
  { name: "missile", family: "missile", weapon: "mw_missile_rack", at: [12, 5], targets: [[18, 5], [19, 6]], aim: [18, 5], blast: true },
  { name: "spray", family: "spray", weapon: "mw_catalyst_pistol", at: [12, 8], targets: [[14, 8], [15, 8]], aim: [15, 8] },
  { name: "beam", family: "beam", weapon: "mw_thermal_pistol", at: [12, 11], targets: [[14, 11], [16, 11]], aim: [17, 11] },
  { name: "swarm", family: "swarm", weapon: "mw_nexus_light", at: [22, 2], targets: [[28, 2]] },
  { name: "glyph", family: "glyph", weapon: "act_invade", at: [22, 5], targets: [[27, 5]] },
];

const attackerId = (c: Case) => `atk-${c.name}`;
const targetId = (c: Case, i: number) => `tgt-${c.name}-${i}`;

function unit(over: { id: string; name: string; cell: [number, number]; weapons?: WeaponProfile[]; evasion?: number }): Combatant {
  return {
    id: over.id,
    kind: "npc",
    name: over.name,
    pos: squareCell(over.cell[0], over.cell[1]),
    base: { maxHp: 200, armor: 0, evasion: over.evasion ?? 8, edef: 8, speed: 4, size: 1, attackBonus: 0, systems: 0, saveTarget: 10, weapons: over.weapons ?? [], allegiance: over.weapons !== undefined ? "pc" : "npc" },
    current: { hp: 200, heat: 0 },
    statuses: [],
  };
}

function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER, "Attack FX", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 31, height: 17 })).state;
  for (const c of CASES) {
    const raw = c.weapon === "act_invade" ? undefined : compendium.getById("weapon", c.weapon);
    const weapons = raw === undefined ? [] : [freezeWeaponProfile(raw as never, c.weapon, "0:0")];
    const units = [
      unit({ id: attackerId(c), name: c.name.toUpperCase(), cell: c.at, weapons }),
      ...c.targets.map((cell, i) => unit({ id: targetId(c, i), name: `T${i + 1}`, cell, ...(c.miss ? { evasion: 30 } : {}) })),
    ];
    for (const u of units) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: u })).state;
  }
  return s;
}

function intentFor(c: Case): RequestAttack {
  const cell = (xy: [number, number]): Cell => squareCell(xy[0], xy[1]);
  if (c.weapon === "act_invade") {
    return { type: "request_attack", attacker: attackerId(c), target: { kind: "unit", id: targetId(c, 0) }, weapon: "act_invade", tech: true, accuracy: 0, choices: { invade_option: "fragment_signal" } };
  }
  const target: RequestAttack["target"] = c.aim !== undefined ? { kind: "cell", cell: cell(c.aim) } : { kind: "unit", id: targetId(c, 0) };
  return { type: "request_attack", attacker: attackerId(c), target, weapon: "0:0", accuracy: 0 };
}

type FxEntry = { phase: "travel" | "outcome"; family: string; outcome?: string; area?: true; at: number };
type BoardRead = { fx: FxEntry[]; floats: { text: string; at: number }[]; dice: number[] };

async function readBoard(page: Page): Promise<BoardRead> {
  return await page.evaluate(() => ({
    fx: (window.__combatBoardDebug?.getAttackFxLog() ?? []) as FxEntry[],
    floats: window.__combatBoardDebug?.getFloatLog() ?? [],
    dice: window.__combatBoardDebug?.getDiceLandLog() ?? [],
  }));
}

/** A screenshot clipped around one case's attacker and targets. */
async function shoot(page: Page, c: Case, label: string): Promise<void> {
  const ids = [attackerId(c), ...c.targets.map((_, i) => targetId(c, i))];
  const points = await page.evaluate((list) => list.flatMap((id) => window.__combatBoardDebug?.getTokenScreenPos(id) ?? []), ids);
  const canvas = await page.locator(".combat-stage-wrap canvas").first().boundingBox();
  if (points.length === 0 || canvas === null) {
    await page.screenshot({ path: `${shotDir()}/attack-fx-${c.name}-${label}.png` });
    return;
  }
  const pad = 110;
  const xs = points.map((p) => p.x + canvas.x);
  const ys = points.map((p) => p.y + canvas.y);
  const x = Math.max(0, Math.min(...xs) - pad);
  const y = Math.max(0, Math.min(...ys) - pad);
  await page.screenshot({ path: `${shotDir()}/attack-fx-${c.name}-${label}.png`, clip: { x, y, width: Math.max(...xs) - x + pad, height: Math.max(...ys) - y + pad } });
}

describe.skipIf(chrome === null)("attack animations play the family each weapon's data picks", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      diceFor: () => STEADY_DICE,
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      motion: true,
    });
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("one weapon per family plays its family, and no outcome lands before its dice", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENCOUNTER, boardDebug: true });
    await gm.evaluate((ms) => window.__combatBoardDebug?.simulateDice(ms), DICE_MS);
    const room = stack.world.resolveEncounter(ENCOUNTER);

    for (const c of CASES) {
      const before = await readBoard(gm);
      const outcomesWanted = c.targets.length;
      await Promise.resolve(room.handle("gm", { type: "encounter_intent", intent: { type: "gm_force", intent: intentFor(c) } }));

      // Mid-flight: the travel has started and its dice are still in the air.
      await waitFor(async () => (await readBoard(gm)).fx.length > before.fx.length, `${c.name}: the travel to start`, { timeoutMs: 10000 });
      await gm.waitForTimeout(c.family === "beam" ? 330 : c.family === "lobbed" ? 200 : 110);
      await shoot(gm, c, "flight");

      // At impact: the first outcome look.
      await waitFor(async () => (await readBoard(gm)).fx.slice(before.fx.length).some((e) => e.phase === "outcome" && e.outcome !== "land"), `${c.name}: the outcome to land`, { timeoutMs: 15000 });
      await gm.waitForTimeout(70);
      await shoot(gm, c, "impact");

      await waitFor(
        async () => (await readBoard(gm)).fx.slice(before.fx.length).filter((e) => e.phase === "outcome" && e.outcome !== "land").length >= outcomesWanted,
        `${c.name}: every target's outcome`,
        { timeoutMs: 15000 },
      );
      await waitFor(async () => (await readBoard(gm)).floats.length >= before.floats.length + outcomesWanted, `${c.name}: every outcome float`, { timeoutMs: 15000 });
      const after = await readBoard(gm);
      const fx = after.fx.slice(before.fx.length);
      const dice = after.dice.slice(before.dice.length);
      const floats = after.floats.slice(before.floats.length).filter((f) => /^(HIT|CRIT|MISS)/.test(f.text));

      // The family the weapon's data picks, travel and outcome alike.
      expect(fx.map((e) => e.family)).toEqual(fx.map(() => c.family));
      const travel = fx.filter((e) => e.phase === "travel");
      expect(travel).toHaveLength(1);
      const outcomes = fx.filter((e) => e.phase === "outcome" && e.outcome !== "land");
      expect(outcomes.map((e) => e.outcome)).toEqual(c.targets.map(() => (c.miss ? "miss" : "hit")));
      expect(fx.some((e) => e.outcome === "land")).toBe(c.blast === true);

      // The outcome waits for the dice: the window first (the travel flew while they rolled)...
      expect(dice).toHaveLength(1);
      const landed = dice[0]!;
      expect(travel[0]!.at).toBeLessThan(landed);
      // ...then nothing that tells the outcome came before they landed. (A Blast's detonation may: the
      // template comes down whoever it catches, so it is not checked against the dice.)
      for (const e of outcomes) expect(e.at).toBeGreaterThanOrEqual(landed);
      expect(floats.length).toBeGreaterThanOrEqual(outcomesWanted);
      for (const f of floats) expect(f.at).toBeGreaterThanOrEqual(landed);

      // Let the looks finish before the next case, so each screenshot shows one attack.
      await gm.waitForTimeout(450);
    }
  }, 180000);
});
