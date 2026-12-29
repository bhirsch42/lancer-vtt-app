/**
 * The **effect-atom vocabulary** — the *recipe* half of the two-layer model. Atoms are
 * the declarative DATA an overlay entity *says to do*, with **unrolled dice and untaken
 * branches** (`force_save`, `if`, `choose`, `add_status`). They are NOT the record:
 * the {@link import("../../../../domain/src/encounter/steps").ResolvedStep grounded
 * steps} in `@lancer-vtt/domain` are the record (dice rolled, branch taken). The atom
 * interpreter (`interpret.ts`) reads atoms against live state/input and *emits* those
 * grounded steps — control-flow atoms (`force_save`, `if`, `choose`) vanish from the
 * output; grounded atoms (`add_status`) map ~1:1 to a step.
 *
 * **This is plain JSON** (the no-class invariant, like steps): atoms serialize into
 * the overlay, ship safely in packs, and are zod-validatable (the property that makes
 * the harness tractable). No functions, no closures — the `builtin` escape hatch is a
 * *named id* dispatched to first-party TS, not an inline closure.
 *
 * **The taxonomy** is expressed as the {@link EffectEntry} discriminated union:
 *   - `modifier` — passive, folds into the stat/roll math, **emits no steps** (its
 *     contribution is baked into the `to_hit`/`damage` step).
 *   - `triggered` — fires at a {@link TriggerFamily} (`family.ts`) and **emits steps**; `optional`
 *     marks a reaction (the take/skip choice is recorded). Carries an `effect` (an
 *     atom list the interpreter runs).
 *   - `action` — actor-*initiated*, its own intent; carries an `activation` cost and
 *     an `effect`. Actions surface as intents; the interpreter shares the `effect`
 *     path with `triggered`.
 */

import type { RequestAttack } from "@lancer-vtt/shared";
import type { AreaGrant, AttackVerb, AuraProfile, CombatantKind, DamageType, DisclosureLevel, EarmarkVerb, ObjectProfile, ResourceCapCadence, StatusExpiry, EventEnd } from "@lancer-vtt/domain";
import type { DeployPlacement } from "../deploy";
import type { CmpOp } from "./compare";
import type { Predicate } from "./predicate";
import type { AttackMatch, TriggerFamily, TriggerMatch } from "./family";

// ── grounded atoms (map ~1:1 to a step) ───────────────────────────────────────────

/**
 * Add a status to a target. Maps to a `status_add` grounded step; the atom's `until`
 * passes straight through to the step's `expiry` (optional, defaults `until_removed`).
 * The interpreter supplies the target and the applying `source` from the resolution
 * context. The Concussion Missiles on-fail effect.
 */
export type AddStatusAtom = {
  op: "add_status";
  /** The status/condition name (free string — e.g. "Impaired", "Lock On"). */
  status: string;
  /** How long the applied instance lasts. Omitted → `until_removed`. */
  until?: StatusExpiry;
  /**
   * Events that end the instance before `until` does (`event-engine-lifecycle` D8): `damage`, its
   * carrier takes damage; `move`, its carrier's movement ends. Active Camouflage: "until you take
   * damage, or until the end of your next turn".
   */
  endsOn?: EventEnd[];
  /** Which combatant the status lands on. Omitted → the resolution's default target. */
  target?: AtomActorRef;
  /**
   * The **paired combatant** the added instance points at — resolved through the same
   * {@link AtomActorRef} vocabulary as `target`, so an on-hit effect can author `target`'s marker with
   * `partner: "attacker"` and `attacker`'s marker with `partner: "target"` (mutual
   * bind, each side pointing at the other). The interpreter resolves it to a live
   * `CombatantId` and stamps it onto the emitted `status_add` step's `partner`.
   * Omitted on every status that isn't a paired relationship — deliberately
   * distinct from the auto-stamped `source` (see the domain `StatusInstance.partner`
   * doc for why reusing `source` doesn't work).
   */
  partner?: AtomActorRef;
  /**
   * A **literal item-identity override** for the emitted instance's `StatusInstance.source`,
   * used ONLY when an entry needs a later `has_status` with `source: { id }` predicate to discriminate ITS OWN
   * grant of a status from another entry's grant of the SAME status name. Omitted (the
   * default) leaves `source` auto-stamped as the acting combatant (`interpret.ts`'s
   * `selfId(ctx)`).
   *
   * **Not an {@link AtomActorRef}** — deliberately a plain string, because the value being
   * recorded is the AUTHORING ENTRY's own id (e.g. `"ms_type_i_flight_system"`), not a
   * resolvable combatant. `StatusInstance.source` is typed as a bare `CombatantId` (a string
   * alias) and every other writer stamps a real combatant id into it; an entry that sets this
   * field is knowingly repurposing that slot for item identity on the instances IT creates; a
   * consumer must use `has_status` with `source: { id }` (never `has_status` with `source: "carrier"`, which compares
   * against a dynamically-threaded caster and would misread this literal). Because this
   * overloads a combatant-id-typed field, an authored entry using it should say so in its own
   * doc comment — self-naming an id inside its own file reads as a smell without
   * that note.
   *
   * Four runtime consumers read `source` as a combatant and would misread this literal: a
   * `who: "source"` turn expiry (`durationBus.ts`), `remove_status_from_source`, the status
   * entry's triggered handlers via `carrierSource` (`gatherStatusHandlers`), and `has_status`
   * with `source: "carrier"` or `source: { actor }` (`predicate.ts`'s `statusSourceId`). `lint.ts`'s
   * `source-override-misread` global rule rejects any of those pairings at pack build.
   */
  sourceOverride?: string;
}

/**
 * Plant a **weapon-pinned follow-up reservation** on the acting attacker — Executioner's
 * Backswing Cut: "when you hit with a Heavy/Superheavy melee weapon, you can make another
 * melee attack with the SAME weapon as a free action against a DIFFERENT character…this
 * attack deals half damage."
 *
 * Unlike a generic {@link AddStatusAtom}, this atom's data facets are read from the firing
 * CONTEXT, not authored refs: it stamps a {@link import("@lancer-vtt/domain").StatusInstance}
 * whose `source` is self (the attacker), `partner` is the just-hit primary target (the
 * excluded character), and — the reason it's a distinct atom — `weapon` is the triggering
 * weapon INSTANCE key pulled off the attack event payload ({@link
 * import("./predicate").AttackEvent.weaponInstance}), which no author-supplied `AtomActorRef`
 * can express. The planted status IS the reservation the room-gate later matches a follow-up
 * `request_attack` against (same weapon instance ∧ different target ∧ acting turn) to authorize
 * it free + half-damage and consume it. Only meaningful fired from a resolved-attack `on:"attack"`
 * clause (where the event carries `weaponInstance`); on any other fire (no weapon instance) it
 * plants nothing and warns — an honest no-op, never a bogus reservation.
 */
export type ReserveFollowupAtom = {
  op: "reserve_followup";
  /** The reservation status name planted on the attacker (e.g. "Backswing Cut Ready"). */
  status: string;
  /**
   * The reservation's expiry (Executioner uses `source_next_turn_start`, bounding the free
   * follow-up to the attacker's own turn). Omitted → `until_removed`.
   */
  until?: StatusExpiry;
}

/** Remove a status from a target (the inverse-shaped atom; consume/cleanse effects). */
export type RemoveStatusAtom = {
  op: "remove_status";
  status: string;
  target?: AtomActorRef;
  /**
   * **Leave an instance this actor caused** (Grease Monkey 2's "that weren't caused by your own
   * systems, talents, etc."): an instance whose `source` is this actor is not removed. Omitted →
   * source-blind.
   */
  exceptSource?: AtomActorRef;
}

/**
 * Remove a named status **across every combatant in the encounter** whose live instance's
 * `source` is the acting combatant (self) — the source-scoped CROSS-TARGET sibling of
 * {@link RemoveStatusAtom}. `remove_status` clears (at most) one instance off ONE resolved
 * target; this atom is for the OTHER direction: a caster recasting a single-slot mark on a
 * DIFFERENT target while an older instance (sourced from the SAME caster) still lives on some
 * earlier target (`t_heavy_gunner:1`'s Covering Fire "subsequent uses replace previous ones" —
 * that clause is scoped to the ONE caster, RAW never claims a rival Heavy Gunner's own mark is
 * cleared).
 *
 * **A same-target recast is NOT free:** `add_status` is idempotent BY NAME (it won't emit a
 * second instance), but it does **not** refresh — `applyResolved.ts`'s `status_add` case is a
 * true no-op on an already-present name, never touching `source`, `expiry`, or any other facet
 * of the live instance. To compensate, `add_status` (`interpret.ts`) is **step-aware**: it
 * treats a target+status as no longer present if an EARLIER atom in the SAME effect-atom list
 * already queued that exact removal (checked against the live `steps` accumulator, not just the
 * frozen `ctx.state` snapshot every atom's own condition reads). So an **unconditional**
 * removal → `add_status` pair on the SAME target refreshes (removes the stale instance, adds a
 * fresh one with the new source/expiry); a same-target recast with NO preceding removal in the
 * SAME clause is a true no-op.
 *
 * **A per-TARGET exclusive-mark clause (any source may replace whatever currently sits on the
 * chosen target, `t_exemplar:1`) is NOT this atom's job** — that is a plain, source-blind
 * {@link RemoveStatusAtom} scoped to `target: "target"`, since it only ever needs to look at
 * the ONE resolution target, not scan the roster. This atom stays reserved for the
 * cross-target, source-scoped case above.
 *
 * Scans EVERY combatant's `statuses` for an instance named `status` whose `source === self` and
 * emits one `status_remove` step per match, carrying the live instance's full facets (mirrors
 * `shutdown.ts`'s tech-caused multi-instance removal: a DIRECT emission with the live instance
 * already in hand, not a generic inverse-of-add). A source-less instance (GM-applied, no
 * `source` stamped) never matches — only a caster-attributed instance can be scoped this way.
 * No-op (zero steps) when nothing matches, the same idempotent-by-absence convention
 * {@link RemoveStatusAtom} uses.
 */
export type RemoveStatusFromSourceAtom = {
  op: "remove_status_from_source";
  status: string;
}

/**
 * Suspend or resume a named status instance's expiry timer (ms_stay_of_execution: "any
 * active effects on your target are frozen in time"). Maps to a `status_suspend_set`
 * grounded step, self-inverting like
 * `add_status`/`remove_status` are a self-inverting PAIR — but here ONE atom carries both
 * directions via {@link suspended} (mirrors the domain step's own absolute-set-with-`prev`
 * shape, `MineArmedSetStep`/`ConcealedSetStep`'s idiom), since suspend and resume are the
 * SAME operation ("set the freeze flag") with the boolean flipped, not two distinct
 * consume/cleanse verbs like add/remove. A target with no live instance of {@link status} is
 * an honest no-op (nothing to freeze/thaw) — mirrors every other named-status atom's
 * absent-target discipline.
 */
export type PauseStatusExpiryAtom = {
  op: "pause_status_expiry";
  /** The status/condition name whose expiry timer to (un)suspend. */
  status: string;
  /** Which combatant carries the status. Omitted → the resolution's default target. */
  target?: AtomActorRef;
  /** `true` (omitted default) = suspend (freeze); `false` = resume (thaw) the timer. */
  suspended?: boolean;
}

/**
 * Change a named resource on a combatant by `delta` (the consume/refund shape).
 * Maps to a `resource_delta` grounded step. A consume is negative; a grant positive.
 * (An absolute set is `set_resource`.) Subsumes 1/round charges, `Limited {VAL}`,
 * `Loading`, the Apocalypse Die counter.
 */
export type AddResourceAtom = {
  op: "add_resource";
  /** The resource name (free string key into `current.resources`). */
  key: string;
  /** Signed change (negative = consume). */
  delta: number;
  /** Whose resource. Omitted → the resolution's `self` (the acting combatant). */
  target?: AtomActorRef;
  /**
   * A ceiling for a grant: the delta is clamped so the resource ends at most `max`, and a grant
   * onto a resource already at or above it emits no step. The Blademaster pool's "up to a maximum
   * of 3" (`t_duelist:2`). Ignored for a consume (negative `delta`).
   */
  max?: number;
}

/**
 * Grant a bonus **use** of a named action THIS TURN — the runtime, triggerable sibling of the
 * spawn-frozen `CombatantBase.actionAllowances` seam: t_executioner:1's on-hit "you can make
 * another melee attack with the same weapon as a free action" (Backswing Cut) grants a bonus
 * `skirmish` use, and Everest's `everest_initiative`/`everest_hyperspec_fuel_injector_boost`
 * grant themselves a reserved sentinel (see `@lancer-vtt/domain`'s
 * `GRANT_FREE_QUICK_ACTION_SENTINEL`). Maps to a `resource_delta` grounded step
 * (`+amount`) on {@link "@lancer-vtt/domain".grantedActionAllowanceKey}'s namespaced
 * `current.resources` entry, additive on top of that frozen override.
 * `@lancer-vtt/rules`' `checkActionUseLegality`/
 * `checkActionAvailable` add this bonus into the resolved allowance before gating, so the
 * grant becomes REAL spendable budget for the named action (a core RAW verb like `skirmish`,
 * or a granted action's composite id) the instant the triggered clause fires. Reset for the
 * carrying combatant at its own next `turn_start` (`resolveGrantedActionAllowanceReset`) — an
 * unused grant does not carry forward to a future turn (RAW's "immediately" framing).
 */
export type GrantActionAllowanceAtom = {
  op: "grant_action_allowance";
  /** The action id gaining a bonus use — a RAW-catalog verb (`"skirmish"`, `"barrage"`, …) or a granted action's composite id, the SAME space `checkActionUseLegality`/`checkActionAvailable` key on. */
  actionId: string;
  /** How many bonus uses to grant (default 1). */
  amount?: number;
  /** Who gains the bonus use. Omitted → the resolution's `self` (the triggered clause's carrier). */
  who?: AtomActorRef;
}

/**
 * Plant a **per-use, verb-scoped cost earmark** — one use of the named RAW verb costs **zero**
 * action points.
 *
 * This is the authored expression of RAW's *"1/turn, you can **Boost** as a free action"*
 * (Everest's Hyperspec Fuel Injector, the flagship carrier) and the other shipped carriers
 * of that same shape. It is **turn-scoped**: an unused earmark is swept at the carrier's own
 * next `turn_start` (`resolveFreeActionUseReset`), never carried forward.
 *
 * **Why this is not {@link GrantActionAllowanceAtom}, which it superficially resembles.** An
 * allowance grants a bonus USE of an action whose uses have run out — it defeats the
 * once-per-turn wall, and the action still costs its points. This atom is the other axis: it
 * zeroes one use's COST, and touches the usage wall not at all. A carrier that needs both
 * authors both; neither implies the other. Authoring the allowance sentinel where an earmark was
 * meant is precisely the over-grant this atom was built to fix — the sentinel's raw +1 Quick
 * point is spendable on **any** quick action, so a free *Boost* pays for a Skirmish.
 *
 * **`verb` is the RAW-verb id space** ({@link import("@lancer-vtt/domain").EARMARK_VERBS}), NOT
 * the once-per-turn ledger space and NOT the composite carrier space. The distinction is
 * load-bearing rather than stylistic: the ledger collapses Scan/Lock On/Bolster to a single
 * `"quick_tech"`, so an earmark keyed there would let a free Lock On buy an Invade.
 * `economy.matchesEarmarkedVerb` is the single door from a verb to "is this intent that verb."
 *
 * **v1 is cost-ZERO only.** The non-zero override (`ms_redundant_systems_upgrade`'s Full→Quick
 * Stabilize; `t_black_thumb:1`'s standing Full→Quick Dismount) is a named deferral — it wants an
 * optional target cost on this atom and a key that carries it, and is deliberately not shipped
 * untested ahead of an authored carrier.
 */
export type GrantFreeActionUseAtom = {
  op: "grant_free_action_use";
  /** The RAW verb whose next use is free — a member of `EARMARK_VERBS`, validated by the schema enum. */
  verb: EarmarkVerb;
  /** How many free uses to plant (default 1). */
  amount?: number;
  /** Who gains the free use. Omitted → the resolution's `self` (the triggered clause's carrier). */
  who?: AtomActorRef;
}

/** Set a named resource to an absolute value (the reset shape: refill to N). */
export type SetResourceAtom = {
  op: "set_resource";
  key: string;
  /** The absolute new value. */
  val: number;
  target?: AtomActorRef;
}

/**
 * Deal extra typed damage to a target: a `damage` witness, then Overshield and the damage cascade
 * (HP, and structure past 0 HP), against the target as the resolution's earlier steps left it.
 * The flat/dice extra a rider adds (Knockback is positional; a bonus-damage tag is this). Armor: see {@link ExtraDamageAtom.ap}.
 */
export type ExtraDamageAtom = {
  op: "extra_damage";
  /**
   * Flat extra damage amount (pre-mitigation; the interpreter mitigates + records). Added to
   * any rolled `dice`.
   *
   * **A {@link MagnitudeValue}, not a bare number** — the same widening `add_heat`/`heal`/
   * `damage` already carry, so a rider's magnitude can scale off the carrier's frozen tier
   * ({@link TierScaledAmount}), a frozen stat ({@link StatScaledAmount}), or **how many
   * characters the firing attack targets** ({@link TargetCountScaledAmount}, the
   * `{TARGET_COUNT}` binding — Cluster Munitions' "+{2/3/4} … for each target beyond the
   * first"). Resolved at INTERPRET time by `resolveMagnitude`, then folded into the same
   * `raw` total the rolled `dice` feed, so `half` / `bonusDamage` halving / the crit rules all
   * apply to it unchanged.
   */
  amount?: MagnitudeValue;
  /**
   * Optional **rolled** extra damage (the HEX Charges "1d6 explosive" shape). When
   * present, the interpreter rolls `count`d`sides` through the recorded `DiceSource`
   * (the same stream saves draw, so per-target rolls record + replay in id-order) and
   * adds the total to the flat `amount`. A die-free extra (`amount`, no `dice`) emits
   * no draw. A `for_each` body that rolls per target consumes the stream
   * deterministically.
   */
  dice?: { count: number; sides: number };
  /**
   * If `true`, **halve** the (rolled + flat) total, rounded **up** (Lancer golden rule II
   * — the "half on a save" branch of a save-or-suffer area system: HEX Charges deals full
   * on a failed save, half on a pass). Applied after the roll, before mitigation.
   */
  half?: boolean;
  /**
   * **This extra IS RAW's printed BONUS DAMAGE** (Core p.67's BONUS DAMAGE sidebar, restated
   * in the p.78 COMBAT TERMINOLOGY glossary) — as opposed to an effect's *own* damage, which
   * this atom also expresses (HEX Charges' save-or-suffer 1d6, Walking Armory's Shock splash,
   * a deployed turret's own attack). The engine reads it for exactly one rule today: **"if an
   * attack that targets more than one character deals bonus damage, the bonus damage is
   * halved"** — see {@link import("./interpret").EffectContext.areaAttack}, which supplies the
   * other half of that condition.
   *
   * **"Exactly one rule" is a boundary, not an accident — and the RAW-adjacent rule next door
   * deliberately does NOT read this flag.** Core p.64's critical-hit doubling *also* names bonus
   * damage ("all damage dice are rolled twice (including bonus damage)"), so the obvious
   * inference is that this flag gates that too. It does not, and must not: p.64's parenthetical
   * ADDS bonus damage to the set it doubles, it does not restrict the set to it — "all damage
   * dice… from each source" doubles an UNFLAGGED dice rider as well. The shipped counterexample
   * is `Weakness Analyzer Primed` ("+1d6 kinetic on a critical hit"), correctly unflagged because
   * its RAW never prints the term, which p.64 nonetheless doubles for a mech attacker. So
   * `interpretExtraDamage`'s crit gate reads `ctx.event.crit` and the attacker's
   * `Combatant.kind`, never this field. The two gates happen to select the same shipped entries
   * today, for unrelated reasons — that coincidence is the trap; see `decisions/0172`.
   *
   * **An explicit opt-in flag, deliberately NOT inferred from clause shape.** RAW's "bonus
   * damage" is a *printed defined term*: the entry's own text either says the words or it
   * doesn't, so the atom says what the book says. This follows `decisions/0119`'s tiebreaker
   * (earmarks key on the RAW verb, the printed term, precisely because structural inference
   * breaks silently as the corpus grows). Structural inference was considered and rejected —
   * "triggered vs. action" fails in BOTH directions on the shipped corpus (`cb_overpower_caliber`
   * is an `action` and IS bonus damage; `ms_turret_drones`' turret attack is
   * `triggered`/`attack`/`hit:true` and is NOT), and it would silently halve the first future
   * on-hit splash that isn't bonus damage.
   *
   * **NOT `bonus`.** `WeaponDamage.bonus` and `DamageStep.bonus` both already mean *the flat
   * `+N` addend of a printed `XdY+N` expression* — which is BASE damage, not bonus damage. That
   * exact collision caused a month-long bug (`74db2680` removed the halving that had been
   * applied to the addend); a third `bonus` on a neighbouring type would re-plant it.
   *
   * Flagged but not yet halved anywhere: a bonus-damage atom reached through `resolveActivate`
   * (`cb_overpower_caliber`) resolves as its own activation with no attack in scope, so nothing
   * supplies `areaAttack` — and, for the same structural reason, no crit fact either. The flag is
   * still authored there for data honesty — it is what a future fix would read. That limitation
   * is owned by `decisions/0051`'s "Still open, deliberately" item, not by this project.
   */
  bonusDamage?: boolean;
  /**
   * **The entry prints AP** (Charged Stake's "1d6 AP energy", Siege Ram's "10 AP kinetic"): the
   * damage ignores Armor (Core p.67). Without it, Armor applies (BC-019): standalone damage pays
   * the target's Armor in full; damage fired on an attack's hit against the attack's target pays
   * only what the hit left (`EffectContext.attackArmor`); `bonusDamage` outside an attack skips it.
   */
  ap?: boolean;
  /** The damage type (drives armor-ignore + resistance). */
  dtype?: "kinetic" | "energy" | "explosive" | "burn" | "heat" | "variable";
  target?: AtomActorRef;
}

/**
 * A magnitude that scales off a **live combatant stat**, resolved at INTERPRET time —
 * `ms_type_i_flight_system`'s "Size +1 Heat", `heal`'s stat-relative amount (pg_patch's
 * "half their maximum HP"), and (`npc-features-fielded-roster` Phase 3.3) a granted
 * movement action's Speed-scaled distance (Charge/Avalanche Charge's "move Speed in a
 * straight line"). Distinct
 * from the `{VAL}` template placeholder (`loader.ts`'s `bindEntry`), which binds ONCE at
 * load off a fixed authored value (a tag's `val`) — a `{VAL}`-bound field can't represent
 * "read the combatant's own Size/maxHp/Speed," which varies per-wielder/per-target (a Size 2
 * frame takes different heat than a Size 1 frame, a 20-maxHp pilot heals a different
 * absolute amount than an 8-maxHp one, a Speed 4 NPC walks further than a Speed 3 one, from
 * the SAME authored entry). This is the
 * alternative shape a magnitude slot can carry instead of a bound number: `{ stat: "size",
 * add: 1 }` reads the acting combatant's frozen `base.size` and adds 1, reproducing "Size
 * +1" faithfully for every wielder without per-frame authoring; `{ stat: "maxHp", who:
 * "target", mult: 0.5 }` reads the target's own frozen `base.maxHp` and halves it; `{ stat:
 * "speed" }` reads the acting combatant's own frozen `base.speed` — no literal distance is
 * ever authored for a stat the engine already holds. `who`
 * defaults to `self` (the effect's own carrier); `mult` scales the read stat before `add`
 * (default 1). **Rounding:** when `base * mult + add` isn't a whole number, the resolver
 * rounds UP (`Math.ceil`) — the Lancer core rulebook's Golden Rule II, "always round up
 * (to the nearest whole number)" (p.11/p.~19369), the RAW default for every rounded
 * fraction not otherwise specified. See `resolveMagnitude` in `interpret.ts`.
 */
