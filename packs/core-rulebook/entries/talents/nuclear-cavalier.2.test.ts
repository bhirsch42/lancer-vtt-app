/**
 * Entry test — `t_nuclear_cavalier:2` (Nuclear Cavalier rank 2 "Fusion Hemorrhage").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_nuclear_cavalier.ranks[1]): "The first
 * ranged or melee attack roll you make on your turn while in the Danger Zone deals Energy
 * instead of Kinetic or Explosive and additionally deals +1d6 Energy bonus damage on a hit."
 * (`condition: "Your first ranged or melee attack roll while in the Danger Zone"`,
 * `frequency: "1/turn"`, a separate `bonus_damage:[{val:"1d6", type:"Energy"}]` entry). This is
 * the RANK-2 DELTA only — rank 1 (Aggressive Heat Bleed, +2 Heat, `t_nuclear_cavalier:1`) is a
 * separate entry, unaffected here.
 *
 * **Ranged-or-melee, NOT a negated complement (the AUTHORING-PLAYBOOK's own encoding
 * gotcha, `t_tactician:1`/`t_brawler:1`'s historical `not(ranged_attack)` bug for "melee
 * attack").** `match` is conjunctive-only, so the RAW disjunction is TWO clause-pairs, not one
 * `match`: a `ranged:true` arm (covers ranged weapon attacks) and a `weaponType:"Melee"` arm
 * (covers melee weapon attacks) — verified live against `resolve.ts`: a TECH attack (INVADE-
 * class) has `ranged:false` (the SAME as melee) but ALSO `weaponType: undefined`
 * (`predicate.ts`'s own doc: "weaponType/mount are undefined for a tech attack"), so
 * `weaponType:"Melee"` never spuriously matches it. Had this instead been authored as the
 * complement `ranged:false` for "melee," it would have wrongly matched every tech attack too
 * (structurally the exact bug class the playbook calls out) — the two positive arms here reach
 * RAW's "ranged or melee" honestly, excluding tech attacks by construction rather than by an
 * unproven negation. A hand-run probe against the live engine (not committed) confirmed: a
 * `RequestAttack` with `tech:true` produces `steps === [to_hit]` only — the engine's own
 * documented behavior that a tech attack emits no weapon-damage step at all — so neither arm's
 * `overrideDamageType` nor its `extra_damage` rider has anything to act on for a tech attack,
 * confirmed below as a control.
 *
 * **PC content sweep (2026-09-25):** the gates below read `on_turn(self)` + `danger_zone(self)`
 * with a shared once-per-own-turn cap (`per: "own_turn"`) instead of `firstAttackThisTurn`, so a
 * tech attack earlier in the turn no longer uses up the ranged-or-melee slot (the old disclosed
 * under-grant). The pre-roll override spends the cap; the on-hit bonus reads it before that spend
 * lands. The "already spent" control sets the cap counter (`SPENT_THIS_TURN`).
 *
 * **Facet 1 — `overrideDamageType` (pre-roll `modifier`).** Verified live: this facet folds
 * PRE-ROLL (`resolve.ts`'s `atkMods`, `attackPredicateContext` called with `natural20` absent
 * ⇒ `phase:"declared"`, `hit`/`crit` unset) and REPLACES the base type outright
 * (`dtype = overlayOverrideDamageType ?? weapon.damage.type`) — not a second damage instance.
 * `t_walking_armory:1`'s THUMPER/SHOCK/MAG ammo clauses are the live precedent for this exact
 * facet doing exactly this job. Gated `match:{firstAttackThisTurn:true, ranged:true|
 * weaponType:"Melee"}`, `condition:{op:"danger_zone", who:"self"}` (the SAME mechanism rank 1
 * already verified: reads the ATTACKER's own live heat, `heat >= maxHeat/2`, directly off
 * state).
 *
 * **Facet 2 — a `triggered` on-hit `extra_damage` (+1d6 Energy).** Mirrors `cb_overpower_
 * caliber`'s shipped precedent for a ROLLED bonus (`dice:{count:1,sides:6}`, never a flat
 * `amount:6` — Golden Rule fidelity). `on:"attack"`, `match:{hit:true, firstAttackThisTurn:
 * true, ranged:true|weaponType:"Melee"}`, same `danger_zone` condition, `effect:[{op:
 * "extra_damage", dice:{count:1,sides:6}, dtype:"energy", target:"target"}]`.
 *
 * **RECIPIENT (this talent line's own historical wrong-recipient bug on rank 1, before
 * `decisions/0083` fixed it):** `danger_zone(who:"self")` reads the CARRIER's (attacker's) own
 * heat — unchanged, correct. The +1d6 bonus damage is dealt TO THE ENEMY BEING HIT, exactly
 * like ordinary weapon damage — `target:"target"` on the `extra_damage` atom is load-bearing
 * and explicit, mirroring rank 1's corrected `add_heat target:"target"`. `overrideDamageType`
 * itself carries no `target`/`who` — it is a pure attacker-side resolution-math fold, not
 * directed at either combatant; only the `extra_damage` atom's recipient question actually
 * arises, and it is answered correctly (proven below: the bonus `hp_delta` lands on the
 * TARGET, never the attacker).
 *
 * A hand-run probe against the live engine (`resolve()`, not committed) confirmed the exact
 * step shapes asserted below before this entry test was written — the two-`damage`-step shape for
 * a qualifying hit (both `dtype:"energy"`), the single-`kinetic`-`damage`-step shape for every
 * control, and the tech attack's `[to_hit]`-only shape.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  ATTACK_ORDINAL_RESOURCE,
  resourceCapKey,
  resourceCapRawKey,
  emptyEncounter,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_nuclear_cavalier:2";
/** The entry's once-per-own-turn cap counter; `1` means already spent this turn. */
const SPENT_THIS_TURN = resourceCapKey(resourceCapRawKey({ key: ENTITY_ID, per: "own_turn" }));

