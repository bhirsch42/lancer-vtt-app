/**
 * Area-of-effect resolution tests — the shared-pool Blast spine on the
 * grid-agnostic `enumerateArea` seam). A Blast weapon fans out over the `disk` its frozen radius
 * covers (hex **and** square) and resolves a **separate to-hit per target** against **one shared,
 * rolled-once damage pool**: each hit target takes whichever shared value
 * its own crit flag selects — base or crit — through *that target's own mitigation*, never a raw
 * `hp_delta`. Proven here: square **parity** with the shipped `attackAffectedCombatants` geometry
 * (the overlay still reads it); the shared base/crit values drawn once;
 * grid-agnosticism (identical outcome on a hex fixture); and the byte-identical round-trip.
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
import type { GridMode, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { square } from "@lancer-vtt/space";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

/** The real GMS Howitzer's shape: Range 20, Blast 2, 2d6 Explosive (`mw_howitzer`, `@massif/lancer-data`). */
const HOWITZER: WeaponProfile = {
  id: "w_howitzer",
  name: "Howitzer",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
};

/** A Blast weapon with a flat `+3` damage addend, to pin the no-halving rule for flat addends. */
const BONUS_BLASTER: WeaponProfile = {
  id: "w_bonus_blaster",
  name: "Bonus Blaster",
  damage: { count: 2, sides: 6, bonus: 3, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
};

/** A Blast Howitzer that ALSO carries `tg_heat_self` — proves the self-heat lands ONCE per fire, not once per target caught. */
const HEAT_HOWITZER: WeaponProfile = {
  id: "w_heat_howitzer",
  name: "Heat Howitzer",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  selfHeat: 3,
  range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
};

/** The Howitzer, but Seeking — LoS-exempt (mirrors `checkAttackLoS`). */
const SEEKING_HOWITZER: WeaponProfile = { ...HOWITZER, id: "w_seeking_howitzer", name: "Seeking Howitzer", tags: [{ id: "tg_seeking" }] };

/** The Howitzer, but Arcing — also LoS-exempt (mirrors `checkAttackLoS`). */
const ARCING_HOWITZER: WeaponProfile = { ...HOWITZER, id: "w_arcing_howitzer", name: "Arcing Howitzer", tags: [{ id: "tg_arcing" }] };

/** A plain Range-10 rifle — single-target, no area template. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/**
 * A placed Size-1 mech: attackBonus 0 (d20 face is the to-hit total) vs evasion 8, armor 0.
 * Allegiance is always `"pc"` (wrap in {@link asNpc} for the hostile side) — note this makes every
 * fixture below same-side, so the ordinary membership tests are *already* friendly-fire proofs
 * incidentally; the FRIENDLY FIRE test pins the RAW rule deliberately rather than as a side effect.
 */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons,
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** The same fixture on the hostile side — `sideOf()` reads `base.allegiance`, so this is all it takes. */
function asNpc(c: Combatant): Combatant {
  return { ...c, kind: "npc", base: { ...c.base, allegiance: "npc" } };
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
const hex = (q: number, r: number): Cell => ({ grid: "hex", q, r, s: -q - r });

function arena(grid: GridMode, ...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", grid);
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** The combatant ids the resolution rolled a to-hit against, in step order. */
function toHitTargets(r: Resolved): string[] {
  return r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target);
}

/**
 * EVERY `damage` step attributed to a given target, in step order — the weapon's own damage
 * first, then any rider an on-hit trigger fired. {@link damageFor} returns only the first;
 * the bonus-damage halving pin needs the rider, which is the second.
 *
 * Attribution works the same way {@link damageFor}'s does: a `damage` step carries no `target`
 * of its own, so the enclosing `to_hit` is what says whose damage it is (the fan-out emits one
 * contiguous run per caught target).
 */
function damageStepsFor(r: Resolved, target: string): DamageStep[] {
  const out: DamageStep[] = [];
  let seenTarget = false;
  for (const s of r.steps) {
    if (s.op === "to_hit") seenTarget = (s as ToHitStep).target === target;
    if (s.op === "damage" && seenTarget) out.push(s as DamageStep);
  }
  return out;
}

/** The `damage` step for a given target (or undefined if it took no damage). */
function damageFor(r: Resolved, target: string): DamageStep | undefined {
  let seenTarget = false;
  for (const s of r.steps) {
    if (s.op === "to_hit") seenTarget = (s as ToHitStep).target === target;
    if (s.op === "damage" && seenTarget) return s as DamageStep;
  }
  return undefined;
}

function hpDelta(r: Resolved, target: string): number {
  return r.steps
    .filter((s) => s.op === "hp_delta" && (s as { target: string }).target === target)
    .reduce((a, s) => a + (s as { delta: number }).delta, 0);
}

const blastAt = (cell: { x: number; y: number } | { q: number; r: number; s: number }, weapon = "w_howitzer"): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: "x" in cell ? { grid: "square", x: cell.x, y: cell.y } : { grid: "hex", ...cell } },
  weapon,
  accuracy: 0,
});

