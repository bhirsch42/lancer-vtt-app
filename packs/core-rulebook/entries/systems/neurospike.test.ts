/**
 * Entry test — `ms_neurospike`'s two Invade options.
 *
 * [rules text omitted], they first take 2 heat whenever they
 * attack." MIRAGE: "Choose yourself or an allied character … Your target treats you, or the
 * character you chose, as Invisible until the end of their next turn."
 *
 * Whiz carries the system through a real `spawnMech`, and invades Ronin through the real referee.
 * Ronin's own attacks then resolve through `resolve()`; the coin is a d2 drawn before the d20, so
 * a test that scripts no coin face fails if one is drawn.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type PilotData, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
  gatherInvadeOptions,
  refereeIntent,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const SYSTEM = "ms_neurospike";
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  [SYSTEM]: loadEntry(SYSTEM),
  "Shrike Code": loadEntry("Shrike Code"),
  Mirage: loadEntry("Mirage"),
};

const compendium = loadCoreCompendium();

/** Whiz: a real Everest carrying the system (or not, for the wrong carrier). */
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

const RIFLE: WeaponProfile = { id: "mw_test_rifle", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

/** Whiz and Ally on one side; Ronin and Brute (another hostile) on the other; all in Sensors. */
function field(systems = [SYSTEM]): EncounterState {
  const ronin = combatant("Ronin", { allegiance: "npc", kind: "mech", edef: 8, evasion: 8, weapons: [RIFLE] });
  const brute = combatant("Brute", { allegiance: "npc", kind: "mech", weapons: [RIFLE] });
  const ally = combatant("Ally", { evasion: 8 });
  let s = arena(whiz(systems), ronin, ally, brute);
  for (const [id, x] of [["Whiz", 0], ["Ronin", 3], ["Ally", 1], ["Brute", 4]] as const) {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, 0) })).state;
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

/** Whiz's Invade on Ronin (a d20 of 15 hits E-Defense 8). */
function invaded(choices: Record<string, string>): EncounterState {
  const plan = refereeIntent(field(), invade(choices), { actorId: "Whiz", dice: scriptedDiceSource([15]), overlay: OVERLAY, checkpointConsumers: [] });
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

/** `attacker`'s rifle shot at `target`, through the real `resolve()`. */
function shot(state: EncounterState, [attacker, target]: [string, string], dice: number[]): ResolvedStep[] {
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "mw_test_rifle", accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay: OVERLAY } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

const statusOn = (state: EncounterState, id: string, name: string) => state.combatants[id]!.statuses.find((s) => s.name === name);

describe("Neurospike — Shrike Code", () => {
  test("Ronin takes 2 heat on each attack, before the d20", () => {
    const state = invaded({ invade_option: `${SYSTEM}#shrike_code` });
    expect(statusOn(state, "Ronin", "Shrike Code")).toMatchObject({ cause: "tech", expiry: { kind: "turn", edge: "end", who: "target" } });
    const steps = shot(state, ["Ronin", "Whiz"], [10, 3]);
    const heat = steps.findIndex((s) => s.op === "heat_delta" && s.target === "Ronin");
    expect(steps[heat]).toMatchObject({ delta: 2 });
    expect(heat).toBeLessThan(steps.findIndex((s) => s.op === "to_hit"));
  });

  test("a mech without Shrike Code takes no heat for attacking", () => {
    expect(shot(field(), ["Ronin", "Whiz"], [10, 3]).some((s) => s.op === "heat_delta" && s.target === "Ronin")).toBe(false);
  });
});

describe("Neurospike — Mirage", () => {
  test("the pick is a board pick of Whiz or an ally", () => {
    const r = resolve({ state: field(), intent: invade({ invade_option: `${SYSTEM}#mirage` }), input: diceInputSource(scriptedDiceSource([15])), actorId: "Whiz", effects: { interactive: true, overlay: OVERLAY } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.answerKind).toBe("combatant");
    expect(r.options.map((o) => o.id).sort()).toEqual(["Ally", "Whiz"]);
  });

  test("Ronin's shot at the hidden ally rolls Invisible's coin; its shot at Whiz and Brute's at the ally don't", () => {
    const state = invaded({ invade_option: `${SYSTEM}#mirage`, [`${SYSTEM}:mirage`]: "Ally" });
    expect(statusOn(state, "Ally", "Mirage")).toMatchObject({ partner: "Ronin", expiry: { kind: "turn", edge: "end", who: "partner" } });
    expect(shot(state, ["Ronin", "Ally"], [1])).toEqual([{ op: "miss_chance", attacker: "Ronin", target: "Ally", coin: 1, chance: 0.5 }]);
    expect(shot(state, ["Ronin", "Whiz"], [10, 3]).some((s) => s.op === "miss_chance")).toBe(false);
    expect(shot(state, ["Brute", "Ally"], [10, 3]).some((s) => s.op === "miss_chance")).toBe(false);
  });

  test("Whiz may pick itself", () => {
    const state = invaded({ invade_option: `${SYSTEM}#mirage`, [`${SYSTEM}:mirage`]: "Whiz" });
    expect(shot(state, ["Ronin", "Whiz"], [1])[0]).toMatchObject({ op: "miss_chance", target: "Whiz" });
  });

  test("it ends at the end of Ronin's next turn, not the ally's", () => {
    const state = invaded({ invade_option: `${SYSTEM}#mirage`, [`${SYSTEM}:mirage`]: "Ally" });
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "Ally", turnOrdinal: 7 })).toEqual([]);
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "Ronin", turnOrdinal: 7 })).toMatchObject([{ target: "Ally", status: "Mirage" }]);
  });
});

describe("Neurospike — the wrong carrier", () => {
  test("a mech without the system is offered neither option", () => {
    expect(gatherInvadeOptions(field(), "Whiz", OVERLAY).map((o) => o.id)).toEqual([`${SYSTEM}#shrike_code`, `${SYSTEM}#mirage`]);
    expect(gatherInvadeOptions(field([]), "Whiz", OVERLAY)).toEqual([]);
  });

  test("its pre-answered Shrike Code is refused before the dice", () => {
    const plan = refereeIntent(field([]), invade({ invade_option: `${SYSTEM}#shrike_code` }), { actorId: "Whiz", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(plan.rejection?.message).toContain(`has no invade option "${SYSTEM}#shrike_code"`);
  });
});
