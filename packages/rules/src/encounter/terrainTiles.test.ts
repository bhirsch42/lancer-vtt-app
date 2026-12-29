/**
 * The dangerous-terrain path read through a painted tile (`decisions/0185`): a "lava field" cell
 * triggers the ENGINEERING check and deals burn, which ignores Armor. The catalogue's other key
 * paths (cover, difficult cost, tile-is-source) are pinned in `@lancer-vtt/domain`'s
 * `encounter/tiles.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { DANGEROUS_TERRAIN_DAMAGE, diceInputSource, resolveDangerousTerrainCheck } from "./resolve";

const GM = "gm";
const LAVA = hexCell(1, 0);

function mech(pos: Combatant["pos"]): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "B",
    base: { maxHp: 20, maxHeat: 6, armor: 2, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(pos: Combatant["pos"]): EncounterState {
  let s = emptyEncounter("enc", "Lava", "2d-hex");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech(pos) })).state;
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: LAVA, terrain: { tile: "lava-field" } })).state;
}

describe("a lava-field tile is dangerous terrain that burns", () => {
  test("standing in it triggers the check, and a failed check deals burn past Armor", () => {
    const tick = resolveDangerousTerrainCheck({ state: arena(LAVA), combatantId: "B", input: diceInputSource(scriptedDiceSource([1])) });
    expect(tick).not.toBeNull();
    expect(tick!.steps.find((s) => s.op === "save")).toMatchObject({ op: "save", against: "engineering", result: "fail" });
    // Burn ignores Armor: the full 5, not 5 - 2.
    expect(tick!.steps.find((s) => s.op === "hp_delta")).toMatchObject({ op: "hp_delta", target: "B", delta: -DANGEROUS_TERRAIN_DAMAGE });
    expect(tick!.warnings.join("\n")).toContain(`took ${DANGEROUS_TERRAIN_DAMAGE} burn damage from dangerous terrain`);
  });

  test("off the lava, nothing triggers", () => {
    expect(resolveDangerousTerrainCheck({ state: arena(hexCell(0, 0)), combatantId: "B", input: diceInputSource(scriptedDiceSource([])) })).toBeNull();
  });
});
