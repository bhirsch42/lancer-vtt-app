/**
 * The `repair_object_group` atom, interpreter-level (ms_pattern_a_jericho_deployable_cover:
 * "Repairing the system restores both sections."). Proves it spends a Repair off the SAME
 * `REPAIR_CAP_RESOURCE` Stabilize's Patch reads/writes, and restores (un-`Destroyed` + heal
 * to max HP) every Destroyed member of a named object group — via a real `interpretEffect`
 * call against a synthetic overlay fixture, never a pack entry.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState, HpDeltaStep, ResourceDeltaStep, StatusRemoveStep } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell, REPAIR_CAP_RESOURCE } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { RepairObjectGroupAtom } from "./atoms";

const ACTOR = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, resources: Record<string, number> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, ...over },
    current: { hp: 10, heat: 0, resources },
    statuses: [],
  };
}

function objectSection(id: string, groupId: string, opts: { destroyed?: boolean; hp?: number } = {}): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1},
    current: { hp: opts.hp ?? (opts.destroyed ? 0 : 10) },
    statuses: opts.destroyed ? [{ name: "Destroyed", expiry: { kind: "scene" } }] : [],
    objectGroupId: groupId,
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

function ctx(state: EncounterState, self: string): EffectContext {
  return { state, actors: { self, attacker: self, target: self }, dice: scriptedDiceSource([]) };
}

const REPAIR: RepairObjectGroupAtom = { op: "repair_object_group", groupId: "cover" };

describe("repair_object_group — spend a Repair to restore a deployed group's Destroyed sections", () => {
  test("restores every Destroyed section (removes the marker + heals to max HP) and spends 1 Repair off the actor", () => {
    const state = arena(
      placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 3 }), squareCell(0, 0)),
      objectSection("A:cover:0", "A:cover", { destroyed: true }),
      objectSection("A:cover:1", "A:cover", { destroyed: false }), // still live — untouched
    );
    const r = interpretEffect([REPAIR], ctx(state, "A"));

    expect(r.steps).toContainEqual<ResourceDeltaStep>({ op: "resource_delta", target: "A", key: REPAIR_CAP_RESOURCE, delta: -1 });
    expect(r.steps).toContainEqual<StatusRemoveStep>({ op: "status_remove", target: "A:cover:0", status: "Destroyed" });
    expect(r.steps).toContainEqual<HpDeltaStep>({ op: "hp_delta", target: "A:cover:0", delta: 10 });
    // The still-live section is never touched (no status_remove/hp_delta targeting it).
    expect(r.steps.some((s) => (s.op === "status_remove" || s.op === "hp_delta") && s.target === "A:cover:1")).toBe(false);

    const applied = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: ACTOR, steps: r.steps, kind: "action" })).state;
    expect(applied.combatants["A:cover:0"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    expect(applied.combatants["A:cover:0"]!.current.hp).toBe(10);
    expect(applied.combatants.A!.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(2);
  });

  test("CONTROL: no Destroyed section in the group — an honest no-op, the Repair is NOT spent", () => {
    const state = arena(
      placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 3 }), squareCell(0, 0)),
      objectSection("A:cover:0", "A:cover", { destroyed: false }),
      objectSection("A:cover:1", "A:cover", { destroyed: false }),
    );
    const r = interpretEffect([REPAIR], ctx(state, "A"));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("nothing to repair"))).toBe(true);
  });

  test("CONTROL: no Repairs remaining — an honest no-op, nothing restored and nothing spent", () => {
    const state = arena(
      placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 0 }), squareCell(0, 0)),
      objectSection("A:cover:0", "A:cover", { destroyed: true }),
    );
    const r = interpretEffect([REPAIR], ctx(state, "A"));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("no Repairs remaining"))).toBe(true);
  });

  test("no live group at all — an honest no-op with a deferral warning", () => {
    const state = arena(placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 3 }), squareCell(0, 0)));
    const r = interpretEffect([REPAIR], ctx(state, "A"));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("nothing to repair"))).toBe(true);
  });

  test("`near` generalizes past self, and `cost` overrides the default 1-Repair spend", () => {
    const state = arena(
      placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 2 }), squareCell(0, 0)),
      placed(mech("B", {}, { [REPAIR_CAP_RESOURCE]: 5 }), squareCell(5, 5)),
      objectSection("B:cover:0", "B:cover", { destroyed: true }),
    );
    const atom: RepairObjectGroupAtom = { op: "repair_object_group", groupId: "cover", near: "target", cost: 2 };
    const c: EffectContext = { state, actors: { self: "A", attacker: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([atom], c);
    expect(r.steps).toContainEqual<ResourceDeltaStep>({ op: "resource_delta", target: "B", key: REPAIR_CAP_RESOURCE, delta: -2 });
    expect(r.steps).toContainEqual<StatusRemoveStep>({ op: "status_remove", target: "B:cover:0", status: "Destroyed" });
  });

  test("an unresolvable `near` actor records an honest no-op with a warning", () => {
    const state = arena(placed(mech("A", {}, { [REPAIR_CAP_RESOURCE]: 3 }), squareCell(0, 0)));
    const atom: RepairObjectGroupAtom = { op: "repair_object_group", groupId: "cover", near: "target" };
    // `target` resolves to nobody — `ctx.actors.target` left unset.
    const c: EffectContext = { state, actors: { self: "A", attacker: "A" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([atom], c);
    expect(r.steps).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});
