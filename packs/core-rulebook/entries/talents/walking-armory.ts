import { and, choice, modifier, onAttack, onHit, push, type ChooseAtom, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * **Walking Armory rank 1 (Armament):** "Once per turn, when you attack with a MAIN ranged weapon,
 * you may expend one charge to apply one of the following effects to your attack: THUMPER: The
 * attack gains KNOCKBACK 1 and deals Explosive damage. SHOCK: The attack deals Energy damage.
 * Choose one character targeted by your attack; adjacent characters take 1 AP Energy Damage,
 * whether the result is a hit or miss. MAG: The attack gains ARCING and deals Kinetic damage."
 *
 * A declared-phase trigger on a MAIN ranged attack, capped by `consumeResourceOnApply`, picks the
 * ammo with a `choose`; later clauses in the same resolution read the pick through `chose`
 * (`resolutionLedger.ts`):
 * - THUMPER: explosive damage type, and an on-hit push of 1.
 * - SHOCK: energy damage type. Its splash (1 energy to each other character adjacent to the target)
 *   sits inside the `choose` option, so it fires at the pick, before the roll: RAW's "hit or miss".
 * - MAG: kinetic damage type. ARCING stays a `spatialRiderDeferred` note: nothing can make an
 *   attack ignore cover (see Vanguard's `ignore_cover` demand).
 *
 * Every clause must stay on this talent entry: the attacker's pre-roll fold (`atkMods`) gathers
 * status, weapon-tag and pilot-effect modifiers, never a system's own modifiers, so the same
 * override on an Ammo Case system entry would never fire. The cap is RAW's "1/turn", refilled at
 * every turn start (`per: "turn"`), so a use on the pilot's own turn leaves an Overwatch on another
 * unit's turn its own use.
 *
 * **Charges.** The Ammo Case the pilot carries (Limited 6) freezes a pool at spawn
 * (`freezeLimitedSystemPools`). Each round is offered only while the case holds its cost
 * (`limited_charges`), and picking it raises that cost (`expend_charges`): 1 for THUMPER, SHOCK and
 * MAG, 2 for rank 2's rounds. The cost settles at the end of the attack, so Ammo Case III's
 * Efficiency can waive it on a crit. The pool persists across encounters and a Full Repair
 * restores it.
 *
 * "You may expend" is an opt-in on the trigger only (`requiresOptIn`, `decisions/0127`,
 * `optInDefault: false`: it spends a charge, and SHOCK's splash can hit allies). The dependent
 * clauses need no gate of their own: `chose` reads the ledger, which only the `choose` writes, so a
 * decline leaves them all inert. The ammo preselect probe (`previewAttackDeclaredChoice`) assumes
 * acceptance, so declining after preselecting just leaves an unused pick.
 *
 * **Walking Armory rank 2 (Expanded Portfolio):** "Upgrade your Ammo Case, gaining new ammunition
 * types, each of which costs two charges rather than one. HELLFIRE (2 charges): The attack deals
 * Energy damage and deals any bonus damage as Burn. JAGER (2 charges): The attack gains KNOCKBACK
 * 2, deals Explosive damage, and one character hit by the attack – your choice – must succeed on a
 * HULL save or be knocked PRONE. SABOT (2 charges): The attack gains AP and deals Kinetic damage."
 *
 * Rank 2 adds rounds to rank 1's Ammo Case rather than a second case. Rank 1's trigger offers all
 * six rounds from one prompt under one opt-in and one cap; the three rank-2 options are offered only
 * when the carrier also holds `t_walking_armory:2` (`has_effect_id`), so one attack gets at most
 * one ammo effect. Rank 2 carries only its rounds' consequences, gated on that shared prompt:
 * - JAGER: explosive damage type; on a hit, push 2, then a Hull save (`cause: "prone"`) or Prone.
 *   On a Blast weapon every hit character saves, not one of the attacker's choosing.
 * - HELLFIRE: energy damage type, and the attack's bonus damage is Burn (`bonusDamageType`: every
 *   `bonusDamage` `extra_damage` its resolved fires deal takes Burn instead of its own type).
 * - SABOT: kinetic damage type, and the attack is AP (`armorPiercing`: the damage stages mitigate
 *   it as an AP weapon's).
 */

const ammo = choice("walking_armory:ammo", {
  thumper: "Thumper",
  shock: "Shock",
  mag: "Mag",
  hellfire: "Hellfire",
  jager: "Jager",
  sabot: "Sabot",
});

const RANK2_ROUNDS = new Set(["hellfire", "jager", "sabot"]);
const HOLDS_RANK2: Predicate = { op: "has_effect_id", who: "self", id: "t_walking_armory:2" };

/** The Ammo Case a Walking Armory pilot carries: one of the three, by rank (each rank is exclusive). */
const AMMO_CASES = ["ms_walking_armory_3", "ms_walking_armory_2", "ms_walking_armory_1"];
const caseHolds = (charges: number): Predicate => ({ op: "limited_charges", who: "self", items: AMMO_CASES, cmp: ">=", value: charges });

/**
 * The one Ammo Case pick: every round the case can pay for, with rank 2's offered only to a rank-2
 * carrier. Each pick expends its round's charges from the case's Limited 6 pool.
 */
function pickAmmo(): ChooseAtom {
  const pick = ammo.choose({
    // SHOCK's splash fires at the pick, before the roll: RAW's "whether the result is a hit or miss".
    shock: [
      {
        op: "for_each",
        in: { shape: "disk", size: 1, origin: "target", select: "character", exclude_origin: true },
        as: "target",
        effect: [{ op: "extra_damage", amount: 1, dtype: "energy", ap: true }],
      },
    ],
  });
  return {
    ...pick,
    options: pick.options.map((o) => {
      const cost = RANK2_ROUNDS.has(o.id) ? 2 : 1;
      const spend = { op: "expend_charges" as const, items: AMMO_CASES, count: cost };
      return { ...o, when: cost === 2 ? and(HOLDS_RANK2, caseHolds(2)) : caseHolds(1), effect: [spend, ...o.effect] };
    }),
  };
}

const rank1 = {
  id: "t_walking_armory:1",
  effects: [
    // 1/turn, on a MAIN ranged attack, the pilot may expend charges to pick an ammo.
    onAttack({ phase: "declared", ranged: true, mount: "Main" }, [pickAmmo()], {
      consumeResourceOnApply: { key: "t_walking_armory:1", max: 1, per: "turn" },
      requiresOptIn: true,
      name: "walking_armory_expend",
      optInDefault: false,
    }),
    modifier({ overrideDamageType: "explosive" }, { when: ammo.is("thumper") }),
    modifier({ overrideDamageType: "energy" }, { when: ammo.is("shock") }),
    modifier(
      {
        overrideDamageType: "kinetic",
        spatialRiderDeferred:
          "MAG round gains ARCING (ignores cover) — cover-ignore has no engine mechanism; cover itself is spatial-deferred throughout the codebase (advisory)",
      },
      { when: ammo.is("mag") },
    ),
    onHit([push(1)], { when: ammo.is("thumper") }),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_walking_armory:2",
  effects: [
    modifier({ overrideDamageType: "energy", bonusDamageType: "burn" }, { when: ammo.is("hellfire") }),
    modifier({ overrideDamageType: "explosive" }, { when: ammo.is("jager") }),
    modifier({ overrideDamageType: "kinetic", armorPiercing: true }, { when: ammo.is("sabot") }),
    // JAGER: knockback 2, then a Hull save or be knocked Prone.
    onHit(
      [
        push(2),
        {
          op: "force_save",
          actor: "target",
          stat: "hull",
          cause: "prone",
          on_fail: [{ op: "add_status", status: "Prone", target: "target" }],
        },
      ],
      { when: ammo.is("jager") },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
