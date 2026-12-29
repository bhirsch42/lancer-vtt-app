import { describe, expect, test } from "bun:test";
import { emptyEncounter } from "./migrate";
import { sightlinesFrom } from "./sightlines";
import { terrainVisibility } from "./terrain";
import { squareCell, type Combatant, type EncounterState } from "./types";
import { worldFor } from "./world";

function mech(id: string, at: [number, number]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(...at),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function board(): EncounterState {
  const s = emptyEncounter("e", "E", "2d-square");
  s.gridWidth = 6;
  s.gridHeight = 6;
  s.combatants = { a: mech("a", [0, 0]), b: mech("b", [4, 0]) };
  return s;
}

describe("sightlinesFrom", () => {
  test("drops off-board cells and keeps the rest in order", () => {
    const s = board();
    const cells = [squareCell(-1, 0), squareCell(2, 2), squareCell(6, 0), squareCell(1, 0)].map((cell) => ({ key: `${cell.x},${cell.y}`, cell }));
    expect(sightlinesFrom({ state: s, from: [squareCell(0, 0)], cells }).map((c) => c.key)).toEqual(["2,2", "1,0"]);
  });

  test("asks for an occupant's extra hard cover once, and folds it like terrainVisibility does", () => {
    const s = board();
    const asked: string[] = [];
    const guardian = new Set(["3,0"]);
    const extraHardCoverFor = (occupant: string) => {
      asked.push(occupant);
      return occupant === "b" ? guardian : new Set<string>();
    };
    const cells = [squareCell(4, 0), squareCell(4, 0), squareCell(2, 0)].map((cell) => ({ key: `${cell.x},${cell.y}`, cell }));
    const out = sightlinesFrom({ state: s, from: [squareCell(0, 0)], cells, extraHardCoverFor });
    expect(asked).toEqual(["b"]);
    const expected = terrainVisibility({ space: worldFor(s), terrain: s.terrain, from: [squareCell(0, 0)], to: [squareCell(4, 0)], extraHardCoverCells: guardian });
    expect(expected.cover).toBe("hard");
    expect(out[0]).toEqual({ key: "4,0", ...expected });
    expect(out[2]).toEqual({ key: "2,0", visible: true, cover: "none" });
  });
});
