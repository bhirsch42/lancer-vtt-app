/**
 * Entry test — `t_crack_shot:2` (Crack Shot rank 2, "Zero In").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_crack_shot.ranks[1]): "1/round, while
 * steadying your aim and making a ranged attack with a Rifle, you can attempt to hit a weak
 * point: gain +1 Difficulty on the attack roll, and deal +1d6 bonus damage on a critical hit."
 * A RANK-2 DELTA ONLY — it rides rank-1's own "Steady Aim" marker status
 * (rank 1's protocol in `crack-shot.ts`: `add_status {status:"Steady Aim",
 * until:"source_next_turn_start", target:"self"}`), never restating the Immobilize/marker
 * mechanic itself. Both of this rank's clauses gate on `condition: {op:"has_status",
 * who:"self", status:"Steady Aim"}` — exactly rank-1's own gating discipline for its Rifle-
 * accuracy reward half (never gated on Immobilized itself, only the dedicated marker).
 *
 * **Two SEPARATE clauses for two DIFFERENT event conditions** (never collapsed, per the
 * authoring risk flag): a `modifier` clause (`match: {family:"attack", weaponType:"Rifle"}`)
 * contributing `attackerAccuracy: -1` (RAW "+1 Difficulty" = -1 accuracy) on EVERY qualifying
 * attack roll — hit, miss, or crit; and a `triggered` clause (`on:"attack"`,
 * `match: {family:"attack", crit:true, weaponType:"Rifle"}`, crit⇒hit is an invariant so `hit`
 * is deliberately not also set — mirrors `t_centimane:1`'s identical crit+weaponType shape)
 * whose `effect` is `extra_damage {dice:{count:1,sides:6}, dtype:"kinetic", target:"target"}`,
 * firing ONLY on the crit subset. "Ranged attack with a Rifle" mirrors rank-1's own precedent
 * exactly: a bare `weaponType: "Rifle"` match, no `ranged:true` conjunct (Rifle is inherently
 * ranged, never melee — a `ranged` conjunct would be a redundant complement-risk with zero
 * faithfulness gain). `dtype: "kinetic"` on the bonus damage is a DESIGN CHOICE (RAW doesn't
 * name a type for the +1d6) mirroring `cb_overpower_caliber`'s identical choice for its own
 * type-unstated 1d6 rider.
 *
 * **THE CAP DESIGN (the load-bearing decision this entry test exists to prove):** RAW's "1/round,
 * ... you can attempt to hit a weak point" caps the WHOLE package — the -1 Difficulty AND the
 * +1d6-on-crit eligibility — as ONE activation, not two independently-capped halves. Both
 * clauses carry `consumeResourceOnApply: {key: "t_crack_shot:2", max: 1}`, the SAME key,
 * DELIBERATELY (see the module doc for the 3-option tradeoff — capping
 * only one half either lets the crit bonus fire for free on a later attack this round, or lets
 * the malus reapply on every Rifle attack unconditionally; sharing the key is what ties both
 * halves to the identical per-round budget, which is what RAW's single "1/round, you can
 * attempt..." framing actually describes). On the FIRST qualifying attack this round both clauses'
 * gates pass and both raise a use of the key; settlement collapses the uses of one (carrier, key)
 * in one declaration to a single `resource_delta` (BC-024, `event-engine-costs` 2.2; until then the
 * crit spent the key twice). This entry test asserts the one spend, and separately proves the
 * actual point of the design: once the shared budget is spent, NEITHER the malus NOR the bonus
 * land on a later attack this round, even though the later attack independently
 * crits with a Rifle while Steady Aim is still carried.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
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

const ENTITY_ID = "t_crack_shot:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);
const STEADY_AIM: Combatant["statuses"] = [{ name: "Steady Aim", expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }];

/** A Rifle-classed weapon (the `weaponType` match gate's positive case), same 1d6 kinetic profile as rank-1's own fixture. */
const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** The same shape, a different weapon class — the `weaponType` match gate's control (no malus, no bonus). */
const CQB_WEAPON: WeaponProfile = {
  id: "mw_plain_cqb",
  name: "Plain CQB Weapon",
  type: "CQB",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
};

