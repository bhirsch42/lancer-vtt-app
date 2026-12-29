/**
 * **CHARACTERIZATION — the lifecycle hook order** (`event-engine-baseline` 2.3). `refereeCommand`'s
 * three lifecycle drivers raise `turn_started`, `turn_ended`, and `round_ended` then `round_started`
 * back to back; each event runs an ordered rule list (`event-engine-lifecycle` 2.2, D3). This file
 * pins the order two ways:
 *
 *   1. **The rule lists** in `referee/refereeCommand.ts`. They are complete: every hook is listed,
 *      including the ones the probe below cannot make fire. (Until 2.2 this half read each driver's
 *      calls off the source; the lists replaced the calls one for one, in the same order.)
 *   2. **A runtime probe**: a listener on every turn and round trigger family, plus a status, a
 *      save, a burn mark and dangerous ground arranged so that the observable hooks each land a plan
 *      entry. The entries' order is the order the hooks ran.
 *
 * The order is today's, not a RAW claim. RAW sequences only parts of it (Core p.67 burn at the end
 * of the turn; p.62 dangerous terrain at the end of the turn; save_ends at the start of the turn).
 * `event-engine-lifecycle` replaces the hand order with listener ordering (umbrella decision 0.2);
 * a reorder it makes on purpose updates both halves here and is ledgered in the workspace's
 * `projects/event-engine/behaviour-changes.md`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, emptyEncounter, hexCell, RESOURCE_CAP_PREFIX, type AreaEffect, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import { refereeCommand, ROUND_ENDED_RULES, ROUND_STARTED_RULES, TURN_ENDED_RULES, TURN_STARTED_RULES } from "./referee/refereeCommand";
import type { RefereePlan } from "./referee/types";

// ── 1. the rule lists ────────────────────────────────────────────────────────────────────────

describe("CHARACTERIZATION: each lifecycle event's rules, in order", () => {
  test("turn_started (activate_unit)", () => {
    expect(TURN_STARTED_RULES.map((r) => r.id)).toEqual([
      "save_ends",
      "meltdown_tick",
      "recharge",
      "status_expiry",
      "area_expiry",
      "mine_expiry",
      "reset_attack_ordinal",
      "reset_own_turn_caps",
      "reset_turn_caps",
      "reset_granted_action_allowances",
      "reset_free_action_uses",
      "reset_trample_sweep",
      "others_holding",
      "own_holding",
      "turn_start_clauses",
    ]);
  });

  test("turn_ended (end_turn)", () => {
    // The three expiry and reveal rules were the `TURN_END_OBSERVERS` loop until 2.3, in this order.
    expect(TURN_ENDED_RULES.map((r) => r.id)).toEqual(["burn", "dangerous_terrain", "meltdown_detonation", "mine_arm", "status_expiry", "area_expiry", "reveal_exposed", "others_holding", "own_holding", "turn_end_clauses"]);
  });

  test("round_ended then round_started (end_round): the cap reset runs before round_start's clauses (BC-029)", () => {
    expect({ ended: ROUND_ENDED_RULES.map((r) => r.id), started: ROUND_STARTED_RULES.map((r) => r.id) }).toEqual({
      ended: ["status_expiry", "area_expiry", "round_end_clauses"],
      started: ["reset_round_caps", "round_start_clauses"],
    });
  });
});

// ── 2. runtime probe ─────────────────────────────────────────────────────────────────────────

/** A listener on each lifecycle trigger family, marking a `probe:<family>` resource when it fires. */
function listener(family: "start_turn" | "end_turn" | "start_round" | "end_round"): OverlayEntry {
  return { id: `probe_${family}`, effects: [{ kind: "triggered", on: family, effect: [{ op: "add_resource", key: `probe:${family}`, delta: 1, target: "self" }] }] };
}

/** A status whose loss marks `probe:lost:<name>`: the `on_status_lost` hook's own listener. */
function lostMarker(name: string): OverlayEntry {
  return { id: name, effects: [{ kind: "triggered", on: "status", match: { family: "status", change: "lost" }, effect: [{ op: "add_resource", key: `probe:lost:${name}`, delta: 1, target: "self" }] }] };
}

const LISTENERS = [listener("start_turn"), listener("end_turn"), listener("start_round"), listener("end_round")];
const TURN_START_STATUS = "Probe Turn Start";
const TURN_END_STATUS = "Probe Turn End";
const ROUND_END_STATUS = "Probe Round End";
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  ...Object.fromEntries(LISTENERS.map((e) => [e.id, e])),
  [TURN_START_STATUS]: lostMarker(TURN_START_STATUS),
  [TURN_END_STATUS]: lostMarker(TURN_END_STATUS),
  [ROUND_END_STATUS]: lostMarker(ROUND_END_STATUS),
};