export type StatScaledAmount = {
  /** The base stat to read. Closed to `"size"` / `"maxHp"` / `"speed"` today — extend as new demands surface a further stat-scaled magnitude. */
  stat: "size" | "maxHp" | "speed";
  /** Whose stat to read. Omitted → `self` (the effect's own carrier). */
  who?: AtomActorRef;
  /** Multiplier applied to the read stat before `add` (default 1). */
  mult?: number;
  /** Flat addend applied after the (possibly multiplied) stat read (default 0). */
  add?: number;
}

/**
 * A magnitude that scales off the **carrier's NPC deployment tier** (`npc-features-fielded-
 * roster` Phase 3.4, demand (d)) — Trample's "{2/3/4} kinetic" and Cluster Munitions'
 * "+{2/3/4} damage", the corpus's own tier-bracket notation. Resolved at INTERPRET time
 * (the {@link StatScaledAmount} sibling shape, never a `{VAL}` template) off the referenced
 * combatant's frozen {@link import("@lancer-vtt/domain").Combatant.tier} (`1|2|3`,
 * captured once at spawn) — tier is a fact about the CARRYING COMBATANT, not the weapon, so
 * it can't bind at load/gather the way a tag's `{VAL}` does; it isn't known until a specific
 * combatant is spawned at a specific tier.
 *
 * `tier` is the closed 3-tuple `[T1, T2, T3]` the corpus's own bracket notation always
 * ships as (RAW never prints a 4th tier bracket). A combatant with **no frozen tier** (a
 * mech, a PC, an object) reads index 0 (the T1 value) with an advisory warning — never a
 * crash, mirroring every other "unresolved fact" degrade in this file.
 */
export type TierScaledAmount = {
  /** [T1, T2, T3] magnitudes — RAW's own "{2/3/4}" bracket notation. */
  tier: [number, number, number];
  /** Whose tier to read. Omitted → `self` (the effect's own carrier). */
  who?: AtomActorRef;
}

/**
 * A magnitude that scales off **how many characters the firing attack targets** — the
 * `{TARGET_COUNT}` binding (`npc-features-fielded-roster`, the area fan-out tock). RAW's own
 * "for each target beyond the first" phrasing: the Bombard's **Cluster Munitions** (Core p.294,
 * `npcf_cluster_munitions_bombard`) reads *"[rules text omitted]
 * ."*
 *
 * **The sibling shape of {@link TierScaledAmount}, and resolved the same way — at INTERPRET
 * time, never a load/gather-time `{VAL}` template.** Tier is a fact about the carrying
 * COMBATANT; target count is a fact about the firing RESOLUTION, and neither exists when an
 * overlay entry is loaded. It reads {@link import("./interpret").EffectContext.targetCount},
 * which the trigger bus threads off {@link import("./triggerBus").FireContext.targetCount} —
 * the area fan-out's own settled `targetIds.length` (post-LoS-exclusion), or `1` for the
 * single-target spine.
 *
 * **The counting rule is authored, not inferred**, because RAW prints both readings:
 *   - `"all"` — every character the attack fans out over (`1` for a single-target attack).
 *   - `"beyond_first"` — that count minus one, floored at 0. Cluster Munitions' reading: a
 *     one-target Blast adds nothing, a three-target Blast adds `mult × 2`.
 *
 * **`mult` may itself be a {@link TierScaledAmount}** — that is the whole reason this shape
 * exists rather than a bare count binding. Cluster Munitions is a PRODUCT of the two bindings
 * (`{2/3/4}` per extra target), so the tier tuple rides the multiplier slot:
 * `{ targetCount: "beyond_first", mult: { tier: [2, 3, 4] } }`. Deliberately ONE level of
 * nesting, not a recursive magnitude — the schema mirrors exactly that (`number |
 * TierScaledAmount`), so a nested stat-scale or a second target-count scale is unauthorable.
 *
 * **Rounding** follows {@link StatScaledAmount}'s pinned rule — `count * mult + add` rounds UP
 * (Golden Rule II) through the same `resolveMagnitude` resolver. A firing that carries NO target
 * count at all (a lifecycle point, a non-attack activation) reads `1` with an advisory warning —
 * never a crash, mirroring `TierScaledAmount`'s no-frozen-tier degrade.
 */
export type TargetCountScaledAmount = {
  /**
   * The discriminant AND the counting rule — `"all"` counts every targeted character,
   * `"beyond_first"` counts them from the second (`max(0, n - 1)`).
   */
  targetCount: "all" | "beyond_first";
  /**
   * Per-counted-target multiplier (default 1) — a plain number, or a {@link TierScaledAmount}
   * for RAW's "+{2/3/4} … for each target beyond the first" shape.
   */
  mult?: number | TierScaledAmount;
  /** Flat addend applied after the multiplication (default 0). */
  add?: number;
}

/**
 * A magnitude read off an enclosing {@link RollAtom}'s total, bound by that roll's `bind` name —
 * the `rolled_magnitude_binding` demand. Ace's Afterburners rolls 1d6 once and spends the same
 * face twice: `{ rolled: "afterburn" }` cells of movement and `{ rolled: "afterburn", mult: 0.5 }`
 * heat. `rolled * mult + add` rounds UP (Golden Rule II), like {@link StatScaledAmount}.
 *
 * Only a body nested inside the binding roll can read it. A read with no such roll in scope is 0
 * with an advisory warning.
 */
export type RolledAmount = {
  /** The `bind` name of the enclosing roll whose total this reads. */
  rolled: string;
  /** Multiplier applied to the total before `add` (default 1). */
  mult?: number;
  /** Flat addend applied after the multiplication (default 0). */
  add?: number;
}

/**
 * A magnitude that scales off the **spaces the firing move walked** (Banish's "2 heat for every
 * space they voluntarily move", `ms_viral_logic_suite`): the move-family event's `distance`, times
 * `mult`, plus `add`. Off a non-move fire it reads 0, with a warning.
 */
export type MovedSpacesAmount = {
  moved: "spaces";
  mult?: number;
  add?: number;
}

/**
 * A magnitude slot that accepts either a **plain bound number** (the common case), a
 * {@link StatScaledAmount} (the stat-scaled alternative), a {@link TierScaledAmount}
 * (the tier-scaled alternative), a {@link TargetCountScaledAmount} (the fan-out-scaled
 * alternative), a {@link RolledAmount} (an enclosing roll's total), or a
 * {@link MovedSpacesAmount} (the firing move's spaces).
 */
export type MagnitudeValue = number | StatScaledAmount | TierScaledAmount | TargetCountScaledAmount | RolledAmount | MovedSpacesAmount;

/**
 * Add **heat** to a target's heat track (INVADE deals "2 Heat Damage").
 * Maps to a `heat_delta` grounded step. Heat goes
 * onto the heat *track*, not HP, and is a no-op on a combatant with no heat track
 * (`maxHeat === null` — NPCs/objects). The default target is the resolution's primary
 * target (INVADE heats the *defender*). Distinct from `extra_damage { dtype: "heat" }`,
 * which (per the atom's HP-damage shape) would hit HP — heat damage adds to the heat
 * track, the rulebook's "X Heat" mechanic.
 *
 * **`amount`** is a {@link MagnitudeValue} — a plain number OR a `StatScaledAmount`
 * (`ms_type_i_flight_system`'s "Size +1 Heat", resolved off the acting combatant's
 * `base.size` at interpret time — see that type's doc).
 */
export type AddHeatAtom = {
  op: "add_heat";
  /** Heat to add to the target's track (clamped to `[0, maxHeat]` at playback). */
  amount: MagnitudeValue;
  target?: AtomActorRef;
  /**
   * A running total this heat counts against: the amount is cut to `max` minus the target's
   * `resources[key]`, and the heat dealt is added to it (Banish's "up to a maximum of 6 heat"). The
   * entry that starts the count resets the key with `set_resource`.
   */
  upTo?: { key: string; max: number };
}

/**
 * **Grant extra movement** to the acting unit: add `cells` to its move budget this turn. Maps to
 * a `move_budget_delta` grounded step; the GM's `grant_move` command is its command-tier peer.
 * Ace's Afterburners adds 1d6 to a Boost through `{ rolled: "afterburn" }`.
 *
 * The budget only exists for the unit taking its turn, so a `who` that is not the acting unit (or
 * a magnitude below 1) emits nothing, with a warning in the first case.
 */
export type GrantMoveAtom = {
  op: "grant_move";
  /** Cells added to the move budget. */
  cells: MagnitudeValue;
  /** Whose budget grows. Omitted → `self` (the clause's carrier). */
  who?: AtomActorRef;
}

/**
 * **Expend `count` charges** from the Limited pool the carrier (`self`) holds for the first of
 * `items` it carries one for (`heldLimitedPool`): Walking Armory's Ammo Case, whose rounds cost 1
 * or 2 charges. It grounds no step where it fires. It raises an `expend_charges` cost event
 * (`events/gameEvents.ts`) that `resolve()` settles at its end, after every die is drawn, into an
 * `affordance_use_set` on the pool's ledger slot (the slot the commit extractor persists and a Full
 * Repair clears), unless a `replacement` clause waives it (Ammo Case III's Efficiency).
 *
 * Affordability is checked where it fires, before the roll: a pool without `count` charges left,
 * after the spends already pending this resolution, raises nothing and warns. Gate the clause
 * with the `limited_charges` predicate so it is never offered. Only an attack resolution settles
 * events; raised anywhere else, it throws (`UnsettledEventError`).
 */
export type ExpendChargesAtom = {
  op: "expend_charges";
  items: string[];
  count: number;
}

/**
 * **Spend one use of a cadence cap** on the clause's carrier (`event-engine-costs` 6.1): an action
 * whose use is capped, RAW's "this can be used on each character 1/scene". `on` names the character
 * the cap counts per: each gets a counter of its own on the carrier (`resourceCapRawKey`), so the
 * cap is per user and per target. Absent, the carrier holds one counter.
 *
 * Raised as a `resource_cap_use` cost: settled at the resolution's end inside `resolve()` (an
 * INVADE option), and in place anywhere else (an activation). Gate the clause with the
 * `cap_open` predicate on the same cap, so a spent cap is never offered; a use the cap would refuse
 * raises nothing and warns.
 */
export type UseCapAtom = {
  op: "use_cap";
  cap: ResourceCap;
  on?: AtomActorRef;
}

/**
 * **Grant Overshield** (RAW Core p.105): keep-highest, never stacking — a grant at or below the
 * target's current Overshield changes nothing. Maps to the `resource_set overshield` step
 * `grantOvershieldStep` (`overshield.ts`) builds. Black Thumb's Field Repair grants 2.
 */
export type OvershieldAtom = {
  op: "overshield";
  /** The Overshield granted. */
  value: number;
  /** Who gains it. Omitted → the resolution's default target. */
  target?: AtomActorRef;
}

/**
 * **Clear all Burn** on a combatant (Black Thumb's Extinguish: "You immediately clear all Burn
 * affecting your mech"). Maps to a `burn_set` step to 0; nothing when no Burn is marked.
 */
export type ClearBurnAtom = {
  op: "clear_burn";
  /** Whose Burn clears. Omitted → the resolution's default target. */
  target?: AtomActorRef;
}

/** A status a rodeo plants beside its markers: the rider's personal shield, or the mech's lockout. */
export type RodeoStatusSpec = { status: string; until?: StatusExpiry };

/**
 * **Start a Black Thumb Rodeo** on the acting mech (`t_black_thumb:2`, Long Rim: "pop the hatch on
 * your mech and partly climb out, starting a BLACK THUMB RODEO"). Mints the pilot as a target on
 * the mech's own cell and pairs the `Black Thumb Rodeo` / `Rodeo Rider` co-location markers
 * (`rodeo.ts`), then lands `rider_statuses` on the rider (the personal shield). An illegal start
 * (no pilot aboard, already in a rodeo) emits nothing, with a warning.
 */
export type BeginRodeoAtom = {
  op: "begin_rodeo";
  /** Statuses planted on the rider once it is out. */
  rider_statuses?: RodeoStatusSpec[];
}

/**
 * **End the Black Thumb Rodeo** the clause's `self` is part of, from either side: the rider is
 * "forced back inside your mech" (despawned) and the mech's marker clears. `lockout` lands on the
 * mech when the end is forced ("you cannot start a rodeo again on your following turn"); the
 * voluntary quick-action end omits it. Nothing when `self` is in no rodeo.
 */
export type EndRodeoAtom = {
  op: "end_rodeo";
  /** The status that blocks a restart, planted on the mech. */
  lockout?: RodeoStatusSpec;
}

/**
 * Set a combatant's HP to an absolute value (the heal/restore shape). Maps to an
 * `hp_delta` grounded step whose delta is computed from the live HP
 * to reach `val` (clamped to `[0, maxHp]`), so the inverse round-trips exactly (the
 * effective-delta seam, like the resolver's `hpDeltaStep`). Custom Paint Job's "return
 * to 1 HP" is `set_hp val 1`. A no-op (already at `val`) emits nothing.
 */
export type SetHpAtom = {
  op: "set_hp";
  /** The absolute HP to set the target to (clamped to the target's `[0, maxHp]`). */
  val: number;
  target?: AtomActorRef;
}

/**
 * **Raise a combatant's disclosure level** — the mechanical teeth of a successful
 * **Scan** and of a Lotus Projector's field: raises the target's
 * {@link import("@lancer-vtt/domain").Combatant.disclosure} to `level`, never lowers it.
 * Maps to a `disclosure_set` grounded step carrying the target's prior level (for the
 * inverse); a target already at or past `level` is a no-op. **Two writers converge on one
 * mutation**: this atom's emitted step is applied through the SAME `withDisclosureLevel`
 * helper (`@lancer-vtt/domain`) the GM's manual `set_disclosure` command uses — neither
 * duplicates the `{...c, disclosure: level}` spread. Omitted `target` defaults to the
 * resolution's primary target (Scan's own target), like every other grounded atom here.
 */
export type RevealAtom = {
  op: "reveal";
  /** The disclosure level the target is set to (Scan always authors `"full"`). */
  level: DisclosureLevel;
  target?: AtomActorRef;
}

/**
 * Heal a target by a **general magnitude** — a plain bound number OR a stat-relative
 * {@link StatScaledAmount}, resolved through the same `resolveMagnitude` `add_heat`'s own
 * `amount` uses, never parallel math. pg_patch's "heal half of a character's max HP" is
 * `{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 } }` — reads the
 * TARGET's own frozen `base.maxHp` (via `who: "target"`, since `StatScaledAmount.who`
 * defaults to `self`, the effect's carrier, not the healed combatant) and halves it,
 * rounded UP per Golden Rule II (see {@link StatScaledAmount}'s doc). The healed amount
 * is added to current HP and clamped into `[0, maxHp]` via the same {@link clampHp}
 * bound `set_hp` uses — so a target already at full HP is a correct no-op, matching
 * `set_hp`'s no-op-at-`val` behavior. Maps to the same `hp_delta` grounded step.
 */
export type HealAtom = {
  op: "heal";
  /** Amount to add to current HP — a plain number OR a stat-relative {@link MagnitudeValue} (e.g. pg_patch's half-max-HP). */
  amount: MagnitudeValue;
  target?: AtomActorRef;
}

/**
 * **A standalone, MITIGATED, cascade-integrated hit** — `npc-features-fielded-roster` Phase
 * 5.2's engine widening. Unlike {@link ExtraDamageAtom} (a RIDER meant to stack onto an attack
 * already inside `resolve()` — no armor read, deliberately, per that atom's own doc), this atom is for a clause that fires
 * OUTSIDE any attack resolution (a lifecycle/family trigger like `"trample"`) and still needs
 * the FULL non-attack-site damage treatment `bulldoze.ts`/`mine.ts` hand-roll around their own
 * engine-computed damage: armor mitigation via {@link import("../resolve/damage").mitigate}
 * (with Resistance folded against the clause's source, `ctx.actors.attacker ?? ctx.actors.self`,
 * through {@link import("./nonAttackResistance").nonAttackResistant}) and a real
 * structure-loss check via {@link import("../tables").resolveDamageCascade} so a hit that
 * crosses zero HP can blow a structure point exactly like a bulldoze run-over or a mine
 * detonation does.
 *
 * **`amount` is a {@link MagnitudeValue}** — Trample's own `{2/3/4} kinetic`
 * (`TierScaledAmount`, Phase 3.4) needs the magnitude resolved at INTERPRET time off the
 * mover's own frozen tier, not a load/gather-time `{VAL}` template (see `TierScaledAmount`'s
 * own doc for why). No `dice` field (unlike `ExtraDamageAtom`) — every authored use of this
 * atom to date is a flat tier-bracket amount; add one if a future demand needs a rolled
 * standalone hit.
 *
 * **`interactive`/`choices` are read off the firing {@link import("./interpret").EffectContext}
 * as-is** (`ctx.interactive`, and `ctx.choices` as `resolveDamageCascade`'s `choices`). An
 * interactive resolution halts on a structure-crossing hit's "of your choice" System Trauma pick,
 * and the answered re-run reads the pick back from `ctx.choices`; a non-interactive one takes the
 * deterministic first-valid option.
 */
export type DamageAtom = {
  op: "damage";
  /** Damage before mitigation — a plain number OR a stat-/tier-scaled {@link MagnitudeValue}. */
  amount: MagnitudeValue;
  /** The damage type (drives armor-ignore and which Resistance applies). Omitted → `"kinetic"`. */
  dtype?: DamageType;
  /** Whether this hit ignores armor (default `false`). */
  ap?: boolean;
  /**
   * "This damage can't be prevented or reduced in any way" (External Batteries' explosion): no
   * Armor, no Resistance, no Immunity, and no one Intercedes.
   */
  irreducible?: true;
  target?: AtomActorRef;
}

/**
 * **Destroy one of the carrier's own systems** — External Batteries' "this system is destroyed"
 * (System Trauma's mark, Core p.80): the first live equipped system on `who` whose id is `system`
 * gets its destroyed marker. None live → no step, with a warning.
 */
export type DestroySystemAtom = {
  op: "destroy_system";
  /** The system's compendium id (the authoring entry's own). */
  system: string;
  /** Whose system. Omitted → `self`. */
  who?: AtomActorRef;
}

/**
 * **Reduce the triggering hit's pending damage** — Inspiring Presence's "expend a Leadership
 * Die to reduce damage by −1d6 when taking damage".
 * A **reaction-window-only** atom: it has no meaning outside the interception window
 * (`gatherReaction`, `reactionRegistry.ts`) — that is the ONE place that recognizes it and folds
 * its rolled total into the triggering attack's POST-mitigation damage (floored at 0). Interpreted
 * generically (e.g. via a lifecycle trigger or an `action`), it is a documented no-op (an honest
 * advisory warning, mirroring the empty `builtin` hatch) — authoring it anywhere else is a mistake
 * the coverage/warnings surface, never silently ignored. The dice draw is through the resolution's
 * recorded `DiceSource` (replay-stable, like every other atom's roll).
 */
export type ReducePendingDamageAtom = {
  op: "reduce_pending_damage";
  /** Rolled through the recorded `DiceSource` (Inspiring Presence: `{count:1, sides:6}`). */
  dice: { count: number; sides: number };
  /** A flat addition to the rolled total (rare — defaults 0). */
  bonus?: number;
}

/**
 * **Split the triggering hit's pending damage with a bound partner** — Argonaut Shield's
 * automatic "you take half the damage your target would take before calculating Armor and
 * Resistance." Like {@link ReducePendingDamageAtom}, this is a
 * **reaction-window-only** atom: the ONLY place that recognizes it is `gatherReaction`'s automatic
 * (non-optional) `on_damage_taken` gather, which resolves the partner off the carrying status
 * INSTANCE's `partner` field (`StatusInstance.partner` — NOT an atom field; the atom itself names
 * no target, since the pairing is the status's own relationship, not a per-fire choice), re-checks
 * adjacency at fire time, and folds `ceil(preMitigation/2)` to the partner (the remainder — never a
 * second independent halving — stays with the carrier; each side then mitigates its own share with
 * its own defenses). Interpreted generically, it is a documented no-op (advisory warning).
 */
export type SplitPendingDamageAtom = {
  op: "split_pending_damage";
}

/**
 * **Redirect the triggering hit's FULL pre-mitigation damage to a protector** — Intercede's
 * "you may take the damage instead." Like
 * {@link ReducePendingDamageAtom}/{@link SplitPendingDamageAtom}, this is a **reaction-window-
 * only** atom: the ONLY place that recognizes it is `gatherReaction`'s **protector-gather**
 * compiler (`reactionRegistry.ts`) — the third gather direction: it scans OTHER placed
 * combatants' overlays for a `protector: true` `on_damage_taken`
 * handler whose bound partner is the currently-damaged combatant, condition-gates it (adjacency
 * to the damaged target, line of sight to the source, the protector's own reaction available),
 * and — on accept — moves the **entire** pre-mitigation total to the protector (who mitigates it
 * with ITS OWN Armor/Resistance); the original target takes **nothing** — never a second
 * independent halving, and never the split's `ceil(pre/2)`, this is the FULL amount.
 * Interpreted generically, it is a documented no-op (advisory warning), like its siblings.
 */
export type RedirectPendingDamageAtom = {
  op: "redirect_pending_damage";
}

/**
 * **Resist the triggering hit's pending damage** — Rebound's "Use → roll 1d6 → on 4+ resist"
 * (`npc-features-fielded-roster` Phase 7, Q3(b)). Unlike its {@link ReducePendingDamageAtom}/
 * {@link SplitPendingDamageAtom}/{@link RedirectPendingDamageAtom} siblings above, this atom is
 * **NOT pre-extracted** before the interpreter runs: Rebound's roll-then-resist shape needs to
 * sit under a `roll`'s `on_hit` branch, and a top-level pre-extraction scan (the
 * `extractReducePendingDamage` style) structurally cannot reach an atom nested inside `if`/`roll`.
 * Instead this is a genuine member of the generic atom vocabulary — {@link
 * import("./interpret").interpretEffect} runs it through the ordinary registry dispatch, so it
 * composes under any control-flow atom — and its handler sets `pendingDamage.resist = true` on
 * the {@link import("./interpret").InterpretResult} the whole interpretation returns, but ONLY
 * when the firing {@link import("./interpret").EffectContext} is inside the reaction interception
 * window (`ctx.pendingDamageWindow`, set only by `gatherReaction`'s `compileAuthoredOffers`/
 * `compileProtectorOffers` — `reactionRegistry.ts` — the two offer compilers that read
 * `pendingDamage` back off the result and OR it into the offer's own `ReactionOutcome.resistant`,
 * the same field Brace's own `resistant: true` sets — and by the declared window,
 * `declaredReactions.ts`, which ORs it into that target's Resistance to the attack). Fired anywhere else (a lifecycle trigger, an
 * action, a raw attack resolution) it is a documented no-op advisory warning — nothing reads
 * `pendingDamage` there — mirroring its three siblings' "reached outside the mechanism that gives
 * it meaning" degrade, just gated on a context fact instead of "reached the generic interpreter at
 * all" (the shape pre-extraction gives those three).
 */
export type ResistPendingDamageAtom = {
  op: "resist_pending_damage";
}

/**
 * **Forcibly displace a target** — Knockback's involuntary positional push. A grounded atom
 * mapping to a `forced_move`
 * grounded step: the *distance* is the bound `{VAL}` (`dist`, e.g. Knockback 2); the
 * *destination cell* and *legality* are a **spatial-answerer** concern — the interpreter
 * queries `@lancer-vtt/space` (push the target `dist` spaces directly away from the
 * attacker, along the hex line, stopping at the map edge / a blocker) and records the
 * resolved `to` into the step (the map query runs once at resolve, baked into the
 * record; playback never re-queries). When no map answer is available (no positions, or
 * the answerer declines), the step records `to: null` (an honest no-op displacement) and
 * the interpreter surfaces a deferral warning — never a faked destination.
 *
 * Distinct from a voluntary `move` (no such atom — voluntary movement is the manual
 * `move_token` tier): a `forced_move` is *caused by an effect*, so it lives in the atom
 * DSL and composes off a trigger (Knockback rides `on_hit`).
 */
