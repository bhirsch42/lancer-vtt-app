/**
 * Entry test — `t_nuclear_cavalier:1` (Nuclear Cavalier rank 1 "Aggressive Heat Bleed",
 * `ll0-dsl-primitives-2` Phase F pack re-author).
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_nuclear_cavalier.ranks[0].active_effects[0]):
 * "The first attack roll you make on your turn while in the Danger Zone deals +2 Heat on a
 * hit." — condition "Your first attack roll while in the Danger Zone", frequency "1/turn",
 * `damage: [{val:2, type:"Heat"}]`. A `triggered` clause at `on_hit` (adding Heat on a hit is
 * behavior, not a stat contribution — no `ModifierContribution` facet exists for it), gated on
 * `and(first_attack_this_turn, danger_zone(who:"self"))`, effect `[{op:"add_heat", amount:2,
 * target:"target"}]`.
 *
 * **PC content sweep (2026-09-25) — supersedes the `first_attack_this_turn` framing in this header.** An attack made before entering the Danger Zone no longer uses up the slot. A declared-phase clause with no effect spends the cap on the first qualifying roll, hit or miss; the on-hit rider carries the same cap and reads it before that spend lands.
 * `firstAttackThisTurn` (every attack since the carrier's own turn started) is no longer used: the
 * clause is gated on `on_turn(self)` (an Overwatch on someone else's turn is out) and capped once per
 * own turn (`consumeResourceOnApply` with `per: "own_turn"`), so "first" counts only attacks the
 * clause matches. The "already spent" controls set that cap counter (`SPENT_THIS_TURN`); the
 * room-level proofs are `backend/src/firstAttackOnYourTurn.test.ts`.
 *
 * **The mechanism (verified before writing this entry test):** `danger_zone` reads `heat >=
 * maxHeat/2` directly off `PredicateContext.state` (a dedicated op, not a `stat` extension — a
 * `stat` predicate compares to an authored literal, never another stat, so it can't express a
 * per-combatant-derived threshold; `predicate.ts`'s own `DangerZonePredicate` doc explains this
 * in full). `first_attack_this_turn` rides the Phase-A fired `turn_start`/`on_attack_declared`
 * points, reaching a `triggered` clause's `condition` since the trigger-context engine-follow-up
 * (the CLOSED Gotcha in `projects/ll0-dsl-primitives-2.md`). `interpret.test.ts`'s "danger_zone
 * predicate" describe block's last case ("composes with first_attack_this_turn…") is the direct
 * unit precedent for this exact compound gate. **`target: "target"` on the `add_heat` atom is
 * load-bearing and EXPLICIT (foreman-mandated RAW correction, `decisions/0083`)**: the RAW
 * `damage: [{val:2, type:"Heat"}]` array is weapon-located, the same shape ordinary weapon
 * damage takes — an attack that "deals Heat" deals it to the thing HIT, not the attacker. At
 * `on_hit`, `EffectContext.actors.target` is the ENEMY being hit (the fired event's
 * `primaryTarget`); `act_invade`'s `add_heat target:"target"` is the SAME-direction precedent
 * (heat dealt to the party being hit), not an inverse. The Danger-Zone gate is unaffected by
 * this correction — it still reads the ATTACKER's own heat (`danger_zone(who:"self")`) as the
 * activation condition; only the effect's recipient was wrong as first shipped. This entry test's
 * controls prove the heat lands on the ENEMY (the on-hit target), and that the rider adds
 * nothing to the attacker's own heat.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  resourceCapKey,
  resourceCapRawKey,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type HeatDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_nuclear_cavalier:1";
/** The entry's once-per-own-turn cap counter; `1` means already spent this turn. */
const SPENT_THIS_TURN = resourceCapKey(resourceCapRawKey({ key: ENTITY_ID, per: "own_turn" }));

const WEAPON: WeaponProfile = {
  id: "mw_plain_weapon",
  name: "Plain Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function attacker(id: string, opts: { heat: number; maxHeat?: number; spent?: number; pilotEffectIds?: string[] }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: opts.maxHeat ?? 10,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [WEAPON],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: opts.heat, ...(opts.spent !== undefined ? { resources: { [SPENT_THIS_TURN]: opts.spent } } : {}) },
    statuses: [],
  };
}

/**
 * The on-hit ENEMY. Carries a heat track (`maxHeat`) so the rider's `add_heat target:"target"`
 * lands as a plain `heat_delta` step — omitting `maxHeat` would route the atom through
 * `heatAsEnergyDamage` instead (a no-heat-track target takes the Heat as Energy damage, per
 * `interpret.ts`'s `add_heat` handler), which is a real engine behavior but not what this
 * entry test is proving.
 */