/** Wall a single cell sight-blocking, via the real `set_terrain` command (matches `economy.test.ts`'s `checkAttackLoS` wall pattern). */
function wallCell(s: EncounterState, cell: Cell): EncounterState {
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
}

describe("AoE fan-out — membership + parity", () => {
  test("a cell-targeted Blast resolves against every character in the disk, sparing bystanders + the attacker", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [HOWITZER]),
      placed("V1", sq(5, 5)), // the aimed cell
      placed("V2", sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2
      placed("V3", sq(5, 9)), // far outside
    );
    // shared base 2d6=[3,3], crit-ext 2d6=[1,1]; V1 d20=12 (hit), V2 d20=14 (hit).
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["V1", "V2"]));
    expect(toHitTargets(r)).not.toContain("V3");
    expect(toHitTargets(r)).not.toContain("A"); // the attacker never hits itself
  });

  test("FRIENDLY FIRE: an NPC's Blast catches its own ally exactly as it catches the enemy PC", () => {
    // RAW p.63: an area attack "affects all targets within a defined area", and "Valid Targets"
    // (p.64) is allegiance-blind — `other characters`, with no hostile-only clause. The one
    // built-in exemption is Burst's own user/target, not allies. So the fan-out is side-agnostic
    // in BOTH directions, and NPCs get no exemption: the NPC exceptions RAW does enumerate
    // (1 Structure, flat damage, no crits, Heat Cap — p.281) don't include friendly fire.
    //
    // Pinned deliberately because the rest of this file's fixtures are all-`pc`, so they only
    // prove the ally case by accident — a same-side filter introduced anywhere on the fan-out
    // would leave them green while silently breaking the rule.
    const state = arena(
      "2d-square",
      asNpc(placed("NPC_ATTACKER", sq(0, 0), [HOWITZER])),
      asNpc(placed("NPC_ALLY", sq(5, 5))), // the aimed cell — the attacker's OWN side
      placed("PC_ENEMY", sq(6, 5)), // adjacent to the aim — also inside Blast 2
    );
    const intent: RequestAttack = { ...blastAt({ x: 5, y: 5 }), attacker: "NPC_ATTACKER" };
    // shared base 2d6=[3,3], crit-ext 2d6=[1,1]; both d20=18 → both hit.
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 18, 18])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["NPC_ALLY", "PC_ENEMY"]));
    // Not merely enumerated — the ally takes real damage through its own mitigation.
    expect(hpDelta(r, "NPC_ALLY")).toBeLessThan(0);
    expect(hpDelta(r, "NPC_ALLY")).toBe(hpDelta(r, "PC_ENEMY"));
  });

  test("1.1 PARITY: the enumerateArea disk matches attackAffectedCombatants on square", () => {
    // A spread of characters, some in Blast 2 of the aim, some out. The resolver's grid-agnostic
    // enumeration must catch EXACTLY the set the shipped square geometry (which the overlay reads) does.
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(6, 6)),
      placed("V3", sq(7, 3)),
      placed("V4", sq(8, 5)), // distance 3 — outside Blast 2
      placed("V5", sq(5, 8)), // outside
    );
    const geomTargets = attackAffectedCombatants({ state, attacker: state.combatants.A!, target: square(5, 5), range: HOWITZER.range! });
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 12, 12])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(geomTargets));
    // And nobody the geometry excludes slipped in.
    expect(new Set(toHitTargets(r))).toEqual(new Set(["V1", "V2", "V3"]));
  });

  test("a single-target weapon resolves against exactly the one occupant, no fan-out", () => {
    const state = arena("2d-square", placed("A", sq(0, 0), [RIFLE]), placed("V1", sq(5, 5)), placed("V2", sq(6, 5)));
    const r = resolved(resolve({ state, intent: { ...blastAt({ x: 5, y: 5 }, "w_rifle") }, input: diceInputSource(scriptedDiceSource([12, 3])) }));
    expect(toHitTargets(r)).toEqual(["V1"]);
  });

  test("a Blast on empty ground resolves to zero steps (a no-op the room drops)", () => {
    const state = arena("2d-square", placed("A", sq(0, 0), [HOWITZER]), placed("V1", sq(9, 9)));
    const r = resolved(resolve({ state, intent: blastAt({ x: 2, y: 2 }), input: diceInputSource(scriptedDiceSource([])) }));
    expect(r.steps).toEqual([]);
  });
});