export type ForcedMoveAtom = {
  op: "forced_move";
  /** The displacement distance in spaces (the bound Knockback `{VAL}`). */
  dist: number;
  /** Who is displaced. Omitted → the resolution's primary target. */
  target?: AtomActorRef;
  /**
   * What the push is measured *away from* (the source of the knock). Omitted → `attacker`.
   * A combatant {@link AtomActorRef} pushes `target` directly away from that combatant; the
   * reserved keyword **`"site"`** pushes away from the **area template
   * center** — the recorded `EffectContext.site` cell — so a Blast-Knockback weapon knocks every
   * caught target radially outward from the blast center rather than away from the firer. `"site"`
   * mirrors the `origin: "site"` keyword the {@link AreaSelector} already reserves; with no recorded
   * site (a non-area attack), an `away_from: "site"` push records `to: null` (an honest no-op).
   * **Ignored when {@link toward} is `"chosen"`** — the two headings are mutually exclusive; an
   * atom authoring both is malformed, and the interpreter checks `toward` first.
   */
  away_from?: AtomActorRef | "site";
  /**
   * **Chosen-direction mode** — displaces `target`
   * TOWARD a caster-picked heading instead of AWAY from a source (SNOW_CRASH's "pushed 3 spaces
   * in a direction of your choice"; Ferrous Lash's "pulled 5 spaces in a direction of your
   * choice"). The reserved keyword `"chosen"` reads the SAME
   * recorded-direction slot `move_self_toward_target`'s own `"chosen"` arm reads ({@link
   * import("./interpret").EffectContext.toward}, threaded onto both the on-hit and
   * on-miss attack fire contexts in `resolve/attackTriggerFires.ts`).
   *
   * **Why this rides `forced_move`, not `move_self_toward_target`:** the
   * effect is RAW-involuntary for every carrier ("ignores engagement and doesn't provoke
   * reactions"), and the blanket-immunity gate ("can't be moved," Stasis) lives ONLY on
   * `interpretForcedMove` — authoring an involuntary chosen-direction push through the voluntary
   * `move_self_toward_target` atom is exactly how `ms_ferrous_lash` acquired a live Stasis
   * bypass. Putting the mode here means the immunity gate (which runs before either branch,
   * unconditionally) can never be routed around by a future author reaching for the "wrong" atom.
   *
   * **A combatant ref pulls `target` toward that combatant** (Magnetic Cannon: "pulled 1d3+1
   * spaces toward you, or as close as possible"): the walk is `travelDestination` toward its
   * cell, stopping where the next space is blocked, so "as close as possible" is the backoff.
   * **`"site"` pulls toward the recorded area center** (`EffectContext.site`): a mine's own space
   * in its detonation clauses (the Grounding Mine's "pulled as far as possible toward the mine").
   * **`"pair"` pushes toward the firing area's other space** (`EffectContext.pair`, Accelerate's
   * marks): the walk ends on that space, or where the next one is blocked.
   */
  toward?: "chosen" | "self" | "target" | "attacker" | "site" | "pair";
  /**
   * **Who picks the heading**, when {@link toward} is `"chosen"` — a
   * deliberately SEPARATE control axis from {@link target} (who gets moved): SNOW_CRASH's push
   * is "your target must choose to... be pushed... in a direction of **your** [the attacker's]
   * choice" — the mover and the chooser are two different combatants by RAW, not a flag on one
   * actor. Omitted → `"attacker"`, the natural default for an involuntary push authored by an
   * attacking effect (every shipped carrier of this mode is attacker-caused; a future non-attack
   * carrier would author this explicitly rather than inherit a wrong default). Unused when
   * {@link toward} is absent — the deterministic `away_from` mode has no choice to make, so
   * authoring `chooser` without `toward: "chosen"` is inert.
   *
   * The interpreter keys BOTH the direction halt's `NeedsDecisionSignal.who` and its `promptId`
   * on this resolved actor, never on `target` — a mover-keyed halt would hand the escape heading
   * to the very controller the RAW effect is displacing. See `interpretForcedMove`'s own doc for
   * the backend prompt-routing hazard this avoids.
   */
  chooser?: AtomActorRef;
}

/**
 * **Voluntarily displace the acting combatant, TOWARD a fixed destination** — t_hunter:1's
 * [rules text omitted] weapon, you may fly up to 3 spaces
 * directly towards the targeted character before the attack," AND t_ace:1's Acrobatics: "any
 * time an attack misses you, you may fly up to 2 spaces in any direction as a reaction". The
 * structural OPPOSITE of {@link ForcedMoveAtom} on every axis that atom's own doc names:
 * **voluntary** not involuntary, **self** not target, **toward** not away_from. Reuses the
 * SAME forced-move grounded step (`ForcedMoveStep` — a plain positional record, agnostic to
 * voluntary/involuntary) and the SAME spatial-answerer substrate the grapple drag/Knockback
 * use ({@link import("./spatialAnswerer").travelDestination}, sharing `walkAndBackoff` with
 * {@link import("./spatialAnswerer").pushDestination}) — no new step, no new geometry.
 *
 * **Generalizes to BOTH RAW shapes via `toward`:** a combatant ref (default `"target"`) walks
 * toward that combatant's CURRENT cell (Hunter's toward-target Lunge); the reserved keyword
 * `"chosen"` (Ace's any-direction variant) reads a player-recorded destination cell off
 * {@link import("./interpret").EffectContext.toward} instead — the SAME recorded-direction slot
 * an area template's line/cone anchor already threads (`resolve/area.ts`'s `intent.toward`), so no
 * new context field either. Either way the walk legality (obstruction, footprint, map edge) is
 * identical — only the anchor cell's SOURCE differs.
 */
export type MoveSelfTowardTargetAtom = {
  op: "move_self_toward_target";
  /**
   * Max travel distance in spaces (the bound Lunge/Acrobatics `{VAL}`) — OR a
   * {@link MagnitudeValue} (`npc-features-fielded-roster` Phase 3.3): `{ stat: "speed" }`
   * reads the mover's own frozen `base.speed` (Charge/Avalanche Charge's "move Speed in a
   * straight line," RAW p.302/p.304 — never a hand-authored tier-1 literal for a stat the
   * engine already holds). Resolved once, at the top of the interpreter, through the SAME
   * `resolveMagnitude` every other magnitude slot uses.
   */
  dist: MagnitudeValue;
  /** Who moves. Omitted → `self` (a voluntary self-reposition is always the acting combatant). */
  who?: AtomActorRef;
  /**
   * What the move travels TOWARD. A combatant ref resolves to ITS cell (Hunter's Lunge,
   * default `"target"`); the reserved keyword `"chosen"` (Ace's any-direction Acrobatics) reads
   * the player-recorded destination cell off `ctx.toward` instead of a combatant.
   */
  toward?: AtomActorRef | "chosen";
  /**
   * **The walk takes a MAGNITUDE answer** — RAW's "you may
   * fly **up to** N spaces" (t_hunter:1's Lunge) wants the player to choose HOW FAR, not just
   * fire the fixed authored `dist`. Deliberately orthogonal to {@link toward}: `upTo` widens
   * WHICH atoms need an answer, it never changes WHERE the heading comes from — Hunter keeps
   * `toward:"target"` (the anchor stays the resolution's target, engine-derived, un-gameable) and
   * only the distance along that ray becomes a player pick. When set and the resolve is
   * interactive, this atom halts on the SAME `ctx.toward`/`move_toward:<moverId>` promptId
   * machinery `toward:"chosen"` already uses (reusing the shipped `Cell`-valued
   * `RequestAttack.reactionToward` wire slot — "not a number on an intent," so no new wire field);
   * the answered cell's PROJECTION onto the toward-ray then caps how far the walk goes
   * (`travelDestination`'s `upToCell` — an off-ray pick clamps to the nearest ray cell, it is
   * never rejected). Omitted (only `true` is ever authored — there is no `false` arm; a plain
   * fixed `dist` is simply the absence of this field) → `dist` is a fixed magnitude.
   * Unused when {@link toward} is `"chosen"` — `ctx.toward` is already spoken
   * for as the DIRECTION answer in that mode, so there is no separate magnitude slot to read.
   */
  upTo?: true;
  /**
   * **This walk FLIES for its duration** — t_hunter:1's Lunge:
   * "you may **fly** up to 3 spaces." A per-walk movement-type override threaded straight into
   * `travelDestination`/`movementContext`'s flight detection, deliberately NOT a status
   * (`FLYING_STATUS`) stamped onto the mover for the duration: stamping would leak flight into
   * the rest of the activation (the mover would then fly freely afterwards too), collides with
   * the per-activation heading lock, and collides with
   * `ms_type_i_flight_system`'s provenance-marked flight (its heat clause must charge only
   * Type-I-sourced flight, so a stamped-but-generic status would over-charge it). Omitted → the
   * walk is ordinary ground movement, UNLESS the mover independently carries `FLYING_STATUS`
   * already (e.g. Ace electing Acrobatics while Flying) — that status-based path is untouched.
   */
  as?: "flying";
  /**
   * **This walk provokes reactions** — Impale (Cataphract, Core p.297), whose move carries no
   * "ignoring reactions" clause, unlike Charge, Avalanche Charge and Rampage. It rides
   * `EffectContext.movePath` out to `Resolved.movePath`, and `refereeIntent` gathers the move
   * checkpoint (Overwatch) against the walk's origin and endpoint before anything commits, halting
   * the whole activation on an unanswered offer. Omitted → the walk provokes nothing (a charge that
   * ignores reactions, or an attack-path lunge).
   */
  provokesReactions?: true;
  /**
   * **Who picks the heading** when {@link toward} is `"chosen"`. Omitted → the mover. Puppet
   * System (`ms_h0r_os_system_upgrade_i`): "your target moves its maximum Speed in a direction of
   * your choice", so the invader answers the direction halt for the target's walk.
   */
  chooser?: AtomActorRef;
  /**
   * **The walk is a move under the movement rules** (Puppet System, ruling 9): `dist` is a movement
   * budget, difficult terrain costs from it, an obstruction stops the walk, and becoming Engaged by
   * a character of equal or greater Size ends it. With `toward: "chosen"` the line runs past the
   * picked cell, so the picked cell sets only the heading. Omitted → the plain straight walk, which
   * counts spaces and stops at the anchor cell.
   */
  asMove?: true;
  /**
   * **Someone else caused the walk** (Puppet System: "This movement is involuntary"). Immunity to
   * involuntary movement (Stasis's `{ kind: "all" }`, an ungated `{ kind: "forced_move" }`) refuses
   * it, as it refuses a `forced_move`; the other forced-move vetoes (Heavy Frame's smaller-character
   * immunity, a rooted asset) do not, since RAW says it "doesn't count as Knockback, pushing, or
   * pulling". The walk's move event carries
   * `voluntary: false`, so a "voluntarily move" clause (Banish) ignores it.
   */
  involuntary?: true;
}

/**
 * **"You may move N spaces"**, a move a rule grants outside the mover's own move: Lockbreaker's
 * "you may move 2 spaces", Reactive Weave's "may immediately move spaces equal to your Speed", Sea
 * Legs' "you may move 2 spaces in any direction". It never provokes reactions; it ignores
 * engagement unless `engagement: "stops"` (Lockbreaker and Sea Legs say "This movement ignores
 * engagement and doesn't provoke reactions"; Reactive Weave's plain "move" does not).
 *
 *   - **The landing is a board pick** by `who`: every anchor a `dist`-space move under the
 *     movement rules reaches (obstructions and difficult terrain count, no ending on an occupant;
 *     `grantedMoveLandings`), plus its own space to stay. It asks under `move_spaces:<who id>`
 *     with `answerKind: "cell"`, so the answer rides the intent's `choices` and works from any
 *     intent, off-turn included. Unanswered in interactive mode → a `NeedsDecisionSignal`;
 *     otherwise it stays, with a warning.
 *   - It spends no move budget and emits a `move` step, which the board walks.
 *   - What bars a voluntary move (Immobilized, Stunned) bars it.
 */
export type MoveSpacesAtom = {
  op: "move_spaces";
  /** The spaces of movement. */
  dist: MagnitudeValue;
  /** Who moves. Omitted → `self`. */
  who?: AtomActorRef;
  /** `"stops"`: becoming Engaged ends the move, as an ordinary move's does. Omitted → engagement is ignored. */
  engagement?: "stops";
}

/**
 * **Teleport** (RAW Core p.63, TELEPORTATION): `who` leaves its space and appears in a free space
 * within `dist` of `from`, crossing nothing between. Unlike a walk it ignores obstructions,
 * engagement and reactions, so it takes no path and provokes nothing; the landing only has to be
 * free and valid. Fold Knife's crit ("you may teleport 2 spaces in any direction"), the Blink
 * Mine's ("teleported to a free, valid space of your choice within Range 5 of the mine") and the
 * Warp Grenade's ("teleport them to any free, valid space within the same area").
 *
 *   - **The landing is a board pick** by `chooser`: every free anchor within `dist` of `from`
 *     (`teleportLandings`), answered under the prompt id `teleport:<who id>` with
 *     `answerKind: "cell"`. Unanswered in interactive mode → a `NeedsDecisionSignal`; otherwise no
 *     move, with a warning. An answer that is not a landing reads as unanswered.
 *   - **`optional`** (RAW "you may"): the mover's own space is offered too, and picking it stays.
 *     Without it, the mover's own space is not a landing.
 *   - **`involuntary`** (someone else teleports you): immunity to involuntary movement (Stasis)
 *     refuses it, as it refuses a `forced_move`.
 *   - It emits a `forced_move` step flagged `teleport`, so the board blinks the token.
 *   - **`swap`** ({@link TeleportSwapAtom}) is the other mode: `who` and `swap` trade places.
 */
export type TeleportAtom = TeleportToAtom | TeleportSwapAtom;

/** A {@link TeleportAtom} to a picked free space within range. */
export type TeleportToAtom = {
  op: "teleport";
  swap?: never;
  /** The range in spaces, measured footprint to footprint from {@link from}. */
  dist: MagnitudeValue;
  /** Who teleports. Omitted → `self`. */
  who?: AtomActorRef;
  /**
   * What the range is measured from. Omitted → `who`'s own space. `"site"` reads the recorded
   * site: a mine's own space in its detonation clauses, a thrown template's center.
   */
  from?: AtomActorRef | "site";
  /** Who picks the landing. Omitted → `who`. */
  chooser?: AtomActorRef;
  /** RAW "you may": `who`'s own space is offered, and picking it means no teleport. */
  optional?: true;
  /** Someone else caused it, so immunity to involuntary movement refuses it. */
  involuntary?: true;
}

/**
 * A {@link TeleportAtom} in swap mode (Beckon: "swap places with your target, both characters
 * teleporting to the other's position"): `who` lands on `swap`'s anchor and `swap` on `who`'s, with
 * no pick and no range. Each footprint must land legally (`swapFits`), or neither moves. `who`'s
 * teleport is its own, so what bars a voluntary move bars it; `swap`'s is caused by `who`, so
 * immunity to involuntary movement refuses it. Either refusal cancels the whole swap, with a
 * warning. It emits two `forced_move` steps flagged `teleport`.
 */
export type TeleportSwapAtom = {
  op: "teleport";
  /** Who trades places with {@link who}. */
  swap: AtomActorRef;
  /** The one who initiates the swap. Omitted → `self`. */
  who?: AtomActorRef;
}

/**
 * **Deploy a group of freshly-minted object/deployable combatants from CONTENT** —
 * ms_pattern_a_jericho_deployable_cover: "Deploy two sections of Size 1 hard cover in free
 * spaces adjacent to you and to each other". Content-path wiring onto the existing
 * {@link import("../spawn").spawnObjectGroup} helper — NOT a new spawn engine, an authored
 * trigger for the one the terrain-objects authoring tool
 * (`frontend/.../objectAuthoring.ts`) and the wreck/CLI paths already call.
 *
 * **Placement is player-chosen, directed**: the interpreter reads
 * `sectionCount` cells off `EffectContext.sites` (threaded from `RequestActivate.sites`
 * by `resolveActivate`) and validates them with `deploy.ts`'s
 * `checkDirectedDeployPlacement`/`legalDirectedDeployCells` — free, adjacent to `near`,
 * and each cell after the first also adjacent to the previous one (RAW's "in free spaces
 * adjacent to you and to each other"). Missing/wrong-count/illegal `sites` all record an
 * honest no-op (no steps, a deferral warning) — never a partial or off-RAW placement.
 *
 * **Idempotent per `groupId`** (mirrors `status_add`'s idempotent-by-presence
 * discipline): the minted ids are `` `${near}:${groupId}:${i}` `` — deterministic, no
 * `crypto.randomUUID` (the `wreckConversion.ts` `wreckIdFor` precedent) — so a SECOND
 * activation while the FIRST group is still live (not yet recalled/destroyed) is a
 * silent no-op rather than an id collision or a duplicate deploy; RAW's "recall as a
 * full action" implies redeploying without recalling first isn't a modeled RAW path
 * anyway.
 */
export type DeployObjectAtom = {
  op: "deploy_object";
  /** Display name for the minted section(s) (`spawnObjectGroup`'s own `name`). */
  name: string;
  /** How many SIZE-1 sections to mint (jericho: 2). Must be positive. */
  sectionCount: number;
  /**
   * `"object"` (default) or `"deployable"` — same meaning as {@link import("../spawn").SpawnObjectGroupArgs.kind}
   * — or `"drone"` (`ll1-drones` D1): each section is a {@link import("../spawn").spawnDrone}
   * character (the DRONE tag's defaults: 5 HP, +0 saves, not an actor) on the deployer's side and
   * controlling slot, with `size`/`evasion`/`edef`/`armor` applied over those defaults.
   * `objectProfile` is ignored for a drone.
   */
  kind?: Extract<CombatantKind, "object" | "deployable" | "drone">;
  /**
   * `"sensors"` (`ll1-drones` D1): each pick is a free space within the deployer's Sensors and line
   * of sight ({@link import("../deploy").legalSensorsDeployCells}) instead of adjacent to it — the
   * DRONE tag's placement rule. Omitted → adjacency (Jericho, the turret drone).
   */
  placement?: DeployPlacement;
  /** Tough/fortified material, applied uniformly to every section. Defaults to 0. */
  armor?: number;
  /** The spatial contribution profile, applied uniformly to every section. */
  objectProfile?: ObjectProfile;
  /**
   * **Per-call SIZE override** (ms_turret_drones' RAW Size 0.5). Applied uniformly to every
   * section, threaded straight through to {@link import("../spawn").spawnObjectGroup}'s own
   * `size` (which forwards it to {@link import("../spawn").spawnObject}, so `maxHp: 10 * size`
   * stays correct by construction — a Size 0.5 turret automatically lands 5 HP, no separate HP
   * field needed). Omitted → `1` (jericho's own Size-1 sections).
   */
  size?: number;
  /**
   * **Per-call EVASION override.** Threaded to {@link
   * import("../spawn").spawnObject}'s own `evasion`. Omitted → `5` (RAW's flat object
   * default — jericho's own 5 Evasion matches it exactly, so it never needs to set this field).
   */
  evasion?: number;
  /**
   * **Per-call E-DEFENSE override.** Threaded to {@link
   * import("../spawn").spawnObject}'s own `edef`. Omitted → `0` (RAW's "objects have no
   * E-DEFENSE concept" default). ms_turret_drones' printed 10 E-Defense is the deliberate
   * override this exists for — a tech attack reads `base.edef` with no fallback, so an
   * object with a genuinely non-zero printed E-Defense needs a real per-call value, not the
   * flat "objects have none" default.
   */
  edef?: number;
  /** Who the sections deploy adjacent to. Omitted → `self` (the activating combatant). */
  near?: AtomActorRef;
  /**
   * A stable id-minting prefix for this deploy group (the author's own choice, e.g.
   * `"jericho_cover"`) — combined with `near`'s resolved id into the deterministic
   * `` `${near}:${groupId}:${i}` `` section ids (see the atom's own doc). Distinct
   * entries/clauses that deploy independently should use distinct `groupId`s.
   */
  groupId: string;
  /**
   * **Area-scoped placement** (`npc-features-fielded-roster` Phase 18, demand
   * `attack_directed_deploy_sites`): the sections go in free spaces anywhere inside this template
   * instead of adjacent to `near` — Earthshaker Shells' "[rules text omitted]
   * )". `origin` resolves like an
   * {@link AreaSelector}'s (`"site"` is the attack's targeted space). Each pick is
   * {@link import("../deploy").legalAreaDeployCells}: whole footprint inside the area, free, and
   * not overlapping an earlier pick. The picks come from `EffectContext.sites` (the attack's
   * `sites`) or, one section at a time, from a `"cell"` prompt keyed
   * {@link import("./interpret").deployObjectSitePromptId}; see `interpretDeployObject`.
   */
  within?: DeployArea;
  /**
   * `true` mints a FRESH group on every resolution instead of the per-`groupId` idempotency
   * above: the group id gains the lowest free ordinal (`${near}:${groupId}:${n}`, sections
   * `…:${n}:${i}`). For content that creates lasting objects each time it fires (Earthshaker's
   * debris), where a second use must not no-op on the first use's segments.
   */
  repeatable?: true;
  /**
   * **The drone's aura** (`ll1-drones` D2, `decisions/0201`), frozen onto each section as its
   * `auraProfile`: a Burst of `radius` that moves with the drone, with the static `facets` it
   * applies. Read only for `kind: "drone"`.
   */
  aura?: AuraProfile;
  /**
   * Statuses each drone section deploys carrying, with the deployer as source: a deployable's own
   * status tag (Lotus Projector's `tg_invisible`, "This unit is Invisible"), `until_removed`, or a
   * spec with its own expiry (Restock's `Priming`, gone at the end of the turn it deployed on:
   * `{ status: "Priming", until: { kind: "this_turn" } }`). Read only for `kind: "drone"`.
   */
  statuses?: (string | RodeoStatusSpec)[];
}

/** The template an area-scoped {@link DeployObjectAtom} places into: a Burst (`disk`) of `size` around `origin`. */
export type DeployArea = {
  shape: "disk";
  size: number;
  origin: "self" | "target" | "site";
};

