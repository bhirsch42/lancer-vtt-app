/**
 * **Listeners come from state** (`event-engine-kernel` 5.2 and 5.3, `decisions/0212` items 4 and 5,
 * umbrella decision 0.5). There is no listener store: each event's listeners are gathered from the
 * loop's folded scratch, so a status a listener adds mid-action brings its own listeners to the
 * events after it, and undo, which restores the status, restores its listeners with it, the cleanup
 * trigger a duration carries included.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { listenersFor, parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { statusCleanupListeners, statusCleanupSteps } from "../effects/cleanupListeners";
import { diceInputSource, resolve, resolveLifecycleTrigger, type Resolved } from "../resolve";

const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function unit(id: string, x: number, opts: { base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {}): Combatant {
  const { base: over = {}, statuses = [] } = opts;
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, allegiance: "npc", weapons: [GUN], ...over },
    current: { hp: 20, heat: 0 },
    statuses,
    pos: squareCell(x, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const statusesOf = (steps: readonly ResolvedStep[]) => steps.flatMap((s) => (s.op === "status_add" ? [`${s.target}:${s.status}`] : []));

describe("a status added mid-action brings its listeners (5.2)", () => {
  // Declaring the attack marks the attacker; the mark carries an on-hit rider.
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    mark_on_declare: { id: "mark_on_declare", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_status", status: "Hunting Mark", target: "self" }] }] },
    "Hunting Mark": { id: "Hunting Mark", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Struck", target: "target" }] }] },
  };

  test("the mark the declared fire lands is a listener at the hit", () => {
    const state = arena(unit("A", 0, { base: { npcFeatureEffectIds: ["mark_on_declare"] } }), unit("B", 3));
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3])), effects: { overlay } }) as Resolved;
    expect(r.kind).toBe("resolved");
    expect(statusesOf(r.steps)).toEqual(["A:Hunting Mark", "B:Struck"]);
  });
});

describe("undo restores a status with its listeners, its cleanup trigger included (5.3)", () => {
  // A test-only status that carries a cleanup trigger: it removes itself at its carrier's turn start.
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    "Test Ward": { id: "Test Ward", effects: [{ kind: "triggered", on: "start_turn", name: "ward_cleanup", effect: [{ op: "remove_status", status: "Test Ward", target: "self" }] }] },
  };
  const warded = () => arena(unit("B", 0, { statuses: [{ name: "Test Ward", expiry: { kind: "until_removed" } }] }));
  const listenerNames = (state: EncounterState) =>
    listenersFor({ event: { kind: "family", family: "start_turn", subject: "B" }, state, overlay }).map((h) => h.effect.name);
  const turnStart = (state: EncounterState) => resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["B"], input: diceInputSource(scriptedDiceSource([])), overlay });

  test("apply the removal, then undo it: the status and its cleanup listener are back, and the cleanup fires", () => {
    const before = warded();
    expect(listenerNames(before)).toEqual(["ward_cleanup"]);

    const removed = unwrap(applyEncounter(before, { type: "apply_resolved", actorId: "gm", kind: "test", steps: [{ op: "status_remove", target: "B", status: "Test Ward", expiry: { kind: "until_removed" } }] }));
    expect(listenerNames(removed.state)).toEqual([]);
    expect(turnStart(removed.state)).toBeNull();

    const undone = unwrap(applyEncounter(removed.state, removed.inverse));
    expect(undone.state.combatants.B!.statuses.map((s) => s.name)).toEqual(["Test Ward"]);
    expect(listenerNames(undone.state)).toEqual(["ward_cleanup"]);
    expect(turnStart(undone.state)?.steps).toEqual([{ op: "status_remove", target: "B", status: "Test Ward", expiry: { kind: "until_removed" } }]);
  });
});

describe("undo restores a shipped status with its cleanup listener (event-engine-lifecycle 3.6): Concussion Missiles' Impaired", () => {
  const shipped = parseOverlayEntry(JSON.parse(readFileSync(join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar/overlay/mw_concussion_missiles.json"), "utf8")) as unknown);
  if (!shipped.success) throw new Error(shipped.error.message);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, mw_concussion_missiles: shipped.data };
  const MISSILES: WeaponProfile = { ...GUN, id: "mw_concussion_missiles", name: "Concussion Missiles" };
  /** B's next turn end: an ordinal after the one the hit stamped. */
  const bTurnEnd = (state: EncounterState) => ({ kind: "turn_end" as const, combatant: "B", turnOrdinal: state.activation.turnOrdinal + 1 });
  const impairedListeners = (state: EncounterState) => statusCleanupListeners(state).filter((l) => l.status.name === "Impaired" && l.matches(bTurnEnd(state)));

  test("the hit lands Impaired with its cleanup; the cleanup ends it; undo brings both back, and the cleanup ends it again", () => {
    const state = arena(unit("A", 0, { base: { weapons: [MISSILES] } }), unit("B", 3, { base: { saveTarget: 20 } }));
    // to-hit 10 hits Evasion 1; damage 3; Hull save 1 fails.
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MISSILES.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3, 1])), effects: { overlay } }) as Resolved;
    expect(r.kind).toBe("resolved");
    const hit = unwrap(applyEncounter(state, r.command)).state;
    expect(impairedListeners(hit)).toHaveLength(1);

    const cleanup = statusCleanupSteps(hit, bTurnEnd(hit));
    expect(cleanup.map((s) => `${s.target}:${s.status}`)).toEqual(["B:Impaired"]);
    const ended = unwrap(applyEncounter(hit, { type: "apply_resolved", actorId: "gm", kind: "status_expiry", steps: cleanup }));
    expect(impairedListeners(ended.state)).toEqual([]);

    const undone = unwrap(applyEncounter(ended.state, ended.inverse)).state;
    expect(undone.combatants.B!.statuses).toEqual(hit.combatants.B!.statuses);
    expect(impairedListeners(undone)).toHaveLength(1);
    expect(statusCleanupSteps(undone, bTurnEnd(undone))).toEqual(cleanup);
  });
});

