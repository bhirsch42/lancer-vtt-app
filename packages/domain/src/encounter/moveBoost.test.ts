import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import { emptyEncounter } from "./migrate";
import { movePathPreview } from "./moveBoost";
import { applyEncounter } from "./reducer";
import { customTerrainCell } from "./terrain";
import type { EncounterCommand } from "./commands";
import { squareCell, type Combatant, type EncounterState } from "./types";

const ACTOR = "actor-1";

function mech(id: string, speed: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

const run = (s: EncounterState, cmd: EncounterCommand): EncounterState => unwrap(applyEncounter(s, cmd)).state;

/** A Speed-4 mech at (8,8), mid-turn with both actions left. */
function acting(): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-square");
  s = run(s, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1", 4) });
  s = run(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 8) });
  return run(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" });
}

const row = (y: number, xs: number[]) => new Set(xs.map((x) => squareKey(squareCell(x, y))));
const preview = (s: EncounterState, to: [number, number]) => movePathPreview(s, s.combatants.m1!, squareCell(to[0], to[1]));

describe("movePathPreview (the drag trail, split where the move left runs out)", () => {
  test("a destination inside the move left is all move, no Boost part", () => {
    expect(preview(acting(), [10, 8])).toEqual({ cells: row(8, [8, 9, 10]), boostCells: new Set() });
  });

  test("a destination only a Boost reaches shows the whole route, the part past Speed as the Boost part", () => {
    expect(preview(acting(), [14, 8])).toEqual({ cells: row(8, [8, 9, 10, 11, 12]), boostCells: row(8, [13, 14]) });
  });

  test("the split falls where the move LEFT runs out, not at Speed from the start of the turn", () => {
    const s = run(acting(), { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) });
    expect(preview(s, [15, 8])).toEqual({ cells: row(8, [10, 11, 12]), boostCells: row(8, [13, 14, 15]) });
  });

  test("the split counts movement cost, so difficult terrain on the way moves it back", () => {
    let s = acting();
    // A difficult column across x=9, long enough that walking round it costs more than crossing.
    for (let y = 2; y <= 14; y++) s = run(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(9, y), terrain: customTerrainCell({ moveCost: 2 }) });
    // Costs along the row: (9,8)=2, (10,8)=3, (11,8)=4 is the last the move left pays for.
    expect(preview(s, [13, 8])).toEqual({ cells: row(8, [8, 9, 10, 11]), boostCells: row(8, [12, 13]) });
  });

  test("an ally the route passes through on the last cell the move left pays for stays in the move part", () => {
    let s = acting();
    s = run(s, { type: "add_combatant", actorId: ACTOR, combatant: mech("ally", 4) });
    s = run(s, { type: "place_token", actorId: ACTOR, combatantId: "ally", to: squareCell(12, 8) });
    expect(preview(s, [14, 8])).toEqual({ cells: row(8, [8, 9, 10, 11, 12]), boostCells: row(8, [13, 14]) });
  });

  test("no trail past Speed once the Boost is spent (the drop would be refused)", () => {
    const s = run(acting(), { type: "boost", actorId: ACTOR, combatantId: "m1" });
    // The Boost's reach itself still previews; one cell past it does not.
    expect(preview(s, [16, 8])).not.toBeNull();
    expect(preview(s, [17, 8])).toBeNull();
    const spent = run(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(12, 8) });
    expect(preview(spent, [14, 8])).toEqual({ cells: row(8, [12, 13, 14]), boostCells: new Set() });
    expect(preview(spent, [17, 8])).toBeNull();
  });

  test("no trail past Speed when the Boost has no action to pay with", () => {
    let s = acting();
    s = run(s, { type: "spend_action", actorId: ACTOR, points: 2 });
    expect(preview(s, [12, 8])).not.toBeNull();
    expect(preview(s, [14, 8])).toBeNull();
  });

  test("a destination past even a Boost's reach has no trail", () => {
    expect(preview(acting(), [17, 8])).toBeNull();
  });
});