describe("AoE shared damage pool (decisions/0051 D1)", () => {
  // The crux: one target crits (d20=20), one doesn't. The crit target takes the SHARED crit value,
  // the non-crit target the SHARED base value — both drawn ONCE upfront, never re-rolled per target.
  //   shared base 2d6 = [4,5] (=9);  crit extension 2d6 = [6,3];
  //   crit value = keepHighest([4,5,6,3], 2) = [5,6] (=11).
  //   t1 to-hit d20=20 → crit (takes 11);  t2 to-hit d20=12 → hit (takes 9).
  const CRIT_DICE = [4, 5, 6, 3, 20, 12] as const;

  function critVsBase(state: EncounterState, cell: { x: number; y: number } | { q: number; r: number; s: number }): Resolved {
    return resolved(resolve({ state, intent: blastAt(cell), input: diceInputSource(scriptedDiceSource([...CRIT_DICE])) }));
  }

  function assertCritVsBase(r: Resolved): void {
    expect(toHitTargets(r)).toEqual(["t1", "t2"]); // id-order
    const d1 = damageFor(r, "t1")!;
    const d2 = damageFor(r, "t2")!;
    expect(d1.crit).toBe(true);
    expect(d1.dice).toEqual([5, 6]); // the SHARED crit dice
    expect(d1.final).toBe(11);
    expect(d2.crit).toBe(false);
    expect(d2.dice).toEqual([4, 5]); // the SHARED base dice
    expect(d2.final).toBe(9);
    // The base pool [4,5] and crit pool [5,6] were each drawn ONCE — the crit target got the
    // extended keep, the non-crit target the base sum; neither re-rolled the other's dice.
    expect(hpDelta(r, "t1")).toBe(-11);
    expect(hpDelta(r, "t2")).toBe(-9);
  }

  test("SQUARE: the crit target takes the shared crit value, the non-crit the shared base value", () => {
    const state = arena("2d-square", placed("A", sq(0, 0), [HOWITZER]), placed("t1", sq(5, 5)), placed("t2", sq(6, 5)), placed("t3", sq(5, 9)));
    assertCritVsBase(critVsBase(state, { x: 5, y: 5 }));
  });

  test("HEX: the same Blast resolves BYTE-IDENTICALLY (grid-agnosticism proof)", () => {
    // Same weapon, same dice — a hex encounter with t1 on the origin, t2 one hex away, t3 outside.
    const state = arena("2d-hex", placed("A", hex(6, -6), [HOWITZER]), placed("t1", hex(0, 0)), placed("t2", hex(1, -1)), placed("t3", hex(3, -3)));
    assertCritVsBase(critVsBase(state, { q: 0, r: 0, s: 0 }));
  });

  test("D2 (amended): the profile's flat damage addend is NOT halved in area mode", () => {
    // Bonus Blaster = 2d6+3. The `+3` is the printed damage expression's addend — base damage, NOT
    // RAW's defined term BONUS DAMAGE (Core p.67's sidebar, restated in the p.78 COMBAT
    // TERMINOLOGY glossary: extra damage a talent/system/weapon clause
    // ADDS onto an attack) — so area mode leaves it alone. base 2d6=[2,2]=4, +3 = 7.
    // (Crit extension [1,1] unused — the one target hits, doesn't crit.)
    const state = arena("2d-square", placed("A", sq(0, 0), [BONUS_BLASTER]), placed("V1", sq(5, 5)));
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }, "w_bonus_blaster"), input: diceInputSource(scriptedDiceSource([2, 2, 1, 1, 12])) }));
    const d = damageFor(r, "V1")!;
    expect(d.bonus).toBe(3); // unhalved
    expect(d.dice).toEqual([2, 2]);
    expect(d.final).toBe(7); // 4 dice + 3 addend, no armor
  });

  test("D2 (amended): an NPC's flat-damage Blast weapon deals its FULL printed damage", () => {
    // The regression this rule exists for. NPC weapons freeze as `{count:0,sides:0,bonus:N}` —
    // the addend is 100% of their damage — so halving it dealt `ceil(N/2)` and quietly halved every
    // Blast/Burst/Line/Cone NPC on the roster (Bronzino's Bombard Cannon: 5 → 3).
    const BOMBARD: WeaponProfile = {
      id: "w_bombard_cannon",
      name: "Bombard Cannon",
      damage: { count: 0, sides: 0, bonus: 5, type: "explosive" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 15 }, { kind: "blast", val: 2 }],
    };
    const state = arena("2d-square", placed("A", sq(0, 0), [BOMBARD]), placed("V1", sq(5, 5)));
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }, "w_bombard_cannon"), input: diceInputSource(scriptedDiceSource([12])) }));
    const d = damageFor(r, "V1")!;
    expect(d.dice).toEqual([]); // a flat profile draws no damage dice
    expect(d.bonus).toBe(5);
    expect(d.final).toBe(5); // NOT ceil(5/2) = 3
  });

  // ── The OTHER half of the same rule, deliberately adjacent ──────────────────────────────
  //
  // The two D2 tests above pin what area mode must NOT halve: the printed damage expression's
  // flat `+N` addend, which is BASE damage. This block pins what it MUST halve: RAW's actual
  // defined term, BONUS DAMAGE — "extra damage, kinetic/energy/explosive, ADDED onto melee or
  // ranged attacks" (Core p.67's sidebar; restated in the p.78 COMBAT TERMINOLOGY glossary as
  // "attacks that target more than one character only deal half bonus damage").
  //
  // They sit side by side ON PURPOSE. Halving the addend was a real month-long bug (`74db2680`
  // removed it), and the fix left RAW's genuine rule implemented nowhere; a future session that
  // "fixes" either of these back into the other has to walk past the opposite pin to do it.
  //
  // The engine reads an explicit opt-in flag on the atom (`ExtraDamageAtom.bonusDamage`) rather
  // than inferring bonus-damage-ness from clause shape — see that field's own doc for why.
  describe("RAW p.67/p.78: an attack that targets more than one character halves its BONUS DAMAGE", () => {
    /** A Blast weapon whose on-hit rider is genuine BONUS DAMAGE (flat 5, so it draws no dice). */
    const RIDER_BLASTER: WeaponProfile = {
      id: "w_rider_blaster",
      name: "Rider Blaster",
      damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
    };
    /** The same weapon with no Blast — the single-target control. */
    const RIDER_RIFLE: WeaponProfile = { ...RIDER_BLASTER, id: "w_rider_rifle", name: "Rider Rifle", range: [{ kind: "range", val: 10 }] };

    /** A flat-5 on-hit rider, flagged (or not) as RAW BONUS DAMAGE. */
    function riderEntry(id: string, bonusDamage: boolean): OverlayEntry {
      return {
        id,
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", hit: true },
            effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target", ...(bonusDamage ? { bonusDamage: true } : {}) }],
          },
        ],
      };
    }
    // Test-local overlay (the `{ ...SEED_OVERLAY, [id]: entry }` pattern
    // `resolve.toHitReaction.test.ts` uses): this is an ENGINE pin, deliberately not coupled to
    // any shipped entry's authoring — the entry tests are where content faithfulness is proven.
    const OVERLAY: Record<string, OverlayEntry> = {
      ...SEED_OVERLAY,
      w_rider_blaster: riderEntry("w_rider_blaster", true),
      w_rider_rifle: riderEntry("w_rider_rifle", true),
      w_plain_blaster: riderEntry("w_plain_blaster", true),
    };
    /** The same overlay with the Blast rider's flag REMOVED — the control that isolates the flag. */
    const OVERLAY_UNFLAGGED: Record<string, OverlayEntry> = { ...OVERLAY, w_rider_blaster: riderEntry("w_rider_blaster", false) };

    // shared base 2d6=[3,3] (=6), crit-ext 2d6=[1,1] (unused — neither target crits);
    // V1 d20=12 (hit), V2 d20=14 (hit). The rider is FLAT, so it draws nothing.
    const DICE = [3, 3, 1, 1, 12, 14] as const;

    /** A(0,0) fires at (5,5); V1 sits on the aim, V2 is Chebyshev 2 away — both inside Blast 2. */
    function twoCaught(weapon: WeaponProfile): EncounterState {
      return arena("2d-square", placed("A", sq(0, 0), [weapon]), placed("V1", sq(5, 5)), placed("V2", sq(7, 5)));
    }

    test("a flagged bonus-damage rider lands HALVED on EVERY target the Blast catches", () => {
      const state = twoCaught(RIDER_BLASTER);
      const r = resolved(
        resolve({
          state,
          intent: blastAt({ x: 5, y: 5 }, "w_rider_blaster"),
          input: diceInputSource(scriptedDiceSource([...DICE])),
          effects: { overlay: OVERLAY },
        }),
      );
      expect(new Set(toHitTargets(r))).toEqual(new Set(["V1", "V2"])); // two characters targeted

      for (const v of ["V1", "V2"]) {
        const [weaponDamage, rider] = damageStepsFor(r, v);
        // The WEAPON's own damage is untouched — halving is scoped to the bonus damage alone.
        expect(weaponDamage).toMatchObject({ dice: [3, 3], final: 6 });
        // The rider: 5 → ceil(5/2) = 3, rounded UP. `bonus: 5` keeps the raw authored addend —
        // halving lands in `preMitigation`/`final` only, exactly as the `half: true` save branch
        // behaves. Never assert on `dice`/`bonus` for the halved value.
        expect(rider).toMatchObject({ dtype: "explosive", bonus: 5, preMitigation: 3, final: 3 });
      }
      // …and the whole thing lands on HP: 6 weapon + 3 rider, on each of the two.
      expect(hpDelta(r, "V1")).toBe(-9);
      expect(hpDelta(r, "V2")).toBe(-9);
    });

    test("CONTROL — the same rider UNFLAGGED is not halved (the flag is what the engine reads)", () => {
      // Identical fixture, identical dice, `bonusDamage` removed from the atom. This is the
      // case that protects every `extra_damage` that is an effect's OWN damage rather than
      // RAW's bonus damage — a deployed turret's attack, an ammo type's splash, a save-or-suffer.
      const r = resolved(
        resolve({
          state: twoCaught(RIDER_BLASTER),
          intent: blastAt({ x: 5, y: 5 }, "w_rider_blaster"),
          input: diceInputSource(scriptedDiceSource([...DICE])),
          effects: { overlay: OVERLAY_UNFLAGGED },
        }),
      );
      for (const v of ["V1", "V2"]) expect(damageStepsFor(r, v)[1]).toMatchObject({ final: 5 });
    });

    test("CONTROL — the same flagged rider on a SINGLE-target attack is not halved", () => {
      // RAW's condition is "an attack that targets more than one character". One character, no
      // halving — the rider lands whole.
      const state = arena("2d-square", placed("A", sq(0, 0), [RIDER_RIFLE]), placed("V1", sq(5, 5)));
      const r = resolved(
        resolve({
          state,
          intent: blastAt({ x: 5, y: 5 }, "w_rider_rifle"),
          // The single-target spine rolls to-hit FIRST, then its own 2d6 (no shared pool).
          input: diceInputSource(scriptedDiceSource([12, 3, 3])),
          effects: { overlay: OVERLAY },
        }),
      );
      expect(toHitTargets(r)).toEqual(["V1"]);
      expect(damageStepsFor(r, "V1")[1]).toMatchObject({ final: 5 });
    });

    test("an area weapon whose template catches exactly ONE character still halves", () => {
      // Deliberate, and worth stating: the engine keys on the RESOLUTION SHAPE (the area
      // fan-out ran), not on a count of who was caught or who was hit. Counting actual hits is
      // exactly what `decisions/0051` D2 ruled against — the fan-out's per-target to-hit rolls
      // settle AFTER the rider would have to be scaled, so a hit-count rule would be
      // order-dependent. A Blast that happens to catch one character is still "an attack that
      // targets more than one character" in shape; the alternative is a rider whose size
      // depends on where bystanders happened to be standing.
      const state = arena("2d-square", placed("A", sq(0, 0), [RIDER_BLASTER]), placed("V1", sq(5, 5)));
      const r = resolved(
        resolve({
          state,
          intent: blastAt({ x: 5, y: 5 }, "w_rider_blaster"),
          input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12])),
          effects: { overlay: OVERLAY },
        }),
      );
      expect(toHitTargets(r)).toEqual(["V1"]);
      expect(damageStepsFor(r, "V1")[1]).toMatchObject({ final: 3 });
    });

    test("a target the Blast MISSES takes nothing at all — no rider, halved or otherwise", () => {
      // A BLAST rolls a separate attack per target and there is no partial damage on a miss.
      // (RELIABLE X is the only general miss-damage rule, and a save-based AoE's "half on a
      // successful save" is a SAVE rule — neither is in play here. Three distinct rules; don't
      // braid them.) V2's d20=2 misses vs evasion 8.
      const state = twoCaught(RIDER_BLASTER);
      const r = resolved(
        resolve({
          state,
          intent: blastAt({ x: 5, y: 5 }, "w_rider_blaster"),
          input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 2])),
          effects: { overlay: OVERLAY },
        }),
      );
      expect(damageStepsFor(r, "V1")[1]).toMatchObject({ final: 3 }); // the hit target: halved rider
      expect(damageStepsFor(r, "V2")).toEqual([]); // the missed target: nothing
      expect(hpDelta(r, "V2")).toBe(0);
    });
  });
});