/**
 * **Deploy a MINE combatant from CONTENT** — the Pattern-B HEX Charges' Explosive Mine and
 * the Pattern-A Smoke Charges' Smoke Mine. The settled rail: a mine IS
 * a plain `Combatant` — {@link import("../spawn").spawnMine} builds it by delegating to
 * {@link import("../spawn").spawnObject} and layering on `concealed`/`controllerSlotId`/
 * `mineProfile` — so this atom calls `spawnMine` directly and pushes the SAME {@link
 * import("@lancer-vtt/domain").SpawnObjectStep} {@link DeployObjectAtom} already emits.
 * No new step, no new inverse, no `applyResolved` change; deliberately not a bespoke
 * `request_deploy_mine` referee intent.
 *
 * **Placement** consumes `ctx.sites[0]` — the 1-pick degenerate case of {@link
 * DeployObjectAtom}'s directed placement, validated the SAME way
 * (`checkDirectedDeployPlacement`), plus the mine-only `checkMineAdjacency` wall (wired at
 * the room gate, not here).
 *
 * **Deterministic id**: mirrors {@link DeployObjectAtom}'s own convention —
 * `` `${near}:${groupId}` `` — derived from the deployer plus this atom's authored
 * `groupId`, so `spawn_object`'s idempotent-by-id apply holds and a redeploy after
 * removal/recall mints cleanly. Do NOT parse this id by first-colon (it legitimately
 * carries more than one, e.g. `A:hex_mine:0` once the mine's OWN combatant id is
 * appended by a caller).
 *
 * **`saveDc` is deliberately NOT authored here**: it comes from the deployer's own
 * frozen `base.saveTarget`, which `resolveActivate` already computes onto {@link
 * import("./interpret").EffectContext.defaultSaveDc} for every activate resolution —
 * the same value every `force_save` on this rail already reads. `damage`/`damageType`/
 * `saveAxis`/`ap`/`objectDamage`/`trigger`/`areaGrants` mirror {@link
 * import("../spawn").SpawnMineArgs} (and, one level down, {@link
 * import("@lancer-vtt/domain").MineProfile}) field-for-field; `damage` accepts the SAME
 * `number | {count,sides}` union `MineProfile.damage` carries — HEX's Explosive Mine is
 * `2d6`, not flat.
 *
 * **`damage` and `damageType` are BOTH optional** (the Smoke Mine
 * authors neither, only an area payload); **`trigger`/`areaGrants`** are each
 * a narrow single-value literal union — `"ally"` / `"soft_cover"` — mirroring `MineProfile`'s
 * own narrow unions exactly, so an unauthorable value is a schema validation error rather
 * than a silent runtime surprise. A clause authoring NONE of `damage`/`objectDamage`/
 * `areaGrants` parses fine (this atom's schema is shape-only, not a cross-field content
 * rule), same as a clause authoring `damage`/`objectDamage` with no `damageType` — both are
 * rejected instead at `spawnMine`'s own construction-time guards ("at least one payload,"
 * and "a damage payload requires a damageType"), which this function already surfaces as
 * an honest no-op below — see the note at that reject site for why the runtime tier, not
 * the schema tier, owns these checks.
 *
 * A missing/unplaced deployer, a missing/wrong-length `ctx.sites`, an illegal cell, or
 * the underlying `spawnMine` call itself rejecting (structurally invalid burst/damage/
 * save/damage-type/no-payload) all record an honest no-op with a deferral warning —
 * never a partial or off-RAW placement, mirroring {@link DeployObjectAtom}'s own
 * discipline.
 */
export type DeployMineAtom = {
  op: "deploy_mine";
  /** Display name for the minted mine combatant (`spawnMine`'s own `name`). */
  name: string;
  /** The BURST radius the detonation covers — see {@link import("@lancer-vtt/domain").MineProfile.burstRadius}. */
  burstRadius: number;
  /**
   * Pre-mitigation damage dealt to each character caught in the burst — a flat number
   * (Thermite Charge) or a rolled dice spec `{ count, sides }` (HEX's `2d6`
   * Explosive Mine). Mirrors {@link import("@lancer-vtt/domain").MineProfile.damage}
   * exactly; `spawnMine` rolls a dice spec once for the whole burst at detonation time
   * (`resolveMineDetonation`), never here.
   */
  damage?: number | { count: number; sides: number };
  /**
   * The damage type — **v1 restricts this to `kinetic`/`energy`/`explosive`**; `spawnMine`
   * rejects `burn`/`heat`/`variable` (see {@link import("../spawn").SpawnMineArgs.damageType}'s doc).
   * **Required exactly when {@link damage} or {@link objectDamage} is authored, omittable
   * otherwise** — mirrors {@link
   * import("@lancer-vtt/domain").MineProfile.damageType}'s own conditional requiredness. An
   * area-only clause (the Smoke Mine: no `damage`, no `objectDamage`, only `areaGrants`)
   * omits it; `spawnMine` rejects a `damage`/`objectDamage` payload with no `damageType`.
   */
  damageType?: DamageType;
  /** The forced-save axis label; omitted → auto-hit (no save), mirroring {@link import("@lancer-vtt/domain").MineProfile.saveAxis}. */
  saveAxis?: string;
  /** AP (Armor-Piercing): bypasses the target's Armor. Omitted → the ordinary Armor-mitigated default. */
  ap?: boolean;
  /** A separate flat, auto-hit, pre-mitigation damage value dealt to every OBJECT caught in the burst. Omitted → objects unhit. */
  objectDamage?: number;
  /**
   * An authorable override of the RAW default trigger predicate (the Smoke Mine:
   * "detonates when any **allied** character moves over or adjacent to it," Core p.106's
   * "unless otherwise specified"). Mirrors {@link
   * import("@lancer-vtt/domain").MineProfile.trigger} exactly — omitted → the
   * any-character default. `"remote"` is Thermite Charge's "must be remotely detonated as
   * a quick action" — never proximity-triggers; see `mineAdmitsTrigger`'s doc for the
   * enforcement site.
   */
  trigger?: "ally" | "remote" | "flying";
  /**
   * This mine creates a standing `AreaEffect` on detonation instead of (or beside) dealing
   * damage (the Smoke Mine: fills its Burst with soft cover, deals no damage at all).
   * Mirrors {@link import("@lancer-vtt/domain").MineProfile.areaGrants} exactly — the ONLY
   * authorable value is `"soft_cover"`; reuses {@link burstRadius} as the created area's
   * radius (no second field); omitted → a mine that creates no area.
   */
  areaGrants?: "soft_cover";
  /**
   * The detonation catches one character the detonating character picks within {@link
   * burstRadius}, not the whole burst (the Grounding Mine: "affecting a single character within
   * range 5 of the mine"). Mirrors {@link import("@lancer-vtt/domain").MineProfile.singleTarget}.
   */
  single_target?: true;
  /**
   * Clauses run against each caught character whose save fails, after its damage: `target` is
   * that character, `self` the deployer, and an area selector's or `forced_move`'s `"site"` the
   * mine's own space. A mine with no {@link saveAxis} auto-hits, so `on_fail` runs for everyone it
   * catches. Read at detonation off the entry the mine's `deployedFrom` names (the mine freezes
   * only a `clauses` flag), so a GM-placed mine never runs any. The Mesmer Mine's Immobilized,
   * the Grounding Mine's pull and Prone.
   */
  on_fail?: EffectAtom[];
  /** Clauses run against each caught character whose save passes. See {@link on_fail}. */
  on_pass?: EffectAtom[];
  /** What sets it off: `"over"`, a character moving into or over its space. See {@link import("@lancer-vtt/domain").MineProfile.reach}. */
  reach?: "over";
  /** `"detonator"`: the detonation catches only the character that set it off. See {@link import("@lancer-vtt/domain").MineProfile.catches}. */
  catches?: "detonator";
  /** `"deployer_turn_start"`: removed unfired at the start of the deployer's next turn. */
  expires?: "deployer_turn_start";
  /** The object it leaves when it goes off, bound as `self` in its clauses. See {@link import("@lancer-vtt/domain").MineProfile.leaves}. */
  leaves?: { name: string; hp: number; evasion: number };
  /** Live at once, not at the deployer's turn end. */
  arm_now?: true;
  /** Not hidden from anyone. */
  visible?: true;
  /**
   * How many mines one activation places, one per picked site (Javelin Rockets' three spaces).
   * Omitted → 1. More than one mints `` `${near}:${groupId}:${i}` ``.
   */
  count?: number;
  /** Where the sites may be: see `deploy.ts`'s `DeployPlacement`. Omitted → adjacent to the deployer. */
  placement?: DeployPlacement;
  /** Who the mine deploys near (the deployer). Omitted → `self` (the activating combatant). */
  near?: AtomActorRef;
  /**
   * A stable id-minting key for this mine (the author's own choice, e.g. `"hex_mine"`) —
   * combined with `near`'s resolved id into the deterministic `` `${near}:${groupId}` ``
   * mine combatant id (see the atom's own doc). Distinct entries/clauses that deploy
   * independent mines should use distinct `groupId`s.
   */
  groupId: string;
}

/**
 * **Recall a deployed object group back into the system** — ms_pattern_a_jericho_deployable_cover:
 * "Sections of cover can be picked up again as a full action". The inverse of {@link
 * DeployObjectAtom}: despawns EVERY combatant carrying `objectGroupId === "${near}:${groupId}"`
 * (via {@link import("@lancer-vtt/domain").objectGroupMembers}, the SAME group query the
 * group-delete command reducer uses), emitting one {@link
 * import("@lancer-vtt/domain").DespawnObjectStep} per member — reusing `SpawnObjectStep`'s
 * structural undo-inverse rather than minting a new step.
 * Freeing the group's ids (`` `${near}:${groupId}:${i}` ``)
 * from `state.combatants` is what un-blocks {@link DeployObjectAtom}'s own idempotency
 * check, so a subsequent `deploy_object` with the same `groupId` mints fresh sections again
 * (redeploy).
 *
 * **Recalls the WHOLE group, live or Destroyed** — a deliberate, recorded interpretation:
 * RAW's "picked up again" pictures intact cover, but `DestroyStep` never removes a
 * destroyed object/deployable from `state.combatants` (only stamps a `"Destroyed"` status),
 * so a Destroyed section would otherwise permanently squat on
 * `` `${groupId}:0` `` and block every future redeploy with no recourse. Recalling wreckage
 * back into the system (rather than leaving it stuck) is the only reading that keeps the
 * group's own redeploy path alive, and RAW gives no separate "the destroyed half can never be
 * recalled" carve-out.
 *
 * No live group to recall (`groupId` not found near `near`) is an honest no-op with a
 * deferral warning — never a phantom despawn.
 */
export type RecallObjectAtom = {
  op: "recall_object";
  /**
   * The SAME content-authored `groupId` the paired {@link DeployObjectAtom} used (e.g.
   * `"jericho_cover"`) — combined with `near`'s resolved id the same way, so a recall
   * targets exactly the group its sibling deploy minted.
   */
  groupId: string;
  /** Whose deployed group to recall. Omitted → `self` (the activating combatant). */
  near?: AtomActorRef;
}

/**
 * **Take a deployed drone off the field without destroying it** (`ll1-drones` 6.3): Restock's
 * "after being activated, the drone immediately disintegrates". Emits a `despawn_object` for the
 * target, so its system is not destroyed (that is the destruction sweep's, `droneDestruction.ts`).
 * Only a system-deployed combatant (`deployedFrom`) can be despawned; anything else is a no-op
 * with a warning. `target` omitted is the resolution's target (the drone a deployed action names).
 */
export type DespawnAtom = {
  op: "despawn";
  target?: AtomActorRef;
}

/**
 * **Move the target up to `dist` spaces to a picked space** (`ll1-drones` 7.3): PUPPETMASTER's Guide
 * the Flock, "move any number of drones … up to 4 spaces in any direction". The decider picks a
 * board cell from the target's movement reach within `dist`, asked as `move_up_to:<targetId>`, so a
 * `for_each` asks once per mover (a `toward: "chosen"` move has one direction slot per resolution).
 * The target's own space is an option: picking it leaves the target where it is. Unanswered: an
 * interactive pass halts, otherwise the target stays, with a warning. A move emits a `forced_move`
 * step, so a moved aura drone lands its field.
 */
export type MoveUpToAtom = {
  op: "move_up_to";
  target?: AtomActorRef;
  dist: number;
}

/**
 * **Reload one of the target's Loading weapons** (`ll1-drones` 6.2): Restock's "reloading one Loading
 * weapon". The target's unloaded Loading weapons are the options, asked as `reload:<targetId>` when
 * there is more than one (an unanswered interactive pick halts; otherwise the first). The reload
 * clears the weapon's `loaded:<key>` resource (`loadedResourceKey`), the pilot Reload's shape. With
 * nothing to reload it is a no-op.
 */
export type ReloadAtom = {
  op: "reload";
  pick: "one";
  target?: AtomActorRef;
}

/**
 * **Move a deployed drone to a new space** (`ll1-drones` D1) — the Hive Drone's "can be deployed to
 * a different space … as a quick action", Lotus's and Sentinel's "redeploy". The group's one live
 * member (placed, not Destroyed) is moved, keeping its HP, by a `move` step: a redeploy is a
 * placement, not movement, so nothing about it provokes.
 *
 * The cell follows the same rule as the deploy: `placement: "sensors"` is
 * {@link import("../deploy").legalSensorsDeployCells}, omitted is adjacency. It is the recorded
 * answer to {@link import("./interpret").redeployObjectPromptId}, else `ctx.sites[0]` when that is
 * legal. Interactive and unanswered halts on a `"cell"` prompt listing the legal cells; otherwise
 * the redeploy is an honest no-op with a warning. No live member (none deployed, or only wreckage)
 * is a no-op too.
 */
export type RedeployObjectAtom = {
  op: "redeploy_object";
  /** The SAME `groupId` the paired {@link DeployObjectAtom} minted. */
  groupId: string;
  /** Whose group to move. Omitted → `self`. */
  near?: AtomActorRef;
  /** See {@link DeployObjectAtom.placement}. */
  placement?: DeployPlacement;
}

/**
 * **Spend a Repair, scoped to THIS system, to restore a deployed object group's Destroyed
 * sections** — ms_pattern_a_jericho_deployable_cover: "Repairing the system restores both
 * sections."
 *
 * A genuinely NEW primitive, not a reachable extension of any shipped verb: Stabilize's Patch
 * primary (`stabilize.ts`) heals the actor's own mech HP — RAW never licenses widening a
 * self-heal into "also un-destroys an unrelated deployed object", and
 * `deployedObjectRecallAndRepairRestore.test.ts` pins that over-grant's absence.
 * `spend_repairs track:"item"` (Core p.82's "repair a destroyed weapon or
 * system") can't reach it either: a destroyed SECTION is a separate combatant, not an entry in
 * the SYSTEM-carrying mech's own `destroyedItems`. So this atom is the system's own affordance —
 * authored directly on the deployable-cover entry itself, gated the same way any spend-a-resource
 * clause is (an authored `if{cond:{op:"resource",...}}` wrapper upstream, mirroring how every
 * other resource-spend atom composes) — that both spends the Repair and restores the group in
 * one step, mirroring {@link RecallObjectAtom}'s own "one atom, whole group" shape.
 *
 * **Restoring a section** means the SAME two-step undo `DestroyStep`/the outright-destroy path
 * applies: remove its `"Destroyed"` status marker AND set its HP back to max (`clampHp`-bound,
 * mirroring {@link SetHpAtom}) — a Destroyed object/deployable is never removed from
 * `state.combatants`, so restoring it is exactly un-stamping the marker + healing, no respawn
 * involved.
 *
 * **Nothing Destroyed in the group is an honest no-op — the Repair is NOT spent** (mirrors
 * `spend_repairs track:"item"`'s own "nothing to repair" hard-reject, the closest RAW precedent:
 * a Repair spent on an already-intact system does nothing and shouldn't be consumed). Not enough
 * Repairs remaining (`cost`, default 1, against {@link
 * import("@lancer-vtt/domain").REPAIR_CAP_RESOURCE}) is ALSO an honest no-op — no partial
 * restore, no partial spend — mirroring every other deploy-family atom's "can't do it → no-op
 * with a deferral warning, never a crash or a partial application" convention.
 */
export type RepairObjectGroupAtom = {
  op: "repair_object_group";
  /**
   * The SAME content-authored `groupId` a paired {@link DeployObjectAtom}/{@link
   * RecallObjectAtom} uses — combined with `near`'s resolved id the same way.
   */
  groupId: string;
  /** Whose deployed group to restore, AND whose Repair Cap pays for it. Omitted → `self`. */
  near?: AtomActorRef;
  /** How many Repairs this costs (RAW: "a Repair," i.e. 1). Omitted → `1`. */
  cost?: number;
}

/**
 * **Create a standing area effect on the map** — `ms_pattern_a_smoke_charges`' thrown Smoke
 * Grenade Blast 2 cloud. Grounded: emits ONE {@link
 * import("@lancer-vtt/domain").AreaAddStep} splicing a freshly-created {@link
 * import("@lancer-vtt/domain").AreaEffect} into `EncounterState.areaEffects` — the exact
 * structural mirror of {@link DeployObjectAtom}'s `spawn_object`, one tier down: a standing
 * area record rather than a combatant. **Never stamps a status** (the load-bearing
 * decision this whole atom exists to honor): the created record is later folded into cover as
 * a LIVE positional query (`areaContributions.ts`), so walking in/out of the cloud costs zero
 * further code.
 *
 * **`origin` resolves exactly like {@link AreaSelector.origin}** (the SAME symbolic
 * vocabulary, reused rather than reinvented — `enumerateArea`'s own `resolveOrigin`,
 * `spatialQuery.ts`, is the sibling this mirrors): `"site"` reads the recorded
 * template-center {@link import("./interpret").EffectContext.site} (draw-and-record — a
 * thrown grenade's Blast center); `"self"`/`"target"` read that combatant's own live cell.
 * An unresolvable origin (no recorded site, an unplaced combatant) is an honest no-op with a
 * deferral warning — never a phantom cloud.
 *
 * **`shape`/`grants` are deliberately narrow** (mirrors {@link AreaEffect}'s own narrow fields
 * exactly): `shape` is `"disk"` only, and `grants` is `AreaGrant`'s `"soft_cover"` (a smoke
 * cloud), `"outside_attack_difficulty"` (the ENCLAVE dome's +1 Difficulty from outside),
 * `"blind_out"` (the Flash Grenade's light), `"no_reactions"` (Wandering Nightmare's zone) or
 * `"none"` (Accelerate's marks, which act only through their entry's clauses). **Do not
 * speculatively widen either.**
 *
 * **The created record carries the activation's entry** (`EffectContext.activatingEntry`) as
 * `AreaEffect.entry`, so the entry's `on:"aura"` clauses act on the characters inside it (at turn
 * start, `referee/auraFollowups.ts`'s `areaOnHolderInto`).
 *
 * **`until`** authors the created record's `expiry` — the SAME {@link StatusExpiry}
 * vocabulary `add_status` already uses, never a parallel duration type.
 *
 * **`source` is independently settable, never hardcoded to the activating actor** — the Smoke
 * Mine's area keys its expiry off the DETONATING character, not the deploying one. Omitted →
 * `"self"` (the clause's own
 * carrier/activator — Smoke Charges' own case, thrower = source). A future clause on a
 * different carrier can override it (e.g. `source: "target"` on a mine's detonation-fired
 * clause, if the detonating character is bound as `target` at that firing point) — this atom
 * never assumes the activator IS the source.
 */
export type CreateAreaAtom = {
  op: "create_area";
  /**
   * The template-origin ref — `"site"` (draw-and-record center) or a live combatant's own cell.
   * `"site_pair"` reads the action's two picked `sites` (Accelerate's marked spaces) and makes one
   * area on each, whose `pair` is the other: the picks must be free spaces in the source's line of
   * sight within {@link pairWithin} of each other (the directed-deploy placement
   * `{ mutualWithin }`, so the browser's two-cell pick and the room gate read the same rule), or no
   * area is made.
   */
  origin: "self" | "target" | "site" | "site_pair";
  /** With `origin: "site_pair"`: how far apart the two spaces may be (Accelerate: Range 5). */
  pairWithin?: number;
  /** v1: disk only — mirrors {@link AreaEffect.shape}. Do not widen speculatively. */
  shape: "disk";
  /** Radius — Blast 2 / Burst 3. */
  size: number;
  /** What the area grants — mirrors {@link AreaEffect.grants}. Do not widen speculatively. */
  grants: AreaGrant;
  /** The created record's expiry — reuses the `StatusExpiry` vocabulary verbatim. */
  until: StatusExpiry;
  /** Whose turn the expiry keys off, AND the record's `source`. Omitted → `"self"` (the activator). */
  source?: AtomActorRef;
  /**
   * **Retaking the action moves the area** (Wandering Nightmare: "lasts until this action is taken
   * again"): the source's live areas from the same entry are removed before this one is added.
   * Omitted → a second area stands beside the first.
   */
  replace?: true;
}

// ── control-flow atoms (vanish from the output) ───────────────────────────────────

/**
 * Force a save and branch on the result. The interpreter rolls the save (one `save`
 * *record* step), then runs `on_fail` (or `on_pass`) — whose grounded steps are emitted
 * as *separate* steps in the same list; the `save` step is record-only. The `force_save`
 * atom itself never appears in the output. The Concussion Missiles on-hit effect:
 * `force_save` Hull → `on_fail: [add_status impaired …]`.
 */
export type ForceSaveAtom = {
  op: "force_save";
  /** The save stat (`"hull" | "agility" | "systems" | "engineering"`). */
  stat: string;
  /** The save DC. Omitted → the resolution context's default save DC (the source's save value). */
  dc?: number;
  /** Who must roll the save. Omitted → the resolution's default target. */
  actor?: AtomActorRef;
  /**
   * **What forces this save** (ms_stable_structure: "+1 Accuracy on saves to avoid PRONE or
   * KNOCKBACK"). Authored, free string (e.g.
   * `"prone"`, `"knockback"`) — the same free-string idiom {@link stat} and
   * `ModifierContribution.autoFailChecks` use, not a closed enum (a homebrew rider may name
   * a cause this pack never seeds). Omitted → an uncaused save (most `force_save`s — a
   * cause-scoped `saveCheckBonus` modifier (its `mod.saveScope.cause`) only contributes when
   * this matches; an unscoped modifier (Bolster) is untouched either way). Read site:
   * `interpret.ts`'s `interpretForceSave`.
   */
  cause?: string;
  /**
   * **A per-invocation accuracy/difficulty shift on THIS save's own roll** — RAW's "+1
   * Difficulty" riders (Impale, Core p.297: "make a HULL save at +1◆") that apply to one
   * specific forced save, not to every save/check the actor ever makes. Positive = an
   * accuracy boon, negative = difficulty — the SAME sign convention {@link
   * ModifierContribution.saveCheckBonus} already uses, but that facet is a standing,
   * carrier-side fold (Impaired's -1, Bolster's +2) gathered off the actor's OWN statuses/
   * systems — it cannot express a one-off shift the FORCING clause itself imposes, and
   * authoring it as a marker status doesn't work either: `add_status` then `force_save` in
   * the SAME atom list never sees the just-added status (the interpreter reads a fixed
   * `ctx.state` snapshot throughout one resolution — statuses land as recorded STEPS, not
   * live mutations). Omitted → `0` (no shift), the common case. Additive with the actor's
   * own folded {@link ModifierContribution.saveCheckBonus} at roll time (`interpretForceSaveRoll`).
   */
  accuracy?: number;
  /** Effects run when the save **fails** (the rider lands). */
  on_fail?: EffectAtom[];
  /** Effects run when the save **passes** (rare — most riders only fire on fail). */
  on_pass?: EffectAtom[];
}

/**
 * **A skill check the acting combatant rolls for itself** (Hack/Slash's "rebooted with a successful
 * SYSTEMS check as a quick action"): `d20 + saveBonusFor(self, skill)` vs `dc` (10), then `on_pass`
 * or `on_fail`. The burn/mine check math through `rollSelfCheck`, recorded as a `save` step. It is a
 * CHECK, not a save: a save-only modifier never folds into it. `self` always rolls; there is no
 * `actor`, because only the afflicted combatant clears its own status.
 */
/**
 * Whether a carrier-self roll is a save or a skill check, for a `saveScope.roll` that counts only
 * one ("+1 Difficulty on all saves", Disable Life Support). Every roll site names its kind: a
 * `force_save`, a `save_ends` re-save, a mine's hit save, the meltdown and flight-fall AGILITY saves
 * are saves; burn, dangerous terrain, the structure/stress table checks, mine detection and
 * disarm, an opposed contest and `skill_check` are checks.
 */
export type SaveCheckRoll = "save" | "check";

export type SkillCheckAtom = {
  op: "skill_check";
  /** The mech skill rolled. */
  skill: "hull" | "agility" | "systems" | "engineering";
  /** Omitted → 10, the RAW skill-check target. */
  dc?: number;
  on_pass?: EffectAtom[];
  on_fail?: EffectAtom[];
}

