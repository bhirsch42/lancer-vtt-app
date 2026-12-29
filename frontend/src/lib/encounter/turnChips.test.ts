/**
 * Unit tests for {@link turnRailLabel}, the round header's per-side activation counter. The
 * load-bearing assertions: it counts activations (an ELITE owes two), and a wreck object in
 * `state.order` never moves it.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  hexCell,
  emptyEncounter,
  applyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { turnRailLabel } from "./turnChips";

function combatant(id: string, kind: Combatant["kind"], pos: Cell | null = hexCell(0, 0)): Combatant {
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 10, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1,
      ...(kind === "mech" ? { maxHeat: 6 } : {}),
      maxStructure: kind === "mech" ? 4 : undefined, maxStress: kind === "mech" ? 4 : undefined,
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
    },
    current: { hp: 10, ...(kind === "mech" ? { heat: 0 } : {}) },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("turnRailLabel — the {used}/{used+remaining+inProgress} rail counter (activation-count-readouts Phase 1, R2/R4)", () => {
  /** Switch the active side to NPC (mirrors `reducer.test.ts`'s `openNpcSide`) — a fresh
   * `emptyEncounter` opens on `"pc"`, and these tests drive an NPC-side-only fight. */
  function openNpcSide(s: EncounterState): EncounterState {
    return unwrap(
      applyEncounter(s, { type: "set_activation", actorId: "gm", activation: { ...s.activation, activeSide: "npc" } }),
    ).state;
  }

  test("the Elite sequence as rail strings: 0/2 -> 0/2 -> 1/2 -> 1/2 -> 2/2", () => {
    const elite = combatant("E", "npc");
    elite.base.extraActivations = 1;
    let state = openNpcSide(arena(elite));
    expect(turnRailLabel(state, "npc")).toBe("0/2"); // fresh

    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "E" })).state;
    expect(turnRailLabel(state, "npc")).toBe("0/2"); // mid first turn

    state = unwrap(applyEncounter(state, { type: "end_turn", actorId: "gm", combatantId: "E" })).state;
    expect(turnRailLabel(state, "npc")).toBe("1/2"); // partial end_turn, one activation owed

    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "E" })).state;
    expect(turnRailLabel(state, "npc")).toBe("1/2"); // mid second turn

    state = unwrap(applyEncounter(state, { type: "end_turn", actorId: "gm", combatantId: "E" })).state;
    expect(turnRailLabel(state, "npc")).toBe("2/2"); // final end_turn, round-complete for this side
  });

  test("a Destroyed hostile that never acted drops the HOSTILES denominator: 0/2 (two live NPCs) -> kill one before it acts -> 0/1", () => {
    let state = arena(combatant("N1", "npc"), combatant("N2", "npc"));
    expect(turnRailLabel(state, "npc")).toBe("0/2");

    state = unwrap(applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "N1", status: "Destroyed" })).state;
    expect(turnRailLabel(state, "npc")).toBe("0/1");
  });

  test("a wreck object does not move the count", () => {
    const state = arena(combatant("N", "npc"), combatant("N:wreck", "object"));
    expect(turnRailLabel(state, "npc")).toBe("0/1");
  });
});
