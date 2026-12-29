/**
 * Entry test — `t_duelist:2` (Duelist rank 2, "Blademaster", Core p.93): the pool, Parry and
 * Deflect (`ll1-granted-reactions` 3.2), Feint and Trip (3.3, 3.4).
 *
 * RAW: "1/round, when you hit with a MAIN MELEE weapon, you gain 1 BLADEMASTER DIE – a d6 – up to a
 * maximum of 3 BLADEMASTER DIE. … PARRY: As a reaction when you're hit by a melee attack, you gain
 * RESISTANCE to all damage, heat, and burn dealt by the attack. DEFLECT: As a reaction when you're
 * hit by a ranged attack, you may roll any number of BLADEMASTER DICE, expending them: if you roll a
 * 5+ on any of these dice, you gain RESISTANCE to all damage, heat, and burn dealt by the attack.
 * FEINT: As a free action, choose an adjacent character: when moving, you ignore engagement and
 * don't provoke reactions from your target until the start of your next turn. TRIP: As a quick
 * action, choose an adjacent character: they must pass an AGILITY save or fall PRONE. Whatever the
 * result, you may freely pass through their space until the end of your current turn, although you
 * can't end your turn in their space."
 *
 * The gain is an attacker-side on-hit clause; Parry and Deflect are damage-window offers on the
 * pilot vector (`compileAuthoredOffers`), each spending the reaction slot but with no 1/round cap
 * of its own. Feint and Trip are named action clauses (`t_duelist:2#Feint`, `#Trip`), driven
 * through the referee: the activation, then the duelist's move through `refereeMove`. The talent
 * rides `base.pilotEffectIds`, pinned by `verifyEntryCarrier`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, Resolved } from "@lancer-vtt/rules";
import { AUTHORED_MOVE_REACTION_ID, diceInputSource, MOVE_CHECKPOINT_CONSUMERS, moveCheckpointPromptId, OVERWATCH_CHECKPOINT_ID, refereeIntent, refereeMove, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_duelist:2";
const POOL = "blademaster_dice";

const MAIN_BLADE: WeaponProfile = {
  id: "mw_test_main_blade", name: "Main Blade", mount: "Main", type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false, overkill: false, reliable: 0,
};
const AUX_BLADE: WeaponProfile = { ...MAIN_BLADE, id: "mw_test_aux_blade", name: "Aux Blade", mount: "Auxiliary" };
const RIFLE: WeaponProfile = {
  id: "mw_test_rifle", name: "Rifle", mount: "Main", type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0,
};

const D = "duelist";
const H = "hostile";
const BRACE_PROMPT = `brace:${D}`;
// `<carrier>#<handlerIdx>:<target>`: the damage window gathers only the carrier's `on:"damage"`
// clauses, so Parry is idx 0 and Deflect idx 1.
const PARRY_PROMPT = `${D}#0:${D}`;
const DEFLECT_PROMPT = `${D}#1:${D}`;

/** `Resolved.reactionSpentBy` rides beside `r.command` (the room applies it as `spend_reaction`), so fold it by hand. */
function applyResolved(state: EncounterState, r: Resolved): EncounterState {
  let s = unwrap(applyEncounter(state, r.command)).state;
  for (const spent of r.reactionSpentBy ?? []) {
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: "authority", combatantId: spent.combatantId, name: spent.name })).state;
  }
  return s;
}

function duelist(opts: { dice?: number; withTalent?: boolean; weapons?: WeaponProfile[] } = {}): Combatant {
  return combatant(D, {
    weapons: opts.weapons ?? [MAIN_BLADE, AUX_BLADE],
    ...(opts.withTalent === false ? {} : { pilotEffectIds: [ENTITY_ID] }),
    ...(opts.dice !== undefined ? { resources: { [POOL]: opts.dice } } : {}),
    pos: squareCell(0, 0),
  });
}

function hostile(weapon: WeaponProfile): Combatant {
  return combatant(H, { weapons: [weapon], pos: squareCell(1, 0) });
}

/** Arena with `actorId`'s turn in progress: reaction windows open only in sequenced combat. */
function fightArena(actorId: string, ...cs: Combatant[]): EncounterState {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: actorId })).state;
}

function intent(attacker: string, target: string, weapon: WeaponProfile): RequestAttack {
  return { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: weapon.id, accuracy: 0 };
}

/** The duelist attacks the hostile. */
const strike = (weapon: WeaponProfile): RequestAttack => intent(D, H, weapon);

/** The hostile attacks the duelist, with the recorded prompt answers. */
const struck = (weapon: WeaponProfile, choices: Record<string, string>): RequestAttack => ({ ...intent(H, D, weapon), choices });