/**
 * **Surface an authored GM-facing warning, verbatim, as a resolution advisory** — the
 * "narrate it, don't automate it" half of a partially-mechanized ability (Impale's "move
 * the grappled target to the Cataphract's endpoint by hand" — RAW's pull-to-endpoint has
 * no engine mechanism; `npc-features-fielded-roster` Phase 6.2). Emits **no step**, only a
 * plain `warnings.push(atom.message)` — the SAME channel every other atom's own honest
 * no-op degrade already rides, which the CLI outcome line and the COMMS card's `warnings`
 * channel both already surface (`decisions/0083`'s "loud, not silent" GM-adjudication
 * posture). Unlike those degrades, this one is not a fallback the interpreter reaches for
 * on its own — it is an author's DELIBERATE, always-fires statement, so it belongs on the
 * SAME branch (`on_fail`/`on_pass`/`effect`) as the mechanized half it's narrating, not a
 * standing `modifier`-level `advisory` (that facet is a permanent note on a PASSIVE
 * clause, e.g. a weapon's own rules caveat — this is a per-resolution, conditional one).
 */
export type AdvisoryAtom = {
  op: "advisory";
  /** The GM-facing text, surfaced verbatim. */
  message: string;
}

/**
 * Roll dice and branch on the result — a control-flow atom. Rolls
 * `count`d`sides` through the resolution's recorded `DiceSource` (the same seam saves
 * draw through, so the roll is recorded + replayable), sums them, and runs `on_hit`
 * (else `on_miss`) when the total compares to `threshold` via `cmp`. The atom itself
 * vanishes from the output (control flow) — only the taken branch's grounded steps
 * remain; the *roll* is witnessed by the steps it produced (there is no `roll` witness
 * step recording the face, the way `save` does). Custom Paint Job's
 * "roll 1d6, on a 6 …" is `roll 1d6, cmp ==, threshold 6`.
 */
export type RollAtom = {
  op: "roll";
  /** Number of dice. */
  count: number;
  /** Die sides (6 for a d6). */
  sides: number;
  /** How the summed total compares to `threshold` for the `on_hit` branch. Omitted → `>=`. */
  cmp?: CmpOp;
  /**
   * `"highest"` compares the single highest face instead of the sum: Deflect's "if you roll a 5+
   * on any of these dice" (`t_duelist:2`). Omitted → the sum.
   */
  keep?: "highest";
  /** The threshold the total is compared to. */
  threshold: number;
  /**
   * Names the total for a {@link RolledAmount} read inside either branch (Afterburners' 1d6 is
   * both the movement and, halved, the heat). Omitted, the total is unreadable.
   */
  bind?: string;
  /** Effects run when the roll **meets** the comparison (the success branch). */
  on_hit?: EffectAtom[];
  /** Effects run when it does not (the failure branch). */
  on_miss?: EffectAtom[];
}

/**
 * Conditional control flow: run `then` (else `else`) iff the {@link Predicate}
 * holds against the resolution's facts (state + recorded inputs). Vanishes from the
 * output — only the taken branch's grounded steps remain.
 */
export type IfAtom = {
  op: "if";
  cond: Predicate;
  then: EffectAtom[];
  else?: EffectAtom[];
}

/**
 * Offer a choice — a recorded player decision. The interpreter resolves the
 * selected option through the {@link import("../resolve").InputSource} choice seam
 * (recorded, replayable) and runs that option's effects.
 */
export type ChooseAtom = {
  op: "choose";
  /** A stable id for the prompt (what the recorded choice keys off). */
  prompt: string;
  /** The selectable options, each a labelled effect list. */
  options: ChooseOption[];
  /**
   * **Who must answer this choice** (the hacker talent's "take 2 Heat or be pushed 3
   * spaces, TARGET'S choice" gate).
   * Omitted → `"attacker"`, the default (Invade's ammo pick, Custom Paint
   * Job's branch, Ram's follow-up all resolve to the acting attacker).
   * `"target"` routes the decision to the resolution's target instead — the interpreter
   * throws its {@link NeedsDecisionSignal} with `who` set to the resolved target id (the
   * same cross-actor `who`-routing the Brace/Intercede reaction offers already ride,
   * `reactionRegistry.ts`), so the backend's prompt round-trip ships the choice to the
   * TARGET'S controlling client (+ GM backstop) instead of the attacker's. Only
   * `"attacker"`/`"target"` are meaningful here (no third decider in the hacker/RAW shape
   * this exists for); a resolution with no bound target (e.g. `on_attack_declared`,
   * before a target-side fire point) leaves the decision unrouted (falls through to the
   * unchanged attacker-side default) rather than throwing.
   */
  actor?: "attacker" | "target";
  /**
   * Append the deciding attacker's contributed options after the authored ones. The one value,
   * `"invade_options"`, is INVADE's menu: every {@link InvadeOptionEffect} the attacker's pilot
   * effects and systems carry, in carrier order, id `<entityId>#<key>`, minus those whose `when`
   * fails against the target (`gatherInvadeOptions`, `loader.ts`).
   */
  extend?: "invade_options";
}

export type ChooseOption = {
  id: string;
  label?: string;
  /**
   * Offer this option only when the predicate holds (Deflect's "N dice" needs a pool of at least
   * N). A `choose` whose every option fails offers nothing and runs nothing.
   */
  when?: Predicate;
  effect: EffectAtom[];
}

// ── the area iterator (`for_each` over a spatial selector) ────────────────────────

/**
 * Which **faction/entity class** an {@link AreaSelector} keeps. A closed enum — the
 * first-class filter axis of an area template:
 *   - `"ally"` / `"enemy"` — characters on the **same** / **opposite** side as the
 *     activating actor (`self`), derived via `sideOf`.
 *   - `"character"` — any character (a `mech`/`npc`/`pilot` combatant), faction-agnostic.
 *   - `"object"` — terrain/deployable objects (a `deployable`/`object` combatant).
 *   - `"character_or_object"` — both (Smoke Charges blankets every entity in its cloud).
 *   - `"drone"` — any `drone` combatant, whoever owns it (PUPPETMASTER's Guide the Flock).
 *
 * `object` and `character_or_object` reach the board's object combatants (placed cover,
 * deployables, mines) that aren't Destroyed. Terrain cells hold no combatant, so terrain is never
 * a member.
 */
export type SelectKind = "ally" | "enemy" | "character" | "object" | "character_or_object" | "drone";

/**
 * A **spatial selector** — the shape + origin + filter a
 * {@link ForEachAtom} enumerates over. Plain JSON (the no-class invariant): it names a
 * geometry the spatial-query seam (`enumerateArea`) resolves against the live encounter,
 * never a closure.
 *
 *   - `shape` — `"disk"` is the only v1 geometry (Blast/Burst = `world.disk`). `"line"`
 *     and `"cone"` are **typed but rejected-with-warning** in v1 (their port patterns
 *     `linePattern`/`conePattern` are held-open slots).
 *   - `size` — the radius/length in spaces (Blast **X** → `disk(origin, X)`).
 *   - `origin` — a symbolic ref resolved against the resolution context:
 *     `"self"`/`"target"` → that combatant's `pos`; `"site"` → the intent's **recorded**
 *     template-center `Cell` (draw-and-record; never re-derived at playback).
 *     `"own_drones"` (a `disk` only) is the union of `size`-radius disks around each placed, not
 *     Destroyed drone `self` deployed (`deployedFrom.combatantId`): Energized Swarm's "Burst 1
 *     areas centered on each of your drones". A character in two of them is one member.
 *     `"self"`/`"target"` read the pre-resolution position, so a preceding
 *     `move_self_toward_target` in the same list does NOT move them; only `"site"` reads the
 *     per-resolution `ctx.site` that the move updates (`interpretMoveSelfTowardTarget` in
 *     `interpret.ts`). After a self-move, anchor with `origin: "site"`.
 *   - `select` — the {@link SelectKind} faction/class filter.
 *   - `where` — an **optional** extra {@link Predicate}, evaluated per candidate with the
 *     candidate bound as `target` (so `has_status`/`stat`/`resource` filter set members
 *     for free), AND-composed with `select`.
 *   - `exclude_origin` — when `true`, drop the origin combatant from the set (the Burst
 *     "user/target not affected unless specified" rule).
 *   - `exclude_target` — when `true`, drop the resolution's own `target` (the character just
 *     attacked) from the set, whatever the origin. Executioner 2's "other than the one you just
 *     attacked", around a `self`-origin disk.
 *   - `size_from` — `"weapon_threat"` reads `size` off the triggering weapon's Threat (1 when it
 *     prints none), through the attack event's `weaponInstance`; `size` stays the fallback for a
 *     fire with no weapon. Executioner 2's "within Threat". `"sensors"` reads it off `self`'s
 *     frozen Sensors range (Panopticon's free Lock On).
 *   - `passed_through` — when `true`, ALSO include every character whose space this
 *     resolution's own `move_self_toward_target` walk crossed (`EffectContext.movePath`, the
 *     `trample.ts` `trampledCharacterIds` sweep), unioned with the template and filtered by the
 *     same `select`/`where`. Impale's "[rules text omitted]"
 *     is `{ shape: "disk", size: 1, origin: "site", select: "character", passed_through: true }`
 *     after the move (`npc-features-fielded-roster` Phase 15.1). No move earlier in the list →
 *     the path half is empty.
 *   - `collided` — when `true`, ALSO include every character a push this resolution drove the
 *     resolution's `target` into (`ResolutionLedger.collisions`), filtered by the same
 *     `select`/`where`. Juggernaut's Kinetic Mass Transfer: "the other character must succeed on a
 *     Hull save".
 *   - `first_reached` — a `line` only: keep just the character(s) the line reaches first, walking
 *     out from `origin`, where a character is reached at the first space of the line its space is
 *     on or adjacent to. The Roller Grenade: "It detonates when it moves through or adjacent to the
 *     space occupied by any character". The origin's own space is not part of the walk.
 */
export type AreaSelector = {
  shape: "disk" | "line" | "cone";
  size: number;
  origin: "self" | "target" | "site" | "own_drones";
  select: SelectKind;
  where?: Predicate;
  exclude_origin?: boolean;
  exclude_target?: boolean;
  size_from?: "weapon_threat" | "sensors";
  passed_through?: boolean;
  collided?: boolean;
  first_reached?: true;
}

/**
 * **Iterate an atom body over every entity an area template covers.** The control-flow
 * atom that adds *enumeration* to the otherwise single-target
 * DSL: it owns an {@link AreaSelector}, enumerates the covered combatants **once at
 * resolve** (via the rules-layer `enumerateArea` seam), binds each enumerated combatant
 * as `as` (always `"target"` in v1), and runs `effect` against it — emitting the body's
 * ordinary grounded steps **per target, with explicit target ids baked in**.
 *
 * Like `if`/`choose`/`force_save`, the `for_each` atom itself **vanishes from the
 * output** (control flow): the recorded steps *are* the record of who was hit, so
 * replay folds them rules-free and **never re-enumerates** (the answer-once
 * invariant). The per-target body runs through the **same per-target resolution path** a
 * single-target effect uses — never raw unmitigated steps — so area effects inherit
 * Resistance/cover/Intercede for free.
 */
export type ForEachAtom = {
  op: "for_each";
  /** The spatial selector enumerated (shape + origin + filter). */
  in: AreaSelector;
  /**
   * The actor-ref each enumerated entity is bound to in the body. `"partner"` keeps `target` as the
   * resolution's own (Summon pulls each character within 3 of the target toward that target).
   */
  as: "target" | "partner";
  /** The atom body run once per enumerated entity (bound as {@link as}). */
  effect: EffectAtom[];
}

/**
 * **Pick ONE random member of an area and run a body against it** (`npc-features-fielded-roster`
 * Phase 13.2 — Aggression's and Avalanche Charge's "a random adjacent character, hostile or
 * allied"). The random sibling of {@link ForEachAtom}, with the same selector and the same
 * `as: "target"` binding: `for_each` runs `effect` once per member, this runs it once, against a
 * member picked uniformly.
 *
 *   - **The candidate set** is `enumerateArea(in)` minus `self` (a character is never its own
 *     random pick; the `site` origin can otherwise catch a mover's pre-move cell). Id order.
 *   - **The pick** is one die with as many faces as candidates, drawn from the resolution's own
 *     dice stream, so it is scripted in tests and reproduced by replay. One candidate draws no die.
 *   - **The record** is an advisory warning naming the candidates, the face and the pick — the
 *     resolution's warnings reach the CLI outcome line and the COMMS card. The body's own steps
 *     carry the pick's id.
 *   - **An empty set** is a no-op with an advisory; the body never runs.
 */
export type ChooseRandomAtom = {
  op: "choose_random";
  /** The spatial selector the candidates are enumerated from (the {@link ForEachAtom} vocabulary). */
  in: AreaSelector;
  /** The actor-ref the pick is bound to in the body (always `"target"`, as `for_each`). */
  as: "target";
  /** The atom body run once against the pick. */
  effect: EffectAtom[];
}

/**
 * **Let the acting side pick ONE member of an area and run a body against it**
 * (`npc-features-fielded-roster` Phase 15.1, demand (c) `choose_one_target_from_area` — Impale's
 * "[rules text omitted]"). The chosen sibling of
 * {@link ChooseRandomAtom}: same selector, same `as: "target"` binding, but the pick is an answer,
 * not a die.
 *
 *   - **The candidate set** is `enumerateArea(in)` minus `self`, in id order.
 *   - **The answer** is the picked combatant's id, recorded under `prompt` in the intent's
 *     `choices` (the same channel a `choose` answers through). Unanswered in interactive mode →
 *     a `NeedsDecisionSignal` with `answerKind: "combatant"` and one option per candidate (id,
 *     name). Unanswered otherwise → the first candidate, with a warning. An answer naming a
 *     non-candidate reads as unanswered.
 *   - **One candidate** is taken without asking; **none** is a no-op with an advisory.
 *   - **The record** is a warning, `pick: <name> (from <names>)`, and the ledger's
 *     `choices[prompt]`, so a later `chose` predicate can read it.
 *
 * The decider is the acting combatant (the resolver's default `who`); for an NPC that is the GM.
 */
export type ChooseFromAreaAtom = {
  op: "choose_from_area";
  /** A stable id for the prompt (what the recorded pick keys off). */
  prompt: string;
  /** The spatial selector the candidates are enumerated from (the {@link ForEachAtom} vocabulary). */
  in: AreaSelector;
  /**
   * The actor-ref the pick is bound to in the body. `"target"` (as `for_each`) rebinds the
   * resolution's target; `"partner"` keeps it and binds the pick as `partner`, so the body can name
   * both (Mirage: a status on the pick whose `partner` is the invaded target).
   */
  as: "target" | "partner";
  /** The picker may pick itself (Mirage's "yourself or an allied character"). Omitted → it may not. */
  include_self?: true;
  /**
   * `"any"`: the picker takes any set of the candidates, none included (Logic Bomb's "all
   * characters of your choice"), and the body runs once per pick in id order. The answer is the
   * picked ids joined by `,` (`""` for none); unanswered in interactive mode it halts with
   * `answerKind: "combatants"`, otherwise it picks none. Omitted → exactly one pick.
   */
  count?: "any";
  /** The atom body run once against the pick. */
  effect: EffectAtom[];
}

/**
 * **Put `target` in the nearest free space adjacent to `to`** (`npc-features-fielded-roster`
 * Phase 15.1, Open fork F4 — Impale's "pulled with you to the end of your movement").
 *
 *   - `to`'s position is where THIS resolution left it: the end of `EffectContext.movePath` when
 *     `to` is the mover, else its live `pos`.
 *   - **Candidates** are the legal endpoints for `target` (its own movement occupancy, with `to`
 *     standing at that position) whose footprint is adjacent to `to`'s footprint, nearest to
 *     `target`'s current space first. `target` already adjacent → no move.
 *   - **A tie** is the answer's to settle: unanswered in interactive mode → a `NeedsDecisionSignal`
 *     (`answerKind: "cell"`, one option per tied cell carrying it, the option id its key) under the
 *     prompt id `place_adjacent:<target id>`; otherwise the lowest key, with a warning.
 *   - **Involuntary.** It emits a `forced_move` step (the Knockback step), so it provokes nothing
 *     and walks no path: the target is relocated, not walked. A target with blanket movement
 *     immunity is not moved (advisory). Heavy Frame's size-gated veto (Phase 17.3) belongs at that
 *     same gate.
 *   - **No free space** → no move, with an advisory; a grapple then ends on broken adjacency.
 */
export type PlaceAdjacentAtom = {
  op: "place_adjacent";
  /** Who is relocated. Omitted → `"target"`. */
  target?: AtomActorRef;
  /** Who `target` ends adjacent to. Omitted → `"self"`. */
  to?: AtomActorRef;
}

/**
 * **Make the carrier resolve a real weapon attack, now, outside the action economy**
 * (`npc-features-fielded-roster` Phase 13.2 — Aggression's forced Chain Axe attack, and the
 * machinery Phase 11's Rebound reflection builds on).
 *
 * The interpreter only QUEUES the attack ({@link ForcedAttackRequest}); the referee resolves it
 * (`referee/forcedAttacks.ts`) once the triggering resolution's own steps are in, against that
 * post-resolution state, and appends its steps to the SAME resolution. It is an ordinary attack
 * in every rules sense — to-hit, damage, crit riders, the target's reaction windows — that spends
 * no action, opens no attack lock and does not count toward attack-per-turn limits.
 *
 *   - `weapon` — the weapon's compendium/feature id on the carrier's frozen loadout (an NPC
 *     weapon's id is its `npcf_*` feature id). A carrier that no longer has it (or is Destroyed
 *     by then) makes the attack a warned no-op.
 *   - `target` — the combatant attacked. Omitted → `"target"`, the `choose_random` pick.
 *   - `attacker` — who makes the attack. Omitted → `"self"`, the carrier.
 *
 * **The repeat form** (`weapon: "triggering"`, Phase 11.1 — Rebound's "the attacker must repeat
 * the attack against themselves", Open fork F1). The attack re-resolves the TRIGGERING attack's
 * own intent (its weapon instance, profile, mode, tech flag, declared accuracy and damage scale)
 * with a fresh roll against `target`, always as one single-target attack. Only a site that knows
 * the triggering attack can fill it (`EffectContext.triggeringAttack`: the damage window's
 * authored offers); anywhere else it is a warned no-op.
 *   - `reactions: false` — no reaction window opens on the forced attack (no Brace, no Rebound).
 *     Automatic, non-reaction clauses still run.
 *   - `consume: false` — the attack spends no Loading, Limited use or Recharge.
 *
 * Rebound's reflection: `{ op: "forced_attack", weapon: "triggering", attacker: "attacker",
 * target: "attacker", reactions: false, consume: false }`.
 *
 * **The picked form** (`weapon: { pick }`, `ll1-granted-reactions` S3 — Return Fire's "a single
 * AUXILIARY ranged weapon"). The reactor chooses the weapon: see {@link ForcedAttackWeaponPick}.
 */
export type ForcedAttackAtom = {
  op: "forced_attack";
  weapon: string | ForcedAttackWeaponPick;
  target?: AtomActorRef;
  attacker?: AtomActorRef;
  reactions?: false;
  consume?: false;
  /**
   * The attack hits without a roll (the Autopod's "you may automatically hit their target"): no d20
   * is drawn and it resolves as a hit that is never a crit. Damage, riders and the target's damage
   * window still run. The to-hit step records `autoHit`.
   */
  autoHit?: true;
  /**
   * **A weapon's own secondary attack** (the Annihilator's "secondary attack against all characters
   * within burst 1 of the target … can't deal bonus damage, and don't trigger the Annihilator's heat
   * cost or secondary attacks"): no Heat (Self), no bonus damage, and the weapon's own on-hit
   * clauses do not fire again.
   */
  secondary?: true;
}

/**
 * **A contested roll** (`ll1-granted-reactions` S4 — Stasis Bolt's Interdiction Point: "Make a
 * contested ranged attack roll: if you win the contested roll, the attack automatically misses").
 * `self` is the initiator and `vs` the other side. Each rolls 1d20 plus its attack bonus, with no
 * Accuracy or Difficulty, and the initiator wins ties (`contest.ts`'s `compareContestRolls`). The
 * roll is recorded as a `contest` step, then `on_win` (else `on_lose`) runs.
 *
 * A side's bonus is its frozen `attackBonus` (a mech's Grit); the in-flight attacker's is the
 * to-hit bonus of the attack it is making, when the firing site knows it
 * (`EffectContext.inFlightAttack`, set by the declared window).
 */
export type ContestedRollAtom = {
  op: "contested_roll";
  vs: AtomActorRef;
  kind: "ranged_attack";
  on_win?: EffectAtom[];
  on_lose?: EffectAtom[];
}

/**
 * **The triggering attack misses** (`ll1-granted-reactions` S4) — the conditional twin of a
 * to-hit clause's `causesMiss` flag, so it can sit under a `contested_roll`'s `on_win`. Only a
 * reaction to an attack's declaration acts on it (`declaredReactions.ts`, with
 * `EffectContext.inFlightAttack` set): it raises `attack_forced_miss` on the attack's target, and
 * that target's attempt skips its d20 and records an automatic miss. Anywhere else it is an advisory no-op.
 */
export type CauseMissAtom = {
  op: "cause_miss";
}

/**
 * **A weapon the reactor picks when it takes the offer** (`ll1-granted-reactions` S3). A damage-
 * window offer whose top-level effect carries one expands its options to one per eligible weapon
 * on the `attacker`'s loadout, plus Decline; with none eligible it raises no offer
 * (`forcedAttackPick.ts`). Eligible: live, not filtered out by `mount`/`ranged`, able to fire
 * (Loading, Recharge, Limited), and reaching `target` with line of sight: through the attack's own
 * range wall for `reach: "range"`, through its THREAT for `reach: "threat"`. The answer binds the
 * weapon (`EffectContext.pickedWeapon`); anywhere no answer is bound the attack is a warned no-op.
 */
export type ForcedAttackWeaponPick = {
  pick: {
    /** The weapon's frozen mount (`"Auxiliary"`). Omitted → any mount. */
    mount?: string;
    /** `true` keeps ranged weapons only, `false` melee only (`isRangedAttack`). Omitted → either. */
    ranged?: boolean;
    reach: "range" | "threat";
  };
}

/**
 * One queued {@link ForcedAttackAtom}, carried from the interpreter to the referee on
 * `Resolved.forcedAttacks`. Ids are resolved at queue time; the weapon is looked up on the
 * attacker's loadout at execution time, against the post-resolution state.
 */
export type ForcedAttackRequest = {
  attacker: string;
  target: string;
  weapon: string;
  /** The repeat form: the triggering attack's intent, re-resolved against `target`. */
  repeat?: RequestAttack;
  reactions?: false;
  consume?: false;
  autoHit?: true;
  /** See {@link ForcedAttackAtom.secondary}. */
  secondary?: true;
  /** The clause that queued it and its carrier (the trigger bus's `firing`), for the `link` step. */
  feature?: { name: string; carrier: string };
  /** The `choose_random` pick that chose {@link target}, for the `link` step. */
  pick?: { from: string[]; roll?: number };
  /** The loop event whose listener queued it: its declaration's cause (`decisions/0212` item 8). */
  cause?: string;
}

/**
 * **Select a weapon firing profile by state** — the selection-*by-state* half of profile
 * selection. A pre-resolution selector: it reads a named `resource`
 * off the acting combatant and maps its value to one of the weapon's frozen alternate
 * `profiles` (calling the pure `selectWeaponProfile` under the hood) — e.g. the
 * Apocalypse Rail's Charge-Rail tier picked by the Apocalypse-Die value. Unlike a
 * grounded atom it emits **no step**: it changes *which* profile the attack resolves
 * with (which is then recorded in the `to_hit`/`damage` steps as usual). The
 * recorded-*choice* half (a player names a profile) is already `RequestAttack.profile`;
 * this is its state-lookup sibling. Authored on the weapon's overlay entry, read by
 * the resolver before the to-hit roll.
 */
export type SelectProfileAtom = {
  op: "select_profile";
  /** The resource key on the acting combatant whose value picks the tier. Give this or {@link status}. */
  resource?: string;
  /**
   * A status whose presence picks the tier: it reads as 1 while `who` carries it, else 0. The
   * Assault Cannon's Spin-Up Mode is the profile `at: 1` while its spin-up status is on. Give this
   * or {@link resource}.
   */
  status?: string;
  /** Whose resource to read. Omitted → `self` (the attacker). */
  who?: AtomActorRef;
  /** Value → profile-id tiers: the highest `at` ≤ the resource value wins (descending match). */
  tiers: { at: number; profile: string }[];
  /** The profile id used when no tier matches (the resource below every `at`). Omitted → the weapon default. */
  fallback?: string;
}

