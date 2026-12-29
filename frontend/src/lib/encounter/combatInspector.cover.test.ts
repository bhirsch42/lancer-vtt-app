/**
 * **Parity: the browser's per-cell cover advisory agrees with the applied to-hit math.**
 * `armedCellSightlines` (the COMBAT.app reach-wash overlay's per-cell cover ring) and `resolve`'s
 * to-hit fold (`@lancer-vtt/rules`) both read the SAME `terrainVisibility` seam over the SAME
 * state; this asserts that agreement directly for the same scenarios the `armedCellSightlines`
 * terrain fixtures in `combatInspector.test.ts` cover (soft cover, hard cover w/ adjacency, no
 * cover): the cover degree the advisory shows for the target's cell is exactly the cover degree
 * `resolve` folded into `netAcc`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  attackReachCellList,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, resolve, scriptedDiceSource, type Resolved } from "@lancer-vtt/rules";
import { armedCellSightlines } from "./combatInspector";

const GM = "gm";

/** A plain Range-10 rifle — matches the reach `attackReachCellList` is asked for below. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  for (const c of [mech("a", squareCell(0, 0), [RIFLE]), mech("b", squareCell(2, 0))]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

/** A placed, passable (`blocksMovement: false`) hard-cover object/deployable — a wreck/smoke shape. */
function object(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos,
    base: { maxHp: 20, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: { cover: "hard", blocksMovement: false }, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit");
  if (!s) throw new Error("no to_hit step");
  return s;
}

const ATTACK: RequestAttack = {
  type: "request_attack",
  attacker: "a",
  target: { kind: "unit", id: "b" },
  weapon: "w_rifle",
  accuracy: 0,
};

/** The advisory's reported cover on target `b`'s own cell (2,0), off the SAME `armedCellSightlines` seam. */
function advisoryCoverOnB(s: EncounterState): string {
  const a = s.combatants["a"]!;
  const reach = attackReachCellList(s, a, RIFLE.range!);
  const sightlines = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: RIFLE });
  const onB = sightlines.find((c) => c.key === "2,0");
  if (!onB) throw new Error("b's cell not in the reach wash");
  return onB.cover;
}

describe("armedCellSightlines vs resolve — same terrainVisibility seam, same answer", () => {
  test("no terrain: advisory reports 'none', resolve applies no cover", () => {
    const s = arena();
    expect(advisoryCoverOnB(s)).toBe("none");
    const t = toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([12, 4])) })));
    expect(t.cover).toBeUndefined();
  });

  test("soft cover on the line: advisory reports 'soft', resolve folds -1 Difficulty", () => {
    const s = arena([{ cell: squareCell(1, 0), cover: "soft" }]);
    expect(advisoryCoverOnB(s)).toBe("soft");
    const t = toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(t.cover).toBe("soft");
  });

  test("hard cover adjacent to the target: advisory reports 'hard', resolve folds -2 Difficulty", () => {
    const s = arena([{ cell: squareCell(1, 0), cover: "hard" }]); // adjacent to b(2,0).
    expect(advisoryCoverOnB(s)).toBe("hard");
    const t = toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15, 3, 6, 4])) })));
    expect(t.cover).toBe("hard");
  });

  // A cell can hold TWO live occupants: the passable-object movement seam (ARCHITECTURE.md
  // "combatantAtCell's deterministic character-over-object overlap preference") lets a character
  // (mech/npc/pilot) share a cell with a passable object/deployable — a mech standing on a wreck,
  // or in smoke. The engine's `{ kind: "cell" }` resolver (`combatantAtCell`,
  // `packages/rules/src/encounter/resolve/targeting.ts`) always prefers the CHARACTER on such a cell,
  // falling back to the object only when no character overlaps; the advisory must use the SAME
  // preference. `wreck` is added AFTER `b`, so a last-write-wins occupant map would pick the wreck
  // and wrongly exclude ITS cover contribution — reporting "no cover" for a cell `resolve()`
  // (which attacks `b` directly and treats the wreck as a third party) folds soft cover into.
  test("a character sharing its cell with a passable cover object: the advisory picks the CHARACTER as occupant (object added AFTER, so a last-write-wins map would pick it), agreeing with resolve", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: object("wreck", squareCell(2, 0)) })).state;
    // b occupies a hard-cover cell (the wreck) with a clear line to it (no OTHER cover in
    // between) — the occupancy floor grants soft, never hard, since hard cover's printed
    // adjacency clause isn't met here. So "soft" is the correct agreed answer, not "none".
    expect(advisoryCoverOnB(s)).toBe("soft");
    const t = toHit(resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([12, 5])) })));
    expect(t.cover).toBe("soft");
  });
});
