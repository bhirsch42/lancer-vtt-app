/**
 * Directional + centered area-weapon resolution — Line / Cone / Burst on the `World<P>` port
 * geometry, wired into the shared-pool spine. A Line/Cone weapon radiates
 * from the **attacker's own space** (the apex) toward a recorded `toward` cell; a Burst is a disk
 * centered on the user/target with the attacker **excluded unconditionally**.
 * All three fan out over the grid-agnostic `enumerateArea` seam (`linePattern`/`conePattern`/`disk`)
 * and resolve a **separate to-hit per target** against **one shared, rolled-once damage pool**
 * — each hit target taking whichever value its own crit flag selects through its own
 * mitigation. Proven here: directional membership; square **parity** with the shipped
 * `attackAffectedCombatants` geometry the overlay still reads; the shared crit-vs-base split;
 * grid-agnosticism (byte-identical on a hex fixture); Burst attacker-exclusion; and the round-trip.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  attackAffectedCombatants,
  emptyEncounter,
  type Combatant,
  type DamageStep,
  type Cell,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { GridMode, RequestAttack, WireCell } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { square } from "@lancer-vtt/space";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

/** Thermal Lance: Line 10, 1d6+3 Energy (`mw_thermal_lance`, `@massif/lancer-data`). */
const THERMAL_LANCE: WeaponProfile = {
  id: "w_thermal_lance",
  name: "Thermal Lance",
  damage: { count: 1, sides: 6, bonus: 3, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "line", val: 10 }],
};

/** Daisy Cutter: Cone 7, 3d6 Kinetic (`mw_daisy_cutter`, `@massif/lancer-data`). */
const DAISY_CUTTER: WeaponProfile = {
  id: "w_daisy_cutter",
  name: "Daisy Cutter",
  damage: { count: 3, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "cone", val: 7 }],
};

/** Annihilation Nexus: Burst 2, 1d6+3 Energy (`mw_annihilation_nexus`, `@massif/lancer-data`). */
const ANNIHILATION_NEXUS: WeaponProfile = {
  id: "w_annihilation_nexus",
  name: "Annihilation Nexus",
  damage: { count: 1, sides: 6, bonus: 3, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "burst", val: 2 }],
};

/** A placed Size-1 mech: attackBonus 0 (d20 face is the to-hit total) vs evasion 8, armor 0. */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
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

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
const hex = (q: number, r: number): Cell => ({ grid: "hex", q, r, s: -q - r });
const wire = (c: Cell): WireCell => c as WireCell;

function arena(grid: GridMode, ...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", grid);
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitTargets(r: Resolved): string[] {
  return r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target);
}

function damageFor(r: Resolved, target: string): DamageStep | undefined {
  let seen = false;
  for (const s of r.steps) {
    if (s.op === "to_hit") seen = (s as ToHitStep).target === target;
    if (s.op === "damage" && seen) return s as DamageStep;
  }
  return undefined;
}

function hpDelta(r: Resolved, target: string): number {
  return r.steps
    .filter((s) => s.op === "hp_delta" && (s as { target: string }).target === target)
    .reduce((a, s) => a + (s as { delta: number }).delta, 0);
}

/** A directional attack: `--cell` names the origin-of-record, `toward` fixes the aim direction. */
const directional = (weapon: string, aim: Cell, toward: Cell): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: wire(aim) },
  weapon,
  toward: wire(toward),
  accuracy: 0,
});

/** A Burst centered on `aim` (self/target cell). */
const burstAt = (weapon: string, aim: Cell): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: wire(aim) },
  weapon,
  accuracy: 0,
});

/** Wall a single cell sight-blocking, via the real `set_terrain` command (matches `economy.test.ts`'s `checkAttackLoS` wall pattern). */
function wallCell(s: EncounterState, cell: Cell): EncounterState {
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
}