/**
 * The first-party escape hatch: dispatch to a named, reviewed, tested TS
 * fragment registered in the interpreter's builtin table — NOT a sandboxed script,
 * NOT pack-shippable. For the rare irreducible-but-logical effect; the registry stays
 * empty until an entry needs it.
 */
export type BuiltinAtom = {
  op: "builtin";
  id: string;
  /** Optional bound parameters passed to the builtin. */
  params?: Record<string, unknown>;
}

/**
 * One effect atom — the recipe leaf. Grounded atoms map to steps; control-flow atoms
 * (`force_save`, `if`, `choose`) branch and vanish. The union is **open** — new atoms
 * are added as the authored corpus demands them.
 */
export type EffectAtom =
  | AddStatusAtom
  | ReserveFollowupAtom
  | RemoveStatusAtom
  | RemoveStatusFromSourceAtom
  | PauseStatusExpiryAtom
  | AddResourceAtom
  | SetResourceAtom
  | GrantActionAllowanceAtom
  | GrantFreeActionUseAtom
  | ExtraDamageAtom
  | AddHeatAtom
  | SetHpAtom
  | GrantMoveAtom
  | ExpendChargesAtom
  | UseCapAtom
  | OvershieldAtom
  | ClearBurnAtom
  | BeginRodeoAtom
  | EndRodeoAtom
  | RevealAtom
  | HealAtom
  | DamageAtom
  | ReducePendingDamageAtom
  | SplitPendingDamageAtom
  | RedirectPendingDamageAtom
  | ResistPendingDamageAtom
  | ForcedMoveAtom
  | MoveSelfTowardTargetAtom
  | DeployObjectAtom
  | DeployMineAtom
  | RecallObjectAtom
  | RedeployObjectAtom
  | DespawnAtom
  | MoveUpToAtom
  | ReloadAtom
  | RepairObjectGroupAtom
  | CreateAreaAtom
  | ForceSaveAtom
  | SkillCheckAtom
  | RollAtom
  | IfAtom
  | ChooseAtom
  | ForEachAtom
  | ChooseRandomAtom
  | ChooseFromAreaAtom
  | PlaceAdjacentAtom
  | TeleportAtom
  | MoveSpacesAtom
  | DestroySystemAtom
  | ForcedAttackAtom
  | ContestedRollAtom
  | CauseMissAtom
  | AdvisoryAtom
  | BuiltinAtom;

// ── actor references (resolved against the resolution context) ────────────────────

/**
 * A symbolic reference to a combatant within a resolution, resolved by the
 * interpreter against its {@link import("./interpret").EffectContext}:
 *   - `"self"` — the combatant whose effect this is (the attacker / the carrier).
 *   - `"target"` — the resolution's primary target.
 *   - `"attacker"` — the attacker (same as `self` for an attacker's effect; distinct
 *     for a target's reactive effect).
 * A free combatant id also resolves directly. Kept a small closed enum (plus a raw
 * id) so the overlay never embeds resolution-time identity.
 */
export type AtomActorRef = "self" | "target" | "attacker" | (string & {});

// ── the effect taxonomy ───────────────────────────────────────────────────────────

/**
 * A **modifier** effect: a passive, continuous condition over computation. It
 * **emits no steps** — its contribution (an accuracy/difficulty shift, a resistance,
 * a flat bonus) folds into the stat/roll math at resolve time, baked into the
 * `to_hit`/`damage` step. `condition`-gated (only applies when the predicate holds).
 * Impaired = −1 to the carrier's attacks; Lock On = +1 to attackers vs the carrier.
 */
export type ModifierEffect = {
  kind: "modifier";
  /** When this modifier applies. Omitted → always (an unconditional passive). */
  condition?: Predicate;
  /**
   * The **event-fact half** of a modifier's gate, beside the state-predicate `condition`
   * above. A modifier only ever folds during an attack resolution (there is no other moment a
   * `ModifierContribution` is read), so this is always the attack-family match —
   * never a discriminated union over every family the way {@link TriggeredEffect.match}
   * is. Booleans compare by strict equality (see {@link import("./family").evaluateMatch}'s
   * own doc); omitted → no event-fact gate. The event-fact gates (`ranged_attack`/
   * `tech_attack`/`weapon_type`/`weapon_mount_class`/`first_attack_this_turn`/`natural_20`)
   * belong here, never inside `condition`.
   *
   * **`verb` is omitted**: the modifier fold's event carries no attack verb, so a
   * `match.verb` here could never be true and the clause would silently never fold. Scope a
   * modifier to a verb with `mod.attackScope` instead. The schema rejects the key.
   */
  match?: Omit<AttackMatch, "verb">;
  /** The continuous contribution this modifier folds into computation. */
  mod: ModifierContribution;
  /**
   * **Confer this modifier onto allies** (t_combined_arms:1's Shield of Blades,
   * t_spotter:1's Particularize, t_bonded:1's "I'm Your Huckleberry"). A THREE-value
   * grant-recipient model:
   *
   * - **Omitted (the default)** → this modifier contributes ONLY to its own carrier.
   *   The overwhelming default.
   * - **`"adjacent_allies"`** (additive, self-INCLUSIVE) → contributes to the carrier's
   *   OWN math (the ordinary gather) AND is ALSO gathered onto every OTHER same-side
   *   combatant footprint-adjacent to the carrier, as an extra source in THEIR OWN
   *   attacker/target-side fold. Matches RAW text that reads "**you** and adjacent
   *   allies…" (Shield of Blades: "you and any allies adjacent to you count as having
   *   soft cover").
   * - **`"adjacent_allies_only"`** (ally-EXCLUSIVE) → SKIPPED by the carrier's OWN
   *   ordinary gather (`loader.ts`'s `gatherModifiers`/`gatherPilotModifiers`/
   *   `gatherSystemModifiers`), but still gathered onto every adjacent same-side
   *   combatant exactly like `"adjacent_allies"` — so it contributes to an adjacent
   *   ally's fold and NEVER to the carrier's own attack/defense. Matches RAW text that
   *   grants the boon only to "an allied character adjacent to you," never to the
   *   carrier itself (Particularize: "**they** may roll twice," not "you may too"). A
   *   carrier with no adjacent ally right now folds NOWHERE under this value — it does
   *   NOT leak back to the carrier as a fallback; the carrier's own gather still skips
   *   it unconditionally, and `gatherConferredModifiers` only ever emits it to an actual
   *   footprint-adjacent, same-side ally, never back to the granting carrier itself.
   *
   * Either non-omitted value is gathered onto adjacent allies identically
   * (`loader.ts`'s `gatherConferredModifiers`, read at both `resolve/attackModifiers.ts` fold sites —
   * cover-type facets read naturally off the TARGET side, advantage-type facets off the
   * ATTACKER side; which side actually sees a nonzero contribution is just which fold
   * the facet the `mod` carries participates in). They differ ONLY in whether the
   * carrier's own ordinary gather also sees the clause.
   *
   * **The condition's `who: "partner"` keyword resolves to the GRANTING carrier**, not
   * the actual attacker/target of the fold it's contributing to (`modifiers.ts`'s
   * `foldModifiers` merges `BoundModifier.partner` into the per-modifier
   * `PredicateContext` before evaluating `condition`; `gatherConferredModifiers`
   * populates `partner` with the granting
   * carrier's id). So Shield of Blades' confer'd clause reads `has_status(who:
   * "partner", status: "Engaged")` ("as long as **you're** Engaged" — you = the
   * carrier, not the ally being defended), while a condition that genuinely needs the
   * fold's own attacker/target (Particularize's Lock-On check on the actual attack
   * TARGET) uses `who: "target"` exactly as any ordinary modifier would — adjacency to
   * the carrier is already enforced structurally by the gather itself, so a confer'd
   * clause never needs to re-check it.
   *
   * - **`"bound_partner"`** (t_bonded:1's "I'm Your Huckleberry") → ally-EXCLUSIVE like
   *   `"adjacent_allies_only"` (SKIPPED by the
   *   carrier's own ordinary gather), but re-emitted onto EXACTLY ONE adjacent ally: the
   *   carrier's designated **bound partner**, never every footprint-adjacent squadmate.
   *   `gatherConferredModifiers` re-emits it only when the carrier holds a status **named
   *   "Bondmate"** whose {@link "@lancer-vtt/domain".StatusInstance.partner} names the
   *   receiving ally (`predicate.ts`'s {@link import("./predicate").bondmatePartner} — the
   *   ONE reader of "who is my bound partner," also read by the `adjacent_to` self clause
   *   `t_bonded:1` pairs this with). RAW's Bonded boon is a **pairwise
   *   bond**, not a squad-wide aura — this value is what keeps "+1 Accuracy to your
   *   Bondmate's checks and saves while adjacent" from leaking onto a third adjacent ally,
   *   or onto some OTHER `StatusInstance.partner`-carrying relationship the carrier
   *   happens to also hold (a Grapple, a Projected-Shield-style protector bond) — those
   *   share the same `partner` field but are NEVER "my Bondmate" just because they also
   *   name this ally.
   *
   *   **`"bound_partner"` is deliberately Bondmate-name-scoped, not a generic "any
   *   partner-bearing status" mode**, despite the generic-sounding name — `t_bonded:1` is
   *   the only carrier today and there is no second relationship that wants this grant
   *   shape, so this value stays hardwired to the "Bondmate" status name rather than
   *   growing a parameterized bond-name field speculatively (no premature generality). A
   *   future second carrier needing an analogous "re-emit onto MY OWN [other] designated
   *   partner, not just any partner-tagged ally" grant should extend this deliberately
   *   (a new named value + a new name-scoped reader alongside {@link
   *   import("./predicate").bondmatePartner}), not repurpose `"bound_partner"` to match a
   *   different relationship's status name. It ALSO makes the "if both characters have
   *   this talent, +2" clause fall out for free: two reciprocal partner-scoped confers
   *   (X→Y and Y→X) sum to +2 on each with no separate stacking logic. Adjacency
   *   (footprint range 1) is still enforced by the gather itself, exactly like the other
   *   two values.
   */
  confer?: "adjacent_allies" | "adjacent_allies_only" | "bound_partner";
}

/**
 * **A per-cadence application cap**: caps how many times a `modifier`/`triggered` clause may
 * actually **apply** within one cadence, then refuses the `max`+1th application until the
 * cadence boundary resets it — vanguard/centimane/tactician/hunter's shared "1/round"
 * frequency cap (`max: 1` for every carrier so far; the shape supports a larger `max` for a
 * "2/round" carrier without a reshape). One shared mechanism, attached at TWO possible
 * authoring sites (mirrors `consumeOnHit`'s "facet, not a predicate" idiom — the
 * gate+consume behavior is automatic the moment the facet is present, no `and`-composition
 * needed): {@link ModifierContribution.consumeResourceOnApply} for a passive modifier
 * (vanguard's CQB Range-3 Accuracy, tactician's Opportunist), and
 * {@link TriggeredEffect.consumeResourceOnApply} for a triggered clause (centimane's on-crit
 * save-or-debuff).
 *
 * **`key`** namespaces the per-cadence usage counter — a combatant carrying MULTIPLE capped
 * clauses needs each to consume its OWN counter, so `key` must be distinct per clause;
 * convention: the carrying entity's id (a talent rank id, `"t_vanguard:1"`) mirrors
 * `gatherModifiers`'/`gatherSystemModifiers`' existing per-entity keying discipline
 * (`BoundModifier.name` / the system's compendium id — see `modifiers.ts`/`loader.ts`).
 * **`max`** is the cap (RAW "1/round" ⇒ `1`).
 *
 * **Gate + consume, both automatic:** the engine reads the carrier's per-cadence usage count
 * (`@lancer-vtt/domain`'s `resourceCapKey(key)`, off `current.resources`) BEFORE folding/firing
 * the clause — at or above `max` refuses the WHOLE clause (no math folds, no trigger fires),
 * exactly as if its `condition` had failed. When it fires/folds, the engine separately records
 * a `+1` consume — **at the ROOM layer, never inside `resolve()`'s own returned `command.steps`**
 * (`Resolved.resourceCapConsumeSteps`, the same placement `ordinalIncrement` uses: folding a
 * bookkeeping step directly into `resolve()`'s return breaks the ~60 pinned `packages/rules`
 * unit tests that assert an exact `.steps` array for a plain resolution).
 *
 * **Reset rides the fired `round_start` boundary** —
 * `@lancer-vtt/rules`' `resolveResourceCapReset`, called from `encounterRoom.ts`'s
 * `applyEndRound` beside the `round_start` trigger fire, sweeping every `consume_cap:`-prefixed
 * key off `current.resources` back to absent for every combatant in one pass (a single scannable
 * NAMESPACE PREFIX, not a per-clause reset call, since an unbounded number of distinct capped
 * clauses can coexist on one combatant — unlike a single Limited weapon instance). Because the
 * reset rides a real, ordered fired-trigger-point log entry, it is replay-safe by construction,
 * exactly like `ATTACK_ORDINAL_RESOURCE`'s `turn_start` reset.
 */
export type ResourceCap = {
  /** Namespaces the per-cadence usage counter — distinct per capped clause on one combatant. */
  key: string;
  /** Max applications allowed per cadence (RAW "1/round" ⇒ 1). */
  max: number;
  /**
   * The cadence (`@lancer-vtt/domain`'s `ResourceCapCadence`). Absent is `"round"`, reset at
   * `round_start` as above. `"own_turn"` resets at the start of the carrier's own turn
   * (`resolveResourceCapReset` with `per: "own_turn"`, run beside the attack-ordinal reset), and is
   * the per-turn ledger for RAW's "the first <qualifying> attack … on your turn" (Duelist 1,
   * Gunslinger 1, Exemplar 1, Nuclear Cavalier 1–2): the clause matches the qualifying attack, the
   * cap lets only the first one of the turn apply, and an attack the clause doesn't match spends
   * nothing. Pair it with `when: on_turn(self)`; the cap alone doesn't say whose turn it is.
   * `"turn"` resets at the start of every turn, anyone's: RAW's "1/turn" (Walking Armory's Ammo
   * Case), so an off-turn Overwatch isn't spent by a use on the carrier's own turn. `"scene"`
   * never resets inside the encounter (RAW "1/scene").
   */
  per?: ResourceCapCadence;
}

/**
 * What a {@link ModifierEffect} contributes to the math. Every field optional — a
 * modifier folds only what it sets. Signed accuracy: positive = accuracy (to-hit
 * boon), negative = difficulty.
 */