function attacker(
  id: string,
  opts: { weapons: WeaponProfile[]; pilotEffectIds?: string[]; statuses?: Combatant["statuses"]; resources?: Record<string, number> },
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolvedAttack(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

function damageStepsOf(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

/**
 * Fire A's weapon at B, with A carrying the Crack Shot rank-2 pilot effect. `opts.statuses`
 * lets a test set A's carried statuses (Steady Aim, or omitted for the no-activation regression
 * proof); `opts.resources` presets A's per-round cap counter BEFORE this attack (absent ⇒
 * cap unused this round); `opts.dice` scripts the full draw sequence for this one attack.
 */
function fireAt(
  weapon: WeaponProfile,
  overlay: Record<string, OverlayEntry>,
  opts: { statuses?: Combatant["statuses"]; resources?: Record<string, number>; dice: number[] },
): Resolved {
  const state = arena(
    attacker("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], statuses: opts.statuses, resources: opts.resources }),
    attacker("B", { weapons: [] }),
  );
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(opts.dice)), actorId: "authority", effects: { overlay } });
  return resolvedAttack(r);
}

describe("t_crack_shot:2 — Zero In: 1/round, while Steady Aim + a Rifle, -1 Difficulty and +1d6 on crit, SAME shared cadence cap", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the two-clause, shared-cap-keyed shape", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "Rifle" },
          condition: { op: "has_status", who: "self", status: "Steady Aim" },
          mod: {
            attackerAccuracy: -1,
            consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          },
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true, weaponType: "Rifle" },
          condition: { op: "has_status", who: "self", status: "Steady Aim" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", bonusDamage: true, target: "target" }],
        },
      ],
    });
  });

  test("CRIT + Rifle + Steady Aim carried: the -1 Difficulty lands AND the +1d6 crit bonus lands — one cap spend for the one activation (both clauses fired, same shared key)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // d20=20 (natural 20); difficulty d6=1 -> accuracyMod=-1, total=20+2-1=21 (>=defense 8,
    // >=20 -> crit). Weapon's own crit-doubled 1d6: draws (5,3), keep 5. The rider's own 1d6 is
    // ALSO crit-doubled (Core p.64 — "all damage dice … from each source"; a rider IS its own
    // source, and this attacker is a mech, so p.281's NPC carve-out doesn't apply —
    // `decisions/0172`): draws (4,6), keep 6. Scripted 4-then-6 on purpose — an UNdoubled rider
    // would take only the 4 and this assertion would read `final: 4`.
    const r = fireAt(RIFLE_WEAPON, overlay, { statuses: STEADY_AIM, dice: [20, 1, 5, 3, 4, 6] });
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit");
    expect(toHit.d20).toBe(20);
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
    expect(toHit.accuracy).toBe(-1);

    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", final: 5 });
    // `dice: [6]` is the kept half of the rider's own doubled draw (the dropped 4 isn't recorded,
    // exactly as the weapon path records only its kept dice). Single target, so no p.67 halving.
    expect(damages[1]).toMatchObject({ dtype: "kinetic", dice: [6], final: 6, crit: true }); // the rider's own roll, crit-doubled

    // BOTH clauses gate off the SAME cap key; their two uses settle as one (BC-024).
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("Rifle + Steady Aim carried, a HIT that is NOT a crit: the -1 Difficulty still lands, but NO bonus damage (two different conditions, not collapsed) — only ONE cap consume (the crit clause's match never fires)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // d20=10, difficulty d6=2 -> accuracyMod=-2, total=10+2-2=10 (>=defense 8, <20 -> hit, not crit).
    const r = fireAt(RIFLE_WEAPON, overlay, { statuses: STEADY_AIM, dice: [10, 2, 4] });
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("hit");
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
    expect(toHit.accuracy).toBe(-2);

    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(1); // no rider damage step
    expect(damages[0]).toMatchObject({ final: 4 });
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: a non-Rifle (CQB) attack gets NOTHING even on a crit with Steady Aim carried — the weaponType match gates both clauses", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt(CQB_WEAPON, overlay, { statuses: STEADY_AIM, dice: [20, 4, 2] });
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit"); // 20+2+0=22, still a crit on its own weapon math
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("REGRESSION PROOF: Rifle attack that crits with NO Steady Aim carried (protocol never activated) gets NOTHING — closes the same over-grant class rank-1's own fix closed", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt(RIFLE_WEAPON, overlay, { dice: [20, 5, 3] }); // no statuses carried
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit"); // 20+2+0=22
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("THE CAP-COUPLING PROOF: with the shared budget already spent this round, a LATER Rifle crit under Steady Aim gets NEITHER the -1 Difficulty NOR the +1d6 — proves the two clauses are tied to ONE per-round spend, not two independent ones", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = fireAt(RIFLE_WEAPON, overlay, { statuses: STEADY_AIM, resources: { [CAP_KEY]: 1 }, dice: [20, 5, 3] });
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit"); // the roll itself still crits on its own math (20+2+0=22)
    expect(toHit.statusAccuracy?.attacker).toBe(0); // the modifier refused entirely — no partial fold
    expect(toHit.accuracy).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1); // the trigger refused entirely too — no rider damage
    expect(r.resourceCapConsumeSteps).toBeUndefined(); // nothing NEW consumed — already at cap
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep), both halves fire again exactly like the fresh-budget case", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Same six-draw budget as the fresh-budget crit case above (the rider's doubled 1d6 is the
    // last two).
    const r = fireAt(RIFLE_WEAPON, overlay, { statuses: STEADY_AIM, resources: { [CAP_KEY]: 0 }, dice: [20, 1, 5, 3, 4, 6] });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
    expect(damageStepsOf(r)).toHaveLength(2);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  // ── RAW's area halving (Core p.67 BONUS DAMAGE sidebar; restated in COMBAT TERMINOLOGY,
  // p.78): "If an attack that targets more than one character deals bonus damage, the bonus
  // damage is halved." Zero In's +1d6 IS bonus damage — RAW prints the words ("deal +1d6 bonus
  // damage on a critical hit") — so the triggered clause carries `bonusDamage: true`. The
  // single-target CRIT test above is the un-halved control: a plain Range-10 Rifle with no
  // template lands its (crit-doubled) rider whole (`final: 6`).
  describe("area halving — a Blast Rifle catching TWO characters that both crit", () => {
    /** The same Rifle-classed 1d6 kinetic profile, but Blast 2 — `weaponType:"Rifle"` still matches. */
    const BLAST_RIFLE: WeaponProfile = {
      id: "mw_blast_rifle",
      name: "Blast Rifle",
      type: "Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
    };
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
    const placed = (c: Combatant, pos: Cell): Combatant => ({ ...c, pos });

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
        placed(attacker("A", { weapons: [BLAST_RIFLE], pilotEffectIds: [ENTITY_ID], statuses: STEADY_AIM }), sq(0, 0)),
        placed(attacker("V1", { weapons: [] }), sq(5, 5)),
        placed(attacker("V2", { weapons: [] }), sq(7, 5)), // Chebyshev 2 from the aim — inside Blast 2
      );
      const intent: RequestAttack = {
        type: "request_attack",
        attacker: "A",
        target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } },
        weapon: BLAST_RIFLE.id,
        accuracy: 0,
      };
      return resolvedAttack(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } }));
    }

    // The area spine's draw order, verified live: the shared pool's base 1d6 (1), then its crit
    // extension 1d6 (2), then PER CAUGHT TARGET a d20, that target's Difficulty d6 (this
    // entry's -1 accuracy), and that target's own rider — which is now **TWO** dice, not one,
    // because each caught target's crit doubles its own rider (`fireHitTriggers` runs per target
    // with that target's own `isCrit`, and riders are not pooled — Core p.64 per source,
    // `decisions/0172`). Both targets roll a natural 20 with a Difficulty of 1 -> total
    // 20+2-1 = 21 >= 20, a crit, so the `crit:true` match fires for each.
    //
    // Ten draws, in order:
    //   [0] 1  — shared pool base 1d6
    //   [1] 2  — shared pool crit extension 1d6
    //   [2] 20 — V1's to-hit d20        [3] 1 — V1's Difficulty d6
    //   [4] 1  [5] 5 — V1's doubled rider 1d6 -> keeps 5
    //   [6] 20 — V2's to-hit d20        [7] 1 — V2's Difficulty d6
    //   [8] 2  [9] 4 — V2's doubled rider 1d6 -> keeps 4
    // Each rider's LOW die comes first on purpose: an undoubled rider would take only that low
    // die (V1: 1 -> final 1; V2: 2 -> final 1), so the expected values below can only come from
    // the doubling.
    const DICE = [1, 2, 20, 1, 1, 5, 20, 1, 2, 4] as const;

    test("both crits take the crit-extended weapon damage whole AND a crit-DOUBLED, then HALVED rider — kept 5 -> 3 and kept 4 -> 2, rounded up", () => {
      const r = fireBlast({ ...SEED_OVERLAY, [ENTITY_ID]: shipped }, [...DICE]);
      const toHits = r.steps.filter((s): s is ToHitStep => s.op === "to_hit");
      expect(toHits.map((s) => s.target)).toEqual(["V1", "V2"]);
      expect(toHits.map((s) => s.result)).toEqual(["crit", "crit"]);

      const [v1Weapon, v1Rider] = damageStepsFor(r, "V1");
      expect(v1Weapon).toMatchObject({ dtype: "kinetic", dice: [2], final: 2 }); // the shared crit value, untouched
      // `dice: [5]` is the KEPT half of the doubled draw (1,5) — the dropped die isn't recorded,
      // same as the weapon path. The halving lands in `preMitigation`/`final` only, exactly as
      // the `half: true` save branch behaves: ceil(5/2) = 3. Never assert on `dice` for the
      // halved value.
      expect(v1Rider).toMatchObject({ dtype: "kinetic", dice: [5], preMitigation: 3, final: 3, crit: true });

      const [v2Weapon, v2Rider] = damageStepsFor(r, "V2");
      expect(v2Weapon).toMatchObject({ dtype: "kinetic", dice: [2], final: 2 });
      // Doubled draw (2,4) keeps 4; ceil(4/2) = 2.
      expect(v2Rider).toMatchObject({ dtype: "kinetic", dice: [4], preMitigation: 2, final: 2, crit: true });
    });

    test("CONTROL — the SAME fixture and dice with the entity out of the overlay: no Difficulty, no rider (the halving is this entry's flag, not free-floating engine behavior)", () => {
      const r = fireBlast({ ...SEED_OVERLAY }, [1, 2, 20, 20]); // no -1 accuracy ⇒ no Difficulty die, no rider draw
      for (const v of ["V1", "V2"]) {
        expect(damageStepsFor(r, v)).toHaveLength(1);
        expect(damageStepsFor(r, v)[0]).toMatchObject({ dtype: "kinetic", dice: [2], final: 2 });
      }
    });
  });

  test("control: without the entity in the overlay, a Rifle crit with Steady Aim carried gets nothing at all (honest degrade — not free-floating engine behavior)", () => {
    const r = fireAt(RIFLE_WEAPON, { ...SEED_OVERLAY }, { statuses: STEADY_AIM, dice: [20, 5, 3] });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
