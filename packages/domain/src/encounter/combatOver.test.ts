import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { hexCell, isCombatOver, type Combatant, type EncounterState } from "./types";
import type { EncounterCommand } from "./commands";
import { COMBAT_OVER_REASON } from "./combatOver";

const GM = "gm";
const AT = "2026-10-04T20:00:00.000Z";

function unit(id: string, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function apply(s: EncounterState, cmd: EncounterCommand) {
  return applyEncounter(s, cmd);
}

/** A live fight: one lancer mid-turn and one hostile placed on the map. */
function liveFight(): EncounterState {
  let s = emptyEncounter("e1", "Hangar", "2d-hex");
  s = unwrap(apply(s, { type: "add_combatant", actorId: GM, combatant: unit("a", "pc") })).state;
  s = unwrap(apply(s, { type: "add_combatant", actorId: GM, combatant: unit("b", "npc") })).state;
  s = unwrap(apply(s, { type: "place_token", actorId: GM, combatantId: "b", to: hexCell(2, 0) })).state;
  return s;
}

describe("end_combat — the fight-over marker", () => {
  test("stamps combatEndedAt and leaves the map, wear and activation as they stood", () => {
    const before = liveFight();
    const r = unwrap(apply(before, { type: "end_combat", actorId: GM, at: AT }));
    expect(r.state.combatEndedAt).toBe(AT);
    expect(isCombatOver(r.state)).toBe(true);
    expect(isCombatOver(before)).toBe(false);
    const { combatEndedAt: _, ...rest } = r.state;
    expect(rest).toEqual(before);
  });

  test("its inverse un-ends; the inverse's inverse ends again with the same stamp", () => {
    const before = liveFight();
    const ended = unwrap(apply(before, { type: "end_combat", actorId: GM, at: AT }));
    expect(ended.inverse).toEqual({ type: "reopen_combat", actorId: GM });
    const reopened = unwrap(apply(ended.state, ended.inverse));
    expect(reopened.state).toEqual(before);
    expect(reopened.inverse).toEqual({ type: "end_combat", actorId: GM, at: AT });
  });

  test("ending twice and reopening a live fight are refused", () => {
    const ended = unwrap(apply(liveFight(), { type: "end_combat", actorId: GM, at: AT })).state;
    expect(apply(ended, { type: "end_combat", actorId: GM, at: AT }).ok).toBe(false);
    expect(apply(liveFight(), { type: "reopen_combat", actorId: GM }).ok).toBe(false);
  });

  test("after the end, turn and action-economy commands are refused with the combat-over reason", () => {
    const ended = unwrap(apply(liveFight(), { type: "end_combat", actorId: GM, at: AT })).state;
    const refused: EncounterCommand[] = [
      { type: "activate_unit", actorId: GM, combatantId: "a" },
      { type: "end_round", actorId: GM },
      { type: "spend_action", actorId: GM, points: 1 },
      { type: "grant_move", actorId: GM, combatantId: "a", cells: 2 },
    ];
    for (const cmd of refused) {
      const r = apply(ended, cmd);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.message).toBe(`${cmd.type}: ${COMBAT_OVER_REASON}`);
    }
    // The same activate is legal while the fight is live.
    expect(apply(liveFight(), refused[0]!).ok).toBe(true);
  });

  test("after the end, the GM's wrap-up edits still apply", () => {
    const ended = unwrap(apply(liveFight(), { type: "end_combat", actorId: GM, at: AT })).state;
    const hp = unwrap(apply(ended, { type: "set_hp", actorId: GM, combatantId: "a", hp: 4 })).state;
    expect(hp.combatants.a!.current.hp).toBe(4);
    const moved = unwrap(apply(hp, { type: "place_token", actorId: GM, combatantId: "b", to: hexCell(3, 0) })).state;
    expect(moved.combatants.b!.pos).toEqual(hexCell(3, 0));
    const status = unwrap(apply(moved, { type: "apply_status", actorId: GM, combatantId: "a", status: "Prone", expiry: { kind: "until_removed" } }));
    expect(status.state.combatants.a!.statuses.map((s) => s.name)).toEqual(["Prone"]);
  });

  test("undoing the end resumes the fight: the refused activate applies again", () => {
    const ended = unwrap(apply(liveFight(), { type: "end_combat", actorId: GM, at: AT }));
    const resumed = unwrap(apply(ended.state, ended.inverse)).state;
    expect(apply(resumed, { type: "activate_unit", actorId: GM, combatantId: "a" }).ok).toBe(true);
  });
});