/** `U`: carries every listener, stands on dangerous ground with a burn mark, and holds the probe statuses plus an Impaired it can save off. */
function unit(): Combatant {
  return {
    id: "U",
    kind: "mech",
    name: "U",
    pos: hexCell(0, 0, 0),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", engineering: 0, pilotEffectIds: LISTENERS.map((e) => e.id) },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, burn: 2 },
    statuses: [
      { name: "Impaired", expiry: { kind: "save_ends", stat: "hull" } },
      { name: TURN_START_STATUS, expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: -1 },
      { name: TURN_END_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: -1 },
      { name: ROUND_END_STATUS, expiry: { kind: "end_of_round" } },
    ],
  };
}

function arena(): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unit() })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: hexCell(0, 0, 0), terrain: customTerrainCell({ dangerous: true }) })).state;
  return { ...s, activation: { ...s.activation, round: 1, activeSide: "pc" } };
}

/** One label per plan entry: the probe marks its steps set, else the resolution kind, else the command type. */
function labels(plan: RefereePlan): string[] {
  return plan.entries.map((e) => {
    const steps = stepsOf(e.command);
    const probes = steps.flatMap((s) => (s.op === "resource_delta" && s.key.startsWith("probe:") ? [s.key] : []));
    if (probes.length > 0) return probes.join("+");
    if (e.command.type === "apply_resolved") return e.command.kind ?? "apply_resolved";
    return e.command.type;
  });
}

function stepsOf(c: EncounterCommand): ResolvedStep[] {
  if (c.type === "apply_resolved") return c.steps;
  if (c.type === "batch") return c.commands.flatMap(stepsOf);
  return [];
}

/** Every die shows its top face: every check passes, so the probe's order does not hang on a roll. */
const TOP_FACE: DiceSource = { roll: (sides) => sides };

function run(state: EncounterState, command: EncounterCommand): RefereePlan {
  const plan = refereeCommand(state, command as Parameters<typeof refereeCommand>[1], { actorId: "gm", dice: TOP_FACE, overlay: OVERLAY });
  expect(plan.rejection).toBeUndefined();
  return plan;
}

describe("CHARACTERIZATION: the lifecycle hooks fire in this order (runtime probe)", () => {
  test("turn start: the save_ends re-save, then expiry, then the lost handler, then the turn_start listener", () => {
    const plan = run(arena(), { type: "activate_unit", actorId: "gm", combatantId: "U" });
    expect(labels(plan)).toEqual(["activate_unit", "save_ends", "status_expiry", `probe:lost:${TURN_START_STATUS}`, "probe:start_turn"]);
  });

  test("turn end: burn, dangerous terrain, the status expiry, then the lost handler, then the turn_end listener", () => {
    const active = run(arena(), { type: "activate_unit", actorId: "gm", combatantId: "U" }).finalState;
    // The burn check passes (clearing the mark) and so does the terrain check.
    const plan = run(active, { type: "end_turn", actorId: "gm", combatantId: "U" });
    expect(labels(plan)).toEqual(["end_turn", "burn_tick", "dangerous_terrain", "status_expiry", `probe:lost:${TURN_END_STATUS}`, "probe:end_turn"]);
  });

  test("round end: expiry and its lost handler, round_end's listener, round_start's listener, back to back", () => {
    const active = run(arena(), { type: "activate_unit", actorId: "gm", combatantId: "U" }).finalState;
    const ended = run(active, { type: "end_turn", actorId: "gm", combatantId: "U" }).finalState;
    const plan = run(ended, { type: "end_round", actorId: "gm" });
    // Until 3.1 the round end fired no lost handlers (BC-048).
    expect(labels(plan)).toEqual(["end_round", "status_expiry", `probe:lost:${ROUND_END_STATUS}`, "probe:end_round", "probe:start_round"]);
  });
});

describe("round_started's cap reset runs before its clauses (BC-029)", () => {
  test("a 1/round round_start clause's use counts in the round it fired in", () => {
    const CAPPED: OverlayEntry = { id: "probe_capped_round_start", effects: [{ kind: "triggered", on: "start_round", consumeResourceOnApply: { key: "probe_capped", max: 1 }, effect: [{ op: "add_resource", key: "probe:capped", delta: 1, target: "self" }] }] };
    const u = unit();
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...u, statuses: [], current: { ...u.current, burn: 0 }, base: { ...u.base, pilotEffectIds: [CAPPED.id] } } })).state;
    s = { ...s, activation: { ...s.activation, round: 1, activeSide: "pc", activated: ["U"] } };
    const plan = refereeCommand(s, { type: "end_round", actorId: "gm" }, { actorId: "gm", dice: TOP_FACE, overlay: { ...SEED_OVERLAY, [CAPPED.id]: CAPPED } });
    expect(plan.rejection).toBeUndefined();
    const resources = plan.finalState.combatants["U"]!.current.resources ?? {};
    expect({ fired: resources["probe:capped"], capUsed: resources[`${RESOURCE_CAP_PREFIX}probe_capped`] }).toEqual({ fired: 1, capUsed: 1 });
  });
});

