/**
 * The **engine resolution seam** for the `reserve_followup` atom (Executioner's Backswing Cut,
 * engine half).
 *
 * The highest point that observes the reservation-record composing with a REAL on_hit fire: a
 * TALENT-kind carrier (the atom rides the attacker's `base.pilotEffectIds`, walking_armory's real
 * shape — NOT a raw non-talent overlay injection), driven through the full `resolve()` over
 * scripted dice. A HIT with the carrier plants a "Backswing Cut Ready" reservation stamped with
 * `source`=attacker, `partner`=the just-hit target, `weapon`=the resolving weapon INSTANCE key
 * (the `AttackEvent.weaponInstance` thread), and the authored
 * expiry — and applying the resolution lands a live matching `StatusInstance`. A MISS plants
 * nothing (the clause's `match:{hit:true}`), and a second qualifying hit while one is live is a
 * no-op (idempotent-by-name; the real 1/round wall is the trigger clause's own `n{max:1}` cap).
 *
 * This is the ENGINE proof (the atom fires + threads identity correctly); the room-gate cash-in
 * (free + halved + consumed, and its four server-side rejections) is `encounterRoom`'s own seam.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type Combatant, type EncounterState, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const GM = "gm";
const RESERVATION = "Backswing Cut Ready";

/** The attacker-owned talent fixture: on a HIT, plant a weapon-pinned follow-up reservation on self. */
const FX_BACKSWING: OverlayEntry = {
  id: "fx_test_backswing_reserve",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "reserve_followup", status: RESERVATION, until: { kind: "turn", edge: "start", who: "source" } }],
    },
  ],
};

const HEAVY_MELEE: WeaponProfile = {
  id: "mw_backswing_blade",
  name: "Heavy Blade",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};
const WEAPON_KEY = weaponInstanceKey(HEAVY_MELEE);

function mech(id: string, pos: Combatant["pos"], over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** A vs B, A carries the Backswing talent + the Heavy Blade; B has evasion 0 so d20=15 hits. */
function buildArena(bStatuses: Combatant["statuses"] = []): EncounterState {
  return arena(
    { ...mech("A", squareCell(0, 0), { weapons: [HEAVY_MELEE], pilotEffectIds: [FX_BACKSWING.id] }) },
    { ...mech("B", squareCell(1, 0), { evasion: 0}), statuses: bStatuses },
  );
}

const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [FX_BACKSWING.id]: FX_BACKSWING }, interactive: false };

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: HEAVY_MELEE.id,
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function reservationStep(r: Resolved): StatusAddStep | undefined {
  return r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === RESERVATION);
}

describe("reserve_followup — engine resolution seam (ll0-executioner, decisions/0109)", () => {
  test("a HIT plants the reservation stamped with source=attacker, partner=just-hit target, weapon=the resolving INSTANCE key, and the authored expiry", () => {
    const r = resolved(resolve({ state: buildArena(), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    const step = reservationStep(r);
    expect(step).toBeDefined();
    expect(step).toEqual({
      op: "status_add",
      target: "A", // planted on the attacker itself
      status: RESERVATION,
      expiry: { kind: "turn", edge: "start", who: "source" },
      appliedTurn: 0,
      source: "A",
      partner: "B", // the just-hit character, excluded from the follow-up
      weapon: WEAPON_KEY, // the SAME weapon instance that scored the hit
    });
  });

  test("applying the resolution lands a live StatusInstance carrying the weapon + partner facets (round-trips through applyResolved)", () => {
    const s0 = buildArena();
    const r = resolved(resolve({ state: s0, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    const applied = unwrap(applyEncounter(s0, { type: "apply_resolved", actorId: "A", steps: r.steps, kind: "attack" })).state;
    const inst = applied.combatants["A"]!.statuses.find((st) => st.name === RESERVATION);
    expect(inst).toBeDefined();
    expect(inst!.weapon).toBe(WEAPON_KEY);
    expect(inst!.partner).toBe("B");
    expect(inst!.source).toBe("A");
    expect(inst!.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
  });

  test("a MISS plants NO reservation (the clause's match:{hit:true})", () => {
    // B evasion 20 → d20=3 (total 5) misses.
    const s = arena(
      { ...mech("A", squareCell(0, 0), { weapons: [HEAVY_MELEE], pilotEffectIds: [FX_BACKSWING.id] }) },
      mech("B", squareCell(1, 0), { evasion: 20}),
    );
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([3, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toBeUndefined();
  });

  test("a second qualifying hit while a reservation is already live plants NO second reservation (idempotent-by-name; the 1/round cap lives on the trigger clause)", () => {
    // B already carries no reservation, but A already does — a second on_hit is a no-op.
    const s = buildArena();
    const withReservation = unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: "A",
        steps: [{ op: "status_add", target: "A", status: RESERVATION, expiry: { kind: "turn", edge: "start", who: "source" }, source: "A", partner: "B", weapon: WEAPON_KEY }],
        kind: "attack",
      }),
    ).state;
    const r = resolved(resolve({ state: withReservation, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: EFFECTS }));
    expect(reservationStep(r)).toBeUndefined();
  });
});