function target(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 10, maxHeat: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function heatDeltaOf(r: Resolved): HeatDeltaStep | undefined {
  return r.steps.find((s): s is HeatDeltaStep => s.op === "heat_delta");
}

/** All heat_delta steps landing on a specific combatant id (there can be zero or more). */
function heatDeltasFor(r: Resolved, combatantId: string): HeatDeltaStep[] {
  return r.steps.filter((s): s is HeatDeltaStep => s.op === "heat_delta" && s.target === combatantId);
}

/** Fire A's weapon at B. `toHitRoll` chooses hit (>= evasion 8) or miss. */
function fireAt(
  toHitRoll: number,
  opts: { heat: number; maxHeat?: number; spent?: number; overlay: Record<string, OverlayEntry> },
): Resolved {
  const state = arena(
    attacker("A", { heat: opts.heat, maxHeat: opts.maxHeat, spent: opts.spent, pilotEffectIds: [ENTITY_ID] }),
    target("B"),
  );
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([toHitRoll, 3])),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_nuclear_cavalier:1 — Aggressive Heat Bleed's +2 Heat on the first hit of the turn while in the Danger Zone", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the on-hit compound-gated add_heat trigger", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          consumeResourceOnApply: { key: "t_nuclear_cavalier:1", max: 1, per: "own_turn" },
          effect: [],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          consumeResourceOnApply: { key: "t_nuclear_cavalier:1", max: 1, per: "own_turn" },
          effect: [{ op: "add_heat", amount: 2, target: "target" }],
        },
      ],
    });
  });

  test("first attack + in the Danger Zone (heat at exactly half maxHeat, the inclusive boundary) + a HIT: +2 Heat lands on the ENEMY (the on-hit target), and the rider adds nothing to the attacker's own heat", () => {
    const r = fireAt(10, { heat: 5, maxHeat: 10, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } }); // heat 5 >= maxHeat/2 (5)
    expect(heatDeltasFor(r, "B")).toEqual([{ op: "heat_delta", target: "B", delta: 2 }]);
    expect(heatDeltasFor(r, "A")).toEqual([]);
  });

  test("control: the once-per-own-turn cap is already spent → no Heat added", () => {
    const r = fireAt(10, { heat: 5, maxHeat: 10, spent: 1, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    expect(heatDeltaOf(r)).toBeUndefined();
  });

  test("control: first attack but NOT in the Danger Zone (heat one below half maxHeat) → no Heat added (the danger_zone conjunct holds)", () => {
    const r = fireAt(10, { heat: 4, maxHeat: 10, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    expect(heatDeltaOf(r)).toBeUndefined();
  });

  test("control: first attack + in the Danger Zone, but the attack MISSES → no Heat added (the clause is on_hit, not on_attack_declared)", () => {
    const r = fireAt(1, { heat: 5, maxHeat: 10, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } }); // 1+2=3 < evasion 8 -> miss
    const toHit = r.steps.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ result: "miss" });
    expect(heatDeltaOf(r)).toBeUndefined();
  });

  test("control: without the entity in the overlay, an otherwise-qualifying hit gets no Heat rider (honest degrade)", () => {
    const r = fireAt(10, { heat: 5, maxHeat: 10, overlay: { ...SEED_OVERLAY } });
    expect(heatDeltaOf(r)).toBeUndefined();
  });
});

// ll1-readiness 3.5: heat an effect adds past the Heat Cap overheats, as attack heat does (RAW
// p.67: exceeding the cap marks 1 Stress and rolls the Overheating table, then clears heat). The
// +2 on a target at 9/10 heat fills it to the cap, marks Stress, rolls the table, clears the heat
// and re-takes the 1 point over.
describe("t_nuclear_cavalier:1 — the +2 Heat overheats a target near its cap", () => {
  test("target at 9/10 heat with 4 Stress: fill to cap, mark 1 Stress, roll the Overheating table, clear, re-take 1", () => {
    const shipped = loadEntry(ENTITY_ID);
    const b = target("B");
    const hot: Combatant = { ...b, base: { ...b.base, maxStress: 4 }, current: { ...b.current, heat: 9, stress: 4 } };
    const state = arena(attacker("A", { heat: 5, maxHeat: 10, pilotEffectIds: [ENTITY_ID] }), hot);
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
    // d20 10 hits; the damage d6 3; the Overheating table's 1d6 (1 Stress marked) 6 = Emergency Shunt.
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 6])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }));
    const onB = r.steps.filter((s) => "target" in s && s.target === "B" && ["heat_delta", "stress_delta", "table_check"].includes(s.op));
    expect(onB.map((s) => s.op)).toEqual(["heat_delta", "stress_delta", "table_check", "heat_delta", "heat_delta"]);
    expect(r.steps.find((s) => s.op === "table_check" && s.target === "B")).toMatchObject({ kind: "overheating", dice: [6], row: "Emergency Shunt" });
    const after = unwrap(applyEncounter(state, r.command)).state.combatants.B!;
    expect(after.current.stress).toBe(3);
    expect(after.current.heat).toBe(1);
  });
});
