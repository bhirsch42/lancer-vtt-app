/**
 * The **`for_each` area iterator** — the interpreter control-flow atom that enumerates once
 * and runs an atom body per target through the per-target path.
 *
 * Proves: (1) the body runs per enumerated target with `target` rebound, emitting the
 * ordinary grounded steps per target (the atom itself vanishes — control flow); (2) the
 * HEX Charges shape (force_save → on_fail full / on_pass half 1d6 explosive) consumes the
 * recorded dice stream **in id-order** (the determinism proof) — a re-run reproduces it
 * bit-for-bit; (3) `extra_damage` dice + `half` (rounded up); (4) a `site`-origin for_each
 * with no recorded site enumerates nothing (honest); (5) grid-agnostic (hex + square).
 */

import { describe, expect, test } from "bun:test";
import {
  hexCell,
  squareCell,
  emptyEncounter,
  type Cell,
  type Combatant,
  type CombatantKind,
  type EncounterState,
} from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { ForEachAtom } from "./atoms";

function actor(id: string, pos: Cell | null, kind: CombatantKind = "mech"): Combatant {
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(grid: "2d-hex" | "2d-square", ...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", grid);
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

function ctx(state: EncounterState, dice: number[], extra?: Partial<EffectContext>): EffectContext {
  return { state, actors: { self: "A", attacker: "A", target: undefined }, dice: scriptedDiceSource(dice), defaultSaveDc: 16, ...extra };
}

/** The HEX Charges body: Blast 1 over enemies → AGILITY save → full / half 1d6 explosive. */
const HEX_BODY: ForEachAtom = {
  op: "for_each",
  in: { shape: "disk", size: 1, origin: "site", select: "enemy" },
  as: "target",
  effect: [
    {
      op: "force_save",
      stat: "agility",
      on_fail: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "explosive", target: "target" }],
      on_pass: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "explosive", half: true, target: "target" }],
    },
  ],
};

describe("for_each — per-target body + id-order draw stream (HEX Charges)", () => {
  // Two enemies E1, E2 within Blast 1 of the site (id-sorted: E1 then E2).
  const state = () =>
    arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("E1", hexCell(1, 0, -1), "npc"), actor("E2", hexCell(0, 1, -1), "npc"));

  // Stream in id-order: E1 save d20=1 (FAIL → full 1d6=6), E2 save d20=20 (PASS → half 1d6=6→3).
  const DICE = [1, 6, 20, 6];

  test("runs the body per enumerated target; the for_each atom emits no step of its own", () => {
    const r = interpretEffect([HEX_BODY], ctx(state(), DICE, { site: hexCell(0, 0, 0) }));
    // Steps: save(E1) + damage(E1) + hp_delta(E1) + save(E2) + damage(E2) + hp_delta(E2).
    expect(r.steps.map((s) => s.op)).toEqual(["save", "damage", "hp_delta", "save", "damage", "hp_delta"]);
    const saves = r.steps.filter((s) => s.op === "save");
    expect(saves.map((s: any) => [s.actor, s.result])).toEqual([["E1", "fail"], ["E2", "pass"]]);
  });

  test("on_fail deals the full roll, on_pass deals half (rounded up), in id-order", () => {
    const r = interpretEffect([HEX_BODY], ctx(state(), DICE, { site: hexCell(0, 0, 0) }));
    const dmg = r.steps.filter((s) => s.op === "damage") as any[];
    expect(dmg.map((d) => [d.dtype, d.final])).toEqual([["explosive", 6], ["explosive", 3]]); // E1 full 6, E2 half ceil(3)
    const hp = r.steps.filter((s) => s.op === "hp_delta") as any[];
    expect(hp.map((h) => [h.target, h.delta])).toEqual([["E1", -6], ["E2", -3]]);
  });

  test("determinism: a re-run with the same recorded stream reproduces the steps bit-for-bit", () => {
    const a = interpretEffect([HEX_BODY], ctx(state(), DICE, { site: hexCell(0, 0, 0) }));
    const b = interpretEffect([HEX_BODY], ctx(state(), DICE, { site: hexCell(0, 0, 0) }));
    expect(b.steps).toEqual(a.steps);
  });

  test("a site-origin for_each with NO recorded site enumerates nothing (honest warning)", () => {
    const r = interpretEffect([HEX_BODY], ctx(state(), [])); // no site on the context
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("origin"))).toBe(true);
  });
});

describe("for_each — Smoke Charges (status-blanket, no roll) + grid-agnostic", () => {
  const SMOKE_BODY: ForEachAtom = {
    op: "for_each",
    in: { shape: "disk", size: 2, origin: "site", select: "character_or_object" },
    as: "target",
    effect: [{ op: "add_status", status: "Soft Cover", until: { kind: "turn", edge: "end", who: "source" }, target: "target" }],
  };

  test("applies a durational status per covered character and object", () => {
    const s = arena("2d-hex", actor("A", hexCell(0, 0, 0)), actor("B", hexCell(2, 0, -2), "npc"), actor("OBJ", hexCell(0, 1, -1), "object"));
    const r = interpretEffect([SMOKE_BODY], ctx(s, [], { site: hexCell(0, 0, 0) }));
    const adds = r.steps.filter((st) => st.op === "status_add") as any[];
    expect(adds.map((st) => [st.target, st.status, st.expiry])).toEqual([
      ["A", "Soft Cover", { kind: "turn", edge: "end", who: "source" }],
      ["B", "Soft Cover", { kind: "turn", edge: "end", who: "source" }],
      ["OBJ", "Soft Cover", { kind: "turn", edge: "end", who: "source" }],
    ]);
    // source_next_turn_end requires the source stamped — it's the activator (self = A).
    expect(adds.every((st) => st.source === "A")).toBe(true);
    expect(r.warnings.some((w) => w.includes("objects"))).toBe(false);
  });

  test("the SAME Smoke for_each runs on a square encounter (grid-agnostic)", () => {
    const sq = arena("2d-square", actor("A", squareCell(0, 0)), actor("B", squareCell(2, 0), "npc"));
    const r = interpretEffect([SMOKE_BODY], ctx(sq, [], { site: squareCell(0, 0) }));
    const adds = r.steps.filter((st) => st.op === "status_add") as any[];
    expect(adds.map((st) => st.target)).toEqual(["A", "B"]);
  });
});