export type ModifierContribution = {
  /**
   * Net accuracy/difficulty granted **to the carrier when it attacks** (Impaired =
   * −1 → the carrier rolls +1 Difficulty). Folds into the attacker side of `to_hit`.
   */
  attackerAccuracy?: number;
  /**
   * Scopes this modifier's **whole attack-resolution contribution** to a single **attack
   * verb** (t_juggernaut:1's "after you Boost, your next Ram gets +1 Accuracy," an
   * action-scoped one-shot buff). `verb` is a member of the closed attack-verb space
   * (`@lancer-vtt/domain`'s `ATTACK_VERBS`: the id {@link
   * import("../economy").actionIdForAttackLike} derives), enforced by the schema enum. A
   * Barrage shot presents as `"skirmish"`; there is no `"barrage"` scope.
   *
   * **`verb` is the attack-verb space, NOT the composite carrier id space** {@link
   * import("./family").AttackMatch.actionId} reads (`"ms_markerlight:0"`). Same shape of
   * question ("which action is this attack?"), two DIFFERENT id spaces that diverge exactly
   * where it hurts — an authored earmark keys on the RAW verb, never a ledger/composite id.
   * Do not rename either field to match the other.
   *
   * - Absent entirely (the default) → the modifier is unscoped and applies to every attack.
   * - `verb` set → **every attack-resolution facet on this modifier** contributes only when
   *   the in-flight attack's own derived verb equals `verb`; an attack whose verb is unknown
   *   or different NEVER matches — an unproven dimension always strips rather than
   *   over-granting, the same rule {@link saveScope} follows (`modifiers.ts`'s
   *   `scopeAttackModifiers`, which strips its whole domain exactly as `scopeSaveModifiers`
   *   strips both of its save/check facets).
   *
   * **The strip is domain-wide, not `attackerAccuracy`-only** — see `modifiers.ts`'s
   * `ATTACK_SCOPED_FACETS` for the enumerated domain, the per-facet membership argument, and
   * the compile-time pin that forces a NEW `ModifierContribution` facet to be classified
   * rather than defaulting to unstripped. Scoping only the one facet Juggernaut needs would
   * mean a clause like `{ attackScope: { verb: "ram" }, armorPiercing: true }` read as
   * Ram-scoped while granting AP on every attack — a silent over-grant `coverage.ts`
   * would happily classify `mechanized`. (A roll replacement scopes itself with `match.verb`.)
   */
  attackScope?: { verb: AttackVerb };
  /**
   * Net accuracy/difficulty granted **to an attacker hitting the carrier** (Lock On =
   * +1). Folds into the target side of `to_hit`.
   */
  targetAccuracy?: number;
  /**
   * If `true`, an attack that **hits** the carrier consumes this status (Lock On).
   * Recorded as a `status_remove` step (the carrier-side modifier is the only place
   * a `modifier` emits a step — the consume — which the interpreter records).
   */
  consumeOnHit?: boolean;
  /**
   * If `true`, an attack **against the carrier** ignores the carrier's Armor when
   * mitigating damage (Shredded = "no Armor or Resistance"). A
   * target-side modifier — it folds into the `damage` step's mitigation (the reduced
   * armor shows up baked into `damage.armor`/`final`), emitting no step of its own.
   * The damage path reads the *target's* modifiers for this flag.
   */
  ignoreTargetArmor?: boolean;
  /**
   * If `true`, an attack **against the carrier** deals **double** kinetic/energy/explosive
   * damage (Exposed — applied via the Overheating "Destabilized Power Plant" row). A
   * target-side modifier folding into the `damage` step's pre-mitigation total (the doubled
   * damage shows up baked into `damage.preMitigation`/`final`), emitting no step of its own.
   * The damage path reads the *target's* modifiers for this flag. Burn/heat (and any
   * non-physical type) are NOT doubled — only the three physical types, per the status.
   */
  doubleDamage?: boolean;
  /**
   * Net accuracy/difficulty granted **to the carrier on its NEXT save or skill check**
   * (Bolster = +2 → the carrier rolls +2 Accuracy on its next save/check; RAW Core p. 69).
   * Unlike `attackerAccuracy`/`targetAccuracy` (which fold into the two attack sides), this
   * is a **carrier-self** contribution with no attacker/target side — a save is rolled by
   * one combatant — so the fold accumulates it side-agnostically (like
   * `spatialRiderDeferred`). The save resolver (`saves.ts`) folds the carrier's modifiers
   * and adds this to the save's accuracy dice; paired with {@link consumeOnSaveCheck} the
   * boon is spent on that save.
   */
  saveCheckBonus?: number;
  /**
   * Scopes {@link saveCheckBonus} (and {@link consumeOnSaveCheck}) to `force_save`s (or
   * save/check rolls generally) matching the given **cause** and/or **stat**:
   *
   * - **`cause`** (ms_stable_structure: "+1 Accuracy on saves to avoid PRONE or KNOCKBACK",
   *   NOT saves in general): matches a `force_save`'s own authored `cause` (e.g. `"prone"`,
   *   `"knockback"`).
   * - **`stat`** (t_ace:1's Acrobatics: "…all Agility checks and saves at +1 Accuracy," NOT
   *   every save): matches the HASE stat the save/check is keyed to (e.g. `"agility"`).
   * - **Both present → AND** — the modifier only contributes when the in-flight save
   *   matches BOTH the authored cause AND the authored stat (no shipped carrier authors
   *   both today; the AND path is unit-tested directly at the engine level).
   * - **Omitted entirely → unscoped**, applies to every save/check (Bolster's `+2`).
   *
   * **Enforced only where it's gathered, not universally.** The ONE gather site that can
   * hand a system's (mech-passive) modifier into a `saveCheckBonus` fold is `interpret.ts`'s
   * `interpretForceSave` — it strips this facet (and {@link consumeOnSaveCheck}) off a
   * mismatched modifier before folding (every OTHER facet the same modifier might carry —
   * immunity, autoFailChecks, … — is untouched by this scope), via `modifiers.ts`'s single
   * `scopeSaveModifiers`. `saves.ts`'s `save_ends`
   * re-save and `contest.ts`'s opposed check also call `scopeSaveModifiers`, but only ever
   * supply a `stat` (never a `cause` — no system-modifier gather runs at either site), so a
   * `cause`-scoped facet never actually matches there — inert by absence, not because those
   * sites cause-check it. If a future change starts folding system (or status) modifiers
   * into those paths, thread a real `cause` through too, or a cause-scoped bonus would
   * silently apply unconditionally (matching on `cause: undefined` at the call site, which
   * `scopeSaveModifiers` treats as never-matching a defined `saveScope.cause`).
   */
  saveScope?: { cause?: string; stat?: string; roll?: SaveCheckRoll };
  /**
   * If `true`, the carrier **making a save or skill check** consumes this status
   * (Bolster — "the next skill check or save", spent on use regardless of pass/fail).
   * Recorded as a `status_remove` step by the save resolver — the save/check analogue of
   * {@link consumeOnHit}.
   */
  consumeOnSaveCheck?: boolean;
  /**
   * An **advisory** message surfaced (never enforced) when the **carrier attacks**.
   * The resolution still proceeds; the warning is appended to the resolve
   * result's `warnings`. The advisory action/movement gates (Stunned/Slowed/Immobilized
   * /Prone) are *attacker-side advisory modifiers* — they emit no math, only this note.
   * E.g. Stunned → "attacker is Stunned … resolved anyway (advisory)".
   */
  advisory?: string;
  /**
   * **Immunity**: scopes of engine-recognized immunity the carrier holds, gathered by the
   * overlay fold like every other facet — no combatant flag / no bespoke predicate. A
   * **carrier-self** trait (like {@link saveCheckBonus}) — accumulated side-agnostically
   * by the fold, not attacker/target-specific.
   *
   * **Any carrier vector grants it, not just a status.** All five `seed.ts` predicates
   * below fold `gatherModifiersAt`'s composed walk (`STATUS_VECTOR` +
   * `PILOT_EFFECT_VECTOR` + `SYSTEM_VECTOR`) — `immuneToDamage` from Gap B
   * (`decisions/0171`), the other three from the `immunity-foldwide` widening that retired
   * the narrow status-only `foldSelf`. So an equipped mech system, a pilot effect, or an
   * NPC feature riding `npcFeatureEffectIds` (Aegis's Regenerative Shielding, RAW p.287:
   * Immunity to IMPAIRED and SLOWED) grants immunity exactly as a status does, at every
   * scope. `REACHABLE_MODIFIER_FACETS` (`coverage.ts`) carries the same claim for the
   * authoring lint; `weapon`/`tag` are the only kinds still out (their gather is not in
   * that composition, and a weapon template has no self to be immune on).
   *
   * - `{kind:"tech", except?}` — immune to tech actions/attacks, except the named action
   *   ids (Biological: `["act_scan","act_lock_on"]`; Shut Down: no `except` — RAW blocks
   *   even Scan/Lock On/Bolster, allied included). **Read site: the tech-legality gate**
   *   (`encounterRoom.resolveIntent`, beside the Hidden/range gates) folds
   *   the target's `tech` scopes into a per-action `(actionId) => blocked` predicate
   *   (`immuneToTechAction`) and hard-rejects before dice; `gm_force` punches through.
   * - `{kind:"damage", types?}` / `{kind:"status", name}` — **read sites**: the p.68
   *   mitigate no-op (`immuneToDamage`,
   *   consulted in the attack spine's weapon-hit branch ({@link
   *   import("../resolve/damageApply").applyHitDamage}, per instance and in its both-ways
   *   interception preview) and in its Reliable-floor sibling ({@link
   *   import("../resolve/damageApply").applyReliableFloorDamage}) — the
   *   `hp_delta`/cascade/`burn_set` steps are suppressed ENTIRELY, never emitted; every
   *   non-attack damage site reads the same predicate through `nonAttackImmune`,
   *   `effects/nonAttackResistance.ts`) and the
   *   status-application block (`statusBlockedByImmunity`, consulted in the interpreter's
   *   `add_status` handler before emitting `status_add` — a blocked add is a warning,
   *   never a step). Stay of Execution (`seedEntries.ts`) consumes both scopes.
   *
   * RAW (p.68): immunity is a **no-op/reject**, never a to-hit penalty — "[rules text omitted]
   * ."
   */
  immunity?: ImmunityScope[];
  /**
   * **Resistance** grants the carrier Resistance to incoming damage — the same {@link
   * mitigate} halve-after-Armor math Brace injects via its own built-in `resistant`
   * boolean. `"all"` ⇒ every damage type (Argonaut Shield: "Resistance to all damage");
   * a `DamageType[]` scopes it to specific types (a partial grant — none seeded yet).
   * A **carrier-self** trait — accumulated side-agnostically by the fold, exactly like
   * {@link immunity} (no attacker/target side; it's a property of whoever carries the
   * grant). The mitigate read-site UNIFIES this with Brace's built-in flag rather than
   * replacing it: `resistant = builtin outcome ∨ folded target resistance facet` — Brace
   * stays a permanent built-in, one read-site serves both.
   */
  resistance?: DamageType[] | "all";
  /**
   * Documentation-only: this modifier *also* has a **spatial** attack-math rider (e.g.
   * Prone → +1 accuracy to adjacent melee attackers) that is **deferred**. Surfaced as a
   * deferral note (prefixed by side) so a reader/driver knows the non-spatial part here is
   * partial; the resolver does not act on it.
   */
  spatialRiderDeferred?: string;
  /** A `{VAL}`-bound tag rider (Knockback `val`, etc.) — bound at attach. */
  tag?: { name: string; val?: number };
  /**
   * **Stunned's Evasion cap** (RAW Core p. 78: "max 5 EVASION"). A **target-side**
   * modifier: an attack against the carrier reads
   * `min(carrier's Evasion, evasionCap)` instead of the raw stat — folded at the defense
   * read in `resolve/toHit.ts` (`defenseFor`, the `defense` computation), **weapon
   * attacks only** ("Evasion" is never rolled against for a tech attack, which checks
   * E-DEFENSE — untouched by this facet). Multiple sources combine as the MOST
   * restrictive (lowest) cap. Designed to spread into Shut Down's composite entry by
   * object reference — mechanizing Stunned mechanizes Shut Down's Evasion cap for free.
   */
  evasionCap?: number;
  /**
   * **Stunned's auto-fail HULL/AGI checks and saves** (RAW Core p. 78: "automatically
   * fail all HULL and AGILITY checks and saves"). A
   * **carrier-self** trait (like {@link saveCheckBonus}/{@link immunity}/{@link
   * resistance}) — accumulated side-agnostically by the fold, naming the HASE stat(s)
   * (free strings, the same space {@link import("./interpret").ForceSaveAtom.stat} and
   * `ContestStep`'s axis labels use — e.g. `"hull"`, `"agility"`) any check/save keyed to
   * one of these stats auto-fails, **no die drawn** (an honest recorded skip-roll→fail,
   * never a fake roll). Read sites: `interpret.ts`'s `interpretForceSave` (a forced save
   * naming a stat), `contest.ts`'s `resolveContest`/`rollSide` (an opposed check whose
   * axis label names a stat — e.g. a Grapple-break HULL contest), and `saves.ts`'s
   * `resolveSaveEnds` (a `save_ends` turn-start re-save whose status carries a `stat`,
   * checked per instance).
   *
   * **The engine does not hardcode HULL/AGILITY anywhere** — this facet is a free-string
   * list, and the scoping comes from the SEED: `seedEntries.ts`'s `STUNNED` entry is the
   * one place `["hull", "agility"]` is written down, warranted by core book `:4281`. Every
   * read site just matches the checked axis against whatever list the carrier's folded
   * modifiers supply, so a SYSTEMS or ENGINEERING check/save never auto-fails on a Stunned
   * carrier even though the facet is live.
   *
   * **At `save_ends` specifically** (`decisions/0163` D6, `save-bonus-vs-save-target`
   * Phase 3): a bare, axis-less `save_ends` status (no `stat` stamped — a hand-authored or
   * pre-migration status, D5) names no axis and so can match no entry here — that is the
   * conservative reading and it is deliberate, never a wildcard. An axis-carrying instance
   * matches per its OWN `expiry.stat`, independently of any sibling `save_ends` status on
   * the same carrier — a HULL `save_ends` auto-fails while a SYSTEMS one on the same
   * Stunned carrier rolls normally, in the same resolution. Designed to spread into Shut
   * Down's composite entry by object reference, exactly like {@link evasionCap}.
   */
  autoFailChecks?: string[];
  /**
   * See {@link ResourceCap}'s own doc for the full mechanism. Present ⇒ this modifier only
   * folds `max` times per cadence (round), gated automatically, no `condition` composition
   * needed.
   */
  consumeResourceOnApply?: ResourceCap;
  /**
   * **"The attack gains AP"** — Walking Armory's SABOT round. An ATTACKER-side facet: the attack's
   * damage ignores the target's Armor as an AP weapon's would (`resolve/attack.ts` hands the damage
   * stages the firing profile with `ap: true`). Unlike the target-side `ignoreTargetArmor`
   * (Shredded), it leaves Resistance alone.
   */
  armorPiercing?: true;
  /**
   * **"Deals any bonus damage as `type`"** — Walking Armory's HELLFIRE round ("deals any bonus
   * damage as Burn"). An ATTACKER-side facet: every `bonusDamage` `extra_damage` this attack's
   * resolved fires deal takes this type instead of its own (`interpretExtraDamage`, through
   * `EffectContext.bonusDamageType`). An effect's own damage, not flagged bonus, keeps its type.
   */
  bonusDamageType?: DamageType;
  /**
   * **Override the attack's damage type** (t_walking_armory:1's ammo rounds: "THUMPER: …deals
   * Explosive damage. SHOCK: …deals Energy damage. MAG: …deals
   * Kinetic damage"). An **attacker-side** trait that overrides the resolution's damage type
   * OUTRIGHT — `resolve/attackPreRoll.ts`'s pre-dice-draw `dtype` computation reads this BEFORE the frozen
   * `weapon.damage.type` / the `variable`-type choose-prompt (`tg_set_damage_type`'s own
   * precedent: the engine already resolves a per-attack damage type through that SAME
   * pre-roll seam, driven by the frozen weapon field — this facet generalizes it to an
   * AUTHORED, condition-gated override instead of a frozen field), so an override always wins
   * over both the base type and a `variable` weapon's own choice.
   */
  overrideDamageType?: DamageType;
  /**
   * **The attack ignores soft and hard cover** (Vanguard 2, See-Through Seeker: "you ignore both soft
   * and hard cover when using CQB weapons to attack targets within Range 3"). ATTACKER-side: the
   * resolution drops the cover term the cover fold settled (`resolve/attack.ts`); the `cover` event
   * fact a clause can match on stays the terrain's own answer.
   */
  ignoreCover?: boolean;
  /**
   * **Substitute 1 structure damage for the hit's whole damage application** (the Sniper's
   * SNIPER'S MARK, Core p.309: *"[rules text omitted]
   * ."*). A **target-side** modifier — the
   * carrier is the one being shot, exactly like {@link ignoreTargetArmor} / {@link doubleDamage} —
   * folded off `tgtMods` by {@link import("../resolve/attackModifiers").foldAttackModifiers} and
   * read by {@link import("../resolve/damageApply").applyHitDamage}.
   *
   * When it folds `true` on a hit, that hit's ENTIRE weapon-damage application is replaced by ONE
   * structure point, taken through `tables.ts`'s `resolveDamageCascade` in its
   * `substituteStructurePoint` mode — the SAME emitter, the same structure-loss interception
   * window (`structureIntercept.ts`, so a marked target with Custom Paint Job still gets its
   * prompt) and the same Structure Damage table an HP-driven cascade reaches. What the
   * substitution deliberately skips, and why (restated at the read site):
   *
   * - **no damage dice** — RAW replaces the damage, so nothing is rolled at the table either;
   * - **no damage-interception reaction window** — Brace's RAW trigger is "…and damage has been
   *   rolled", and there is no damage to resist. The structure-loss window IS the interception
   *   seam that applies here, and it opens inside the cascade;
   * - **no protector split/redirect** — both move shares of pre-mitigation damage, of which there
   *   is none;
   * - **Armor, Resistance and Overshield never enter** — all three mitigate HP-track damage.
   *
   * Two gates the read site applies before substituting, both stated rather than implied:
   * **immunity wins** (an `immuneToDamage` target takes the ordinary suppressed-application path,
   * its `damage` step flagged `immune`, never a structure point), and a target with **no structure
   * track** (a pilot/object/drone — `hasStructureTrack`) cannot take a structure point at all, so
   * the substitution does not apply, the hit deals its damage normally, and a warning names why.
   *
   * **Scoped to the HIT arm only.** A miss's Reliable floor
   * ({@link import("../resolve/damageApply").applyReliableFloorDamage}) is untouched — no shipped
   * carrier pairs this facet with a Reliable weapon, and RAW's sentence is about what the rifle
   * *deals* on a hit. A future carrier needing the floor substituted too must widen that arm
   * deliberately rather than inherit it by accident.
   */
  substituteStructureDamage?: boolean;
  /**
   * **The carrier cannot make attacks** — the terraforming rig's Unarmed (`npcf_unarmed_plant`,
   * `packs/session-one`: "It cannot make attacks"). A CARRIER-SELF trait, folded side-agnostically
   * like {@link immunity}, and read by one predicate, `cannotMakeAttacks` (`seed.ts`, the wide
   * `foldWide` composition), at two sites: the room's attack gates (`request_attack` —
   * weapon, tech, Ram/Grapple/Improvised Attack, Overwatch — and `request_barrage`) refuse with
   * a named reason before any dice, and `enumerateActions` drops the carrier's `route: "attack"`
   * rows. Non-attack verbs (Boost, Scan, Lock On, the rig's own bulldoze) are untouched.
   * `gm_force`, the GM override, still punches through, as it does for every other gate.
   */
  cannotAttack?: true;
  /**
   * **The carrier is hard cover for its allies** — the Goliath's Guardian (`npcf_guardian_goliath`,
   * Core p.300: "Allied characters can use the Goliath for hard cover"). A CARRIER-SELF trait,
   * folded side-agnostically like {@link cannotAttack}. Read by `alliedCoverCells` (`seed.ts`),
   * which hands the carrier's footprint to the attack cover query as hard-cover cells when the
   * target is on the carrier's side, is not the carrier, and the attacker is not the carrier.
   * The geometry is the ordinary cover geometry: the footprint obstructs the line like a
   * same-Size hard-cover object, and hard cover still needs the target adjacent to it.
   */
  coverToAllies?: "hard";
  /**
   * **"Cannot benefit from soft cover"** — Markerlight's mark. A CARRIER-SELF trait read by the
   * attack cover fold (`foldAttackCover`, via `seed.ts`'s `deniesSoftCover`): an attack on the
   * carrier ignores its soft cover, terrain or status. Hard cover still counts.
   */
  deniesSoftCover?: true;
  /**
   * **"You count as having soft cover"** — Skirmisher 1, Combined Arms 1. A CARRIER-SELF trait read
   * by the attack cover fold (`foldAttackCover`, via `seed.ts`'s `grantsSoftCover`): it floors a
   * ranged attack's cover degree to soft (RAW Core p.66, +1 Difficulty), so it doesn't stack with
   * other cover, Seeking ignores it, and `deniesSoftCover` strips it. Read with no attack event, so
   * a clause carrying it gates on `condition`, never `match`. A conferred clause reaches allies.
   */
  softCover?: true;
  /**
   * **The carrier picks where someone else's push or pull takes it**, 1/round — Sea Legs
   * (`t_spaceborn:2`): "1/round, when your mech is involuntarily moved by another character's attack
   * or by failing a save forced by another character, you can choose the direction you move". A
   * CARRIER-SELF trait folded like {@link cannotAttack} and read by `interpretForcedMove`
   * (`choosesInvoluntaryHeading`, `seed.ts`): when another character's effect force-moves the
   * carrier, it is offered every space the same-distance move reaches in each direction, on the
   * board. Picking the space the push would have given it costs nothing; any other spends the
   * round's use, counted under the carrying entity's id.
   */
  chooseInvoluntaryHeading?: true;
  /**
   * **"Your ranged attacks gain +N range"** — Siege Stabilizers. A CARRIER-SELF trait, summed
   * across what the carrier holds, read by the attack range gates (`attackStance`, `seed.ts`) for a
   * weapon whose reach is a Range, not a Threat.
   */
  rangeBonus?: number;
  /**
   * **"Can't make ranged attacks against or centered on characters, objects, or spaces within
   * range N"** — Siege Stabilizers. CARRIER-SELF; the largest held applies. Read by
   * `checkAttackStance` (`economy/attackGates.ts`).
   */
  minimumRange?: number;
  /** **"Can't make melee attacks"** — Siege Stabilizers. CARRIER-SELF, folded like {@link cannotAttack}; read by `checkAttackStance`. */
  cannotMelee?: true;
  /** **"You may Ram targets larger than you"** — Synthetic Muscle Netting. CARRIER-SELF; `checkRamSize` stands down for it. */
  ramsLarger?: true;
  /**
   * **"You treat DISMOUNT as a quick action instead of a full action"** — Black Thumb 1. A standing
   * CARRIER-SELF re-price of one core action (`action`, a bare core-catalog id such as
   * `"dismount"`) to `activation`. Read by `intentCost`'s catalog branch (`economy/cost.ts`) through
   * `seed.ts`'s `actionCostOverride`; the referee's spend reads that same cost, so the budget gate
   * and the spend can't disagree. The first held override for an action wins.
   */
  actionCost?: { action: string; activation: "quick" | "free" };
  /**
   * **"The final attack roll for this weapon can never be affected by difficulty"** — Shatterhead
   * Colony Missiles. A WEAPON-OWN facet: the to-hit (`resolve/toHit.ts`) reads it off the firing
   * weapon's own entry, and drops every net-negative accuracy source from that attack's roll.
   */
  ignoreDifficulty?: true;
  /**
   * **"This weapon deals damage equal to its RANGE from the target (up to a maximum of N)"** — the
   * Fusion Rifle. A WEAPON-OWN facet: the attack spine (`resolve/weaponOwnDamage.ts`) sets the hit's
   * damage to the distance to the target, capped at `max`.
   */
  damageEqualsDistance?: { max: number };
  /**
   * **"If an attack from this weapon would not deal enough damage to destroy its target or cause it
   * to take at least 1 structure damage, it instead only deals RELIABLE damage, even on a hit"** —
   * the Unraveler. A WEAPON-OWN facet read by the attack spine (`resolve/weaponOwnDamage.ts`).
   */
  reliableUnlessStructure?: true;
  /**
   * **"This weapon can attack N targets at a time"** — the Sharanga Missiles, the Tiger-Hunter
   * Combat Sheathe. A WEAPON-OWN facet: the attack may name up to N-1 more unit targets
   * (`RequestAttack.alsoTargets`), each gated like the first, and fans out with one damage roll
   * (`resolve/weaponOwnDamage.ts`'s `multiTargetCatch`).
   */
  attacksTargets?: number;
  /**
   * **"You also attack all characters in a Line between you and your target. You take N heat for
   * each target past the first"** — the Impact Lance. A WEAPON-OWN facet read by the attack spine
   * (`multiTargetCatch`).
   */
  lineToTarget?: { heatPerExtra: number };
  /**
   * **"This weapon does not attack allied characters caught in its area of effect; instead, …"** —
   * the Veil Rifle. A WEAPON-OWN facet read by the area fan-out (`areaAttackCatch`,
   * `resolve/attack.ts`): every caught character on the wielder's side is dropped from the attack
   * (no attack roll, no damage, no hit or miss triggers), and `effect` runs once on each, with
   * `self` the wielder and `target` the spared ally.
   */
  sparesAllies?: { effect: EffectAtom[] };
  /**
   * **"On hit: all characters within the affected area must …"** — the Magnetic Cannon. A
   * WEAPON-OWN facet read by the area fan-out (`resolveAreaAttack`, `resolve/attack.ts`): once the
   * attack hits any character, `effect` runs once on every character the area attacked, hit or
   * missed, with `self` the wielder and `target` that character. A per-target `onHit` clause can't
   * say this: it fires only in a hit character's own sub-resolution.
   */
  areaOnHit?: { effect: EffectAtom[] };
  /** **"Can be used even while JAMMED"** — the Tiger-Hunter Combat Sheathe. WEAPON-OWN, read by `checkActorStatusLegality`'s caller. */
  usableWhileJammed?: true;
}

/**
 * One scope of {@link ModifierContribution.immunity}. Closed to the RAW-demonstrated
 * shapes; adding another is additive (a new union arm), never a reshape of these:
 *
 * - `tech` — immune to tech actions/attacks. `except` names the action ids that still
 *   land (Biological's `["act_scan","act_lock_on"]`); omitted → blocks every tech id,
 *   no exceptions (Shut Down — "including any from allied characters").
 * - `damage` — immune to damage, optionally scoped to specific {@link DamageType}s
 *   (omitted → all types). Read site: `immuneToDamage` (`effects/seed.ts`), the
 *   mitigate-path no-op.
 * - `status` — immune to a named status being applied at all (a p.328-style "IMMUNITY
 *   to IMMOBILIZED, STUNNED and PRONE" grant). Read site: `statusBlockedByImmunity`
 *   (`effects/seed.ts`), consulted before every authored `add_status` emission. With
 *   `from: "smaller_character"` (Heavy Frame's Prone) it is read by `smallerCharacterImmunity`
 *   instead — see {@link ImmunitySourceGate}.
 * - `forced_move` — can't be pushed, pulled or knocked back by the gated source (Heavy Frame).
 *   Read site: `smallerCharacterImmunity`, called by `interpretForcedMove`,
 *   `interpretPlaceAdjacent` and the bulldoze run-over knockback.
 * - `all` — the RAW **blanket** immunity (Stasis Generator's
 *   "gain Immunity to all damage and effects, and can't be moved, targeted, or affected
 *   by any other character or effect"). Honored at every immunity read-site: it blocks
 *   any status (`statusBlockedByImmunity`), any damage (`immuneToDamage`), any tech action
 *   (`immuneToTechAction`) — **and additionally** gates the two control-axis read-sites a
 *   forced move (`interpretForcedMove`) and direct targeting (`refereeIntent`), via
 *   `hasBlanketImmunity`, which is `{kind:"all"}`-only (see below).
 * - `damage_and_effects` — the narrower RAW shape (Stay of Execution's "Immunity to all
 *   damage and effects from external
 *   sources," which never restates Stasis's movement/targeting addendum). Honored at the
 *   SAME three content read-sites as `all` (status/damage/tech — an unenumerable "all
 *   effects" grant, exactly like `all`'s content half) but **deliberately NOT** by
 *   `hasBlanketImmunity` — a `damage_and_effects` carrier stays force-movable and
 *   targetable. This is the split the PDF's own Immunity glossary + worked examples
 *   demand: (1) the Biological tag is explicit that a character immune to ALL tech
 *   actions/attacks "can... be targeted by electronic systems such as drones and smart
 *   weapons" (p.71/282) — immunity-to-an-effect and untargetability are RAW-distinct axes,
 *   never implied by each other; (2) every RAW grant of movement immunity names
 *   "involuntary movement"/"KNOCKBACK"/"PRONE" as its OWN explicit clause (the Drake's
 *   Heavy Frame/Blast Plating traits), never folded silently into a bare "immunity to all
 *   damage and effects" — so a grant that (like Stay of Execution's) never states that
 *   clause doesn't get it for free. Both arms exist because both have a real carrier: this
 *   one has no reason to also flip the control-axis gates the way `all` does, and minting
 *   it keeps `all` reserved for entries whose RAW genuinely states the fuller clause.
 */
export type ImmunityScope =
  | { kind: "tech"; except?: string[] }
  | { kind: "damage"; types?: DamageType[] }
  | { kind: "status"; name: string; from?: ImmunitySourceGate }
  | { kind: "forced_move"; from?: ImmunitySourceGate }
  | { kind: "all" }
  | { kind: "damage_and_effects" };

/**
 * Who a gated {@link ImmunityScope} holds against. `"smaller_character"` is Heavy Frame's
 * "by smaller characters" (the Goliath, Core p.300; the Drake, Barbarossa and Demolisher carry the same trait):
 * the scope blocks only when the effect has an ACTING character (the resolution's `self`, the
 * clause's owner) that is a character (`isCharacter`), is not the carrier, and has a Size below
 * the carrier's. An effect with no acting character, or one owned by an object or deployable,
 * is not blocked (Open fork F5); neither is an equal-or-larger character.
 *
 * A gated `status` scope is read only by `smallerCharacterImmunity` (`seed.ts`), never by
 * `statusBlockedByImmunity`, so it never blocks unconditionally. An ungated `forced_move` is
 * immunity to involuntary movement alone (Black Thumb's rodeo rider); `all` is the blanket one.
 */
export type ImmunitySourceGate = "smaller_character";

/**
 * A **triggered** effect: fires at a {@link TriggerFamily} and runs its `effect`
 * (an atom list the interpreter folds into the resolution, emitting steps).
 * `optional: true` marks a **reaction** (offered; the take/skip choice is recorded).
 * `priority` is the interleave override (rare add-then-double cases).
 *
 * A clause is addressed by `on` (the pipeline-moment family) + optional `match` (a
 * per-family-typed event-fact pattern, `family.ts`). `fireTrigger`
 * (`triggerBus.ts`) filters handlers by `on === family`, then `match` against the fired
 * {@link import("./predicate").TriggerEvent}, then `condition` (a state predicate)
 * — see that function's own doc for the exact order. So on-hit and on-crit are both
 * `on:"attack"`, discriminated by `match:{hit:true}` / `match:{crit:true}` at ONE
 * unified resolved fire, never two fire points.
 */
