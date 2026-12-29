/**
 * A real combat **resolution** (recorded `ResolvedStep[]`) projects onto the right dice
 * (shape + value) and round-trips on its mesh.
 *
 * The fixtures are the shapes the authority actually broadcasts: a to-hit with accuracy + a
 * damage roll (a mixed d20 + d6 pool), and a structure-damage **d6 take-lowest** table check.
 * For each we assert (1) the projection ({@link diceSpecsFromSteps}) emits the right per-die
 * `sides`/`value`/`kept`, and (2) every die lands on its recorded value when re-oriented on the
 * mesh `geometryForSides` picks — the same exact primitive the per-shape physics harness proves,
 * so a mixed pool is validated end-to-end without a browser.
 */
import { describe, expect, test } from "bun:test";
import type { ResolvedStep } from "@lancer-vtt/domain";
import { diceSpecsFromSteps, formatStepsSummary } from "./resolutionDice";
import { GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../../../packages/rules/src/encounter/narrate/chain.fixtures";
import { orientToValue } from "./orientToValue";
import { readFace } from "./readFace";
import { geometryForSides } from "./dieGeometry";
import type { DiceSpec } from "./rollChoreography";

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/** Each spec lands on exactly its recorded value when re-oriented on its real shape. */
function assertSpecsLandOnTheirMeshes(specs: readonly DiceSpec[]): void {
  for (const spec of specs) {
    const geometry = geometryForSides(spec.sides);
    const landed = readFace(orientToValue(IDENTITY, spec.value, geometry), geometry);
    expect(landed.value).toBe(spec.value);
    expect(landed.bestDot).toBeGreaterThan(0.999);
  }
}

describe("diceSpecsFromSteps — combat resolution → dice on recorded faces", () => {
  test("an attack: to-hit d20 + accuracy d6, then a damage d6 pool — right meshes, right values", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "A", target: "B", d20: 14, accuracy: 5, bonus: 3, total: 22, vs: "evasion", defense: 10, result: "crit" },
      { op: "damage", dtype: "kinetic", dice: [6, 4, 5], bonus: 2, preMitigation: 17, ap: false, armor: 0, resisted: false, final: 17, crit: true },
      { op: "hp_delta", target: "B", delta: -17 },
    ];
    const specs = diceSpecsFromSteps(steps);
    // 1 d20 + 1 accuracy d6 + 3 damage d6 = 5 dice (hp_delta contributes none).
    expect(specs).toEqual([
      { sides: 20, value: 14, kept: true },
      { sides: 6, value: 5, kept: true },
      { sides: 6, value: 6, kept: true },
      { sides: 6, value: 4, kept: true },
      { sides: 6, value: 5, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
    expect(formatStepsSummary(steps)).toBe("to-hit 22 crit · dmg 17");
  });

  test("difficulty: a to-hit with a negative accuracy still throws one d6 on |accuracy|", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "A", target: "B", d20: 11, accuracy: -3, bonus: 2, total: 10, vs: "evasion", defense: 12, result: "miss" },
    ];
    const specs = diceSpecsFromSteps(steps);
    expect(specs).toEqual([
      { sides: 20, value: 11, kept: true },
      { sides: 6, value: 3, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
  });

  test("a structure-damage table check: an Nd6 take-lowest pool, lowest kept, rest dimmed", () => {
    const steps: ResolvedStep[] = [
      { op: "structure_delta", target: "B", delta: -1 },
      { op: "table_check", kind: "structure_damage", target: "B", dice: [5, 2, 4], lowest: 2, ones: 0, row: "Glancing Blow" },
    ];
    const specs = diceSpecsFromSteps(steps);
    // Three d6, only the 2 (the lowest) kept; the others dimmed.
    expect(specs).toEqual([
      { sides: 6, value: 5, kept: false },
      { sides: 6, value: 2, kept: true },
      { sides: 6, value: 4, kept: false },
    ]);
    expect(specs.filter((s) => s.kept).length).toBe(1);
    assertSpecsLandOnTheirMeshes(specs);
    expect(formatStepsSummary(steps)).toBe("structure ⚅2");
  });

  test("take-lowest keeps only the FIRST die on a tie for lowest", () => {
    const steps: ResolvedStep[] = [
      { op: "table_check", kind: "overheating", target: "A", dice: [1, 3, 1], lowest: 1, ones: 2, row: "Meltdown" },
    ];
    const specs = diceSpecsFromSteps(steps);
    expect(specs.map((s) => s.kept)).toEqual([true, false, false]);
    expect(formatStepsSummary(steps)).toBe("overheat ⚅1");
  });

  test("a save: d20 + accuracy d6, witnessed by stat + outcome", () => {
    const steps: ResolvedStep[] = [
      { op: "save", actor: "A", against: "hull", d20: 9, accuracy: 4, bonus: 2, total: 15, dc: 10, result: "pass" },
    ];
    const specs = diceSpecsFromSteps(steps);
    expect(specs).toEqual([
      { sides: 20, value: 9, kept: true },
      { sides: 6, value: 4, kept: true },
    ]);
    assertSpecsLandOnTheirMeshes(specs);
    expect(formatStepsSummary(steps)).toBe("hull save 15 pass");
  });

  test("a roll-less resolution (a move) projects to no dice and no summary", () => {
    const steps: ResolvedStep[] = [
      { op: "move", target: "A", from: { grid: "square", x: 0, y: 0 }, to: { grid: "square", x: 1, y: 0 } },
    ];
    expect(diceSpecsFromSteps(steps)).toEqual([]);
    expect(formatStepsSummary(steps)).toBeNull();
  });

  test("a no-accuracy attack throws just the d20 (no extra d6)", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "A", target: "B", d20: 17, accuracy: 0, bonus: 4, total: 21, vs: "edef", defense: 8, result: "crit" },
    ];
    expect(diceSpecsFromSteps(steps)).toEqual([{ sides: 20, value: 17, kept: true }]);
  });

  test("a Reliable miss (empty damage dice) contributes no damage dice", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "A", target: "B", d20: 3, accuracy: 0, bonus: 1, total: 4, vs: "evasion", defense: 12, result: "miss" },
      { op: "damage", dtype: "energy", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false },
    ];
    expect(diceSpecsFromSteps(steps)).toEqual([{ sides: 20, value: 3, kept: true }]);
  });
});

describe("diceSpecsFromSteps on the game-night chain (`chained-resolution-sequence` 1.3)", () => {
  test("Aggression's random pick tumbles as a d3 landing on 1, between the Shotgun's dice and the Chain Axe's d20", () => {
    expect(diceSpecsFromSteps(GAME_NIGHT_CHAIN_LINKED_STEPS)).toEqual([
      { sides: 20, value: 19, kept: true },
      { sides: 6, value: 3, kept: true },
      { sides: 6, value: 2, kept: true },
      { sides: 3, value: 1, kept: true },
      { sides: 20, value: 15, kept: true },
      { sides: 6, value: 1, kept: true },
    ]);
  });

  test("a pick over a pool with no die solid (2 candidates) throws no die rather than a wrong solid", () => {
    const steps: ResolvedStep[] = [{ op: "link", cause: "forced_attack", actor: "b", target: "x", pick: { from: ["x", "y"], roll: 2 } }];
    expect(diceSpecsFromSteps(steps)).toEqual([]);
  });

  test("a sole candidate drew no die and throws none", () => {
    const steps: ResolvedStep[] = [{ op: "link", cause: "forced_attack", actor: "b", target: "x", pick: { from: ["x"] } }];
    expect(diceSpecsFromSteps(steps)).toEqual([]);
  });
});