const shipped = loadEntry(ENTITY_ID);
/** Covering Fire Mark rides along so the Feint's authored-move-reaction skip has a live offer to suppress. */
const COVERING_FIRE_MARK = "Covering Fire Mark";
const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [COVERING_FIRE_MARK]: loadEntry(COVERING_FIRE_MARK) };

function run(state: EncounterState, attack: RequestAttack, opts: { dice: number[]; interactive?: boolean }) {
  return resolve({ state, intent: attack, input: diceInputSource(scriptedDiceSource(opts.dice)), actorId: "authority", effects: { interactive: opts.interactive ?? false, overlay } });
}

/**
 * The duelist's attack through the whole referee plan (the cap's consume steps ride beside
 * `r.command`, and the referee folds them), with the hostile's Brace declined.
 */
function refereed(state: EncounterState, attack: RequestAttack, dice: number[]): EncounterState {
  const answered = { ...attack, choices: { [`brace:${H}`]: "decline" } };
  const plan = refereeIntent(state, answered as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
  if (plan.rejection !== undefined || plan.needsDecision !== undefined) throw new Error("expected a complete plan");
  return plan.finalState;
}

const pool = (s: EncounterState): number => s.combatants[D]!.current.resources?.[POOL] ?? 0;
const damageTo = (r: Resolved, id: string): DamageStep => r.steps.find((s): s is DamageStep => s.op === "damage" && s.target === id)!;

// d20 10 (+2 vs EVA 8) hits; the weapon's d6 rolls 6.
const HIT = [10, 6];

describe("t_duelist:2 — the Blademaster pool", () => {
  test("reachability convention: the talent rides base.pilotEffectIds and verifyEntryCarrier accepts it", () => {
    expect(verifyEntryCarrier({ state: bareArena(duelist(), hostile(RIFLE)), combatantId: D, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("a Main Melee hit gains 1 die, and a second hit the same round gains nothing", () => {
    const state = fightArena(D, duelist(), hostile(RIFLE));
    const first = refereed(state, strike(MAIN_BLADE), HIT);
    expect(pool(first)).toBe(1);
    expect(pool(refereed(first, strike(MAIN_BLADE), HIT))).toBe(1);
  });

  test("the pool caps at 3", () => {
    const state = fightArena(D, duelist({ dice: 3 }), hostile(RIFLE));
    expect(pool(refereed(state, strike(MAIN_BLADE), HIT))).toBe(3);
  });

  test("a miss gains nothing", () => {
    const state = fightArena(D, duelist(), hostile(RIFLE));
    expect(pool(refereed(state, strike(MAIN_BLADE), [1]))).toBe(0);
  });

  test("wrong carrier: an Auxiliary melee hit gains nothing", () => {
    const state = fightArena(D, duelist(), hostile(RIFLE));
    expect(pool(refereed(state, strike(AUX_BLADE), HIT))).toBe(0);
  });

  test("wrong carrier: without the talent a Main Melee hit gains nothing", () => {
    const state = fightArena(D, duelist({ withTalent: false }), hostile(RIFLE));
    expect(pool(refereed(state, strike(MAIN_BLADE), HIT))).toBe(0);
  });
});

describe("t_duelist:2 — Parry", () => {
  test("a melee hit offers Parry to the duelist, by name", () => {
    const r = run(fightArena(H, duelist({ dice: 1 }), hostile(MAIN_BLADE)), struck(MAIN_BLADE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r).toMatchObject({ kind: "needs_decision", promptId: PARRY_PROMPT, who: D });
    if (r.kind !== "needs_decision") throw new Error("unreachable");
    expect(r.options).toEqual([
      { id: "use", label: "Use" },
      { id: "decline", label: "Decline" },
    ]);
  });

  test("accepted, Parry halves the melee hit, spends one die, and spends the reaction", () => {
    const state = fightArena(H, duelist({ dice: 2 }), hostile(MAIN_BLADE));
    const r = resolvedOrThrow(run(state, struck(MAIN_BLADE, { [PARRY_PROMPT]: "use" }), { dice: HIT }));
    expect(damageTo(r, D)).toMatchObject({ resisted: true, final: 3 });
    const after = applyResolved(state, r);
    expect(pool(after)).toBe(1);
    expect(after.activation.reactionSlot[D]).toBe(0);
  });

  test("declined, the hit lands in full and the die is kept", () => {
    const state = fightArena(H, duelist({ dice: 1 }), hostile(MAIN_BLADE));
    const r = resolvedOrThrow(run(state, struck(MAIN_BLADE, { [PARRY_PROMPT]: "decline" }), { dice: HIT }));
    expect(damageTo(r, D)).toMatchObject({ resisted: false, final: 6 });
    expect(pool(applyResolved(state, r))).toBe(1);
  });

  test("no 1/round cap of its own: with the slot refreshed by the duelist's own turn, a second Parry the same round is offered", () => {
    const base = fightArena(H, duelist({ dice: 2 }), hostile(MAIN_BLADE));
    const state: EncounterState = { ...base, activation: { ...base.activation, reactionUses: { [D]: { [ENTITY_ID]: 1 } } } };
    const r = run(state, struck(MAIN_BLADE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r).toMatchObject({ kind: "needs_decision", promptId: PARRY_PROMPT });
  });

  test("wrong trigger: a ranged hit never offers Parry", () => {
    const r = run(fightArena(H, duelist({ dice: 1 }), hostile(RIFLE)), struck(RIFLE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r.kind === "needs_decision" && r.promptId).not.toBe(PARRY_PROMPT);
  });

  test("wrong carrier: an empty pool, or no talent, offers nothing", () => {
    for (const d of [duelist({ dice: 0 }), duelist({ dice: 1, withTalent: false })]) {
      const r = run(fightArena(H, d, hostile(MAIN_BLADE)), struck(MAIN_BLADE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
      expect(r.kind).toBe("resolved");
    }
  });
});

describe("t_duelist:2 — Deflect", () => {
  test("a ranged hit offers only the dice counts the pool can pay", () => {
    const r = run(fightArena(H, duelist({ dice: 2 }), hostile(RIFLE)), struck(RIFLE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r).toMatchObject({ kind: "needs_decision", promptId: DEFLECT_PROMPT, who: D });
    if (r.kind !== "needs_decision") throw new Error("unreachable");
    expect(r.options).toEqual([
      { id: "1", label: "1 die" },
      { id: "2", label: "2 dice" },
      { id: "decline", label: "Decline" },
    ]);
  });

  test("two dice rolling 4 and 6 resist, and both dice are spent", () => {
    const state = fightArena(H, duelist({ dice: 2 }), hostile(RIFLE));
    const r = resolvedOrThrow(run(state, struck(RIFLE, { [DEFLECT_PROMPT]: "2" }), { dice: [...HIT, 4, 6] }));
    expect(damageTo(r, D)).toMatchObject({ resisted: true, final: 3 });
    const after = applyResolved(state, r);
    expect(pool(after)).toBe(0);
    expect(after.activation.reactionSlot[D]).toBe(0);
  });

  test("two dice rolling 3 and 4 do not resist, and both dice are still spent", () => {
    const state = fightArena(H, duelist({ dice: 3 }), hostile(RIFLE));
    const r = resolvedOrThrow(run(state, struck(RIFLE, { [DEFLECT_PROMPT]: "2" }), { dice: [...HIT, 3, 4] }));
    expect(damageTo(r, D)).toMatchObject({ resisted: false, final: 6 });
    expect(pool(applyResolved(state, r))).toBe(1);
  });

  test("wrong trigger: a melee hit never offers Deflect", () => {
    const r = run(fightArena(H, duelist({ dice: 1 }), hostile(MAIN_BLADE)), struck(MAIN_BLADE, { [BRACE_PROMPT]: "decline", [PARRY_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r.kind).toBe("resolved");
  });

  test("wrong carrier: an empty pool offers nothing", () => {
    const r = run(fightArena(H, duelist({ dice: 0 }), hostile(RIFLE)), struck(RIFLE, { [BRACE_PROMPT]: "decline" }), { dice: HIT, interactive: true });
    expect(r.kind).toBe("resolved");
  });
});

// ── Feint and Trip: named action clauses, taken through the referee ─────────────────────────────

const FEINT = `${ENTITY_ID}#Feint`;
const R = "ronin";
const G = "goliath";
/** Threat 3, so Goliath threatens the duelist's starting cell from 3 away. */
const LANCE: WeaponProfile = { ...MAIN_BLADE, id: "mw_test_lance", name: "Lance", range: [{ kind: "threat", val: 3 }] };

/**
 * The duelist at (0,0) with Ronin adjacent at (0,1) and Goliath at (3,1). A move along y=0 to (5,0)
 * steps into Goliath's engagement at (2,0), and both hostiles threaten the start cell.
 */
function feintArena(opts: { dice?: number; withTalent?: boolean; roninAt?: [number, number] } = {}): EncounterState {
  const [rx, ry] = opts.roninAt ?? [0, 1];
  return fightArena(
    D,
    combatant(D, {
      weapons: [MAIN_BLADE],
      speed: 6,
      ...(opts.withTalent === false ? {} : { pilotEffectIds: [ENTITY_ID] }),
      resources: { [POOL]: opts.dice ?? 1 },
      pos: squareCell(0, 0),
    }),
    combatant(R, { allegiance: "npc", weapons: [LANCE], pos: squareCell(rx, ry) }),
    combatant(G, { allegiance: "npc", weapons: [LANCE], pos: squareCell(3, 1) }),
  );
}

function plan(state: EncounterState, intent: GenericResolutionIntent, dice: number[] = []) {
  return refereeIntent(state, intent, { actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
}

const activate = (action: string, target: string): GenericResolutionIntent => ({ type: "request_activate", actor: D, action, target }) as GenericResolutionIntent;
/** The duelist's move straight along y=0 to (x,0), through the move referee, with the recorded checkpoint answers. */
const moveTo = (state: EncounterState, to: [number, number], choices: Record<string, string> = {}) =>
  refereeMove(
    state,
    { type: "request_move", combatantId: D, to: squareCell(...to), path: Array.from({ length: to[0] + 1 }, (_, x) => squareCell(x, 0)), choices },
    { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS },
  );
const overwatchPrompt = (watcher: string) => moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, watcher);

/** The activation's finished plan, or a throw naming why it stopped. */
function activated(state: EncounterState, action: string, target: string): EncounterState {
  const p = plan(state, activate(action, target));
  if (p.rejection !== undefined) throw new Error(`rejected: ${p.rejection.message}`);
  if (p.needsDecision !== undefined) throw new Error(`halted on ${p.needsDecision.promptId}`);
  return p.finalState;
}

describe("t_duelist:2 — Feint", () => {
  test("Feint and Trip are named action clauses, so the bare rank id is not an action", () => {
    expect(shipped.effects.filter((e) => e.kind === "action").map((e) => e.kind === "action" && [e.name, e.activation])).toEqual([
      ["Feint", "free"],
      ["Trip", "quick"],
    ]);
    expect(plan(feintArena(), activate(ENTITY_ID, R)).rejection?.message).toMatch(/does not carry "t_duelist:2"/);
  });

  test("Feint on an adjacent hostile spends a die and marks the duelist, partnered to the target, until the start of its next turn", () => {
    const after = activated(feintArena({ dice: 2 }), FEINT, R);
    expect(pool(after)).toBe(1);
    expect(after.combatants[D]!.statuses).toContainEqual(
      expect.objectContaining({ name: "Feinting", partner: R, expiry: { kind: "turn", edge: "start", who: "target" } }),
    );
  });

  test("the move ignores engagement, Ronin is never offered Overwatch, and Goliath still is", () => {
    const feinted = activated(feintArena(), FEINT, R);
    const halted = moveTo(feinted, [5, 0]);
    expect(halted.needsDecision?.promptId).toBe(overwatchPrompt(G));
    const done = moveTo(feinted, [5, 0], { [overwatchPrompt(G)]: "decline" });
    expect(done.rejection).toBeUndefined();
    expect(done.needsDecision).toBeUndefined();
    expect(done.finalState.combatants[D]!.pos).toEqual(squareCell(5, 0));
  });

  test("control: without the Feint, Ronin is offered Overwatch first and Goliath's engagement stops the move", () => {
    const state = feintArena();
    expect(moveTo(state, [5, 0]).needsDecision?.promptId).toBe(overwatchPrompt(R));
    const answered = { [overwatchPrompt(R)]: "decline", [overwatchPrompt(G)]: "decline" };
    expect(moveTo(state, [5, 0], answered).rejection?.message).toMatch(/stopped by engagement at 2,0/);
  });

  test("an authored move reaction (Covering Fire) is suppressed only for the feinted target", () => {
    const markedBy = (caster: string): EncounterState => {
      const feinted = activated(feintArena(), FEINT, R);
      const d = feinted.combatants[D]!;
      return { ...feinted, combatants: { ...feinted.combatants, [D]: { ...d, statuses: [...d.statuses, { name: COVERING_FIRE_MARK, expiry: { kind: "until_removed" }, source: caster }] } } };
    };
    const coveringFirePrompt = (caster: string) => moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, caster);
    const goliathDeclined = { [overwatchPrompt(G)]: "decline" };
    expect(moveTo(markedBy(R), [5, 0], goliathDeclined).needsDecision).toBeUndefined();
    expect(moveTo(markedBy(G), [5, 0], goliathDeclined).needsDecision?.promptId).toBe(coveringFirePrompt(G));
  });

  test("a manual Overwatch by the feinted target is refused; Goliath's is not", () => {
    const feinted = activated(feintArena(), FEINT, R);
    const shot = (attacker: string): GenericResolutionIntent =>
      ({ type: "request_attack", attacker, target: { kind: "unit", id: D }, weapon: LANCE.id, accuracy: 0, reaction: true }) as GenericResolutionIntent;
    expect(plan(feinted, shot(R)).rejection?.message).toMatch(/feinting/);
    expect(plan(feinted, shot(G), HIT).rejection).toBeUndefined();
  });

  test("wrong carrier: an empty pool, a target two spaces away, or no talent refuses the Feint", () => {
    expect(plan(feintArena({ dice: 0 }), activate(FEINT, R)).rejection?.message).toMatch(/blademaster dice is at least 1/);
    expect(plan(feintArena({ roninAt: [0, 2] }), activate(FEINT, R)).rejection?.message).toMatch(/ronin is adjacent to duelist/);
    expect(plan(feintArena({ withTalent: false }), activate(FEINT, R)).rejection?.message).toMatch(/does not carry/);
  });
});

const TRIP = `${ENTITY_ID}#Trip`;

/** The duelist at (0,0) with Ronin adjacent at (1,0), squarely in the way of a move along y=0. */
function tripArena(opts: { dice?: number; withTalent?: boolean; roninAt?: [number, number] } = {}): EncounterState {
  const [rx, ry] = opts.roninAt ?? [1, 0];
  return fightArena(
    D,
    combatant(D, {
      weapons: [MAIN_BLADE],
      speed: 6,
      ...(opts.withTalent === false ? {} : { pilotEffectIds: [ENTITY_ID] }),
      resources: { [POOL]: opts.dice ?? 1 },
      pos: squareCell(0, 0),
    }),
    combatant(R, { allegiance: "npc", pos: squareCell(rx, ry) }),
  );
}

/** The duelist's move along y=0 to (x,0), with no checkpoint consumers (Trip is about occupancy, not reactions). */
function walk(state: EncounterState, x: number) {
  const path = Array.from({ length: x + 1 }, (_, i) => squareCell(i, 0));
  return refereeMove(state, { type: "request_move", combatantId: D, to: squareCell(x, 0), path }, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
}

/** Trip Ronin, whose Agility save rolls `save` against the duelist's save target of 10. */
function tripped(state: EncounterState, save: number): EncounterState {
  const p = plan(state, activate(TRIP, R), [save]);
  if (p.rejection !== undefined) throw new Error(`rejected: ${p.rejection.message}`);
  if (p.needsDecision !== undefined) throw new Error(`halted on ${p.needsDecision.promptId}`);
  return p.finalState;
}

const prone = (s: EncounterState): boolean => s.combatants[R]!.statuses.some((st) => st.name === "Prone");

describe("t_duelist:2 — Trip", () => {
  test("a failed Agility save knocks the target Prone, spends a die, and marks the duelist until the end of this turn", () => {
    const after = tripped(tripArena({ dice: 2 }), 5);
    expect(prone(after)).toBe(true);
    expect(pool(after)).toBe(1);
    expect(after.combatants[D]!.statuses).toContainEqual(expect.objectContaining({ name: "Tripping", partner: R, expiry: { kind: "this_turn" } }));
  });

  test("a passed save leaves the target standing, and the duelist may still pass through", () => {
    const after = tripped(tripArena(), 15);
    expect(prone(after)).toBe(false);
    expect(after.combatants[D]!.statuses.some((s) => s.name === "Tripping")).toBe(true);
  });

  test("the duelist paths through the tripped character's space, but may not end there", () => {
    const after = tripped(tripArena(), 5);
    const through = walk(after, 2);
    expect(through.rejection).toBeUndefined();
    expect(through.finalState.combatants[D]!.pos).toEqual(squareCell(2, 0));
    expect(walk(after, 1).rejection?.message).toMatch(/ends at 1,0, where duelist cannot stop/);
  });

  test("control: without the Trip, the path through Ronin is refused", () => {
    expect(walk(tripArena(), 2).rejection?.message).toMatch(/blocked at 1,0/);
  });

  test("wrong carrier: an empty pool, a target two spaces away, or no talent refuses the Trip", () => {
    expect(plan(tripArena({ dice: 0 }), activate(TRIP, R)).rejection?.message).toMatch(/blademaster dice is at least 1/);
    expect(plan(tripArena({ roninAt: [2, 0] }), activate(TRIP, R)).rejection?.message).toMatch(/ronin is adjacent to duelist/);
    expect(plan(tripArena({ withTalent: false }), activate(TRIP, R)).rejection?.message).toMatch(/does not carry/);
  });
});

