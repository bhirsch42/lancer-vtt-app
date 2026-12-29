/**
 * **CHARACTERIZATION — the expiry matrix** (`event-engine-lifecycle` 1.2). Every expiry kind a
 * status or an area can carry, against every lifecycle event the referee raises, driven through
 * the real commands (`activate_unit`, `end_turn`, `end_round`, `move_token`, `remove_combatant`).
 *
 * The carrier `C` holds one status per expiry kind, each named for its kind and sourced from `S`
 * with `P` as its partner. `S` also owns one area per expiry kind. Each row is one event; its value
 * is what that event's plan removed. The bystander `B`'s turns key nothing.
 *
 * When this was written two sweeps did this: `statusCleanupSteps` at each driver (`durationBus.ts`) and
 * `areaCleanupSteps` inside `TURN_END_OBSERVERS`, with `save_ends` on its own re-save (`saves.ts`) and
 * `while_status` on the plan-end tie sweep. `event-engine-lifecycle` Phase 3 replaced both sweeps
 * with the cleanup listeners each status and area carries (D5, `effects/cleanupListeners.ts`); the
 * matrix came through unchanged except where noted:
 *
 *   - **Areas expire at every event their descriptor names** (3.2, D13, BC-039). Until then they
 *     expired only at a turn end, so an area keyed to its source's turn start, or to the round's
 *     end, never expired. An area's source leaving ends its source-turn expiries too (3.4, BC-037).
 *
 * Red witness (2026-10-11): dropping the applied-turn skip in `expiresAt` (`event.turnOrdinal !==
 * appliedTurn` → `true`) turns the "applied this turn" rows red and leaves the others green.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type AreaEffect, type Combatant, type EncounterCommand, type EncounterState, type StatusExpiry } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import { refereeCommand } from "./referee/refereeCommand";

const GM = "gm";
const ANCHOR = "Probe Anchor";

/** Every expiry kind, keyed by the label its status and area carry. */
const EXPIRIES: Record<string, StatusExpiry> = {
  save_ends: { kind: "save_ends", stat: "hull" },
  until_removed: { kind: "until_removed" },
  while_status: { kind: "while_status", status: ANCHOR },
  end_of_round: { kind: "end_of_round" },
  scene: { kind: "scene" },
  this_turn: { kind: "this_turn" },
  movement: { kind: "movement" },
  "turn:start:target": { kind: "turn", edge: "start", who: "target" },
  "turn:end:target": { kind: "turn", edge: "end", who: "target" },
  "turn:start:source": { kind: "turn", edge: "start", who: "source" },
  "turn:end:source": { kind: "turn", edge: "end", who: "source" },
  "turn:start:partner": { kind: "turn", edge: "start", who: "partner" },
  "turn:end:partner": { kind: "turn", edge: "end", who: "partner" },
};

/** The ordinal the arena's statuses and areas were applied on: an earlier turn, so the applied-turn skip never applies. */
const EARLIER = 9;

function unit(id: string, x: number, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, 2),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "pc", weapons: [] },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

