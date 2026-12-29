/**
 * The `deploy_object` atom, interpreter-level (ms_pattern_a_jericho_deployable_cover's
 * shape). Proves it wires content onto the EXISTING `spawnObjectGroup` helper via a real
 * `interpretEffect` call against a synthetic overlay fixture — never a pack entry.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState, SpawnObjectStep } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { deployObjectSitePromptId, interpretEffect, NeedsDecisionSignal, promptingChoices, type EffectContext } from "./interpret";
import type { DeployObjectAtom } from "./atoms";
import type { Cell } from "@lancer-vtt/domain";

const ACTOR = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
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

function ctx(state: EncounterState, self: string, sites?: Cell[]): EffectContext {
  return { state, actors: { self, attacker: self, target: self }, dice: scriptedDiceSource([]), ...(sites ? { sites } : {}) };
}

const JERICHO: DeployObjectAtom = {
  op: "deploy_object",
  name: "Jericho Cover",
  sectionCount: 2,
  kind: "object",
  armor: 0,
  objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
  groupId: "jericho",
};

function spawnSteps(r: ReturnType<typeof interpretEffect>): SpawnObjectStep[] {
  return r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
}

describe("deploy_object — content-driven deploy onto the existing spawnObjectGroup helper", () => {
  test("mints sectionCount sections via spawnObjectGroup, placed at the PICKED cells (adjacent to self AND to each other)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([JERICHO], ctx(state, "A", [squareCell(1, 0), squareCell(1, 1)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(2);
    // Both sections carry the authored profile — wired straight through to `spawnObjectGroup`'s args.
    for (const s of spawned) {
      expect(s.combatant.kind).toBe("object");
      expect(s.combatant.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
      expect(s.combatant.pos).not.toBeNull();
    }
    // Deterministic, id-collision-free ids (`wreckIdFor`-style, no `crypto.randomUUID`).
    expect(spawned.map((s) => s.combatant.id).sort()).toEqual(["A:jericho:0", "A:jericho:1"]);
    // Each section is footprint-adjacent to the anchor (A at (0,0)) — Chebyshev distance 1.
    for (const s of spawned) {
      const p = s.combatant.pos as { grid: "square"; x: number; y: number };
      expect(Math.max(Math.abs(p.x - 0), Math.abs(p.y - 0))).toBe(1);
    }
    // And the two sections are mutually adjacent to each other too (RAW: "adjacent to you and to each other").
    const [p0, p1] = spawned.map((s) => s.combatant.pos as { x: number; y: number });
    expect(Math.max(Math.abs(p0!.x - p1!.x), Math.abs(p0!.y - p1!.y))).toBe(1);
  });

  test("idempotent — a second activation while the first group is still live (not recalled) is a silent no-op", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const sites = [squareCell(1, 0), squareCell(1, 1)];
    const first = interpretEffect([JERICHO], ctx(state, "A", sites));
    let s2 = state;
    for (const step of spawnSteps(first)) {
      s2 = unwrap(applyEncounter(s2, { type: "add_combatant", actorId: ACTOR, combatant: step.combatant })).state;
    }
    const second = interpretEffect([JERICHO], ctx(s2, "A", sites));
    expect(second.steps).toEqual([]);
  });

  // With placement player-picked there is no chain search to exhaust, only a wall over
  // whatever cells the player supplied. So "the board is too crowded to deploy" is
  // expressed as a picked SITE that turns out illegal (occupied) once it reaches the wall.
  test("a picked site that's occupied — an honest no-op with a deferral warning, never a partial/off-RAW placement", () => {
    // Surround A with mechs on all 8 neighboring cells — no free space left to deploy into.
    const neighbors = [
      [-1, -1], [0, -1], [1, -1],
      [-1, 0], [1, 0],
      [-1, 1], [0, 1], [1, 1],
    ];
    const blockers = neighbors.map(([dx, dy], i) => placed(mech(`B${i}`), squareCell(dx!, dy!)));
    const state = arena(placed(mech("A"), squareCell(0, 0)), ...blockers);
    // Both picked cells are occupied by blockers — the wall must reject rather than spawn.
    const r = interpretEffect([JERICHO], ctx(state, "A", [squareCell(1, 0), squareCell(1, 1)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_object") && w.includes("legal placement"))).toBe(true);
  });

  test("missing `ctx.sites` — an honest no-op with a deferral warning, never a partial/off-RAW placement", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const r = interpretEffect([JERICHO], ctx(state, "A")); // no sites supplied at all
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_object") && w.includes("picked site"))).toBe(true);
  });

  test("wrong-length `ctx.sites` (present, not missing — just not `sectionCount` cells) — an honest no-op with a deferral warning", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    // JERICHO wants 2 sections; supply only 1 legal, adjacent cell.
    const r = interpretEffect([JERICHO], ctx(state, "A", [squareCell(1, 0)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.some((w) => w.includes("deploy_object") && w.includes("expected 2 picked site"))).toBe(true);
  });

  test("an unplaced `near` combatant records an honest no-op with a warning", () => {
    const state = arena(mech("A")); // never placed — pos stays null
    const r = interpretEffect([JERICHO], ctx(state, "A"));
    expect(r.steps).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  test("parameterized deploy stats (LL0 DSL Primitives V, P4) — a per-call size/evasion/edef override produces ms_turret_drones' RAW Size 0.5 / 5 HP / 10 Evasion / 10 Edef", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    const atom: DeployObjectAtom = {
      op: "deploy_object",
      name: "Turret Drone",
      sectionCount: 1,
      kind: "object",
      size: 0.5,
      evasion: 10,
      edef: 10,
      groupId: "turret",
    };
    const r = interpretEffect([atom], ctx(state, "A", [squareCell(1, 0)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(1);
    const base = spawned[0]!.combatant.base;
    expect(base.size).toBe(0.5);
    expect(base.maxHp).toBe(5); // 10 * size, correct by construction off the overridden size
    expect(base.evasion).toBe(10);
    expect(base.edef).toBe(10);
  });

  test("parameterized deploy stats — omitting size/evasion/edef stays byte-identical to the pre-V defaults (Size 1 / 10 HP / 5 Evasion / 0 Edef)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)));
    // JERICHO omits size/evasion/edef entirely, so every per-call override defaults.
    const r = interpretEffect([JERICHO], ctx(state, "A", [squareCell(1, 0), squareCell(1, 1)]));
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(2);
    for (const s of spawned) {
      expect(s.combatant.base.size).toBe(1);
      expect(s.combatant.base.maxHp).toBe(10);
      expect(s.combatant.base.evasion).toBe(5);
      expect(s.combatant.base.edef).toBe(0);
    }
  });

  test("`near` generalizes past self (e.g. an ally-anchored deploy)", () => {
    const state = arena(placed(mech("A"), squareCell(0, 0)), placed(mech("B"), squareCell(5, 5)));
    const atom: DeployObjectAtom = { ...JERICHO, near: "target" };
    const c: EffectContext = {
      state,
      actors: { self: "A", attacker: "A", target: "B" },
      dice: scriptedDiceSource([]),
      sites: [squareCell(6, 5), squareCell(6, 6)],
    };
    const r = interpretEffect([atom], c);
    const spawned = spawnSteps(r);
    expect(spawned).toHaveLength(2);
    for (const s of spawned) {
      expect(s.combatant.id.startsWith("B:jericho:")).toBe(true);
      const p = s.combatant.pos as { x: number; y: number };
      expect(Math.max(Math.abs(p.x - 5), Math.abs(p.y - 5))).toBe(1);
    }
  });
});

describe("deploy_object within an area — the site prompt is a cell pick (Earthshaker Shells' shape)", () => {
  // Two Size-1 sections anywhere free in Burst 1 of the target B at (5,5).
  const DEBRIS: DeployObjectAtom = { ...JERICHO, name: "Debris", groupId: "debris", within: { shape: "disk", size: 1, origin: "target" } };
  const state = () => arena(placed(mech("A"), squareCell(0, 0)), placed(mech("B"), squareCell(5, 5)));
  const areaCtx = (choices: Record<string, string> | undefined): EffectContext => ({
    state: state(),
    actors: { self: "A", attacker: "A", target: "B" },
    dice: scriptedDiceSource([]),
    choices: promptingChoices(choices),
  });
  function thrown(fn: () => unknown): NeedsDecisionSignal {
    try {
      fn();
    } catch (e) {
      if (e instanceof NeedsDecisionSignal) return e;
      throw e;
    }
    throw new Error("expected a NeedsDecisionSignal");
  }

  test("unanswered: each section asks with answerKind cell, and every option carries the cell its key names", () => {
    const first = thrown(() => interpretEffect([DEBRIS], areaCtx(undefined)));
    expect(first.promptId).toBe(deployObjectSitePromptId("debris", 0));
    expect(first.answerKind).toBe("cell");
    const ids = first.options.map((o) => o.id);
    expect(ids).toHaveLength(8); // Burst 1 around (5,5), less B's own space
    expect(ids).not.toContain("5,5");
    for (const o of first.options) expect(o.cell).toEqual(squareCell(...(o.id.split(",").map(Number) as [number, number])));

    const second = thrown(() => interpretEffect([DEBRIS], areaCtx({ [deployObjectSitePromptId("debris", 0)]: "4,4" })));
    expect(second.promptId).toBe(deployObjectSitePromptId("debris", 1));
    expect(second.answerKind).toBe("cell");
    expect(second.options.map((o) => o.id)).not.toContain("4,4");
    expect(first.section).toEqual({ index: 0, count: 2, size: 1, placed: [] });
    expect(second.section).toEqual({ index: 1, count: 2, size: 1, placed: [squareCell(4, 4)] });
  });

  test("answered: the sections land on the answered cells", () => {
    const r = interpretEffect([DEBRIS], areaCtx({ [deployObjectSitePromptId("debris", 0)]: "4,4", [deployObjectSitePromptId("debris", 1)]: "6,6" }));
    expect(spawnSteps(r).map((s) => s.combatant.pos)).toEqual([squareCell(4, 4), squareCell(6, 6)]);
  });
});

describe("deploy_object — kind \"drone\", placement \"sensors\" and the deployedFrom link (ll1-drones 2.1)", () => {
  const HIVE: DeployObjectAtom = {
    op: "deploy_object",
    name: "Hive Drone",
    sectionCount: 1,
    kind: "drone",
    placement: "sensors",
    size: 0.5,
    evasion: 10,
    edef: 10,
    groupId: "hive_drone",
  };
  const carrier = (): Combatant => ({
    ...placed(mech("A", { sensors: 5, equippedSystems: [{ id: "ms_hive_drone", instanceId: "system:0", name: "Hive Drone" }] }), squareCell(8, 8)),
    controllerSlotId: "slot-1",
  });
  const deployCtx = (state: EncounterState, sites: Cell[]): EffectContext => ({ ...ctx(state, "A", sites), activatingEntry: "ms_hive_drone" });

  test("a free cell within Sensors and line of sight mints a drone character on the deployer's side, linked to the system", () => {
    const state = arena(carrier());
    const [step] = spawnSteps(interpretEffect([HIVE], deployCtx(state, [squareCell(12, 8)])));
    expect(step?.combatant).toMatchObject({
      id: "A:hive_drone:0",
      kind: "drone",
      pos: squareCell(12, 8),
      controllerSlotId: "slot-1",
      objectGroupId: "A:hive_drone",
      deployedFrom: { combatantId: "A", entryId: "ms_hive_drone", itemKey: "system:0" },
      current: { hp: 5 },
    });
    expect(step?.combatant.base).toMatchObject({ allegiance: "pc", size: 0.5, evasion: 10, edef: 10, maxHp: 5, armor: 0 });
  });

  test("a cell outside Sensors is refused with a warning and nothing spawns", () => {
    const state = arena(carrier());
    const r = interpretEffect([HIVE], deployCtx(state, [squareCell(14, 8)]));
    expect(spawnSteps(r)).toEqual([]);
    expect(r.warnings.join("\n")).toContain("within Sensors and line of sight");
  });

  test("an adjacency deploy (no placement) still refuses the same far cell", () => {
    const state = arena(carrier());
    const { placement: _, ...adjacent } = HIVE;
    expect(spawnSteps(interpretEffect([adjacent], deployCtx(state, [squareCell(12, 8)])))).toEqual([]);
  });

  test("outside an activation there is no deployedFrom link", () => {
    const state = arena(carrier());
    const [step] = spawnSteps(interpretEffect([HIVE], ctx(state, "A", [squareCell(12, 8)])));
    expect(step?.combatant.deployedFrom).toBeUndefined();
  });

  test("an object deploy fired from a system carries the link too, without an itemKey for a non-system entry", () => {
    const state = arena(carrier());
    const [section] = spawnSteps(interpretEffect([JERICHO], { ...ctx(state, "A", [squareCell(9, 8), squareCell(9, 9)]), activatingEntry: "some_npc_feature" }));
    expect(section?.combatant.deployedFrom).toEqual({ combatantId: "A", entryId: "some_npc_feature" });
  });
});

describe("deploy_object — aura and statuses on a drone (ll1-drones 3.1, 3.4)", () => {
  const LOTUS: DeployObjectAtom = {
    op: "deploy_object",
    name: "Lotus Projector",
    sectionCount: 1,
    kind: "drone",
    placement: "sensors",
    size: 0.5,
    groupId: "lotus_projector",
    aura: { radius: 2, facets: ["deny_hide", "deny_invisible"] },
    statuses: ["Invisible"],
  };
  const carrier = (): Combatant => placed(mech("A", { sensors: 5 }), squareCell(8, 8));

  test("the drone carries the aura as its auraProfile and deploys with the status, sourced on the deployer", () => {
    const state = arena(carrier());
    const [step] = spawnSteps(interpretEffect([LOTUS], ctx(state, "A", [squareCell(12, 8)])));
    expect(step?.combatant.auraProfile).toEqual({ radius: 2, facets: ["deny_hide", "deny_invisible"] });
    expect(step?.combatant.statuses).toEqual([{ name: "Invisible", expiry: { kind: "until_removed" }, source: "A" }]);
  });

  test("an object deploy ignores both, with a warning", () => {
    const state = arena(carrier());
    const r = interpretEffect([{ ...JERICHO, aura: { radius: 2 }, statuses: ["Invisible"] }], ctx(state, "A", [squareCell(9, 8), squareCell(9, 9)]));
    for (const s of spawnSteps(r)) {
      expect(s.combatant.auraProfile).toBeUndefined();
      expect(s.combatant.statuses).toEqual([]);
    }
    expect(r.warnings.join("\n")).toContain("read only for kind \"drone\"");
  });
});