describe("Heat (Self) in AoE — the wielder's self-heat lands ONCE per fire, not once per target (raw-fidelity-sweep item 4)", () => {
  test("a Blast hitting TWO targets records exactly ONE heat_delta on the attacker", () => {
    const state = arena(
      "2d-square",
      placed("A", sq(0, 0), [HEAT_HOWITZER]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2, a SECOND target hit
    );
    // shared base 2d6=[3,3], crit-ext 2d6=[1,1]; V1 d20=12 (hit), V2 d20=14 (hit) — TWO targets caught.
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }, "w_heat_howitzer"), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12, 14])) }));
    expect(new Set(toHitTargets(r))).toEqual(new Set(["V1", "V2"])); // both targets caught
    const heatSteps = r.steps.filter((s) => s.op === "heat_delta");
    expect(heatSteps).toHaveLength(1); // NOT two (once per target would be a bug)
    expect(heatSteps[0]).toMatchObject({ target: "A", delta: 3 });
  });
});

describe("AoE round-trip invariant (resolve → apply → invert → original)", () => {
  test("the recorded Blast step list self-inverts byte-for-byte on both grids", () => {
    for (const [grid, cells] of [
      ["2d-square" as GridMode, [sq(0, 0), sq(5, 5), sq(6, 5)]],
      ["2d-hex" as GridMode, [hex(6, -6), hex(0, 0), hex(1, -1)]],
    ] as const) {
      const state = arena(grid, placed("A", cells[0]!, [HOWITZER]), placed("t1", cells[1]!), placed("t2", cells[2]!));
      const cell = grid === "2d-square" ? { x: 5, y: 5 } : { q: 0, r: 0, s: 0 };
      const r = resolved(resolve({ state, intent: blastAt(cell), input: diceInputSource(scriptedDiceSource([4, 5, 6, 3, 20, 12])) }));
      const applied = unwrap(applyEncounter(state, r.command));
      expect(applied.state.combatants.t1!.current.hp).toBe(9); // 20 - 11 (crit)
      expect(applied.state.combatants.t2!.current.hp).toBe(11); // 20 - 9 (base)
      const back = unwrap(applyEncounter(applied.state, applied.inverse));
      expect(back.state).toEqual(state); // byte-identical restore
    }
  });
});

