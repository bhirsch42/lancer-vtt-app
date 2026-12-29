/**
 * A mine's detonation clauses (`ll1-features` 5.1): `deploy_mine`'s `on_fail`/`on_pass`, run per
 * caught character after its save, and the single-target detonation that catches one picked
 * character within the mine's radius. The mines are deployed through the real `deploy_mine` atom
 * with an activating entry, so the clauses are read back off the overlay entry the mine's
 * `deployedFrom` names, as they are at the table.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState, SpawnObjectStep, StatusAddStep } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import { interpretEffect } from "./effects/interpret";
import { loadOverlay, type LoadedOverlay } from "./effects/loader";
import { SEED_ENTRIES } from "./effects/seedEntries";
import { lintEntryLocal } from "./effects/lint";
import type { DeployMineAtom, OverlayEntry } from "./effects/atoms";
import { NeedsDecisionSignal } from "./effects/choices";
import { mineTargetPromptId, resolveMineDetonation } from "./mine";

const ENTRY = "test_clause_mine";

function unit(id: string, x: number, opts: { systems?: number; side?: "pc" | "npc" } = {}): Combatant {
  const { systems = 0, side = "npc" } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: side, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 12, systems },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const immobilized = { op: "add_status", status: "Immobilized", target: "target", until: { kind: "turn", edge: "end", who: "target" } } as const;
const impaired = { op: "add_status", status: "Impaired", target: "target" } as const;

const MESMER: DeployMineAtom = { op: "deploy_mine", name: "Clause Mine", groupId: "clause_mine", burstRadius: 2, saveAxis: "systems", on_fail: [immobilized], on_pass: [impaired] };

function overlayWith(atom: DeployMineAtom): LoadedOverlay {
  const entry: OverlayEntry = { id: ENTRY, effects: [{ kind: "action", activation: "quick", effect: [atom] }] };
  return loadOverlay([...SEED_ENTRIES, entry]);
}

/** Deploy `atom` from A at (1,0) through the real atom, with the entry as the activating one. */
function deploy(state: EncounterState, atom: DeployMineAtom): { state: EncounterState; mineId: string } {
  const r = interpretEffect([atom], { state, actors: { self: "A" }, dice: scriptedDiceSource([]), defaultSaveDc: 12, sites: [squareCell(1, 0)], activatingEntry: ENTRY });
  const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
  expect(spawned).toHaveLength(1);
  const next = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "test" })).state;
  return { state: next, mineId: spawned[0]!.combatant.id };
}

/** The deployer walks off after placing its mine. */
function relocate(r: { state: EncounterState; mineId: string }, to: ReturnType<typeof squareCell>): { state: EncounterState; mineId: string } {
  return { ...r, state: unwrap(applyEncounter(r.state, { type: "place_token", actorId: "gm", combatantId: "A", to })).state };
}

const statusAdds = (steps: readonly { op: string }[]): StatusAddStep[] => steps.filter((s): s is StatusAddStep => s.op === "status_add");

describe("deploy_mine on_fail / on_pass — run per caught character after its save", () => {
  test("a failed save runs on_fail on that character, a pass runs on_pass, a character outside the burst nothing", () => {
    // A deploys at (0,0); the mine sits at (1,0). FAIL at (2,0) and PASS at (3,0) are within Burst 2; FAR at (6,0) is not.
    const start = arena(unit("A", 0, { systems: 0, side: "pc" }), unit("FAIL", 2, { systems: 0 }), unit("PASS", 3, { systems: 20 }), unit("FAR", 6, { systems: 0 }));
    const { state, mineId } = relocate(deploy(start, MESMER), squareCell(0, 5));
    expect(state.combatants[mineId]!.mineProfile).toMatchObject({ clauses: true, saveAxis: "systems", saveDc: 12 });
    // Saves in id order: FAIL rolls 1 (fails DC 12), PASS rolls 1 + 20 (passes).
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([1, 1]), overlay: overlayWith(MESMER) });
    const adds = statusAdds(r.steps).map((s) => [s.target, s.status]);
    expect(adds).toEqual([
      ["FAIL", "Immobilized"],
      ["PASS", "Impaired"],
    ]);
    expect(statusAdds(r.steps)[0]!.source).toBe("A"); // self is the deployer
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false); // damageless: no damage arm at all
  });

  test("a mine with no save auto-hits, so on_fail runs for everyone it catches", () => {
    const atom: DeployMineAtom = { op: "deploy_mine", name: "Clause Mine", groupId: "clause_mine", burstRadius: 2, on_fail: [immobilized] };
    const start = arena(unit("A", 0, { systems: 0, side: "pc" }), unit("B", 2, { systems: 20 }));
    const { state, mineId } = deploy(start, atom);
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([]), overlay: overlayWith(atom) });
    expect(statusAdds(r.steps).map((s) => s.target)).toEqual(["A", "B"]); // the deployer is caught too
  });

  test("damage and clauses share the one save: a fail takes full damage and on_fail", () => {
    const atom: DeployMineAtom = { ...MESMER, damage: 4, damageType: "explosive" };
    const start = arena(unit("A", 0, { systems: 0, side: "pc" }), unit("B", 2, { systems: 0 }));
    const { state, mineId } = relocate(deploy(start, atom), squareCell(0, 5));
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([1]), overlay: overlayWith(atom) });
    const after = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "mine_detonation" })).state;
    expect(after.combatants.B!.current.hp).toBe(6);
    expect(after.combatants.B!.statuses.map((s) => s.name)).toContain("Immobilized");
    expect(r.steps.filter((s) => s.op === "save")).toHaveLength(1);
  });

  test("CONTROL — the entry out of the overlay runs no clauses (the mine freezes only the flag)", () => {
    const start = arena(unit("A", 0, { systems: 0, side: "pc" }), unit("B", 2, { systems: 0 }));
    const { state, mineId } = deploy(start, MESMER);
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([1, 1]) });
    expect(statusAdds(r.steps)).toHaveLength(0);
  });

  test("lint: `target` inside a deploy_mine's clauses is the caught character, not flagged as aliased", () => {
    // A `start_turn` clause binds `target` to the carrier, so an unrebound `target` would be flagged there.
    const entry: OverlayEntry = { id: ENTRY, effects: [{ kind: "triggered", on: "start_turn", effect: [MESMER, impaired] }] };
    expect(lintEntryLocal(entry).filter((f) => f.rule === "target-aliased").map((f) => f.locator)).toEqual(["effect[1].target"]);
  });
});