const RANGED_WEAPON: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** `type: "Melee"` is load-bearing — it's the ONE fact the `weaponType:"Melee"` match arm reads. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_test_sword",
  name: "Test Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  type: "Melee",
  ap: false,
  overkill: false,
  reliable: 0,
};

function attacker(id: string, opts: { heat: number; maxHeat?: number; spent?: number; weapon: WeaponProfile }): Combatant {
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
      weapons: [opts.weapon],
      pilotEffectIds: [ENTITY_ID],
    },
    current: { hp: 10, heat: opts.heat, ...(opts.spent !== undefined ? { resources: { [SPENT_THIS_TURN]: opts.spent } } : {}) },
    statuses: [],
  };
}

/** The on-hit ENEMY (kept a comfortable EVA/E-DEF 8 so a d20+2=17 hits but a d20+2=3 misses). */
function target(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 20, maxHeat: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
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

function damageStepsOf(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

/** Fire A's weapon at B. Scripted `[toHitRoll, primaryDie, bonusDie]` — 3 draws covers every non-crit case below (a crit would need more; none of these fixtures crit). */
function fireAt(
  toHitRoll: number,
  opts: { heat: number; maxHeat?: number; spent?: number; weapon: WeaponProfile; tech?: boolean; overlay: Record<string, OverlayEntry> },
): Resolved {
  const state = arena(attacker("A", { heat: opts.heat, maxHeat: opts.maxHeat, spent: opts.spent, weapon: opts.weapon }), target("B"));
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: opts.weapon.id,
    accuracy: 0,
    ...(opts.tech ? { tech: true } : {}),
  };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([toHitRoll, 3, 4])),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_nuclear_cavalier:2 — Fusion Hemorrhage's Energy override + 1d6 Energy bonus on the first ranged-or-melee Danger-Zone hit of the turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as the ranged+melee clause-pairs (override + on-hit bonus)", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", ranged: true },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          mod: { overrideDamageType: "energy", consumeResourceOnApply: { key: "t_nuclear_cavalier:2", max: 1, per: "own_turn" } },
        },
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "Melee" },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          mod: { overrideDamageType: "energy", consumeResourceOnApply: { key: "t_nuclear_cavalier:2", max: 1, per: "own_turn" } },
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, ranged: true },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          consumeResourceOnApply: { key: "t_nuclear_cavalier:2", max: 1, per: "own_turn" },
          effect: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "energy", bonusDamage: true, target: "target" }],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, weaponType: "Melee" },
          condition: { op: "and", preds: [{ op: "on_turn", who: "self" }, { op: "danger_zone", who: "self" }] },
          consumeResourceOnApply: { key: "t_nuclear_cavalier:2", max: 1, per: "own_turn" },
          effect: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "energy", bonusDamage: true, target: "target" }],
        },
      ],
    });
  });

  test("a TECH attack earlier in the turn spends nothing, so the later ranged attack is still the first ranged-or-melee roll: override + bonus land", () => {
    const state = arena(attacker("A", { heat: 5, maxHeat: 10, weapon: RANGED_WEAPON }), target("B"));
    // Attack #1: a tech attack. It matches neither arm, so no cap spend comes back.
    const techIntent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0, tech: true };
    const first = resolved(resolve({ state, intent: techIntent, input: diceInputSource(scriptedDiceSource([1, 3, 4])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(first.steps.map((s) => s.op)).toEqual(["to_hit"]); // the tech attack itself: no weapon damage
    expect(first.resourceCapConsumeSteps).toBeUndefined();
    // What the room holds after it: the attack ordinal at 1, the cap untouched.
    const afterTech: EncounterState = { ...state, combatants: { ...state.combatants, A: { ...state.combatants.A!, current: { ...state.combatants.A!.current, resources: { [ATTACK_ORDINAL_RESOURCE]: 1 } } } } };
    const r = resolved(
      resolve({
        state: afterTech,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RANGED_WEAPON.id, accuracy: 0 },
        input: diceInputSource(scriptedDiceSource([15, 3, 4])),
        actorId: "authority",
        effects: { overlay: OVERLAY },
      }),
    );
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[0]).toMatchObject({ dtype: "energy", final: 3 });
    expect(damages[1]).toMatchObject({ dtype: "energy", final: 4 });
  });

  test("RANGED weapon, first attack + Danger Zone + a HIT: damage type overrides Kinetic->Energy AND a separate +1d6 Energy bonus lands on the ENEMY", () => {
    const r = fireAt(15, { heat: 5, maxHeat: 10, weapon: RANGED_WEAPON, overlay: OVERLAY }); // heat 5 >= maxHeat/2 (5); d20 15+2=17 hits eva 8, not a crit
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[0]).toMatchObject({ dtype: "energy", dice: [3], final: 3 });
    expect(damages[1]).toMatchObject({ dtype: "energy", dice: [4], final: 4 });
    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta");
    expect(hpDeltas).toEqual([
      { op: "hp_delta", target: "B", delta: -3 },
      { op: "hp_delta", target: "B", delta: -4 },
    ]);
  });

  test("MELEE weapon (the weaponType:'Melee' arm, not the ranged arm): the SAME Energy override + +1d6 Energy bonus", () => {
    const r = fireAt(15, { heat: 5, maxHeat: 10, weapon: MELEE_WEAPON, overlay: OVERLAY });
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[0]).toMatchObject({ dtype: "energy", final: 3 });
    expect(damages[1]).toMatchObject({ dtype: "energy", final: 4 });
  });

  test("control: NOT in the Danger Zone (heat one below half maxHeat) -> no override (stays Kinetic), no bonus rider", () => {
    const r = fireAt(15, { heat: 4, maxHeat: 10, weapon: RANGED_WEAPON, overlay: OVERLAY });
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(1);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", final: 3 });
  });

  test("control: in the Danger Zone but the once-per-own-turn cap is already spent -> no override, no bonus rider", () => {
    const r = fireAt(15, { heat: 5, maxHeat: 10, spent: 1, weapon: RANGED_WEAPON, overlay: OVERLAY });
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(1);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", final: 3 });
  });

  test("control: first attack + Danger Zone, but the attack MISSES -> no damage step at all (nothing to override, no on-hit bonus)", () => {
    const r = fireAt(1, { heat: 5, maxHeat: 10, weapon: RANGED_WEAPON, overlay: OVERLAY }); // 1+2=3 < evasion 8 -> miss
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(damageStepsOf(r)).toHaveLength(0);
  });

  test("control: a TECH attack (neither ranged NOR melee in RAW's sense) is excluded from BOTH arms -- the ranged-or-melee scope, not a negated complement", () => {
    const r = fireAt(15, { heat: 5, maxHeat: 10, weapon: RANGED_WEAPON, tech: true, overlay: OVERLAY });
    // A tech attack emits no weapon-damage step at all (engine-native behavior, verified
    // live) -- so this proves both that neither clause-pair fires AND that authoring the
    // positive `ranged:true`/`weaponType:"Melee"` facts (not `ranged:false`) is what excludes
    // tech attacks, since a `ranged:false` encoding would have (wrongly) matched this same
    // tech-attack event (`ranged` is `false` for a tech attack too).
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit"]);
  });

  // ── RAW's area halving (Core p.67 BONUS DAMAGE sidebar; restated in COMBAT TERMINOLOGY,
  // p.78): "If an attack that targets more than one character deals bonus damage, the bonus
  // damage is halved." Fusion Hemorrhage's +1d6 IS bonus damage — RAW prints the words — so
  // both on-hit clauses carry `bonusDamage: true`.
  //
  // THIS is the multi-target proof for the whole rule, and this entry is the one that can
  // carry it: its gate is `on_turn` + `danger_zone`, both ONE value for the whole attack, and its
  // once-per-own-turn cap is one pre-`resolve()` read shared by every caught target
  // (`decisions/0173`). So the rider genuinely fires on EVERY character the template catches — which, un-halved, is the over-grant RAW's rule exists to
  // stop. The RANGED/MELEE tests above are the un-halved single-target control: a plain
  // Range-10 rifle with no template at all lands its +1d6 whole (`final: 4`).
  describe("area halving — a Blast catching TWO characters halves the +1d6 on EACH of them", () => {
    /** The same 1d6-kinetic profile as RANGED_WEAPON, but Blast 2 — the `ranged:true` arm still matches. */
    const BLAST_WEAPON: WeaponProfile = {
      id: "mw_test_blast_rifle",
      name: "Test Blast Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
      ap: false,
      overkill: false,
      reliable: 0,
    };
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

    /** `attacker`/`target` above build unplaced combatants; an area template needs real cells. */
    function placed(c: Combatant, pos: Cell): Combatant {
      return { ...c, pos };
    }

    /** Per-target `damage` attribution: a `damage` step carries no `target`, so the enclosing `to_hit` says whose it is. */
    function damageStepsFor(r: Resolved, id: string): DamageStep[] {
      const out: DamageStep[] = [];
      let seen = false;
      for (const step of r.steps) {
        if (step.op === "to_hit") seen = (step as ToHitStep).target === id;
        if (step.op === "damage" && seen) out.push(step as DamageStep);
      }
      return out;
    }

    function fireBlast(overlay: Record<string, OverlayEntry>, dice: number[]): Resolved {
      const state = arena(
        placed(attacker("A", { heat: 5, maxHeat: 10, weapon: BLAST_WEAPON }), sq(0, 0)),
        placed(target("V1"), sq(5, 5)),
        placed(target("V2"), sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2
      );
      const intent: RequestAttack = {
        type: "request_attack",
        attacker: "A",
        target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } },
        weapon: BLAST_WEAPON.id,
        accuracy: 0,
      };
      return resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } }));
    }

    // The area spine's draw order, verified live: the shared pool's base 1d6 (3), then its crit
    // extension 1d6 (5, unused — neither target crits), then PER CAUGHT TARGET a d20 to-hit
    // followed immediately by that target's own rider 1d6. V1: d20 12 (hit), rider 4. V2: d20
    // 14 (hit), rider 6.
    const DICE = [3, 5, 12, 4, 14, 6] as const;

    test("the rider fires on EVERY caught character and is HALVED on each — 4 -> 2 and 6 -> 3, rounded up", () => {
      const r = fireBlast(OVERLAY, [...DICE]);
      expect(r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target)).toEqual(["V1", "V2"]);

      // V1 and V2 each take the weapon's own (shared-pool, Energy-overridden) 3 — untouched,
      // halving is scoped to the bonus damage alone — plus their own halved rider.
      const [v1Weapon, v1Rider] = damageStepsFor(r, "V1");
      expect(v1Weapon).toMatchObject({ dtype: "energy", dice: [3], final: 3 });
      // `dice: [4]` keeps the RAW draw; the halving lands in `preMitigation`/`final` only,
      // exactly as the `half: true` save branch behaves. Never assert on `dice` for the halved value.
      expect(v1Rider).toMatchObject({ dtype: "energy", dice: [4], preMitigation: 2, final: 2 });

      const [v2Weapon, v2Rider] = damageStepsFor(r, "V2");
      expect(v2Weapon).toMatchObject({ dtype: "energy", dice: [3], final: 3 });
      expect(v2Rider).toMatchObject({ dtype: "energy", dice: [6], preMitigation: 3, final: 3 });

      expect(r.steps.filter((s) => s.op === "hp_delta")).toEqual([
        { op: "hp_delta", target: "V1", delta: -3 },
        { op: "hp_delta", target: "V1", delta: -2 },
        { op: "hp_delta", target: "V2", delta: -3 },
        { op: "hp_delta", target: "V2", delta: -3 },
      ]);
    });

    test("CONTROL — the SAME fixture and dice with the entity out of the overlay: no override, no rider at all (the halving is this entry's flag, not free-floating engine behavior)", () => {
      const r = fireBlast({ ...SEED_OVERLAY }, [3, 5, 12, 14]); // no rider ⇒ no per-target rider draw
      for (const v of ["V1", "V2"]) {
        expect(damageStepsFor(r, v)).toHaveLength(1);
        expect(damageStepsFor(r, v)[0]).toMatchObject({ dtype: "kinetic", dice: [3], final: 3 });
      }
    });
  });

  test("control: without the entity in the overlay, an otherwise-qualifying hit gets no override and no bonus rider (honest degrade)", () => {
    const r = fireAt(15, { heat: 5, maxHeat: 10, weapon: RANGED_WEAPON, overlay: { ...SEED_OVERLAY } });
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(1);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", final: 3 });
  });
});
