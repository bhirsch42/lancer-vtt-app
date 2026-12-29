/**
 * Entry test — `t_executioner:1` (Executioner rank 1, "[rules text omitted]
 *  Superheavy melee weapon, you can make another melee attack with the same weapon as a
 * free action against a different character within Threat and line of sight. This attack deals
 * half damage, if successful."
 *
 * **MECHANIZED — `ll0-executioner-constrained-followup-attack` Phase 2 (`decisions/0109`).** The
 * reachability-at-integration proof (`pack-window-exposes-carrier-reachability-gaps`): the REAL
 * entry carried WHERE A TALENT REALLY LIVES (`base.pilotEffectIds`) reaches the
 * `reserve_followup` primitive through the genuine on_hit talent-gather path — a Heavy/Superheavy
 * MELEE hit plants a "Backswing Cut Ready" reservation stamped with the triggering weapon INSTANCE
 * (constraint 1: same weapon) and the just-hit target as its excluded `partner` (constraint 2:
 * different character), 1/round-capped; the gating controls (non-Heavy mount, a ranged weapon, a
 * miss) plant nothing.
 *
 * The CASH-IN half — the room authorizing the follow-up FREE + half-damage and consuming the
 * reservation, proven end-to-end from THIS real entry (the plant fires from the real on_hit clause,
 * then a genuine follow-up `request_attack` cashes it) — is `backend/src/encounterRoom.backswingFollowup.test.ts`'s
 * "end-to-end from the real t_executioner:1 entry" test (kept in the backend workspace so this pack
 * entry test imports no backend surface); that file also owns the isolated room-gate rejections.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, weaponInstanceKey, type Combatant, type EncounterState, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_executioner:1";
const GM = "gm";
const RESERVATION = "Backswing Cut Ready";

const HEAVY_BLADE: WeaponProfile = { id: "mw_heavy_blade", name: "Heavy Blade", type: "Melee", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const MAIN_BLADE: WeaponProfile = { id: "mw_main_blade", name: "Main Blade", type: "Melee", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const HEAVY_RIFLE: WeaponProfile = { id: "mw_heavy_rifle", name: "Heavy Rifle", type: "Rifle", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
const HEAVY_BLADE_KEY = weaponInstanceKey(HEAVY_BLADE);

function attacker(id: string, weapons: WeaponProfile[], statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, pilotEffectIds: [ENTITY_ID] },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

function target(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return { id, kind: "mech", name: id, base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], ...over }, current: { hp: 20, heat: 0 }, statuses: [] };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: Resolved | { kind: string }): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r as Resolved;
}

const reservationStep = (r: Resolved): StatusAddStep | undefined => r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === RESERVATION);

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0, ...over });

describe("t_executioner:1 — Backswing Cut reaches reserve_followup (ll0-executioner Phase 2)", () => {
  const entry = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry } };

  test("the shipped entry schema-validates as a single on_hit clause", () => {
    expect(entry.effects).toHaveLength(1);
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it as a talent", () => {
    const verdict = verifyEntryCarrier({ state: arena(attacker("A", [HEAVY_BLADE]), target("B")), combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("a Heavy MELEE hit plants the reservation, pinned to the triggering weapon INSTANCE with the just-hit target as the excluded partner", () => {
    const r = resolved(resolve({ state: arena(attacker("A", [HEAVY_BLADE]), target("B")), intent: ATTACK(HEAVY_BLADE.id), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toEqual({ op: "status_add", target: "A", status: RESERVATION, expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A", partner: "B", weapon: HEAVY_BLADE_KEY });
  });

  test("control — a MAIN-mount melee hit plants nothing (RAW: Heavy/Superheavy only)", () => {
    const r = resolved(resolve({ state: arena(attacker("A", [MAIN_BLADE]), target("B")), intent: ATTACK(MAIN_BLADE.id), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toBeUndefined();
  });

  test("control — a Heavy RANGED hit plants nothing (RAW: melee only)", () => {
    const r = resolved(resolve({ state: arena(attacker("A", [HEAVY_RIFLE]), target("B")), intent: ATTACK(HEAVY_RIFLE.id), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toBeUndefined();
  });

  test("control — a MISS plants nothing (match:{hit:true})", () => {
    const r = resolved(resolve({ state: arena(attacker("A", [HEAVY_BLADE]), target("B", { evasion: 30 })), intent: ATTACK(HEAVY_BLADE.id), input: diceInputSource(scriptedDiceSource([2, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toBeUndefined();
  });

  test("1/round: a SECOND Heavy-melee hit in the same round plants no second reservation (consumeResourceOnApply cap)", () => {
    let state = arena(attacker("A", [HEAVY_BLADE]), target("B"), target("C"));
    const first = resolved(resolve({ state, intent: ATTACK(HEAVY_BLADE.id), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(first)).toBeDefined();
    state = unwrap(applyEncounter(state, first.command)).state; // fold the plant + the cap-consume step
    // A second qualifying hit (at C) the same round — the cap is spent, so nothing new plants.
    const second = resolved(resolve({ state, intent: ATTACK(HEAVY_BLADE.id, { target: { kind: "unit", id: "C" } }), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(second)).toBeUndefined();
  });
});