describe("a stage nested over another base keeps the outer stage's fold (the foreman's Phase 5 review)", () => {
  // Three on-hit listeners in gather order: mark the target; force its save, which fires the
  // attacker's own `save` listener over the second listener's scratch; then a rider gated on the mark.
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    nest_chain: {
      id: "nest_chain",
      effects: [
        { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Marked", target: "target" }] },
        { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "force_save", stat: "hull", dc: 5, actor: "target" }] },
        { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, condition: { op: "has_status", who: "target", status: "Marked" }, effect: [{ op: "add_status", status: "Followed", target: "target" }] },
        { kind: "triggered", on: "save", match: { family: "save", phase: "declared" }, effect: [] },
      ],
    },
  };

  test("the rider after the nested save still reads the mark the first rider landed", () => {
    const state = arena(unit("A", 0, { base: { npcFeatureEffectIds: ["nest_chain"] } }), unit("B", 3));
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 3, 15])), effects: { overlay } }) as Resolved;
    expect(r.kind).toBe("resolved");
    expect(statusesOf(r.steps)).toEqual(["B:Marked", "B:Followed"]);
  });
});

describe("an area attack's later target reads what the earlier target's listeners landed", () => {
  // Every caught target's on-hit listener marks the attacker once; the second target's sees it already.
  const BLAST: WeaponProfile = { ...GUN, id: "w_blast", name: "Blast", range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] };
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    [BLAST.id]: { id: BLAST.id, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, condition: { op: "not", pred: { op: "has_status", who: "self", status: "Spotted" } }, effect: [{ op: "add_status", status: "Spotted", target: "self" }, { op: "add_status", status: "First", target: "target" }] }] },
  };

  test("only the first caught target gets the first-hit mark", () => {
    const state = arena(unit("A", 8, { base: { weapons: [BLAST] } }), unit("B", 0), unit("C", 1));
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "cell", cell: squareCell(0, 0) }, weapon: BLAST.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([3, 3, 10, 10])), effects: { overlay } }) as Resolved;
    expect(r.kind).toBe("resolved");
    expect(r.steps.filter((s) => s.op === "to_hit")).toHaveLength(2);
    expect(statusesOf(r.steps)).toEqual(["A:Spotted", "B:First"]);
  });
});
