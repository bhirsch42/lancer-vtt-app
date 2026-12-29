/**
 * Entry test — `ms_viral_logic_suite`'s Invade options.
 *
 * LOGIC BOMB: "All characters of your choice within burst 2 of your target must succeed on a
 * SYSTEMS save or become SLOWED until they end one of their turns not adjacent to any character."
 * (Ruling 10: a board multi-pick over Burst 2 of the target, the target included.)
 *
 * BANISH: "Until the end of your target's next turn, they take 2 heat for every space they
 * voluntarily move, up to a maximum of 6 heat." (Ruling 11: voluntary moves only; the 6 is over
 * the status's lifetime.)
 *
 * Whiz carries the system through a real `spawnMech` and invades Ronin through the real referee.
 * Ronin's moves go through the real move referee (`refereeMove`), where the move family fires.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
  gatherInvadeOptions,
  interpretEffect,
  refereeIntent,
  refereeMove,
  resolve,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const SYSTEM = "ms_viral_logic_suite";
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SYSTEM]: loadEntry(SYSTEM), Banish: loadEntry("Banish"), "Logic Bomb": loadEntry("Logic Bomb") };

const compendium = loadCoreCompendium();

function whiz(systems: string[]): Combatant {
  const pilot: PilotData = {
    id: "p-whiz",
    callsign: "Whiz",
    name: "Whiz",
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Whiz", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  const r = spawnMech({ combatantId: "Whiz", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, name: "Whiz" };
}

/** Whiz at (0,5); Ronin (hostile, Speed 8, heat cap 20) at (0,0), with an open row to walk. */
function field(systems = [SYSTEM]): EncounterState {
  const ronin = combatant("Ronin", { allegiance: "npc", kind: "mech", edef: 8, speed: 8, maxHeat: 20 });
  let s = arena(whiz(systems), ronin);
  for (const [id, y] of [["Whiz", 5], ["Ronin", 0]] as const) {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(0, y) })).state;
  }
  return s;
}

const invade = (choices: Record<string, string>): RequestAttack => ({
  type: "request_attack",
  attacker: "Whiz",
  target: { kind: "unit", id: "Ronin" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  choices,
});

/** Whiz's Invade on Ronin (a d20 of 15 hits E-Defense 8), with the option `key`. */
function invaded(key: string): EncounterState {
  const plan = refereeIntent(field(), invade({ invade_option: `${SYSTEM}#${key}` }), { actorId: "Whiz", dice: scriptedDiceSource([15]), overlay: OVERLAY, checkpointConsumers: [] });
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

const heat = (state: EncounterState) => state.combatants.Ronin!.current.heat ?? 0;

/** Whiz takes the PC side's turn and ends it; Ronin's turn opens, so it may move. */
function roninTurn(state: EncounterState): EncounterState {
  let s = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "Whiz" })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "Whiz" })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "Ronin" })).state;
}