describe("turn edges run others' listeners before the turn-taker's own (Core p.68, D4; BC-040, BC-041)", () => {
  const FIELD: OverlayEntry = {
    id: "probe_field",
    effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: ["turn_start", "turn_end"] }, effect: [{ op: "add_resource", key: "probe:aura", delta: 1, target: "target" }] }],
  };
  const OWN = [listener("start_turn"), listener("end_turn")];

  /** `U` (burning, on dangerous ground, with its own turn-edge listeners and a status that ends with its turn) stands in the field of `V`'s drone. */
  function fielded(): EncounterState {
    const u = unit();
    const v: Combatant = { ...u, id: "V", name: "V", pos: hexCell(4, 0, -4), statuses: [], current: { ...u.current, burn: 0 }, base: { ...u.base, pilotEffectIds: [] } };
    const drone: Combatant = {
      id: "D",
      kind: "drone",
      name: "D",
      pos: hexCell(1, 0, -1),
      base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: "pc" },
      current: { hp: 5 },
      statuses: [],
      auraProfile: { radius: 2 },
      deployedFrom: { combatantId: "V", entryId: FIELD.id },
    };
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    const ownTurnEnd: Combatant["statuses"] = [{ name: TURN_END_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: -1 }];
    for (const c of [{ ...u, statuses: ownTurnEnd, base: { ...u.base, pilotEffectIds: OWN.map((e) => e.id) } }, v, drone]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: hexCell(0, 0, 0), terrain: customTerrainCell({ dangerous: true }) })).state;
    return { ...s, activation: { ...s.activation, round: 1, activeSide: "pc" } };
  }

  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FIELD.id]: FIELD, ...Object.fromEntries(OWN.map((e) => [e.id, e])) };
  const drive = (state: EncounterState, command: EncounterCommand) => {
    const plan = refereeCommand(state, command as Parameters<typeof refereeCommand>[1], { actorId: "gm", dice: TOP_FACE, overlay });
    expect(plan.rejection).toBeUndefined();
    return plan;
  };

  test("turn start: the field's fire lands before the turn-taker's own turn_start clause", () => {
    expect(labels(drive(fielded(), { type: "activate_unit", actorId: "gm", combatantId: "U" }))).toEqual(["activate_unit", "probe:aura", "probe:start_turn"]);
  });

  test("turn end: the turn-end rules (burn, terrain, expiry), then the field, then the turn-taker's own turn_end clause", () => {
    const active = drive(fielded(), { type: "activate_unit", actorId: "gm", combatantId: "U" }).finalState;
    expect(labels(drive(active, { type: "end_turn", actorId: "gm", combatantId: "U" }))).toEqual(["end_turn", "burn_tick", "dangerous_terrain", "status_expiry", "probe:aura", "probe:end_turn"]);
  });
});

describe("others' areas act by their source's initiative, then the turn-taker's own (3.8, BC-046)", () => {
  /** An area entry whose turn-start clause marks `probe:<id>` on the unit it holds. */
  const areaEntry = (id: string): OverlayEntry => ({
    id,
    effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: "turn_start" }, effect: [{ op: "add_resource", key: `probe:${id}`, delta: 1, target: "target" }] }],
  });
  const ENTRIES = [areaEntry("area_late"), areaEntry("area_early"), areaEntry("area_own")];
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, ...Object.fromEntries(ENTRIES.map((e) => [e.id, e])), [listener("start_turn").id]: listener("start_turn") };

  test("area ids run late-early-own; they fire early, late, then U's own area, then U's own clause", () => {
    const u = unit();
    const other = (id: string, q: number): Combatant => ({ ...u, id, name: id, pos: hexCell(q, 0, -q), statuses: [], current: { ...u.current, burn: 0 }, base: { ...u.base, pilotEffectIds: [] } });
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    // Initiative: U, E (early), L (late).
    for (const c of [{ ...u, statuses: [], current: { ...u.current, burn: 0 }, base: { ...u.base, pilotEffectIds: [listener("start_turn").id] } }, other("E", 5), other("L", 7)]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    const area = (id: string, entry: string, source: string): AreaEffect => ({ id, origin: hexCell(0, 0, 0), shape: "disk", size: 1, grants: "none", entry, source, expiry: { kind: "scene" }, appliedTurn: 0 });
    s = { ...s, areaEffects: { a1: area("a1", "area_late", "L"), a2: area("a2", "area_early", "E"), a3: area("a3", "area_own", "U") }, activation: { ...s.activation, round: 1, activeSide: "pc" } };
    const plan = refereeCommand(s, { type: "activate_unit", actorId: "gm", combatantId: "U" }, { actorId: "gm", dice: TOP_FACE, overlay });
    expect(plan.rejection).toBeUndefined();
    expect(labels(plan)).toEqual(["activate_unit", "probe:area_early", "probe:area_late", "probe:area_own", "probe:start_turn"]);
  });
});