function arena(opts: { suspended?: true } = {}): EncounterState {
  const statuses: Combatant["statuses"] = [
    { name: ANCHOR, expiry: { kind: "until_removed" } },
    ...Object.entries(EXPIRIES).map(([name, expiry]) => ({ name, expiry, source: "S", partner: "P", appliedTurn: EARLIER, ...(opts.suspended ? { suspended: true } : {}) })),
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [unit("C", 2, statuses), unit("S", 6), unit("P", 10), unit("B", 14)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  const areaEffects = Object.fromEntries(
    Object.entries(EXPIRIES).map(([id, expiry]): [string, AreaEffect] => [id, { id, origin: squareCell(6, 8), shape: "disk", size: 1, grants: "none", source: "S", expiry, appliedTurn: EARLIER }]),
  );
  return { ...s, areaEffects, activation: { ...s.activation, round: 1, activeSide: "pc", turnOrdinal: EARLIER + 1 } };
}

/** Every die shows its top face: the `save_ends` re-save passes. */
const TOP_FACE: DiceSource = { roll: (sides) => sides };

function run(state: EncounterState, command: EncounterCommand): EncounterState {
  const plan = refereeCommand(state, command as Parameters<typeof refereeCommand>[1], { actorId: GM, dice: TOP_FACE, overlay: SEED_OVERLAY });
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
}

/** What `command` removed: `C`'s statuses (its anchor aside) and `S`'s areas, each sorted. */
function removedBy(state: EncounterState, command: EncounterCommand): { statuses: string[]; areas: string[] } {
  const after = run(state, command);
  const held = new Set(after.combatants["C"]?.statuses.map((s) => s.name) ?? []);
  return {
    statuses: state.combatants["C"]!.statuses.map((s) => s.name).filter((n) => !held.has(n)).sort(),
    areas: Object.keys(state.areaEffects ?? {}).filter((id) => after.areaEffects?.[id] === undefined).sort(),
  };
}

/** The round's end, once every unit has acted. */
const roundEnd = (state: EncounterState) => removedBy({ ...state, activation: { ...state.activation, activated: Object.keys(state.combatants) } }, { type: "end_round", actorId: GM });

const activate = (id: string): EncounterCommand => ({ type: "activate_unit", actorId: GM, combatantId: id });
const endTurn = (id: string): EncounterCommand => ({ type: "end_turn", actorId: GM, combatantId: id });

/** `id`'s turn start, from the arena. */
const turnStart = (state: EncounterState, id: string) => removedBy(state, activate(id));
/** `id`'s turn end, from the state its turn start left. */
const turnEnd = (state: EncounterState, id: string) => removedBy(run(state, activate(id)), endTurn(id));

/** Every status and area applied on the turn now in progress (the applied-turn skip). */
function appliedThisTurn(state: EncounterState): EncounterState {
  const now = state.activation.turnOrdinal;
  const c = state.combatants["C"]!;
  const statuses = c.statuses.map((s) => (s.appliedTurn === undefined ? s : { ...s, appliedTurn: now }));
  const areaEffects = Object.fromEntries(Object.entries(state.areaEffects ?? {}).map(([id, a]) => [id, { ...a, appliedTurn: now }]));
  return { ...state, areaEffects, combatants: { ...state.combatants, C: { ...c, statuses } } };
}

const none = { statuses: [], areas: [] };

describe("CHARACTERIZATION: which expiries each lifecycle event removes", () => {
  test("turn starts: the carrier's, the source's, the partner's and a bystander's", () => {
    const state = arena();
    expect({ C: turnStart(state, "C"), S: turnStart(state, "S"), P: turnStart(state, "P"), B: turnStart(state, "B") }).toEqual({
      // The re-save passes on the top face, so `save_ends` comes off at the carrier's turn start.
      C: { statuses: ["save_ends", "turn:start:target"], areas: [] },
      // BC-039: the area keyed to its source's turn start goes too (it stayed until 3.2).
      S: { statuses: ["turn:start:source"], areas: ["turn:start:source"] },
      P: { statuses: ["turn:start:partner"], areas: [] },
      B: none,
    });
  });

  test("turn ends: the carrier's, the source's, the partner's and a bystander's", () => {
    const state = arena();
    expect({ C: turnEnd(state, "C"), S: turnEnd(state, "S"), P: turnEnd(state, "P"), B: turnEnd(state, "B") }).toEqual({
      // A `movement` status with no movement comes off at its carrier's turn end.
      C: { statuses: ["movement", "turn:end:target"], areas: [] },
      S: { statuses: ["turn:end:source"], areas: ["turn:end:source"] },
      P: { statuses: ["turn:end:partner"], areas: [] },
      B: none,
    });
  });

  test("turn ends with everything applied on that same turn: the applied-turn skip, and this_turn", () => {
    const endOfOwnTurn = (id: string) => {
      const active = run(arena(), activate(id));
      return removedBy(appliedThisTurn(active), endTurn(id));
    };
    expect({ C: endOfOwnTurn("C"), S: endOfOwnTurn("S"), P: endOfOwnTurn("P"), B: endOfOwnTurn("B") }).toEqual({
      // The turn-keyed expiries wait for the party's next turn; this_turn ends with this one.
      C: { statuses: ["movement", "this_turn"], areas: ["this_turn"] },
      S: { statuses: ["this_turn"], areas: ["this_turn"] },
      P: { statuses: ["this_turn"], areas: ["this_turn"] },
      B: { statuses: ["this_turn"], areas: ["this_turn"] },
    });
  });

  test("round end", () => {
    // BC-039: the areas keyed to the round's end go too (they stayed until 3.2).
    expect(roundEnd(arena())).toEqual({ statuses: ["end_of_round", "this_turn"], areas: ["end_of_round", "this_turn"] });
  });

  test("the carrier's movement ends", () => {
    const active = run(arena(), activate("C"));
    expect(removedBy(active, { type: "move_token", actorId: GM, combatantId: "C", to: squareCell(2, 4) })).toEqual({ statuses: ["movement"], areas: [] });
  });

  test("the source leaves: removed, or marked Destroyed by hand (source_gone, 3.4)", () => {
    const state = arena();
    const ended = { statuses: ["turn:end:source", "turn:start:source"], areas: ["turn:end:source", "turn:start:source"] };
    expect({
      removed: removedBy(state, { type: "remove_combatant", actorId: GM, combatantId: "S" }),
      destroyedByHand: removedBy(state, { type: "apply_status", actorId: GM, combatantId: "S", status: "Destroyed" }),
    }).toEqual({
      // Only the source-turn expiries. Until 3.4 the areas stayed (BC-037), and a hand-marked
      // Destroyed was swept only at the next lifecycle event.
      removed: ended,
      destroyedByHand: ended,
    });
  });

  test("suspended statuses expire at nothing", () => {
    const state = arena({ suspended: true });
    expect({
      CStart: turnStart(state, "C").statuses,
      CEnd: turnEnd(state, "C").statuses,
      SEnd: turnEnd(state, "S").statuses,
      roundEnd: roundEnd(state).statuses,
      sourceRemoved: removedBy(state, { type: "remove_combatant", actorId: GM, combatantId: "S" }).statuses,
    }).toEqual({
      // A suspended save_ends does not re-save either (BC-038; it did until 3.3).
      CStart: [],
      CEnd: [],
      SEnd: [],
      roundEnd: [],
      sourceRemoved: [],
    });
  });
});