describe("AoE LoS exclusion — the fan-out filter (los-attack-area-exclusion, decision 1)", () => {
  // Blast measures LoS from the ORIGIN cell — the aimed (5,5). V1@(5,7) sits behind an
  // interior wall at (5,6) (the straight-line intermediate cell) so the center can't see it; V2@(7,5)
  // has a clear line (intermediate (6,5) is open) and takes damage normally. Both are within Blast 2
  // (Chebyshev distance 2 from the aim), so both are CAUGHT by the template — only the LoS filter
  // drops V1.
  test("an interior wall shelters one target — the exposed target still takes damage, the sheltered one is dropped with zero steps", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [HOWITZER]), placed("V1", sq(5, 7)), placed("V2", sq(7, 5)));
    state = wallCell(state, sq(5, 6));
    // shared base 2d6=[3,3], crit-ext 2d6=[1,1]; V1 is dropped BEFORE its to-hit roll, so only
    // V2 draws a d20 (=12, hit).
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12])) }));
    expect(toHitTargets(r)).toEqual(["V2"]); // V1 never reaches a to-hit roll
    expect(hpDelta(r, "V1")).toBe(0); // zero contribution — no steps at all, not a zero-damage hit
    expect(hpDelta(r, "V2")).toBeLessThan(0); // exposed target still takes damage
    expect(r.warnings.some((w) => w.includes("V1") && w.includes("no line of sight"))).toBe(true);
  });

  test("every caught target sheltered from the blast center collapses to the existing zero-step no-op", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [HOWITZER]), placed("V1", sq(5, 7)), placed("V2", sq(7, 5)));
    state = wallCell(state, sq(5, 6)); // blocks the center → V1 line
    state = wallCell(state, sq(6, 5)); // blocks the center → V2 line
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([])) }));
    expect(r.steps).toEqual([]); // same clean no-op as an AoE on empty ground — no dice drawn
    expect(r.warnings.filter((w) => w.includes("no line of sight"))).toHaveLength(2);
  });

  test("a Seeking Blast weapon is LoS-exempt — hits through the wall (RAW p.65: ignores cover and line of sight)", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [SEEKING_HOWITZER]), placed("V1", sq(5, 7)));
    state = wallCell(state, sq(5, 6));
    const r = resolved(
      resolve({ state, intent: blastAt({ x: 5, y: 5 }, "w_seeking_howitzer"), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12])) }),
    );
    expect(toHitTargets(r)).toEqual(["V1"]); // NOT dropped — Seeking exempts the visibility check
  });

  test("an Arcing Blast weapon is LoS-exempt — hits through the wall (RAW p.65: can attack targets without line of sight)", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [ARCING_HOWITZER]), placed("V1", sq(5, 7)));
    state = wallCell(state, sq(5, 6));
    const r = resolved(
      resolve({ state, intent: blastAt({ x: 5, y: 5 }, "w_arcing_howitzer"), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12])) }),
    );
    expect(toHitTargets(r)).toEqual(["V1"]); // NOT dropped — Arcing exempts the visibility check
  });

  test("byte-stability: the excluded target's absence round-trips byte-identically (undo restores the walled arena exactly)", () => {
    let state = arena("2d-square", placed("A", sq(0, 0), [HOWITZER]), placed("V1", sq(5, 7)), placed("V2", sq(7, 5)));
    state = wallCell(state, sq(5, 6));
    const r = resolved(resolve({ state, intent: blastAt({ x: 5, y: 5 }), input: diceInputSource(scriptedDiceSource([3, 3, 1, 1, 12])) }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.V1!.current.hp).toBe(20); // sheltered — untouched
    expect(applied.state.combatants.V2!.current.hp).toBeLessThan(20); // exposed — hit
    const back = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(back.state).toEqual(state); // byte-identical restore — the dropped target left no wire-visible shape to undo
  });
});
