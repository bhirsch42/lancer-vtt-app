/**
 * The PUPPETMASTER seams (`ll1-drones` 7.1, 7.3): the `adjacent_to_deployed` predicate, the
 * `drone` area select, and the `move_up_to` atom. ("Within Sensors" is `range_to`'s
 * `max: "sensors"`, from `ll1-granted-reactions`, and `AreaSelector.size_from: "sensors"`.) Also
 * Drone Commander 2's `origin: "own_drones"` (8.1).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState, type MineProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { EffectAtomSchema, evaluatePredicate, interpretEffect, promptingChoices, recordedChoices, NeedsDecisionSignal, type EffectAtom } from ".";
import { moveUpToPromptId } from "./interpret";
import { enumerateArea } from "./spatialQuery";

function unit(id: string, pos: Cell, over: Partial<Combatant> & { sensors?: number; side?: "pc" | "npc" } = {}): Combatant {
  const { sensors, side, ...rest } = over;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { allegiance: side ?? "pc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], ...(sensors !== undefined ? { sensors } : {}) },
    current: { hp: 10 },
    statuses: [],
    ...rest,
  };
}

const drone = (id: string, pos: Cell, over: Partial<Combatant> = {}): Combatant => ({ ...unit(id, pos), kind: "drone", ...over });

function scene(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("adjacent_to_deployed", () => {
  const pred = { op: "adjacent_to_deployed", who: "target" } as const;
  const holds = (state: EncounterState) => evaluatePredicate(pred, { state, actors: { target: "G" } });
  const mine: MineProfile = { armed: true, burstRadius: 1 };

  test("adjacent to a drone, a system-deployed deployable, or a system-deployed object, whoever owns it", () => {
    expect(holds(scene(unit("G", squareCell(0, 0)), drone("D", squareCell(1, 0))))).toBe(true);
    expect(holds(scene(unit("G", squareCell(0, 0)), { ...unit("C", squareCell(1, 0)), kind: "deployable", deployedFrom: { combatantId: "X", entryId: "ms_pattern_a_jericho_deployable_cover" } }))).toBe(true);
    expect(holds(scene(unit("G", squareCell(0, 0)), { ...unit("T", squareCell(1, 0)), kind: "object", deployedFrom: { combatantId: "X", entryId: "ms_turret_drones" } }))).toBe(true);
  });

  test("a drone counts for its own deployer", () => {
    expect(holds(scene(unit("G", squareCell(0, 0)), drone("D", squareCell(0, 1), { deployedFrom: { combatantId: "G", entryId: "ms_hive_drone" } })))).toBe(true);
  });

  test("not: two spaces away, a mine, a Destroyed drone, a plain object, another mech, or itself", () => {
    expect(holds(scene(unit("G", squareCell(0, 0)), drone("D", squareCell(2, 0))))).toBe(false);
    expect(holds(scene(unit("G", squareCell(0, 0)), { ...unit("M", squareCell(1, 0)), kind: "deployable", mineProfile: mine, deployedFrom: { combatantId: "X", entryId: "ms_hex_charges" } }))).toBe(false);
    expect(holds(scene(unit("G", squareCell(0, 0)), drone("D", squareCell(1, 0), { statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] })))).toBe(false);
    expect(holds(scene(unit("G", squareCell(0, 0)), { ...unit("O", squareCell(1, 0)), kind: "object" }))).toBe(false);
    expect(holds(scene(unit("G", squareCell(0, 0)), unit("R", squareCell(1, 0))))).toBe(false);
    expect(evaluatePredicate({ op: "adjacent_to_deployed", who: "target" }, { state: scene(drone("G", squareCell(0, 0))), actors: { target: "G" } })).toBe(false);
  });
});

describe("AreaSelector select: drone", () => {
  test("keeps every drone in the area, any side; no mech", () => {
    const state = scene(unit("H", squareCell(0, 0)), drone("D1", squareCell(2, 0)), drone("D2", squareCell(0, 3), { base: { ...unit("x", squareCell(0, 0)).base, allegiance: "npc" } }), unit("G", squareCell(1, 0), { side: "npc" }), drone("FAR", squareCell(9, 0)));
    const r = enumerateArea({ state, selector: { shape: "disk", size: 4, origin: "self", select: "drone" }, actors: { self: "H" } });
    expect(r.combatants.map((c) => c.id)).toEqual(["D1", "D2"]);
  });
});

describe("AreaSelector origin: own_drones", () => {
  const destroyed: Combatant["statuses"] = [{ name: "Destroyed", expiry: { kind: "until_removed" } }];
  const mine = (id: string, pos: Cell, over: Partial<Combatant> = {}) => drone(id, pos, { deployedFrom: { combatantId: "H", entryId: "ms_hive_drone" }, ...over });
  const ids = (state: EncounterState, size = 1) => enumerateArea({ state, selector: { shape: "disk", size, origin: "own_drones", select: "character" }, actors: { self: "H" } }).combatants.map((c) => c.id);

  test("the union of disks around self's drones; a character inside two is one member", () => {
    const state = scene(unit("H", squareCell(0, 0)), mine("D1", squareCell(5, 1)), mine("D2", squareCell(7, 1)), unit("B", squareCell(6, 0), { side: "npc" }), unit("E", squareCell(8, 2)), unit("FAR", squareCell(5, 4)));
    expect(ids(state)).toEqual(["B", "D1", "D2", "E"]);
    expect(ids(state, 3)).toEqual(["B", "D1", "D2", "E", "FAR"]);
  });

  test("not around: a Destroyed or unplaced drone of self's, another character's drone, or a deployable self deployed", () => {
    const state = scene(
      unit("H", squareCell(0, 0)),
      mine("DX", squareCell(5, 0), { statuses: destroyed }),
      unit("X", squareCell(5, 1)),
      drone("OD", squareCell(0, 5), { deployedFrom: { combatantId: "R", entryId: "ms_hive_drone" } }),
      unit("Y", squareCell(0, 6)),
      { ...unit("C", squareCell(9, 0)), kind: "deployable", deployedFrom: { combatantId: "H", entryId: "ms_pattern_a_jericho_deployable_cover" } },
      unit("Z", squareCell(9, 1)),
    );
    expect(ids(state)).toEqual([]);
    const unplaced = scene(unit("H", squareCell(0, 0)), unit("Q", squareCell(3, 3)), { ...mine("DU", squareCell(3, 4)), pos: null });
    expect(ids(unplaced)).toEqual([]);
  });

  test("the schema takes it on a disk only", () => {
    const pick = (shape: string) => ({ op: "for_each", in: { shape, size: 1, origin: "own_drones", select: "character" }, as: "target", effect: [] });
    expect(EffectAtomSchema.safeParse(pick("disk")).success).toBe(true);
    expect(EffectAtomSchema.safeParse(pick("line")).success).toBe(false);
  });
});

describe("move_up_to", () => {
  const atom: EffectAtom = { op: "move_up_to", target: "target", dist: 4 };
  const run = (state: EncounterState, opts: { choices?: Record<string, string>; interactive?: true } = {}) =>
    interpretEffect([atom], { state, actors: { self: "H", target: "D" }, dice: scriptedDiceSource([]), choices: opts.interactive ? promptingChoices(opts.choices) : recordedChoices(opts.choices) });

  test("an interactive pass asks for a cell from the mover's reach within 4, its own space included", () => {
    const state = scene(unit("H", squareCell(0, 0)), drone("D", squareCell(5, 5)));
    let thrown: unknown;
    try {
      run(state, { interactive: true });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const signal = thrown as NeedsDecisionSignal;
    expect(signal.promptId).toBe(moveUpToPromptId("D"));
    const ids = signal.options.map((o) => o.id);
    expect(ids).toContain("5,5");
    expect(ids).toContain("9,5");
    expect(ids).toContain("1,1");
    expect(ids).not.toContain("10,5");
    expect(ids).not.toContain("0,0");
  });

  test("the answer moves the mover there; its own space leaves it", () => {
    const state = scene(unit("H", squareCell(0, 0)), drone("D", squareCell(5, 5)));
    expect(run(state, { interactive: true, choices: { [moveUpToPromptId("D")]: "8,5" } }).steps).toEqual([{ op: "forced_move", target: "D", from: squareCell(5, 5), to: squareCell(8, 5), distance: 3 }]);
    expect(run(state, { interactive: true, choices: { [moveUpToPromptId("D")]: "5,5" } }).steps).toEqual([]);
  });

  test("an out-of-reach answer, or none outside interactive mode, leaves it with a warning", () => {
    const state = scene(unit("H", squareCell(0, 0)), drone("D", squareCell(5, 5)));
    const far = run(state, { choices: { [moveUpToPromptId("D")]: "10,5" } });
    expect(far.steps).toEqual([]);
    expect(far.warnings.join(" ")).toContain("D stays");
    expect(run(state).steps).toEqual([]);
  });

  test("an occupied space is not offered", () => {
    const state = scene(unit("H", squareCell(0, 0)), drone("D", squareCell(5, 5)), unit("G", squareCell(6, 5), { side: "npc" }));
    let ids: string[] = [];
    try {
      run(state, { interactive: true });
    } catch (e) {
      ids = (e as NeedsDecisionSignal).options.map((o) => o.id);
    }
    expect(ids).not.toContain("6,5");
  });
});