describe("deploy_mine count — several mines off one atom", () => {
  test("each mine of a multi-mine atom finds its clauses, by its `${deployer}:${groupId}:${i}` id", () => {
    const atom: DeployMineAtom = { op: "deploy_mine", name: "Pair", groupId: "pair", count: 2, placement: { within: 6 }, burstRadius: 1, on_fail: [immobilized] };
    const state = arena(unit("A", 0, { side: "pc" }), unit("B", 4), unit("C", 7));
    const r = interpretEffect([atom], { state, actors: { self: "A" }, dice: scriptedDiceSource([]), sites: [squareCell(3, 0), squareCell(6, 0)], activatingEntry: ENTRY });
    const ids = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object").map((s) => s.combatant.id);
    expect(ids).toEqual(["A:pair:0", "A:pair:1"]);
    const placed = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "test" })).state;
    const second = resolveMineDetonation({ state: placed, mineId: "A:pair:1", dice: scriptedDiceSource([]), overlay: overlayWith(atom) });
    expect(statusAdds(second.steps).map((s) => s.target)).toEqual(["C"]);
  });
});

describe("deploy_mine single_target — one picked character within the radius", () => {
  const GROUND: DeployMineAtom = { op: "deploy_mine", name: "Pick Mine", groupId: "pick_mine", burstRadius: 5, single_target: true, trigger: "remote", saveAxis: "hull", on_fail: [immobilized] };
  const setup = () => {
    const start = arena(unit("A", 0, { systems: 0, side: "pc" }), unit("B", 3, { systems: 0 }), unit("C", 4, { systems: 0 }), unit("FAR", 9, { systems: 0 }));
    return relocate(deploy(start, GROUND), squareCell(0, 9));
  };

  test("interactive and unanswered: halts on a combatant pick among the characters in range", () => {
    const { state, mineId } = setup();
    let sig: unknown;
    try {
      resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([]), overlay: overlayWith(GROUND), interactive: true });
    } catch (e) {
      sig = e;
    }
    expect(sig).toBeInstanceOf(NeedsDecisionSignal);
    const s = sig as NeedsDecisionSignal;
    expect(s.promptId).toBe(mineTargetPromptId(mineId));
    expect(s.answerKind).toBe("combatant");
    expect(s.options.map((o) => o.id)).toEqual(["B", "C"]);
  });

  test("answered: only the picked character saves and takes the clause", () => {
    const { state, mineId } = setup();
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([1]), overlay: overlayWith(GROUND), interactive: true, choices: { [mineTargetPromptId(mineId)]: "C" } });
    expect(r.steps.filter((s) => s.op === "save")).toHaveLength(1);
    expect(statusAdds(r.steps).map((s) => s.target)).toEqual(["C"]);
  });

  test("non-interactive: takes the first candidate and says so", () => {
    const { state, mineId } = setup();
    const r = resolveMineDetonation({ state, mineId, dice: scriptedDiceSource([1]), overlay: overlayWith(GROUND) });
    expect(statusAdds(r.steps).map((s) => s.target)).toEqual(["B"]);
    expect(r.warnings.some((w) => w.includes("unanswered"))).toBe(true);
  });
});

describe("Grounded (the Bouncing Mine's can't-fly) and forced_move toward the site", () => {
  const grounded = { name: "Grounded", expiry: { kind: "until_removed" as const } };

  test("a flight walk (`as: \"flying\"`) goes on foot while Grounded: a hostile in the way stops it", () => {
    // A at (0,0) walks toward T at (4,0); a hostile H stands at (2,0). Flying passes over H; on foot A stops behind it.
    const walk = (a: Combatant) => {
      const state = arena(a, unit("H", 2), unit("T", 4));
      const r = interpretEffect([{ op: "move_self_toward_target", dist: 3, as: "flying" }], { state, actors: { self: "A", target: "T" }, dice: scriptedDiceSource([]) });
      return { to: r.steps.find((s) => s.op === "forced_move")?.to, warnings: r.warnings };
    };
    expect(walk(unit("A", 0, { side: "pc" })).to).toEqual(squareCell(3, 0));
    const onFoot = walk({ ...unit("A", 0, { side: "pc" }), statuses: [grounded] });
    expect(onFoot.to).toEqual(squareCell(1, 0));
    expect(onFoot.warnings.some((w) => w.includes("GROUNDED"))).toBe(true);
  });

  test("forced_move toward \"site\" pulls toward the recorded area center", () => {
    const state = arena(unit("A", 0, { side: "pc" }), unit("B", 5));
    const r = interpretEffect([{ op: "forced_move", target: "target", dist: 2, toward: "site" }], { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), site: squareCell(1, 0) });
    expect(r.steps.find((s) => s.op === "forced_move")?.to).toEqual(squareCell(3, 0));
  });
});