/** Ronin walks `spaces` east along its row, through the move referee. */
function walk(state: EncounterState, spaces: number): EncounterState {
  const x0 = state.combatants.Ronin!.pos as { x: number };
  const path = Array.from({ length: spaces + 1 }, (_, i) => squareCell(x0.x + i, 0));
  const plan = refereeMove(state, { type: "request_move", combatantId: "Ronin", to: path[spaces]!, path }, { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

describe("Viral Logic Suite — Banish", () => {
  test("moves of 2 then 3 spaces give 4 then 2 heat: 6 over the status's life", () => {
    const banished = roninTurn(invaded("banish"));
    const start = heat(banished);
    const afterTwo = walk(banished, 2);
    expect(heat(afterTwo) - start).toBe(4);
    const afterThree = walk(afterTwo, 3);
    expect(heat(afterThree) - start).toBe(6);
    expect(heat(walk(afterThree, 1)) - start).toBe(6);
  });

  test("a push adds nothing", () => {
    const banished = invaded("banish");
    const r = interpretEffect([{ op: "forced_move", target: "target", dist: 2, away_from: "attacker" }], {
      state: banished,
      actors: { self: "Whiz", attacker: "Whiz", target: "Ronin" },
      dice: scriptedDiceSource([]),
      overlay: OVERLAY,
    });
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(true);
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });

  test("a mech that isn't Banished takes no heat for moving", () => {
    const state = roninTurn(field());
    expect(heat(walk(state, 3))).toBe(heat(state));
  });

  test("it ends at the end of Ronin's next turn", () => {
    expect(statusCleanupSteps(invaded("banish"), { kind: "turn_end", combatant: "Ronin", turnOrdinal: 9 })).toMatchObject([{ target: "Ronin", status: "Banish" }]);
  });
});

describe("Viral Logic Suite — Logic Bomb", () => {
  const PICK = `${SYSTEM}:logic_bomb`;

  /** Whiz at (0,5), Ronin at (0,0), Brute adjacent at (1,0), Gamma in the burst at (0,2); all hostile but Whiz. Saves are d20 + 0 vs Whiz's 10. */
  function bombField(): EncounterState {
    const ronin = combatant("Ronin", { allegiance: "npc", kind: "mech", edef: 8 });
    const brute = combatant("Brute", { allegiance: "npc", kind: "mech" });
    const gamma = combatant("Gamma", { allegiance: "npc", kind: "mech" });
    let s = arena(whiz([SYSTEM]), ronin, brute, gamma);
    for (const [id, x, y] of [["Whiz", 0, 5], ["Ronin", 0, 0], ["Brute", 1, 0], ["Gamma", 0, 2]] as const) {
      s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, y) })).state;
    }
    return s;
  }

  /** Whiz's Logic Bomb on Ronin picking `picks`: a d20 of 15 to hit, then one save d20 per pick in id order. */
  function bombed(picks: string, saves: number[]): EncounterState {
    const plan = refereeIntent(bombField(), invade({ invade_option: `${SYSTEM}#logic_bomb`, [PICK]: picks }), { actorId: "Whiz", dice: scriptedDiceSource([15, ...saves]), overlay: OVERLAY, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    return plan.finalState;
  }

  const names = (state: EncounterState, id: string) => state.combatants[id]!.statuses.map((x) => x.name).filter((n) => n === "Slowed" || n === "Logic Bomb");

  test("the pick is a board multi-pick over Burst 2 of Ronin, Ronin included", () => {
    const r = resolve({ state: bombField(), intent: invade({ invade_option: `${SYSTEM}#logic_bomb` }), input: diceInputSource(scriptedDiceSource([15])), actorId: "Whiz", effects: { interactive: true, overlay: OVERLAY } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.answerKind).toBe("combatants");
    expect(r.options.map((o) => o.id).sort()).toEqual(["Brute", "Gamma", "Ronin"]);
  });

  test("a picked unit that fails is Slowed; one that passes and an unpicked one are untouched", () => {
    // Brute saves first (id order): 15 passes; Ronin rolls 5 and fails.
    const state = bombed("Ronin,Brute", [15, 5]);
    expect(names(state, "Ronin")).toEqual(["Slowed", "Logic Bomb"]);
    expect(names(state, "Brute")).toEqual([]);
    expect(names(state, "Gamma")).toEqual([]);
  });

  /** Ronin's turn-end fire, moved to `at` first. */
  function endTurn(state: EncounterState, at: [number, number]): EncounterState {
    const moved = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "Ronin", to: squareCell(...at) })).state;
    const r = resolveLifecycleTrigger({ state: moved, point: "turn_end", carriers: ["Ronin"], input: diceInputSource(scriptedDiceSource([])), overlay: OVERLAY });
    return r === null ? moved : unwrap(applyEncounter(moved, r.command)).state;
  }

  test("ending a turn adjacent to any character, ally or not, keeps it; ending one adjacent to none clears it", () => {
    const state = bombed("Ronin", [5]);
    expect(names(endTurn(state, [0, 0]), "Ronin")).toEqual(["Slowed", "Logic Bomb"]);
    // Adjacent to Whiz alone, a character on the other side: still kept.
    expect(names(endTurn(state, [0, 4]), "Ronin")).toEqual(["Slowed", "Logic Bomb"]);
    expect(names(endTurn(state, [5, 0]), "Ronin")).toEqual([]);
  });
});

describe("Viral Logic Suite — the wrong carrier", () => {
  test("a mech without the system is offered none of its options", () => {
    expect(gatherInvadeOptions(field(), "Whiz", OVERLAY).map((o) => o.id)).toEqual([`${SYSTEM}#logic_bomb`, `${SYSTEM}#banish`]);
    expect(gatherInvadeOptions(field([]), "Whiz", OVERLAY)).toEqual([]);
  });

  test("its pre-answered Banish is refused before the dice", () => {
    const plan = refereeIntent(field([]), invade({ invade_option: `${SYSTEM}#banish` }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(plan.rejection?.message).toContain(`has no invade option "${SYSTEM}#banish"`);
  });
});