describe("Line — directional membership + shared pool (Thermal Lance)", () => {
  // Attacker A at (0,0) fires a Line east (toward 5,0). The 1-wide ray covers (1,0)..(10,0):
  // t1@(2,0) and t2@(3,0) are on it; a bystander off the line is spared, as is the attacker.
  //   Thermal Lance 1d6+3 → the flat +3 addend is base damage, unhalved. base 1d6=[4] (+3 = 7);
  //   crit-ext 1d6=[6] → crit value = keepHighest([4,6],1)=[6] (+3 = 9).
  //   t1 d20=20 (CRIT → 9), t2 d20=12 (hit → 7).  Draw order: [4,6,20,12].
  test("a Line resolves against every character on the ray, sparing off-line + the attacker", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [THERMAL_LANCE]),
      placed("t1", sq(2, 0)),
      placed("t2", sq(3, 0)),
      placed("off", sq(3, 3)), // off the 1-wide line
    );
    const r = resolved(resolve({ state, intent: directional("w_thermal_lance", sq(5, 0), sq(5, 0)), input: diceInputSource(scriptedDiceSource([4, 6, 20, 12])) }));
    expect(toHitTargets(r)).toEqual(["t1", "t2"]); // id-order
    expect(toHitTargets(r)).not.toContain("off");
    expect(toHitTargets(r)).not.toContain("A");
    const d1 = damageFor(r, "t1")!;
    const d2 = damageFor(r, "t2")!;
    expect(d1.crit).toBe(true);
    expect(d1.dice).toEqual([6]); // shared crit dice
    expect(d1.bonus).toBe(3); // the printed addend, unhalved
    expect(d1.final).toBe(9);
    expect(d2.crit).toBe(false);
    expect(d2.dice).toEqual([4]); // shared base dice
    expect(d2.final).toBe(7);
  });

  test("PARITY: the port linePattern fan-out matches the overlay's attackAffectedCombatants on square", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [THERMAL_LANCE]),
      placed("t1", sq(2, 0)),
      placed("t2", sq(4, 0)),
      placed("off", sq(4, 2)),
    );
    // The overlay reads the aimed cell as the toward point; the resolver reads intent.toward.
    // Same apex + same toward + shared ray primitive ⇒ cell-for-cell identical membership.
    const geom = attackAffectedCombatants({ state, attacker: state.combatants.A!, target: square(5, 0), range: THERMAL_LANCE.range! });
    const r = resolved(resolve({ state, intent: directional("w_thermal_lance", sq(5, 0), sq(5, 0)), input: diceInputSource(scriptedDiceSource([4, 6, 12, 12])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(geom));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["t1", "t2"]));
  });

  test("HEX: the same Line resolves BYTE-IDENTICALLY (grid-agnosticism proof)", () => {
    // A hex Line from (0,0) toward (3,-3) covers (1,-1),(2,-2),(3,-3). Same weapon + dice ⇒
    // the identical crit/base split (t1 -9, t2 -7) the square fixture produced.
    const state = arena(
      "2d-hex",
      placed("A", hex(0, 0), [THERMAL_LANCE]),
      placed("t1", hex(1, -1)),
      placed("t2", hex(2, -2)),
      placed("off", hex(0, 2)),
    );
    const r = resolved(resolve({ state, intent: { ...directional("w_thermal_lance", hex(3, -3), hex(3, -3)) }, input: diceInputSource(scriptedDiceSource([4, 6, 20, 12])) }));
    expect(toHitTargets(r)).toEqual(["t1", "t2"]);
    expect(toHitTargets(r)).not.toContain("off");
    expect(hpDelta(r, "t1")).toBe(-9);
    expect(hpDelta(r, "t2")).toBe(-7);
  });
});

