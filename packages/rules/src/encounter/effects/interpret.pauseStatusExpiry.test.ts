/**
 * `pause_status_expiry` (ms_stay_of_execution: "any active effects on your target are
 * frozen in time"). The atom, interpreter-level: proves it emits a `status_suspend_set`
 * step suspending/resuming a named live status instance — via a real `interpretEffect`
 * call against a synthetic overlay fixture, never a pack entry.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState, StatusSuspendSetStep } from "@lancer-vtt/domain";
import { applyEncounter, applyResolved, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { PauseStatusExpiryAtom } from "./atoms";

const ACTOR = "gm";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

function ctx(state: EncounterState, self: string, target = self): EffectContext {
  return { state, actors: { self, attacker: self, target }, dice: scriptedDiceSource([]) };
}

describe("pause_status_expiry — suspend/resume a status instance's expiry timer", () => {
  test("suspends a live instance (omitted `suspended` defaults to true)", () => {
    const state = arena(placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]), squareCell(0, 0)));
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired", target: "target" };
    const r = interpretEffect([atom], ctx(state, "A", "B"));
    expect(r.steps).toEqual<StatusSuspendSetStep[]>([
      { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false },
    ]);

    const applied = applyResolved(state, r.steps);
    expect(applied.combatants.B!.statuses[0]!.suspended).toBe(true);
  });

  test("explicit `suspended: false` resumes an already-suspended instance", () => {
    const state = arena(
      placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A", suspended: true }]), squareCell(0, 0)),
    );
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired", target: "target", suspended: false };
    const r = interpretEffect([atom], ctx(state, "A", "B"));
    expect(r.steps).toEqual<StatusSuspendSetStep[]>([
      { op: "status_suspend_set", target: "B", status: "Impaired", suspended: false, prev: true },
    ]);

    const applied = applyResolved(state, r.steps);
    expect(applied.combatants.B!.statuses[0]!.suspended).toBeUndefined();
  });

  test("no live instance of the named status is an honest no-op — nothing to freeze/thaw", () => {
    const state = arena(placed(mech("B", []), squareCell(0, 0)));
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired", target: "target" };
    const r = interpretEffect([atom], ctx(state, "A", "B"));
    expect(r.steps).toEqual([]);
  });

  test("already in the requested state is idempotent — no duplicate/no-op step emitted", () => {
    const state = arena(
      placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, suspended: true }]), squareCell(0, 0)),
    );
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired", target: "target" }; // default suspend:true
    const r = interpretEffect([atom], ctx(state, "A", "B"));
    expect(r.steps).toEqual([]);
  });

  test("defaults `target` to the resolution's default target, mirroring `add_status`/`remove_status`", () => {
    const state = arena(placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } }]), squareCell(0, 0)));
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired" }; // no `target` authored
    const r = interpretEffect([atom], ctx(state, "A", "B")); // ctx.actors.target === "B"
    expect(r.steps).toEqual<StatusSuspendSetStep[]>([
      { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false },
    ]);
  });

  test("an unresolvable target records an honest no-op (no crash)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const atom: PauseStatusExpiryAtom = { op: "pause_status_expiry", status: "Impaired", target: "target" };
    // `target` resolves to nobody — `ctx.actors.target` left unset.
    const c: EffectContext = { state, actors: { self: "A", attacker: "A" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([atom], c);
    expect(r.steps).toEqual([]);
  });
});