export type TriggeredEffect = {
  kind: "triggered";
  /** The pipeline-moment family this fires at (`family.ts`'s {@link TriggerFamily}). */
  on: TriggerFamily;
  /**
   * The event-fact pattern this clause matches — "what happened,"
   * as opposed to `condition`'s "what the world looks like." A discriminated union on
   * `on` (typed per family, `family.ts`'s {@link TriggerMatch}) — a wrong-family field is
   * structurally unparseable. Omitted → no event-fact gate (fires for every event in the
   * family, subject only to `condition`).
   */
  match?: TriggerMatch;
  /** Gate: fires only when this predicate holds. Omitted → fires unconditionally at the point. */
  condition?: Predicate;
  /** `true` = a reaction (offered; take/skip recorded). Omitted → auto. */
  optional?: boolean;
  /**
   * `true` = a self-optional "may" rider — a clause RAW grants as a player choice ("you may
   * knock the target Prone") rather than an
   * automatic apply. The player **pre-declares** the answer (a checkbox ticked before firing,
   * never a mid-resolution prompt); the gate is evaluated in `fireTrigger` (`triggerBus.ts`)
   * **immediately above** the `consumeResourceOnApply` cap check below — never as a decline arm
   * inside `effect` — because `fireTrigger` pushes `consumedCaps` AFTER the gate runs, so a decline
   * placed anywhere past the cap check would still burn the clause's charge. The recorded
   * answer is read at `ctx.choices["optIn:" + name]`; the affirmative encoding is the literal
   * string `"true"` (pinned by `triggerBus.ts`'s own tests) — anything else, INCLUDING an absent
   * key, declines. The clause MUST carry {@link name} when this is `true` (the
   * `requires-optin-needs-name` lint rule, `lint.ts`, enforces it at authoring time); a clause that
   * (in defiance of the lint) reaches the engine with `requiresOptIn: true` and no `name` also
   * declines — fails closed, rather than falling back to some other key.
   *
   * **A distinct field from {@link optional} above — never widen `optional` to cover this.**
   * `optional` means "a third party is offered this by a compiler; never fire it
   * unprompted," and the `resolve/` fire sites (`attack.ts`, `attackTriggerFires.ts`, `triggers.ts`)
   * carry `h.effect.optional !== true` exclusions whose double-fire-avoidance purpose depends on that meaning staying pure. A
   * self-optional "may" is a different decider (the carrier itself, pre-declared) on a different
   * control axis (fires by default at its trigger point unless declined, the opposite of
   * `optional`'s never-fires-unprompted) — reusing the flag would make those filters unable to
   * tell the two apart and re-arm the hazard they close. Omitted (the default) → the clause fires
   * unconditionally, subject only to `condition`/`match`/the cap. A "may" that is RAW **a
   * reaction** (spends a reaction, needs a direction, triggers on
   * someone else's action) is NOT pre-declarable and does not use this field — it rides the
   * reaction-offer machinery like every other reaction instead (`t_ace:1` is the worked case).
   */
  requiresOptIn?: true;
  /**
   * The authored **initial checkbox state** for a {@link requiresOptIn} rider. Governs what
   * the UI **pre-fills**, NOT what the engine
   * assumes — those are different layers and must NEVER be collapsed. The engine's behaviour
   * is completely unaffected by this field and stays fail-closed: an unanswered rider (the
   * `optIn:<name>` key absent, or carrying any value other than the literal string `"true"`)
   * DECLINES, regardless of `optInDefault`. A default of `true` means the inspector checkbox
   * starts ticked so the client's UI *sends* the recorded `"true"` answer up front; it does
   * NOT mean `fireTrigger` treats a missing answer as an accept. Reading `optInDefault: true`
   * as "the engine may assume acceptance" would silently reintroduce exactly the unconsidered
   * auto-application the opt-in gate exists to remove (see `optIn.test.ts`'s layer-separation
   * case, which pins `optInDefault: true` + no recorded answer ⇒ still does not fire).
   *
   * **REQUIRED whenever `requiresOptIn` is set** — enforced by `lint.ts`'s rule 10
   * (`requires-optin-needs-default`, alongside the `name` check the same rule makes), NOT by the
   * TypeScript/zod type, which stays `?:` because the requirement is conditional on a sibling
   * field and neither the struct type nor the schema does cross-field validation (exactly how
   * `name` is handled). An implicit default is how an
   * unconsidered value ships as a table-facing behaviour change, so the author must state the
   * judgment per entry. Callers still read it defensively as `?? false` (the conservative
   * unticked state) for the clause shapes the lint rule cannot reach — a hand-built test fixture,
   * say — never as a sanctioned way to omit it in authored content.
   */
  optInDefault?: boolean;
  /**
   * **`true` = accepting this offered clause turns the triggering HIT into a miss** — Barrel Roll
   * ("causing the attack to miss"). Only meaningful on an `optional: true`, `on: "attack"`
   * clause with `match.hit: true`, carried by the TARGET: `compileHitOffers`
   * (`toHitReactionRegistry.ts`) offers it as a replacement on the attack outcome, runs `effect` on
   * accept (Barrel Roll's flight, landing right after `to_hit`), and rewrites the outcome to a miss
   * before it lands. Omitted → a hit-side offer keeps Hunker Down's meaning (Resistance, `effect` never run).
   */
  causesMiss?: true;
  /** The generation-order override (higher fires earlier within a point). Omitted → 0. */
  priority?: number;
  /**
   * **`true` = a protector-class `on_damage_taken` handler** — the third gather direction: this
   * clause lives on a combatant who is NOT the one
   * taking damage, and fires "when MY BOUND PARTNER takes damage," not "when I do." Intercede is
   * the only system needing this. Gathered by `gatherReaction`'s protector-gather
   * compiler (`reactionRegistry.ts`), scanning every OTHER placed combatant's active statuses
   * (fixed order: combatant ids ascending) for a `protector: true` handler whose bound `partner`
   * (`StatusInstance.partner`) names the currently-damaged combatant —
   * condition-gated on adjacency to the damaged target, line of sight to the damage's source, and
   * the protector's own reaction availability. Omitted (the default) means the ordinary
   * **target-class** reading: fires when
   * THIS carrier itself takes damage, gathered off the carrier's own overlay. Meaningless outside
   * `on_damage_taken` (ignored on every other trigger point).
   */
  protector?: boolean;
  /**
   * **`true` = a bystander reaction**: this clause rides a combatant who is neither the attacker
   * nor the target, and is offered to that combatant when someone else's attack reaches the to-hit
   * window (Punishment: "when the character with your Mark attacks a character within Range 3 of
   * you"). `compileBystanderOffers` (`toHitReactionRegistry.ts`) scans every other placed, live
   * combatant's status, pilot, system and weapon clauses for `on: "attack"`, `optional: true` and
   * this flag, binding `self` to the bystander and `attacker`/`target` to the triggering attack's.
   * Geometry and relationships are ordinary `condition` predicates. Every other offer compiler
   * skips a bystander clause, so it is never offered to the combatant who carries it as an attacker
   * or target.
   *
   * On `on: "move"` it is a **watcher's** reaction to another character's movement (Rapid
   * Response: "an enemy character in line of sight moves"): the observed-move window
   * (`observedMove.ts`) offers it after the movement ends, `self` = the watcher and `target` = the
   * mover, with the `condition` tested at every cell of the route. The mover's own move fire skips
   * it. Meaningless elsewhere (lint rule 13).
   */
  bystander?: true;
  /**
   * **Further named reaction caps this reaction draws on**, beyond its own (Punishment triggers
   * the Exemplar's Overwatch, so it is `["overwatch"]`). Each must be unspent for the offer to
   * appear, and each is spent on accept, beside the reaction's own key. Read only on a bystander
   * clause (lint rule 13).
   */
  alsoSpends?: string[];
  /**
   * The **named-cap key** this reaction records onto `activation.reactionUses` when it spends a
   * reaction (`spend_reaction`'s `name` param, the same ledger Brace's hardcoded `"brace"` key
   * uses). Omitted → the gatherer falls back to the carrying
   * entity's own id/status name. Lets a reaction distinguish itself from the status/entity that
   * merely carries it (Intercede: `name: "intercede"` on the clause the "Bondmate" status
   * carries) — further protector-class reactions each get their own key the same way. On a
   * pilot/npc-feature damage-window offer (`compileAuthoredOffers`) the key is the feature id and
   * `name` only titles the offer ("Rebound").
   *
   * **Dual-purposed by {@link requiresOptIn}:** a self-optional clause's
   * checkbox answer is keyed `"optIn:" + name`, so `name` is REQUIRED (not just conventional) when
   * `requiresOptIn` is `true` — an authored key, not a positional `<source>#<clauseIndex>` one,
   * because clause order is already semantically load-bearing and a positional
   * key would silently detach a saved checkbox from its rider the moment an author reorders
   * clauses. The `requires-optin-needs-name` lint rule (`lint.ts`) enforces the requirement.
   */
  name?: string;
  /**
   * **`"unlimited"` = a reaction with no 1/round cap of its own** (Blademaster's Parry and Deflect,
   * `t_duelist:2`, limited by their dice instead). The offer skips the named-cap check but still
   * needs the global reaction slot and still spends it. Omitted → the RAW default, 1/round, keyed
   * as {@link name}'s doc says. Read by `compileAuthoredOffers` (`reactionRegistry.ts`) and
   * `compileBystanderOffers` (`toHitReactionRegistry.ts`).
   */
  frequency?: "unlimited";
  /**
   * See {@link ResourceCap}'s own doc for the full mechanism (shared with
   * {@link ModifierContribution.consumeResourceOnApply}). Present ⇒ this triggered clause
   * only fires `max` times per cadence (round), gated automatically alongside `condition` —
   * centimane's "1/round, when you crit with a Nexus …" on-crit save-or-debuff.
   */
  consumeResourceOnApply?: ResourceCap;
  /** The atoms the interpreter runs when this fires. */
  effect: EffectAtom[];
}

/**
 * The **authored Full-Repair-grain usage cap** on an {@link ActionEffect} — RAW's "once before
 * each Full Repair" charge, stated on the clause because the compendium record the action hangs
 * off carries no `tg_limited` tag to derive it from (`projects/track-damage-event-family.md` D3).
 *
 * **What it produces.** `freezeOverlayAffordances` (`spawn/actionFreeze.ts`, threaded in by
 * `spawnMech`'s optional `overlay` arg) mints a `CombatantBase.affordances` RECORD for the
 * overlay-minted action id, carrying `limited: {max}` from this facet — the same frozen Limited pool the ordinary
 * `tg_limited` arm produces for an item that does carry the tag (`decisions/0202`). That it is a
 * pool, with no rate, is the facet's fixed semantics, NOT an authored field, and the whole point (it is what
 * `limitedSystemUsedCounts` — `packages/domain/src/encounter/model/actionEconomy.ts` — reads to
 * persist the consumed `current.affordanceState[<key>].uses` count across a commit/redeploy, so the charge clears on
 * **Full Repair** and not free every encounter). An author who wants a turn/round cadence wants a
 * RAW `frequency` rate (`cap`), not a `grain` field here.
 *
 * **Deliberately NOT {@link ResourceCap}, and the two are not interchangeable.**
 * `consumeResourceOnApply` caps a `modifier`/`triggered` clause **per round** — its reset rides
 * the fired `round_start` boundary (`resolveResourceCapReset`, swept off the `consume_cap:`
 * namespace), which is the wrong cadence for "once before each Full Repair" by three orders of
 * magnitude. It also carries its own `key` because several capped clauses coexist on one
 * combatant; this facet needs none — the overlay-minted composite action id (`<itemId>:<index>`)
 * already namespaces the counter, and inventing a second key here would detach the frozen cap
 * from the id `limitedSystemUsedCounts` looks it up by.
 *
 * **`max` is a plain positive integer, not a `{VAL}` template** (the one place this shape
 * deviates from `ResourceCap`'s): a template binds from a tag value during a fold, and this cap
 * is read at SPAWN time where no such binding exists. A template here would freeze a nonsense
 * cap silently, so the gate refuses it.
 */
export type LimitedUses = {
  /** Charges available per Full Repair (RAW "Limited 1" ⇒ 1). Positive integer. */
  max: number;
  /**
   * A ledger slot shared with other clauses that draw the same charges: Leader's Issue Order
   * (rank 1) and Issue Command (rank 2) spend one Leadership Dice pool. Talent-rank clauses only
   * ({@link import("../spawn/actionFreeze").freezeTalentAffordances}); every record on one pool
   * freezes the largest `max` authored for it, so rank 2's "5 instead of 3" sizes rank 1's spend
   * too.
   */
  pool?: string;
}

/**
 * An **action** effect: actor-initiated, its own intent, carrying an
 * `activation` cost. Resolving it runs its `effect`. Actions surface as intents
 * (the interpreter shares the `effect` path with `triggered`); `economy/cost.ts`
 * prices the activation and the room's budget gate enforces it.
 */
export type ActionEffect = {
  kind: "action";
  /**
   * Activation cost (Quick/Full/Protocol/Reaction/Free), priced by `economy/cost.ts`.
   * `quick_tech` is a Quick action that is also a Quick Tech (Core p.69): it costs 1 point alone,
   * and a Full Tech may take it as one of its two picks (`request_full_tech`'s `option`).
   */
  activation: "quick" | "quick_tech" | "full" | "protocol" | "reaction" | "free";
  condition?: Predicate;
  /**
   * Makes the clause its own action on a pilot or frame effect (a talent rank, a core bonus, a frame
   * trait), addressed `<entryId>#<name>` and listed as its own row. Without it, activating the
   * entry's id fires every action clause on it at once (`everest_hyperspec_fuel_injector`). Blademaster's
   * Feint (free) and Trip (quick) name theirs, so each is taken and priced alone (`t_duelist:2`).
   * A status entry's named clause is its carrier's row the same way (`Hack/Slash#Reboot core
   * computer`, `carriedStatusActionIds`). Name every action clause on an entry, or none. A named
   * clause is never one of the entry's composite `<itemId>:<N>` indices, which address only the
   * unnamed clauses: an NPC feature adds an action its compendium record lacks this way (Suppress's
   * Quick Action, beside its compendium Moving Target reaction).
   */
  name?: string;
  /**
   * See {@link LimitedUses} for the full mechanism. Present ⇒ this action is capped at `max`
   * uses per **Full Repair**, frozen onto the affordance record's `cap` in
   * `CombatantBase.affordances` at spawn and gated by
   * `checkGrantedActionLegality`'s existing `current.affordanceState` read — the engine's own charge ledger,
   * never a bare overlay resource key (`GLOSSARY.md`'s phantom overlay charge ledger).
   * Omitted (the default) ⇒ the action is uncapped.
   */
  limitedUses?: LimitedUses;
  /**
   * The action's reach where RAW gives it only in prose ("within line of sight and range 5",
   * "within SENSORS"), so the compendium action carries no `range` to freeze. `spawnMech` freezes it
   * onto `CombatantBase.actionRanges` (`freezeAuthoredReach`), where the activate site and unit
   * walls read it, line of sight included for a unit target. `"sensors"` freezes the mech's Sensors.
   * A compendium `range` wins when both exist.
   */
  reach?: number | "sensors";
  /**
   * `true` ⇒ this action is a tech action (a Full Tech authored as `activation: "full"`): Jammed and
   * Hack/Slash forbid it, as they forbid a `quick_tech` one.
   */
  tech?: true;
  /**
   * `false` ⇒ firing this action never discharges its carrier's `tg_recharge`. For a follow-on
   * action that ends the system's effect rather than using the system: Defense Net's Deactivate
   * protocol (RAW p.287, "lasts until the Aegis ends it as a protocol"). The spawn still freezes
   * the feature's Recharge target onto every affordance it mints; this is read at the discharge
   * in `resolveActivate`, and an action that never discharges is never gated or re-rolled.
   * Omitted ⇒ the action spends the Recharge like any other use of the system.
   */
  spendsRecharge?: false;
  /**
   * **An action the deployed drone carries for others** (`ll1-drones` D6): Restock's "allied
   * characters can activate it as a quick action while adjacent". The clause rides the deploying
   * entry but is not the owner's own row (`actionClausesOf` leaves it out); it is offered, as
   * `<entryId>#<name>`, to every character on the drone's side within `within` spaces of a live
   * drone that entry deployed (the owner too, when adjacent). The activator spends its own action;
   * `self` is the activator and `target` the drone (`request_activate.target`). Requires `name`.
   */
  usableBy?: ActionUsableBy;
  /**
   * **`"unlimited"` = a reaction with no 1/round cap of its own** (Leader 2's Issue Command, "any
   * number of times per round"). A `reaction` action otherwise spends a named 1/round cap keyed by
   * the activated id (`economy/cost.ts`), on top of the global reaction slot, which it always needs
   * and spends. Read only on a `reaction` clause.
   */
  frequency?: "unlimited";
  effect: EffectAtom[];
}

/** See {@link ActionEffect.usableBy}. Only allies today; the reach is footprint to footprint. */
export type ActionUsableBy = {
  /** `"ally"`: any character on the deployed object's side. `"owner"`: only the character that deployed it (a thrown weapon's Retrieve). */
  side: "ally" | "owner";
  within: number;
};

/**
 * A **select** effect — a pre-resolution **firing-profile
 * selector by state**, carried on a multi-profile weapon's overlay entry. It is not a
 * runtime atom (emits no step); the resolver reads it before the to-hit roll to pick
 * which frozen profile the attack resolves with, off a resource value (the Apocalypse
 * Die → Charge-Rail tier). Only consulted when the attack names no explicit
 * `profile` (a recorded player choice always wins over the state lookup).
 */
export type SelectEffect = {
  kind: "select";
  select: SelectProfileAtom;
}

/**
 * An **invade option** a carrier contributes to INVADE's menu (Core p.69: "additional INVADE options
 * are granted by systems and talents"). Not fired on its own: `act_invade`'s `choose` (`extend:
 * "invade_options"`) appends it for an attacker that carries it, after Fragment Signal, as
 * `<entityId>#<key>`. `effect` runs with `self` = the invader and `target` = the invaded unit; the
 * 2 Heat stays on `act_invade`. `when` filters the option against that same binding, both in the
 * post-hit menu and in the pre-dice check of a pre-answered option.
 */
export type InvadeOptionEffect = {
  kind: "invade_option";
  /** Unique within its entry; the option id is `<entityId>#<key>`. */
  key: string;
  label: string;
  when?: Predicate;
  effect: EffectAtom[];
}

/**
 * One effect on an overlay entity — a bundle tagged by activation kind. An
 * entity (item/status/tag/talent/trait) carries an array of these. The union is
 * open; build-structural (delegated) and narrative (manual) outcomes are non-engine
 * and carry no executable effect here.
 */
export type EffectEntry = ModifierEffect | TriggeredEffect | ActionEffect | SelectEffect | InvadeOptionEffect | ReplacementEffect;

/**
 * A **replacement clause** (`decisions/0211`, `decisions/0212` item 2): "if this would happen,
 * instead …". Not fired at a trigger point: it rewrites an event before the event happens, where a
 * trigger reacts after. Each applies at most once per event, in the F2a order (the event's subject's
 * own first, then everyone else's by initiative). Three shapes, one per event it rewrites:
 *
 *   - {@link CostReplacementEffect}: a charge spend, at the resolution's cost settlement;
 *   - {@link RollReplacementEffect}: an attack or damage roll, before its dice are drawn;
 *   - {@link CheckReplacementEffect}: a save, a check or the overheating pool, after its roll;
 *   - {@link AttemptReplacementEffect}: an attack attempt, before its roll (Invisible's coin).
 */
export type ReplacementEffect = CostReplacementEffect | RollReplacementEffect | CheckReplacementEffect | AttemptReplacementEffect;

/**
 * "If this cost would be paid, instead it isn't." When `resolve()` settles its pending cost events
 * (`events/gameEvents.ts`), it gathers these off every combatant's statuses, pilot effects and
 * systems, and the first one whose `match` holds prevents the event. The prevented cost is
 * recorded as a `cost_waived` step naming this clause.
 */
export type CostReplacementEffect = {
  kind: "replacement";
  /** The clause's display name; the `cost_waived` record and the receipt name it ("Efficiency"). */
  name: string;
  on: "expend_charges";
  match?: ReplacementMatch;
  /** The rewrite: the event does not happen. */
  instead: { op: "prevent" };
}

/**
 * **A roll's dice, rewritten before they are drawn** (`event-engine-to-hit` R10). `roll` picks
 * the roller's attack roll or its damage roll. The clause is gathered like an attacker-side
 * modifier: off the roller's statuses, pilot effects and systems, the firing weapon's tags, and an
 * adjacent ally's clause that `confer`s. `match` gates it on the attack's facts: an attack roll
 * sees the pre-roll facts (`consumes`, `verb`, …), a damage roll also sees the outcome that caused
 * it (`hit`, `crit`, `natural20`).
 *
 *   - `advantage` (Spotter's Particularize): roll the d20 twice and keep the higher.
 *   - `maximize` (Brutal's Predator): draw nothing; every kept die shows its top face.
 */
export type RollReplacementEffect = {
  kind: "replacement";
  name: string;
  on: "roll";
  roll: "attack" | "damage";
  match?: AttackMatch;
  condition?: Predicate;
  /** Who the clause reaches, as {@link ModifierEffect.confer}: absent, only its carrier's own rolls. */
  confer?: ModifierEffect["confer"];
  /** A cadence cap ("1/round, you may roll twice"): spent when the clause rewrites a roll, and the clause is skipped once spent (BC-049). */
  consumeResourceOnApply?: ResourceCap;
  instead: { op: "advantage" } | { op: "maximize" };
}

/**
 * **An attack attempt that may miss outright** (`event-engine-to-hit` 3.1): Invisible's "all attacks
 * against them have a 50% chance to miss outright, before an attack roll is made" (Core p.77).
 * Target-side: gathered off the attempt's target (statuses, pilot effects, systems, an adjacent
 * ally's `confer`), with `condition` read as the attack's (`self` the attacker, `partner` the
 * carrying status's partner). The first that applies draws one coin (a d2, 1 is the miss face);
 * on a miss the attack misses with no d20 and runs the miss path. One coin per attempt.
 */
export type AttemptReplacementEffect = {
  kind: "replacement";
  name: string;
  on: "attack_attempt";
  condition?: Predicate;
  confer?: ModifierEffect["confer"];
  instead: { op: "miss_chance"; chance: number };
}

/**
 * **A reroll the roller is offered** (`event-engine-to-hit` R6, R7, R10): after a save or check
 * fails (`check: "save_check"`), or after any overheating roll (`check: "overheating"`), the
 * carrier is asked keep-or-reroll under `reroll:<entity>:<roller>:<stat>`, and the new roll stands.
 * `perRound` spends a use counted once a round under the carrying entity's id. Carrier-self.
 */
export type CheckReplacementEffect = {
  kind: "replacement";
  name: string;
  on: "check";
  check: "save_check" | "overheating";
  instead: { op: "reroll"; perRound?: true };
}

/** What a replacement checks, against the event and the settled resolution's facts. All present fields must hold. */
export type ReplacementMatch = {
  /** The event's carrier is this clause's carrier (an Ammo Case waives only its own spends). */
  own?: true;
  /** The pool's ledger slot the charges are spent from. */
  pool?: string;
  /** The declaration's first to-hit roll (RAW "the first attack roll you make"): its outcome. */
  firstAttackRoll?: { hit?: boolean; crit?: boolean };
}

/**
 * An **overlay entity entry**: an entity id mapped to its effects, all under one DSL.
 * `source` is the combatant the entry's effects act *from* when the trigger bus gathers
 * it off a frozen combatant.
 */
export type OverlayEntry = {
  /** The entity id (compendium id, status name, tag name). */
  id: string;
  /** The effects this entity contributes. */
  effects: EffectEntry[];
  /** Present only on an entry a human has ruled non-combat — see {@link RuledNarrative}. Absent on every ordinary entry. */
  ruledNarrative?: RuledNarrative;
}

/**
 * **The `ruled-narrative` marker** — the authored statement *"a human read this entity's RAW
 * text and ruled that it confers no combat mechanic in this client."*
 *
 * It exists to resolve a measured ambiguity in the shipped pack: an entry with `effects: []`
 * reaches nothing, and today `ms_manipulators` (genuinely a no-op by RAW) and `ms_bulwark_mods`
 * (a real, un-authored gap) are **byte-identical** in that state. The mechanization classifier
 * therefore has no way to tell "deliberately blank" from "not yet authored", and correctly
 * reports both as `unmechanized`. This marker is what separates them, and carrying it on the
 * **shipped** `OverlayEntry` is what makes it
 * visible to the surfaces that matter, which read the merged overlay at the table.
 *
 * **Both fields are required by the type on purpose**, the same discipline
 * `AccountedNarrative` carries in `mechanization.ts`: a bare boolean marker would recreate the
 * very ambiguity it exists to remove, and an uncited one would let a builder *make* a ruling
 * while appearing to transcribe one. A marker is written **only** where a human already wrote
 * the ruling down; an entity with no pre-existing ruling stays `unmechanized` and is reported.
 */
export type RuledNarrative = {
  /** The one-line ruling itself — why this entity's RAW text confers no combat mechanic. */
  reason: string;
  /** Where the pre-existing human ruling is written down (a decision record, a capability-matrix row, or a retired entry file's `notes`, `git show 4a83ea50:<old path>`). This marker TRANSCRIBES a ruling; it never makes one. */
  ruling: string;
}
