/**
 * Disengage rules-core tests — the pure,
 * deterministic floor for the Full action's step builder. No server, no dice — asserts the
 * status-flip step directly off `disengageSteps`.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  DISENGAGED_STATUS,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { disengageSteps } from "./disengage";

type UnitArgs = { id: string; kind?: Combatant["kind"]; pos: Cell | null; disengaged?: boolean };
function unit(args: UnitArgs): Combatant {
  const { id, kind = "mech", pos, disengaged = false } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    },
    current: { hp: 10, heat: 0 },
    statuses: disengaged ? [{ name: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, source: id }] : [],
    pos,
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("disengageSteps (Phase 3 — the Full action's single grounded step)", () => {
  test("lands Disengaged with target_next_turn_end expiry, sourced to the actor itself", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) })]);
    const steps = disengageSteps(s, "H");
    expect(steps).toEqual([{ op: "status_add", target: "H", status: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, source: "H" }]);
  });

  test("idempotent: an actor already Disengaged yields zero steps (no re-charge, no re-broadcast)", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0), disengaged: true })]);
    expect(disengageSteps(s, "H")).toEqual([]);
  });

  test("a non-existent actor yields zero steps (defensive — the room resolves actor identity before calling this)", () => {
    const s = arena([unit({ id: "H", pos: squareCell(0, 0) })]);
    expect(disengageSteps(s, "ghost")).toEqual([]);
  });

  test("works identically for an NPC combatant (no PC/NPC branching in the step builder)", () => {
    const s = arena([unit({ id: "N", kind: "npc", pos: squareCell(0, 0) })]);
    const steps = disengageSteps(s, "N");
    expect(steps).toEqual([{ op: "status_add", target: "N", status: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, source: "N" }]);
  });
});