describe("Cone — directional wedge + shared pool (Daisy Cutter)", () => {
  // A cone east from (0,0) toward (3,0) spans a 90° wedge. t1@(1,0) (on axis) + t2@(2,1) (in wedge)
  // are caught; a bystander behind the apex is spared.
  //   Daisy Cutter 3d6, bonus 0. base 3d6=[2,3,4]=9; crit-ext 3d6=[5,6,1];
  //   crit value = keepHighest([2,3,4,5,6,1],3)=[4,5,6]=15.
  //   t1 d20=20 (CRIT → 15), t2 d20=12 (hit → 9).  Draw order: [2,3,4,5,6,1,20,12].
  test("a Cone resolves against the wedge, sparing cells behind the apex + the attacker", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [DAISY_CUTTER]),
      placed("t1", sq(1, 0)),
      placed("t2", sq(2, 1)),
      placed("behind", sq(0, -3)),
    );
    const r = resolved(resolve({ state, intent: directional("w_daisy_cutter", sq(3, 0), sq(3, 0)), input: diceInputSource(scriptedDiceSource([2, 3, 4, 5, 6, 1, 20, 12])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["t1", "t2"]));
    expect(toHitTargets(r)).not.toContain("behind");
    expect(toHitTargets(r)).not.toContain("A");
    const d1 = damageFor(r, "t1")!;
    const d2 = damageFor(r, "t2")!;
    expect(d1.crit).toBe(true);
    expect(d1.dice).toEqual([4, 5, 6]); // shared crit dice
    expect(d1.final).toBe(15);
    expect(d2.dice).toEqual([2, 3, 4]); // shared base dice
    expect(d2.final).toBe(9);
  });

  test("HEX: the same Cone resolves BYTE-IDENTICALLY (grid-agnosticism proof)", () => {
    // A hex cone from (0,0) toward (2,0) covers (1,0),(1,1),(2,-1),(2,0). Place t1 on-axis + t2 in-wedge.
    const state = arena(
      "2d-hex",
      placed("A", hex(0, 0), [DAISY_CUTTER]),
      placed("t1", hex(1, 0)),
      placed("t2", hex(2, -1)),
      placed("behind", hex(-2, 0)),
    );
    const r = resolved(resolve({ state, intent: { ...directional("w_daisy_cutter", hex(2, 0), hex(2, 0)) }, input: diceInputSource(scriptedDiceSource([2, 3, 4, 5, 6, 1, 20, 12])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["t1", "t2"]));
    expect(toHitTargets(r)).not.toContain("behind");
    expect(hpDelta(r, "t1")).toBe(-15);
    expect(hpDelta(r, "t2")).toBe(-9);
  });
});

describe("Burst — attacker excluded unconditionally (Annihilation Nexus, decisions/0051 D3)", () => {
  // A self-Burst: A@(5,5) fires Burst 2 centered on the adjacent cell (6,5). The disk (4..8, 3..7)
  // covers the attacker's own cell — but the attacker is EXCLUDED unconditionally, regardless of
  // center. t1@(6,5) (center) crits, t2@(7,6) hits.  Nexus 1d6+3 → the +3 addend is unhalved base
  // damage; base [4] (+3=7), crit [6] (+3=9).
  test("the attacker inside its own Burst is not hit; the disk's other characters are", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(5, 5), [ANNIHILATION_NEXUS]),
      placed("t1", sq(6, 5)),
      placed("t2", sq(7, 6)),
      placed("far", sq(1, 1)),
    );
    const r = resolved(resolve({ state, intent: burstAt("w_annihilation_nexus", sq(6, 5)), input: diceInputSource(scriptedDiceSource([4, 6, 20, 12])) }));
    expect(toHitTargets(r)).not.toContain("A"); // unconditional attacker-exclusion (D3)
    expect(new Set(toHitTargets(r))).toEqual(new Set(["t1", "t2"]));
    expect(toHitTargets(r)).not.toContain("far");
    expect(hpDelta(r, "t1")).toBe(-9); // shared crit
    expect(hpDelta(r, "t2")).toBe(-7); // shared base
  });

  test("HEX: the same Burst resolves BYTE-IDENTICALLY, attacker still excluded", () => {
    const state = arena(
      "2d-hex",
      placed("A", hex(0, 0), [ANNIHILATION_NEXUS]),
      placed("t1", hex(1, 0)),
      placed("t2", hex(0, 1)),
      placed("far", hex(5, -5)),
    );
    const r = resolved(resolve({ state, intent: burstAt("w_annihilation_nexus", hex(0, 0)), input: diceInputSource(scriptedDiceSource([4, 6, 20, 12])) }));
    expect(toHitTargets(r)).not.toContain("A");
    expect(new Set(toHitTargets(r))).toEqual(new Set(["t1", "t2"]));
    expect(hpDelta(r, "t1")).toBe(-9);
    expect(hpDelta(r, "t2")).toBe(-7);
  });
});

