/**
 * `pushDestinationWithCollision` — why a push stopped short (Juggernaut's Kinetic Mass Transfer
 * reads it). The space it was driven into, the characters there, and whether an obstruction
 * stopped it. A push that runs its distance or reaches the map edge records none.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, customTerrainCell, emptyEncounter, setCellTerrain, squareCell, worldFor, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { pushDestinationWithCollision } from "./spatialAnswerer";

function unit(id: string, x: number, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: allegiance === "npc" ? "npc" : "mech",
    name: id,
    pos: squareCell(x, 0),
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function field(cs: Combatant[], opts: { wallAt?: number; radius?: number } = {}): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: opts.radius ?? 10 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (opts.wallAt !== undefined) s = { ...s, terrain: setCellTerrain({ space: worldFor(s), terrain: s.terrain, cell: squareCell(opts.wallAt, 0), entry: customTerrainCell({ blocksMovement: true }) }) };
  return s;
}

// A at 0 pushes B (at 1) away, along +x.
const push = (state: EncounterState, dist: number) => pushDestinationWithCollision({ state, targetId: "B", awayFromId: "A", dist });

describe("pushDestinationWithCollision", () => {
  test("open ground: the full distance, no collision", () => {
    expect(push(field([unit("A", 0, "pc"), unit("B", 1, "npc")]), 2)).toEqual({ to: squareCell(3, 0) });
  });

  test("an ally of the pushed unit: passable but not endable, so it backs off — an occupant, not an obstruction", () => {
    const r = push(field([unit("A", 0, "pc"), unit("B", 1, "npc"), unit("C", 2, "npc")]), 1);
    expect(r).toEqual({ to: squareCell(1, 0), collision: { at: squareCell(2, 0), occupants: ["C"], obstructed: false } });
  });

  test("an ally passed through on a longer push is no collision", () => {
    expect(push(field([unit("A", 0, "pc"), unit("B", 1, "npc"), unit("C", 2, "npc")]), 2)).toEqual({ to: squareCell(3, 0) });
  });

  test("a hostile of equal Size blocks: an occupant AND an obstruction", () => {
    const r = push(field([unit("A", 0, "pc"), unit("B", 1, "npc"), unit("D", 2, "pc")]), 1);
    expect(r?.collision).toEqual({ at: squareCell(2, 0), occupants: ["D"], obstructed: true });
  });

  test("solid terrain: an obstruction with no occupant", () => {
    const r = push(field([unit("A", 0, "pc"), unit("B", 1, "npc")], { wallAt: 3 }), 3);
    expect(r).toEqual({ to: squareCell(2, 0), collision: { at: squareCell(3, 0), occupants: [], obstructed: true } });
  });
});
