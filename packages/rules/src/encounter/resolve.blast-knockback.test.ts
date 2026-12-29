/**
 * Blast-Knockback — `forced_move away_from: "site"`. A Blast weapon whose
 * on-hit rider knocks every caught target **radially away from the blast center** (the recorded
 * template `site`), not away from the firer. The crux proven here: two targets on opposite sides of
 * the center push in OPPOSITE directions — which a single-attacker `away_from` could never produce —
 * so the push is demonstrably measured from the site cell. Also: the `pushDestination` `awayFromCell`
 * primitive directly, the no-site no-op, and the byte-identical round-trip.
 */
import { describe, expect, test } from "bun:test";
import {
  hexCell,
  applyEncounter,
  emptyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  type ForcedMoveStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { pushDestination, type OverlayEntry } from "./effects";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";

/** A Blast 2 weapon whose on-hit rider forces every target 1 space away from the blast CENTER. */
const BLAST_KNOCKBACK: WeaponProfile = {
  id: "mw_blast_knockback",
  name: "Shockwave Mortar",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
};

/** The authored overlay: on hit, push the target 1 space away from the template `site` (the blast center). */
const OVERLAY: Record<string, OverlayEntry> = {
  mw_blast_knockback: {
    id: "mw_blast_knockback",
    effects: [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", hit: true },
        effect: [{ op: "forced_move", dist: 1, target: "target", away_from: "site" }],
      },
    ],
  },
};
const EFFECTS: EffectsConfig = { overlay: OVERLAY };

function mech(id: string, pos: Cell | null, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 13, attackBonus: 2, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const forcedMoves = (r: Resolved): ForcedMoveStep[] => r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
const fmFor = (r: Resolved, target: string): ForcedMoveStep | undefined => forcedMoves(r).find((s) => s.target === target);

/** A Blast aimed at a cell (the AoE origin = the knock-away center). */
const blastAt = (cell: Cell): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: cell as never },
  weapon: "mw_blast_knockback",
  accuracy: 0,
});

describe("pushDestination — awayFromCell (the area-center primitive)", () => {
  test("pushes the target directly away from a fixed cell, not a combatant", () => {
    // B east of the center (0,0); pushed 2 → two more cells east along the ray.
    const s = arena(mech("B", hexCell(1, 0, -1)));
    expect(pushDestination({ state: s, targetId: "B", awayFromCell: hexCell(0, 0, 0), dist: 2 })).toEqual(hexCell(3, 0, -3));
  });
});

describe("Blast-Knockback — away_from:\"site\" pushes radially from the blast center", () => {
  test("targets on opposite sides of the center push in OPPOSITE directions (a single source can't)", () => {
    // Attacker FAR from the center so away_from:attacker would push both roughly the same way.
    // Blast centered on (0,0). B east of center, C west of center. Each pushed 1 away from (0,0).
    const state = arena(
      mech("A", hexCell(6, -6, 0), [BLAST_KNOCKBACK]),
      mech("B", hexCell(1, 0, -1)),
      mech("C", hexCell(-1, 0, 1)),
    );
    // shared base 1d6=[3], crit-ext [3]; B to-hit d20=10 (hit), C to-hit d20=10 (hit).
    const r = resolved(resolve({ state, intent: blastAt(hexCell(0, 0, 0)), input: diceInputSource(scriptedDiceSource([3, 3, 10, 10])), effects: EFFECTS }));
    const b = fmFor(r, "B")!;
    const c = fmFor(r, "C")!;
    expect(b).toMatchObject({ op: "forced_move", from: hexCell(1, 0, -1), to: hexCell(2, 0, -2), distance: 1 }); // pushed EAST (away from center)
    expect(c).toMatchObject({ op: "forced_move", from: hexCell(-1, 0, 1), to: hexCell(-2, 0, 2), distance: 1 }); // pushed WEST (away from center)
    // The radial signature: opposite displacements from the SAME center — impossible from one attacker source.
    expect(b.to).not.toEqual(c.to);
  });

  test("byte-identical round-trip: the blast + its knockbacks self-invert", () => {
    const state = arena(
      mech("A", hexCell(6, -6, 0), [BLAST_KNOCKBACK]),
      mech("B", hexCell(1, 0, -1)),
      mech("C", hexCell(-1, 0, 1)),
    );
    const r = resolved(resolve({ state, intent: blastAt(hexCell(0, 0, 0)), input: diceInputSource(scriptedDiceSource([3, 3, 10, 10])), effects: EFFECTS }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.pos).toEqual(hexCell(2, 0, -2)); // moved outward
    expect(applied.state.combatants.C!.pos).toEqual(hexCell(-2, 0, 2));
    const back = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(back.state).toEqual(state); // byte-identical restore
  });
});

describe("away_from:\"site\" with no site → honest no-op", () => {
  test("a single-target (non-area) attack carries no site, so the site-push records to:null", () => {
    // Same weapon fired at a UNIT (not a cell) — single-target path, no area site threaded.
    const state = arena(mech("A", hexCell(0, 0, 0), [BLAST_KNOCKBACK]), mech("B", hexCell(1, 0, -1)));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_blast_knockback", accuracy: 0 };
    // A single-target attack still fans out as a Blast (the weapon has a Blast range), centered on B's cell.
    // So the site IS B's cell here — to keep this an honest no-site test, fire a Range-only weapon instead.
    void intent;
    const rangeOnly: WeaponProfile = { ...BLAST_KNOCKBACK, id: "mw_range_knockback", range: [{ kind: "range", val: 10 }] };
    const s2 = arena(mech("A", hexCell(0, 0, 0), [rangeOnly]), mech("B", hexCell(1, 0, -1)));
    const overlay: Record<string, OverlayEntry> = {
      mw_range_knockback: { id: "mw_range_knockback", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", dist: 1, target: "target", away_from: "site" }] }] },
    };
    const r = resolved(resolve({ state: s2, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_range_knockback", accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3])), effects: { overlay } }));
    const fm = fmFor(r, "B")!;
    expect(fm).toMatchObject({ op: "forced_move", target: "B", to: null, distance: 1 }); // no site → no-op
    expect(r.warnings.some((w) => w.includes("forced_move") && w.includes("no map answer"))).toBe(true);
  });
});