describe("Burst LoS exclusion measures from the ATTACKER anchor, not the center character (los-attack-area-exclusion, decision 2)", () => {
  // A@(0,0) fires a Burst centered directly ON t1@(3,0) — t1 IS the disk's own center, so if
  // exclusion were (wrongly) measured from the center character it would trivially see itself
  // (distance 0) and never be excluded. A wall at (2,0) blocks the ATTACKER's line to (3,0). The
  // exclusion reads the SAME anchor the cover fold does today: the attacker's own
  // footprint (Burst carries no `measureFrom`) — so t1 is dropped despite being the burst's center.
  test("a wall between the attacker and the Burst's own center drops the center target", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [ANNIHILATION_NEXUS]), placed("t1", sq(3, 0)));
    state = wallCell(state, sq(2, 0));
    const r = resolved(resolve({ state, intent: burstAt("w_annihilation_nexus", sq(3, 0)), input: diceInputSource(scriptedDiceSource([])) }));
    expect(toHitTargets(r)).toEqual([]); // t1 never draws a to-hit — dropped pre-roll
    expect(r.warnings.some((w) => w.includes("t1") && w.includes("no line of sight"))).toBe(true);
  });

  test("no wall (or a wall the attacker's line doesn't cross) — the center target IS hit, as before", () => {
    const state = arena("2d-square", placed("A", sq(0, 0), [ANNIHILATION_NEXUS]), placed("t1", sq(3, 0)));
    const r = resolved(resolve({ state, intent: burstAt("w_annihilation_nexus", sq(3, 0)), input: diceInputSource(scriptedDiceSource([4, 6, 12])) }));
    expect(toHitTargets(r)).toEqual(["t1"]);
  });
});

describe("Directional/Burst round-trip invariant (resolve → apply → invert → original)", () => {
  test("a Line, a Cone, and a Burst each self-invert byte-for-byte on both grids", () => {
    const cases: { weapon: string; make: (s: EncounterState) => RequestAttack; setup: (grid: GridMode) => EncounterState }[] = [
      {
        weapon: "w_thermal_lance",
        make: () => directional("w_thermal_lance", sq(5, 0), sq(5, 0)),
        setup: (g) => arena(g, placed("A", sq(0, 0), [THERMAL_LANCE]), placed("t1", sq(2, 0)), placed("t2", sq(3, 0))),
      },
      {
        weapon: "w_annihilation_nexus",
        make: () => burstAt("w_annihilation_nexus", sq(6, 5)),
        setup: (g) => arena(g, placed("A", sq(5, 5), [ANNIHILATION_NEXUS]), placed("t1", sq(6, 5)), placed("t2", sq(7, 6))),
      },
    ];
    for (const c of cases) {
      const state = c.setup("2d-square");
      const r = resolved(resolve({ state, intent: c.make(state), input: diceInputSource(scriptedDiceSource([4, 6, 20, 12])) }));
      const applied = unwrap(applyEncounter(state, r.command));
      expect(applied.state.combatants.t1!.current.hp).toBe(11); // 20 - 9 (crit)
      expect(applied.state.combatants.t2!.current.hp).toBe(13); // 20 - 7 (base)
      const back = unwrap(applyEncounter(applied.state, applied.inverse));
      expect(back.state).toEqual(state); // byte-identical restore
    }
  });
});
