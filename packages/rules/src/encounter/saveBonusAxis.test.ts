/**
 * **The resolver return boundary for the per-axis save bonus** (`decisions/0163`,
 * `projects/save-bonus-vs-save-target.md` Phase 2).
 *
 * A save's roll bonus is the **relevant HASE axis** — `base.hull` / `agility` / `systems` /
 * `engineering` — not a flat number, and not the save TARGET. `base.saveBonus` is the
 * axis-less override RAW grants exactly two kinds (the on-foot pilot's GRIT, the drone's
 * +0); mechs and NPCs carry none and resolve per axis, signed.
 *
 * These tests attach at the **highest point that can observe a save actually FAILING** —
 * `resolveBurnTick`, `resolveDangerousTerrainCheck`, `resolveMeltdownBlast` and
 * `resolveMineDetonation` returning their `SaveStep`s and the consequences that hang off
 * them. Asserting the new field NAME would pass by construction and would prove nothing;
 * every case below is built so that reading the wrong number flips the outcome:
 *
 *   - a **negative** axis turns a d20 that used to clear the DC into a genuine failure
 *     (the pre-fix engine read the save TARGET, ~10, and could not fail at all);
 *   - a **positive** axis clears a DC that a `+0` fallback would miss, so "reads the axis"
 *     is discriminated from "reads nothing".
 *
 * The signed-axis cases are not academic: NPC HASE are printed per-tier bonuses and go
 * negative (Aegis T1 is `Agility: -2`, `Engineering: +2`, core book `:14142-14143`).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Cell,
  type Combatant,
  type EncounterState,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import {
  BURN_SAVE_DC,
  DANGEROUS_TERRAIN_DC,
  DANGEROUS_TERRAIN_DAMAGE,
  diceInputSource,
  resolveBurnTick,
  resolveDangerousTerrainCheck,
} from "./resolve";
import { MELTDOWN_SAVE_DC, resolveMeltdownBlast } from "./meltdown";
import { resolveMineDetonation } from "./mine";
import { spawnMine } from "./spawn";

const ACTOR = "gm";

function combatant(args: {
  id: string;
  kind?: Combatant["kind"];
  pos: Cell | null;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
}): Combatant {
  const { id, kind = "mech", pos, over = {}, cur = {} } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 40, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", ...over,
    },
    current: { hp: 40, heat: 0, structure: 4, stress: 4, ...cur },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

function saveStepOf(steps: readonly { op: string }[]): { against: string; bonus: number; total: number; dc: number; result: string } {
  const step = steps.find((s) => s.op === "save");
  expect(step).toBeDefined();
  return step as unknown as { against: string; bonus: number; total: number; dc: number; result: string };
}

// ── burn: the ENGINEERING check (`resolveBurnTick`) ────────────────────────────────

describe("resolveBurnTick reads the ENGINEERING axis", () => {
  test("a NEGATIVE engineering turns a d20 that clears the DC into a genuine FAIL: burn is dealt and the mark persists", () => {
    // d20 9 + engineering (-2) = 7 < DC 10 → FAIL. Pre-fix this read the save TARGET (10) and
    // totalled 19 — an auto-pass that cleared the burn and dealt nothing.
    const s = arena(combatant({ id: "B", pos: hexCell(0, 0, 0), over: { engineering: -2 }, cur: { burn: 6 } }));
    const tick = resolveBurnTick({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([9])) });
    expect(tick).not.toBeNull();
    const save = saveStepOf(tick!.steps);
    expect(save).toMatchObject({ against: "engineering", bonus: -2, total: 7, dc: BURN_SAVE_DC, result: "fail" });
    // The consequence, not just the step: 6 burn dealt (burn ignores armor) …
    expect(tick!.steps.some((st) => st.op === "hp_delta" && (st as { delta?: number }).delta === -6)).toBe(true);
    // … and NO `burn_set` — the mark survives into the next turn.
    expect(tick!.steps.some((st) => st.op === "burn_set")).toBe(false);
  });

  test("a POSITIVE engineering clears a DC a +0 fallback would miss", () => {
    // d20 5 + engineering 6 = 11 >= 10 → PASS. A `+0` fallback would total 5 and fail, so
    // this case discriminates "reads the axis" from "reads nothing".
    const s = arena(combatant({ id: "B", pos: hexCell(0, 0, 0), over: { engineering: 6 }, cur: { burn: 6 } }));
    const tick = resolveBurnTick({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([5])) });
    const save = saveStepOf(tick!.steps);
    expect(save).toMatchObject({ against: "engineering", bonus: 6, total: 11, result: "pass" });
    expect(tick!.steps.some((st) => st.op === "burn_set" && (st as { burn?: number }).burn === 0)).toBe(true);
  });

  test("no engineering and no saveBonus → +0, the RAW axis-less floor (`:1090`)", () => {
    const s = arena(combatant({ id: "B", pos: hexCell(0, 0, 0), cur: { burn: 6 } }));
    const tick = resolveBurnTick({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([9])) });
    expect(saveStepOf(tick!.steps)).toMatchObject({ bonus: 0, total: 9, result: "fail" });
  });

  test("`saveBonus` (the pilot/drone axis-less override) WINS over the axis", () => {
    // The drone's RAW "+0 to all mech skill checks and saves" has to beat a HASE axis that
    // happens to be frozen on the same base; the pilot's GRIT the same way.
    const s = arena(combatant({ id: "B", pos: hexCell(0, 0, 0), over: { saveBonus: 0, engineering: 6 }, cur: { burn: 6 } }));
    const tick = resolveBurnTick({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([5])) });
    expect(saveStepOf(tick!.steps)).toMatchObject({ bonus: 0, total: 5, result: "fail" });
  });
});

// ── dangerous terrain: the ENGINEERING check (`resolveDangerousTerrainCheck`) ──────

describe("resolveDangerousTerrainCheck reads the ENGINEERING axis", () => {
  const CELL = hexCell(1, 0, -1);

  function terrainArena(c: Combatant): EncounterState {
    let s = arena(c);
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: CELL, terrain: customTerrainCell({ dangerous: true }) })).state;
    return s;
  }

  test("a NEGATIVE engineering turns a d20 that clears the DC into a genuine FAIL: the hazard lands", () => {
    // d20 8 + engineering (-1) = 7 < DC 10 → FAIL. Pre-fix: 8 + 10 = 18, avoided every time —
    // which is why the dangerous-terrain CLI proof (now `cli/proofs/dangerous-terrain.test.ts`) had to neutralize the mover with
    // `edit-base --save 0` to make its own hazard reachable at all.
    const s = terrainArena(combatant({ id: "B", pos: CELL, over: { engineering: -1 } }));
    const tick = resolveDangerousTerrainCheck({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([8])) });
    expect(tick).not.toBeNull();
    expect(saveStepOf(tick!.steps)).toMatchObject({ against: "engineering", bonus: -1, total: 7, dc: DANGEROUS_TERRAIN_DC, result: "fail" });
    expect(tick!.steps.some((st) => st.op === "hp_delta" && (st as { delta?: number }).delta === -DANGEROUS_TERRAIN_DAMAGE)).toBe(true);
  });

  test("a POSITIVE engineering clears a DC a +0 fallback would miss, and no damage lands", () => {
    const s = terrainArena(combatant({ id: "B", pos: CELL, over: { engineering: 5 } }));
    const tick = resolveDangerousTerrainCheck({ state: s, combatantId: "B", input: diceInputSource(scriptedDiceSource([5])) });
    expect(saveStepOf(tick!.steps)).toMatchObject({ against: "engineering", bonus: 5, total: 10, result: "pass" });
    expect(tick!.steps.some((st) => st.op === "hp_delta")).toBe(false);
  });
});

// ── meltdown blast: the AGILITY save (`resolveMeltdownBlast`) ──────────────────────

describe("resolveMeltdownBlast reads the AGILITY axis", () => {
  test("a LOW agility turns a d20 that clears the DC into a genuine FAIL: full 4d6, not half", () => {
    // d20 6 + agility 1 = 7 < DC 10 → FAIL → full 4d6 (3+3+3+3 = 12). Pre-fix: 6 + 10 = 16,
    // an auto-pass that halved it to 6.
    const s = arena(
      combatant({ id: "M", pos: hexCell(0, 0, 0) }),
      combatant({ id: "T", pos: hexCell(1, 0, -1), over: { agility: 1 } }),
    );
    const res = resolveMeltdownBlast({ state: s, combatantId: "M", dice: scriptedDiceSource([6, 3, 3, 3, 3]) });
    const save = saveStepOf(res.steps);
    expect(save).toMatchObject({ against: "agility", bonus: 1, total: 7, dc: MELTDOWN_SAVE_DC, result: "fail" });
    expect(res.steps.some((st) => st.op === "hp_delta" && (st as { target?: string }).target === "T" && (st as { delta?: number }).delta === -12)).toBe(true);
  });

  test("a HIGH agility clears a DC a +0 fallback would miss: half damage", () => {
    const s = arena(
      combatant({ id: "M", pos: hexCell(0, 0, 0) }),
      combatant({ id: "T", pos: hexCell(1, 0, -1), over: { agility: 6 } }),
    );
    const res = resolveMeltdownBlast({ state: s, combatantId: "M", dice: scriptedDiceSource([5, 3, 3, 3, 3]) });
    expect(saveStepOf(res.steps)).toMatchObject({ against: "agility", bonus: 6, total: 11, result: "pass" });
    expect(res.steps.some((st) => st.op === "hp_delta" && (st as { target?: string }).target === "T" && (st as { delta?: number }).delta === -6)).toBe(true);
  });
});

// ── mine detonation: the profile's own axis (`resolveMineDetonation`) ──────────────

describe("resolveMineDetonation reads the axis its own profile names", () => {
  function mine(id: string, pos: Cell, over: Partial<NonNullable<Combatant["mineProfile"]>>): Combatant {
    const spawned = unwrap(
      spawnMine({ combatantId: id, name: id, burstRadius: 2, damage: 10, damageType: "kinetic", deployedBy: "deployer" }),
    );
    return { ...spawned, pos, mineProfile: { ...spawned.mineProfile!, ...over } };
  }

  test("a low SYSTEMS turns a d20 that clears the DC into a genuine FAIL: full damage, not half", () => {
    // d20 9 + systems 2 = 11 < DC 12 → FAIL → the full 10. Pre-fix: 9 + 10 = 19, halved to 5.
    const s = arena(
      mine("mine", hexCell(0, 0, 0), { saveAxis: "systems", saveDc: 12 }),
      combatant({ id: "T", pos: hexCell(1, 0, -1), over: { systems: 2 } }),
    );
    const res = resolveMineDetonation({ state: s, mineId: "mine", dice: scriptedDiceSource([9]), detonatorId: "T" });
    expect(saveStepOf(res.steps)).toMatchObject({ against: "systems", bonus: 2, total: 11, dc: 12, result: "fail" });
    expect(res.steps.some((st) => st.op === "hp_delta" && (st as { target?: string }).target === "T" && (st as { delta?: number }).delta === -10)).toBe(true);
  });

  test("a high SYSTEMS clears a DC a +0 fallback would miss: half damage", () => {
    const s = arena(
      mine("mine", hexCell(0, 0, 0), { saveAxis: "systems", saveDc: 12 }),
      combatant({ id: "T", pos: hexCell(1, 0, -1), over: { systems: 7 } }),
    );
    const res = resolveMineDetonation({ state: s, mineId: "mine", dice: scriptedDiceSource([5]), detonatorId: "T" });
    expect(saveStepOf(res.steps)).toMatchObject({ against: "systems", bonus: 7, total: 12, result: "pass" });
    expect(res.steps.some((st) => st.op === "hp_delta" && (st as { target?: string }).target === "T" && (st as { delta?: number }).delta === -5)).toBe(true);
  });
});
