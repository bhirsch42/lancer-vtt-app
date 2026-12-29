/**
 * Entry test — `t_black_thumb:2` "Rodeo" (Black Thumb rank 2, Long Rim) and its rider status
 * `Rodeo Rider`. RAW (`@massif/long-rim-data@1.2.2`, `lib/talents.json`, `t_black_thumb.ranks[1]`):
 * the protocol starts a rodeo with a personal shield; the pilot is a valid target, immune to
 * involuntary movement, occupies the mech's space and moves with it; losing the shield forces it
 * back inside and locks a restart out for the following turn; End Rodeo is a quick action; while in
 * rodeo the pilot takes only Extinguish, Field Repair or Rig Vents.
 *
 * The carrier is a REAL `spawnMech` over the merged compendium (core + Long Rim), as rank 1's test
 * does, and every action fires through the real `refereeIntent`. Wrong carrier: the same mech with
 * Black Thumb at rank 1 only cannot start a rodeo, and no repair action does anything outside one.
 * While the rodeo runs the mech idles: the status walls refuse its moves, reactions and every action
 * but the rodeo's own.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyRoster, emptyEncounter, emptyRoster, hasStatus, squareCell, voluntaryMoveBar, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { checkActorStatusLegality, checkReactionStatusLegality, diceInputSource, enumerateActions, refereeCommand, refereeIntent, resolve, scriptedDiceSource, spawnMech, SEED_OVERLAY, type GenericResolutionIntent } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const RANK2 = "t_black_thumb:2";
const RIDER = "mech:pilot";
const EVEREST = "mf_standard_pattern_i_everest";
const ids = ["t_black_thumb:1", RANK2, "Personal Shield", "Rodeo Rider", "Extinguished"] as const;
const OVERLAY = { ...SEED_OVERLAY, ...Object.fromEntries(ids.map((id) => [id, loadEntry(id)])) };
const compendium = loadCoreCompendium();

const RODEO = `${RANK2}#Rodeo`;
const END = `${RANK2}#End Rodeo`;
const EXTINGUISH = `${RANK2}#Extinguish`;
const FIELD_REPAIR = `${RANK2}#Field Repair`;
const RIG_VENTS = `${RANK2}#Rig Vents`;

/** The Black Thumb mech at `rank`, through the real roster reducer and `spawnMech`, beside an NPC attacker. */
function arena(rank: number): EncounterState {
  let r = emptyRoster();
  r = unwrap(applyRoster(r, { type: "create_pilot", actorId: "gm", pilotId: "p1", name: "Aleera Nydan", callsign: "Blue Fox", owner: null }, { compendium })).state;
  r = unwrap(applyRoster(r, { type: "set_level", actorId: "gm", pilotId: "p1", level: 1 }, { compendium })).state;
  r = unwrap(applyRoster(r, { type: "set_talent_rank", actorId: "gm", pilotId: "p1", talentId: "t_black_thumb", rank }, { compendium })).state;
  r = unwrap(applyRoster(r, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, { compendium })).state;
  r = unwrap(applyRoster(r, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, { compendium })).state;
  const spawned = spawnMech({ combatantId: "mech", pilotData: r.pilots["p1"]!, mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(`spawnMech failed: ${spawned.error}`);
  const mech: Combatant = { ...spawned.value, pos: squareCell(2, 2) };
  const attacker: Combatant = {
    id: "atk",
    kind: "npc",
    name: "Attacker",
    base: {
      allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "w", name: "Rifle", damage: { count: 0, sides: 0, bonus: 5, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(6, 2),
  };
  let s = emptyEncounter("enc", "Arena");
  for (const c of [mech, attacker]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return acting(s, "mech");
}

function acting(s: EncounterState, actor: string): EncounterState {
  // A fresh turn each time, so a `turn` expiry stamped on an earlier turn can lapse.
  return { ...s, activation: { ...s.activation, turnOrdinal: s.activation.turnOrdinal + 1, turn: { phase: "acting", actor, budget: { actions: 2, move: 4 } } } } as EncounterState;
}

function plan(state: EncounterState, action: string, choices?: Record<string, string>) {
  const intent = { type: "request_activate", actor: "mech", action, ...(choices ? { choices } : {}) } as GenericResolutionIntent;
  return refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
}

/** Fire one of the mech's rank-2 actions through the real referee. */
function activate(state: EncounterState, action: string, choices?: Record<string, string>): EncounterState {
  const p = plan(state, action, choices);
  if (p.rejection) throw new Error(`${action} rejected: ${p.rejection.message}`);
  return p.finalState;
}

/** The referee refuses `action` with a reason naming `why`. */
function expectRefused(state: EncounterState, action: string, why: string): void {
  expect(plan(state, action).rejection?.message).toContain(why);
}

/** One hit from `atk` on the rider, through `resolve`, applied; `riderHpDelta` sums the HP it moved. */
function shootRiderWithSteps(state: EncounterState): { state: EncounterState; riderHpDelta: number } {
  const atkTurn = acting(state, "atk");
  const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: RIDER }, accuracy: 0 };
  const r = resolve({ state: atkTurn, intent, input: diceInputSource(scriptedDiceSource([18])), actorId: "gm", effects: { overlay: OVERLAY } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const riderHpDelta = r.steps.reduce((sum, st) => (st.op === "hp_delta" && st.target === RIDER ? sum + st.delta : sum), 0);
  return { state: unwrap(applyEncounter(atkTurn, { type: "apply_resolved", actorId: "gm", steps: r.steps, kind: "attack" })).state, riderHpDelta };
}
const shootRider = (state: EncounterState): EncounterState => shootRiderWithSteps(state).state;

const statusOn = (s: EncounterState, id: string, name: string) => hasStatus(s.combatants[id]?.statuses ?? [], name);
const withMech = (s: EncounterState, patch: Partial<Combatant>): EncounterState => ({ ...s, combatants: { ...s.combatants, mech: { ...s.combatants["mech"]!, ...patch } } });

describe(`${RANK2} — reachability`, () => {
  test("spawnMech freezes the rank and the bar offers the five named actions", () => {
    const mech = arena(2).combatants["mech"]!;
    expect(mech.base.pilotEffectIds).toContain(RANK2);
    const rows = enumerateActions({ combatant: mech, compendium, overlay: OVERLAY }).map((d) => d.id);
    expect(rows).toEqual(expect.arrayContaining([RODEO, END, EXTINGUISH, FIELD_REPAIR, RIG_VENTS]));
  });

  test("WRONG CARRIER: at rank 1 the bar has no Rodeo, and firing it anyway starts nothing", () => {
    const s = arena(1);
    expect(enumerateActions({ combatant: s.combatants["mech"]!, compendium, overlay: OVERLAY }).map((d) => d.id)).not.toContain(RODEO);
    const p = plan(s, RODEO);
    expect(p.rejection === undefined ? p.finalState.combatants[RIDER] : undefined).toBeUndefined();
  });
});

describe(`${RANK2} — the rodeo`, () => {
  test("the protocol mints the pilot on the mech's space with the shield, without Unpiloting the mech", () => {
    const s = activate(arena(2), RODEO);
    const rider = s.combatants[RIDER]!;
    expect(rider.kind).toBe("pilot");
    expect(rider.pos).toEqual(squareCell(2, 2));
    expect(rider.statuses.find((st) => st.name === "Rodeo Rider")?.partner).toBe("mech");
    expect(rider.statuses.find((st) => st.name === "Personal Shield")?.expiry).toEqual({ kind: "scene" });
    expect(s.combatants["mech"]!.statuses.find((st) => st.name === "Black Thumb Rodeo")?.partner).toBe(RIDER);
    expect(statusOn(s, "mech", "Unpiloted")).toBe(false);
    expect(s.order).not.toContain(RIDER); // a target, never an actor
  });

  test("a second Rodeo while one runs is gated off", () => {
    const s = activate(arena(2), RODEO);
    expectRefused(acting(s, "mech"), RODEO, "is not Black Thumb Rodeo");
  });

  test("the rider moves when the mech moves: a Ram knocks the mech back and the rider goes with it", () => {
    const s = acting(activate(arena(2), RODEO), "atk");
    const near = { ...s, combatants: { ...s.combatants, atk: { ...s.combatants["atk"]!, pos: squareCell(3, 2) } } };
    const intent = { type: "request_attack", attacker: "atk", weapon: "act_ram", target: { kind: "unit", id: "mech" }, accuracy: 0, choices: { ram_push: "push" } } as GenericResolutionIntent;
    const p = refereeIntent(near, intent, { actorId: "gm", dice: scriptedDiceSource([18, 1]), overlay: OVERLAY, checkpointConsumers: [] });
    if (p.rejection) throw new Error(p.rejection.message);
    const moved = p.finalState.combatants["mech"]!.pos;
    expect(moved).not.toEqual(squareCell(2, 2));
    expect(p.finalState.combatants[RIDER]!.pos).toEqual(moved);
  });

  test("the mech idles: no move, no other action, no reaction; the rodeo's own actions stay open", () => {
    const s = activate(arena(2), RODEO);
    const mech = s.combatants["mech"]!;
    expect(voluntaryMoveBar(mech)).toContain("Black Thumb Rodeo");
    for (const actionId of ["skirmish", "act_hide", null]) expect(checkActorStatusLegality({ state: s, actor: "mech", actionId }).ok).toBe(false);
    for (const actionId of [END, FIELD_REPAIR]) expect(checkActorStatusLegality({ state: s, actor: "mech", actionId }).ok).toBe(true);
    expect(checkReactionStatusLegality(s, "mech").ok).toBe(false);
    // CONTROL: the same mech out of the rodeo moves and acts.
    const out = activate(s, END);
    expect(voluntaryMoveBar(out.combatants["mech"]!)).toBeNull();
    expect(checkActorStatusLegality({ state: out, actor: "mech", actionId: "skirmish" }).ok).toBe(true);
  });

  test("the rider is immune to involuntary movement: a Ram knocks the mech's pilot nowhere", () => {
    const s = acting(activate(arena(2), RODEO), "atk");
    const atk = { ...s.combatants["atk"]!, pos: squareCell(3, 2) };
    const near = { ...s, combatants: { ...s.combatants, atk } };
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", weapon: "act_ram", target: { kind: "unit", id: RIDER }, accuracy: 0, choices: { ram_push: "push" } };
    const r = resolve({ state: near, intent, input: diceInputSource(scriptedDiceSource([18, 1])), actorId: "gm", effects: { overlay: OVERLAY } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.some((st) => st.op === "forced_move" && st.target === RIDER && st.to !== null)).toBe(false);
    expect(r.warnings.some((w) => w.includes("can't be moved involuntarily"))).toBe(true);
  });

  test("a hit on the rider deals 0, then forces it back inside and locks the restart out", () => {
    const { state: shot, riderHpDelta } = shootRiderWithSteps(activate(arena(2), RODEO));
    expect(riderHpDelta).toBe(0); // the shield ate it
    expect(shot.combatants[RIDER]).toBeUndefined(); // forced back inside
    expect(statusOn(shot, "mech", "Black Thumb Rodeo")).toBe(false);
    expect(statusOn(shot, "mech", "Rodeo Lockout")).toBe(true);
    // "you cannot start a rodeo again on your following turn"
    expectRefused(acting(shot, "mech"), RODEO, "is not Rodeo Lockout");
  });

  test("the lockout ends with the mech's following turn", () => {
    const shot = shootRider(activate(arena(2), RODEO));
    const ended = refereeCommand(acting(shot, "mech"), { type: "end_turn", actorId: "gm", combatantId: "mech" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
    if (ended.rejection) throw new Error(ended.rejection.message);
    expect(statusOn(ended.finalState, "mech", "Rodeo Lockout")).toBe(false);
  });

  test("a mech destroyed mid-rodeo ends it, and its pilot is ejected beside the wreck as a unit with turns", () => {
    const riding = activate(arena(2), RODEO);
    const dying = withMech(riding, { current: { ...riding.combatants["mech"]!.current, hp: 1, structure: 1 } });
    const intent = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "mech" }, accuracy: 0 } as GenericResolutionIntent;
    const p = refereeIntent(acting(dying, "atk"), intent, { actorId: "gm", dice: scriptedDiceSource([18, 1, 1, 1, 1, 1, 1]), overlay: OVERLAY, checkpointConsumers: [] });
    if (p.rejection) throw new Error(p.rejection.message);
    const s = p.finalState;
    expect(statusOn(s, "mech", "Destroyed")).toBe(true);
    expect(statusOn(s, "mech", "Black Thumb Rodeo")).toBe(false);
    const pilot = s.combatants[RIDER]!;
    expect(statusOn(s, RIDER, "Rodeo Rider")).toBe(false);
    expect(pilot.pos).not.toEqual(squareCell(2, 2)); // beside the wreck, not on it
    expect(s.order).toContain(RIDER);
  });

  test("End Rodeo (quick) puts the pilot back with no lockout", () => {
    const s = activate(activate(arena(2), RODEO), END);
    expect(s.combatants[RIDER]).toBeUndefined();
    expect(statusOn(s, "mech", "Black Thumb Rodeo")).toBe(false);
    expect(statusOn(s, "mech", "Rodeo Lockout")).toBe(false);
  });
});

describe(`${RANK2} — the three repairs`, () => {
  const enemy = { source: "atk", expiry: { kind: "until_removed" } as const };
  const own = { source: "mech", expiry: { kind: "until_removed" } as const };

  test("Field Repair: Overshield 2 and clears the chosen Slowed", () => {
    const s = withMech(activate(arena(2), RODEO), { statuses: [...activate(arena(2), RODEO).combatants["mech"]!.statuses, { name: "Slowed", ...enemy }, { name: "Immobilized", ...enemy }] });
    const after = activate(s, FIELD_REPAIR, { t_black_thumb_field_repair: "slowed" });
    expect(after.combatants["mech"]!.current.resources?.["overshield"]).toBe(2);
    expect(statusOn(after, "mech", "Slowed")).toBe(false);
    expect(statusOn(after, "mech", "Immobilized")).toBe(true);
  });

  test("Field Repair can't clear a self-inflicted condition", () => {
    const base = activate(arena(2), RODEO);
    const s = withMech(base, { statuses: [...base.combatants["mech"]!.statuses, { name: "Immobilized", ...own }] });
    const after = activate(s, FIELD_REPAIR, { t_black_thumb_field_repair: "immobilized" });
    expect(statusOn(after, "mech", "Immobilized")).toBe(true);
  });

  test("Rig Vents: clears 2 Heat and the chosen Jammed", () => {
    const base = activate(arena(2), RODEO);
    const s = withMech(base, { current: { ...base.combatants["mech"]!.current, heat: 4 }, statuses: [...base.combatants["mech"]!.statuses, { name: "Jammed", ...enemy }] });
    const after = activate(s, RIG_VENTS, { t_black_thumb_rig_vents: "jammed" });
    expect(after.combatants["mech"]!.current.heat).toBe(2);
    expect(statusOn(after, "mech", "Jammed")).toBe(false);
  });

  test("Extinguish: clears all Burn and grants Resistance to Burn until the start of the next turn", () => {
    const base = activate(arena(2), RODEO);
    const s = withMech(base, { current: { ...base.combatants["mech"]!.current, burn: 3 } });
    const after = activate(s, EXTINGUISH);
    expect(after.combatants["mech"]!.current.burn ?? 0).toBe(0);
    expect(after.combatants["mech"]!.statuses.find((st) => st.name === "Extinguished")?.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
  });

  test("WRONG STATE: outside a rodeo the repairs do nothing", () => {
    const base = arena(2);
    const s = withMech(base, { current: { ...base.combatants["mech"]!.current, heat: 4, burn: 3 } });
    for (const action of [END, EXTINGUISH, FIELD_REPAIR, RIG_VENTS]) expectRefused(s, action, "is Black Thumb Rodeo");
  });
});
