/**
 * **The attack's two production trigger fires — S11 (on_hit/on_crit) and S12 (on_miss).** The
 * last two stages of `attack.ts`'s `resolveSingleTarget` pipeline, running after the damage chain
 * and the Lock On clear ({@link import("./weaponConsume").consumeStatusCosts}) and immediately
 * before that function's return assembly.
 *
 * **{@link fireHitTriggers} and {@link fireMissTriggers} are deliberately TWO functions, and
 * unifying them is forbidden.** This is the constraint the on_miss block carried inline before it
 * moved here, restated in its new home rather than lost with the move: `attack.ts`'s
 * `resolve.a4.test.ts` &c. pin EXACT step arrays for the hit path, and re-deriving
 * `handlers`/`fireCtx` ONCE for both branches — even as a shared sub-helper both call — risks
 * reordering or renaming something those pins would silently swallow. Living in one module is a
 * filing decision, not a licence to converge: each function derives its own handler list and its
 * own fire context, top to bottom, and the two derivations must stay textually independent.
 * (It mirrors the same file's own `ordinalIncrement`/`resourceCapConsumeSteps` precedent —
 * duplicate rather than risk the pinned hit path.) A session that becomes convinced the
 * unification is safe has to overturn this paragraph explicitly, not incidentally.
 *
 * What genuinely differs between the two, beyond the gate (`isHit` vs `!isHit`):
 *
 * - **The gather.** The hit fire is ATTACKER-scoped (`seedHandlers`/`seedPilotHandlers`, which are
 *   hardcoded to the on_hit/on_crit points at the GATHER layer) plus the attacker's status and
 *   system handlers. The miss fire uses the point-PARAMETERIZED `gatherHandlers`/
 *   `gatherPilotHandlers` siblings and interleaves BOTH sides — attacker weapon, attacker pilot,
 *   TARGET status, TARGET pilot, attacker system, target system — because a "when an attack misses
 *   YOU" reaction is defender-owned. That hand-composed interleave is itself an order boundary;
 *   each function's own comments carry the full account.
 * - **The event payload.** The hit fire sets `crit` off the settled crit flag; the miss fire never
 *   sets it (a miss is never a crit, so the `crit ⇒ hit` invariant holds trivially).
 *
 * Both stages RETURN their `steps`, `warnings` and `consumedResourceCaps` rather than pushing onto
 * `resolveSingleTarget`'s accumulators — the same purity discipline
 * {@link import("./attackModifiers").foldAttackModifiers} and
 * {@link import("./damageApply").applyHitDamage} follow. Each function's pushes are one
 * contiguous run with nothing else touching an accumulator in between, so splicing once at the
 * seam, in the same order the inline code pushed, is byte-identical. `consumedResourceCaps` stays
 * DECLARED in `resolveSingleTarget` (the S3 modifier fold appends to it far earlier); these two
 * stages only contribute entries.
 *
 * A stage whose gate is false returns empty arrays rather than a sentinel — a miss fires nothing
 * on the hit side and vice versa, and splicing three empty arrays is a no-op.
 *
 * **Both of this module's exits DEFAULT their recipient to the ATTACKER** when the caught signal
 * names nobody — the opposite actor from {@link import("./damageApply").applyHitDamage}'s three,
 * which fall back to the target, and the same actor as the attack outcome's raise in `attack.ts`. Every prompt raised here belongs to the acting
 * actor: an unanswered same-actor `choose` inside a fired clause (Custom Paint Job &c.). A
 * cross-actor reaction signal carries its own recipient and is forwarded verbatim. Neither the
 * differential corpus nor `bun test packages/rules` protects a flipped fallback actor (measured —
 * see the tracker's Gotchas), so the actor on those two lines is checked by reading, not by a gate.
 */

import type { AttackVerb, Cell, Combatant, DamageType, EncounterState, ResolvedStep, WeaponProfile } from "@lancer-vtt/domain";
import { weaponInstanceKey } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import { scratchOf } from "../events/loop";
import {
  NeedsDecisionSignal,
  combatantEffectIds,
  fireTrigger,
  gatherHandlers,
  gatherPilotHandlers,
  gatherStatusHandlers,
  gatherSystemHandlers,
  promptingChoices,
  recordedChoices,
  seedHandlers,
  seedPilotHandlers,
  staticHandlers,
  type LoadedOverlay,
  type ForcedAttackRequest,
  type MovePath,
  type ResolutionLedger,
} from "../effects";
import { attackHandlerId } from "./weapons";
import { interactiveFire, type EffectsConfig, type NeedsDecision } from "./types";

/** What {@link fireHitTriggers} contributes back to `resolveSingleTarget`'s accumulators. */
export type HitTriggerFire = {
  /** The fired clauses' grounded steps, spliced onto the resolution's `steps` at the seam. */
  steps: ResolvedStep[];
  /** The fired clauses' warnings, spliced onto the resolution's `warnings` at the seam. */
  warnings: string[];
  /** `ll0-dsl-primitives-2` Phase E: caps consumed by a fired hit/crit triggered clause. */
  consumedResourceCaps: { carrier: string; key: string }[];
  /** The walk a fired on-hit clause made (Puppet System's), for `Resolved.movePath`. */
  movePath?: MovePath;
  /** Attacks a fired on-hit clause queued (the Annihilator's secondaries), for the referee to resolve. */
  forcedAttacks: ForcedAttackRequest[];
};

/** What {@link fireMissTriggers} contributes back to `resolveSingleTarget`'s accumulators. */
export type MissTriggerFire = {
  /** The fired clauses' grounded steps, spliced onto the resolution's `steps` at the seam. */
  steps: ResolvedStep[];
  /** The fired clauses' warnings, spliced onto the resolution's `warnings` at the seam. */
  warnings: string[];
  /** Caps consumed by a fired on_miss triggered clause — same ledger as the hit fire's. */
  consumedResourceCaps: { carrier: string; key: string }[];
};

/** Args for {@link fireHitTriggers} (max-params-3 discipline, `CODE_STYLE.md`). */
export type FireHitTriggersArgs = {
  /** How many times heat the fired clauses add to `target` is halved (`HitDamageApplication.targetHeatHalvings`). */
  heatHalvings?: number;
  /** The target's accepted reaction resists this attack (`HitDamageApplication.targetReactionResisted`). */
  reactionResisted?: boolean;
  /** The Armor the hit's weapon damage left unused against `target` (`armorLeftAfterHit`): `FireContext.attackArmor`. */
  armorLeft: number;
  state: EncounterState;
  attacker: Combatant;
  target: Combatant;
  intent: RequestAttack;
  /** The SELECTED firing profile — its `tags` ride the gather, its instance key rides the event. */
  weapon: WeaponProfile;
  /** S2's BASE weapon id (the overlay-entry key) — the gather's fallback id. */
  baseWeaponId: string;
  /** The entity overlay S1 resolved. `undefined` ⇒ this stage does nothing at all. */
  overlay: LoadedOverlay | undefined;
  /** The area template center (area-weapons Phase 4) — `undefined` for a single-target attack. */
  areaSite: Cell | undefined;
  /**
   * **Is this resolution one target of an attack that targets more than one character?** —
   * `resolveSingleTarget`'s own `sharedDamage !== undefined`, the area fan-out's marker.
   * Threaded onto the fire context so a fired `extra_damage` flagged as RAW BONUS DAMAGE halves
   * (Core p.67/p.78). Distinct from {@link areaSite}, which says only where a template centered.
   */
  areaAttack: boolean;
  /**
   * **How many characters this attack targets** — `resolveSingleTarget`'s own count (the area
   * fan-out's settled `targetIds.length`, post-LoS-exclusion, threaded down per sub-resolution;
   * `1` on the single-target spine). Threaded onto the fire context so the `{TARGET_COUNT}`
   * magnitude binding resolves and a `match.targetCount` gate reads the same number. The SCALAR
   * beside {@link areaAttack}'s boolean, not a replacement for it: a one-target Blast is
   * `areaAttack: true` with `targetCount: 1`.
   */
  targetCount: number;
  /** The resolution's fact ledger, so a fired rider's `condition` reads the same `chose` facts. */
  ledger: ResolutionLedger;
  /** The authority's recording dice source — a fired `force_save` draws from it. */
  dice: DiceSource;
  /** The resolution's interactivity config — spread onto the fire via `interactiveFire`. */
  effects: EffectsConfig | undefined;
  /** S7's settled hit flag — the stage's own gate. */
  isHit: boolean;
  /** S7's settled crit flag, discriminating a crit-scoped clause at fire time. */
  isCrit: boolean;
  /** S7's raw d20 face, for the event's `natural20` predicate. */
  rawD20: number;
  rangedAttack: boolean;
  techAttack: boolean;
  weaponType: string | undefined;
  mount: string | undefined;
  firstAttackThisTurn: boolean;
  /** S2's attack verb — what a verb-scoped trigger matches against. */
  attackVerb: AttackVerb;
  /**
   * S2.5's settled cover degree ({@link import("./attackModifiers").foldAttackCover}'s
   * `degree`) — the attack-family `cover` event fact, so a resolved-phase `triggered` clause
   * matches on the SAME fact the modifier folds do. `"none"` is a real answer (a melee/tech/
   * Seeking attack skips the fold and is not in cover), never an absence.
   */
  cover: "none" | "soft" | "hard";
  /** The statuses this attack consumes (`settleConsumeChoice`) — the `match.consumes` event fact. */
  consumes: string[];
  /** The named reaction this attack spends (`reactionAttackName`) — the `match.reaction` event fact. */
  reaction: string | undefined;
  /** The type an attacker-side modifier gives this attack's bonus damage (Walking Armory's HELLFIRE), onto the fire context. */
  bonusDamageType: DamageType | undefined;
};

/** Args for {@link fireMissTriggers} (max-params-3 discipline, `CODE_STYLE.md`). */
export type FireMissTriggersArgs = {
  state: EncounterState;
  attacker: Combatant;
  target: Combatant;
  intent: RequestAttack;
  /** The SELECTED firing profile — its `tags` ride the gather, its instance key rides the event. */
  weapon: WeaponProfile;
  /** S2's BASE weapon id (the overlay-entry key) — the gather's fallback id. */
  baseWeaponId: string;
  /** The entity overlay S1 resolved. `undefined` ⇒ this stage does nothing at all. */
  overlay: LoadedOverlay | undefined;
  /** The area template center (area-weapons Phase 4) — `undefined` for a single-target attack. */
  areaSite: Cell | undefined;
  /**
   * **Is this resolution one target of an attack that targets more than one character?** — the
   * same `sharedDamage !== undefined` fact {@link FireHitTriggersArgs.areaAttack} carries, for
   * the miss side. Written out here rather than shared: this module's doc forbids converging the
   * two fires, and that includes their arg types.
   */
  areaAttack: boolean;
  /**
   * **How many characters this attack targets** — the same count {@link
   * FireHitTriggersArgs.targetCount} carries, for the miss side. Written out here rather than
   * shared: this module's doc forbids converging the two fires, and that includes their arg
   * types.
   */
  targetCount: number;
  /** The resolution's fact ledger, so a fired rider's `condition` reads the same `chose` facts. */
  ledger: ResolutionLedger;
  /** The authority's recording dice source — a fired `force_save` draws from it. */
  dice: DiceSource;
  /** The resolution's interactivity config — spread onto the fire via `interactiveFire`. */
  effects: EffectsConfig | undefined;
  /** S7's settled hit flag — the stage's own gate, which it reads INVERTED. */
  isHit: boolean;
  /** S7's raw d20 face, for the event's `natural20` predicate. */
  rawD20: number;
  rangedAttack: boolean;
  techAttack: boolean;
  weaponType: string | undefined;
  mount: string | undefined;
  firstAttackThisTurn: boolean;
  /** S2's attack verb — what a verb-scoped trigger matches against. */
  attackVerb: AttackVerb;
  /**
   * S2.5's settled cover degree ({@link import("./attackModifiers").foldAttackCover}'s
   * `degree`) — the attack-family `cover` event fact, so a resolved-phase `triggered` clause
   * matches on the SAME fact the modifier folds do. `"none"` is a real answer (a melee/tech/
   * Seeking attack skips the fold and is not in cover), never an absence.
   */
  cover: "none" | "soft" | "hard";
  /** The statuses this attack consumes (`settleConsumeChoice`) — the `match.consumes` event fact. */
  consumes: string[];
  /** The named reaction this attack spends (`reactionAttackName`) — the `match.reaction` event fact. */
  reaction: string | undefined;
};

/**
 * **S11 — fire the on_hit trigger bus (D8), the Concussion Missiles path.** After a hit, gather
 * the firing weapon's triggered handlers off the overlay, interpret them (force_save → Hull →
 * on_fail add_status Impaired), and return the emitted grounded steps for the caller to splice in.
 * The atoms (control flow) vanish; only the save record + the branch's grounded steps remain (the
 * recipe→record bridge). A miss fires nothing.
 *
 * **Never unified with {@link fireMissTriggers}** — see this module's own doc for why.
 */
export function fireHitTriggers(args: FireHitTriggersArgs): HitTriggerFire | NeedsDecision {
  const { state, attacker, target, intent, weapon, baseWeaponId, overlay, areaSite } = args;
  const { areaAttack, targetCount, ledger, dice, effects, isHit, isCrit, rawD20 } = args;
  const { rangedAttack, techAttack, weaponType, mount, firstAttackThisTurn, attackVerb, cover, consumes, reaction, bonusDamageType } = args;

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  const consumedResourceCaps: { carrier: string; key: string }[] = [];
  const forcedAttacks: ForcedAttackRequest[] = [];
  let movePath: MovePath | undefined;

  if (isHit && overlay) {
    // The weapon (and its bound tags) supplies the triggered handlers; `seedHandlers`
    // gathers BOTH on_hit and on_crit, and the bus fires the point we ask for. A hit
    // fires on_hit; a crit additionally fires on_crit (a crit IS a hit in Lancer, so
    // both ride — Power Knuckles' on_crit Hull→Prone fires alongside any on_hit rider).
    // Gather off the **base** weapon id (the overlay-entry key) with the selected
    // profile's tags — a multi-profile weapon's handlers ride the parent, not the tier.
    // A6 **tech attack** (INVADE): the action id is the intent's named "weapon" (the
    // universal `act_invade` overlay entry — a tech action any mech can take, NOT a
    // frozen loadout weapon, so the selected-weapon id would be the fallback). Gather off
    // `intent.weapon` directly for a tech attack so the invasion menu (2 heat + FRAGMENT
    // SIGNAL) fires; an ordinary attack keeps gathering off its frozen weapon.
    // A6 tech attack (INVADE) AND the melee action attack (Ram) gather their on-hit handlers
    // off the **action id** (`intent.weapon`), not a frozen loadout weapon. For Ram `baseWeaponId`
    // already IS the action id (the synthetic profile keys on it), so this is explicit, not new
    // behavior; a normal weapon attack keeps gathering off its frozen weapon.
    // `system-granted-tech-attacks` D8: `attackHandlerId` — the single derivation the attack
    // family's four fire sites all now share, so they can't drift apart (rot-check §2/§3).
    const handlerId = attackHandlerId(intent, baseWeaponId);
    const handlerWeapon = { id: handlerId, ...(weapon.tags ? { tags: weapon.tags } : {}) };
    // pilot-combat-effects Phase 1: the attacker's weapon-borne handlers PLUS its frozen
    // pilot effects' triggered handlers (a talent's on-hit rider / reaction, a core bonus's
    // trigger) — merged into ONE handler list so they fire through the same trigger bus (D8).
    //
    // `trigger-event-families` Phase 2 A2: `seedHandlers`/`seedPilotHandlers` used to be
    // hardcoded to gather BOTH `on_hit`+`on_crit` points in one call; they now gather the
    // whole `"attack"` family (a single call each — the point-doubling collapses with the
    // point→family gather-time coarsening). `gatherSystemHandlers` mirrors that with ONE
    // `family: "attack"` call instead of its own former on_hit/on_crit pair. The unified
    // fire below (ONE trigger-bus call for the whole family) is what actually discriminates
    // hit vs crit vs declared vs miss, via each clause's own `match` — see that call's own
    // comment.
    // `third-party-reactions` Phase 1: exclude `optional: true` clauses — an OFFERED reaction
    // (`TriggeredEffect.optional`'s own doc) must never auto-fire through the unprompted
    // production bus. Without this, a system-borne to-hit reaction clause (Turret Attack) would
    // double-apply whenever ITS OWN carrier (a third party normally) happens to be the attacker
    // of some OTHER, unrelated resolution — `toHitReactionRegistry.ts`'s header doc traces the
    // hazard in full. No shipped "attack"-family clause is `optional: true` today, so this is a
    // pure safety net (behavior-identical for every existing carrier).
    //
    // **The attacker's STATUS handlers are gathered here** (`ad-hoc-gm-rulings` 2.1), restoring
    // parity with the declared-phase gather in {@link import("./attack").fireAttackDeclared}. They
    // were absent for the whole life of this block — undocumented history rather than a stated
    // rule — and the consequence was silent and total: any `triggered`/`attack` clause carried by
    // a status and matched on `hit`/`crit` schema-validated, linted clean, and never fired. Phase
    // 1 hit exactly that needing a GM-granted bonus-damage ruling, and refused the facet rather
    // than ship a clause that does nothing.
    //
    // **The corpus audit this widening required, recorded so it is re-checkable rather than
    // re-argued** (measured 2026-08-13 over every sidecar overlay entry in `packs`): 34 attack-family
    // triggered clauses ship in total, and exactly ONE of them is carried by a status —
    // `Exemplar's Mark`. That one cannot fire here twice over: its match is `hit: false` (never
    // true in this block) and it is `optional: true` (stripped by the filter below). So the
    // widening changes the behaviour of **zero** shipped entries; it only makes the previously
    // unreachable shape reachable. Re-run that audit before assuming it still holds — a new
    // authored status with an `on_hit` clause would start firing here, which is the intent, but
    // it should be a decision rather than a surprise.
    // A weapon's own secondary attack (the Annihilator's) does not fire the weapon's clauses again.
    const secondary = effects?.forced?.secondary === true;
    const handlers = [
      ...(secondary ? [] : seedHandlers({ state, attackerId: attacker.id, weapon: handlerWeapon, overlay })),
      ...seedPilotHandlers({ carrierId: attacker.id, pilotEffectIds: combatantEffectIds(attacker), overlay }),
      ...gatherStatusHandlers(scratchOf(ledger.loop, state), attacker.id, overlay).filter((h) => h.effect.on === "attack"),
      ...gatherSystemHandlers({ state, carrierId: attacker.id, overlay, family: "attack" }),
    ].filter((h) => h.effect.optional !== true);
    if (handlers.length > 0) {
      const fireCtx = {
        state,
        primaryTarget: target.id,
        attacker: attacker.id,
        dice,
        // area-weapons Phase 4: the area template center, so a Blast/Burst-Knockback rider's
        // `forced_move away_from: "site"` pushes each target radially outward from the blast center.
        // `undefined` for a single-target attack (no site) → `away_from: "site"` records a no-op.
        ...(areaSite !== undefined ? { site: areaSite } : {}),
        // `area-bonus-damage-halving` Phase 1: the area-mode fact, so an on-hit rider flagged as
        // RAW BONUS DAMAGE halves on an attack that targets more than one character (Core p.67,
        // restated p.78). This is the fire site that matters — every genuine bonus-damage atom
        // in the shipped corpus that an attack can reach is an on-hit/on-crit rider.
        areaAttack,
        // A secondary attack "can't deal bonus damage" (the Annihilator's).
        ...(secondary ? { noBonusDamage: true } : {}),
        // HELLFIRE: the attack's bonus damage takes this type.
        ...(bonusDamageType !== undefined ? { bonusDamageType } : {}),
        // A Brace (or Covering Fire's half) halves the heat these clauses add to the target.
        ...(args.heatHalvings !== undefined ? { heatHalvings: { target: target.id, times: args.heatHalvings } } : {}),
        // The hit's recorded damage, so an `extra_damage` lands on the target as the hit left it (BC-016).
        // A Brace halves the damage these clauses deal to the target, as it halves the weapon's.
        ...(args.reactionResisted === true ? { reactionResisted: { target: target.id } } : {}),
        // The Armor left for these clauses' damage to the target: RAW takes it once off the attack's total (BC-019).
        attackArmor: { target: target.id, left: args.armorLeft },
        // A `forced_attack` an on-hit clause queues (the Annihilator's secondaries) — resolved by the referee.
        forcedAttacks,
        // The area fan-out's settled TARGET COUNT — the `{TARGET_COUNT}` magnitude binding's
        // source, and the `match.targetCount` event fact. The scalar beside `areaAttack`'s
        // boolean: a one-target Blast is `areaAttack: true` with `targetCount: 1`.
        targetCount,
        // The choice answerer for a `choose` atom an on-hit/on-crit effect offers
        // (Custom Paint Job's branch) — built from the intent's `choices` map (D4).
        // Interactive mode (step 4) prompts for an unanswered choice; otherwise the
        // interpreter takes the first option (the faithful default).
        choices: effects?.interactive ? promptingChoices(intent.choices) : recordedChoices(intent.choices),
        // The save DC defaults to the **attacker's** frozen `saveTarget` (Lancer's
        // save target, `10 + Grit`/`10 + Tier`; effects-engine E2, `decisions/0004-*`).
        // The defender rolls `d20 + saveBonusFor(defender, atom.stat)` against it (in the
        // interpreter) — the HASE axis the atom names, `decisions/0163`. A
        // `force_save` atom may still override with its own explicit `dc` for an item
        // that states one. The fallback `10` covers a pre-E2 frozen base with no
        // `saveTarget` (never a crash).
        defaultSaveDc: attacker.base.saveTarget ?? 10,
        // shutdown-bootup-selfdestruct decision 5: a TECH attack's on-hit effect (INVADE's
        // FRAGMENT SIGNAL) stamps `cause: "tech"` on every status it lands, so Shut Down can
        // later end it by provenance. An ordinary weapon's on-hit rider (Concussion Missiles)
        // is NOT a tech attack — `intent.tech` is falsy there, so this stays undefined.
        ...(intent.tech ? { statusCause: "tech" as const } : {}),
        // status-catalog-completion P1.2: thread the overlay so an on-hit `force_save`
        // (Concussion Missiles' HULL save) folds the actor's own Impaired/Bolster.
        overlay,
        // `trigger-event-families` Phase 1: the typed attack-family event payload — the SAME
        // facts the damage roll's replacements thread into `attackPredicateContext` ({@link
        // import("./attackModifiers").damageRollReplacements}), now
        // also reaching a `triggered` on_hit/on_crit clause's own `condition` (stormbringer's
        // Prone rider, centimane's on-crit debuff, t_brutal:1's "natural 20 AND crit" gate).
        // `hit`/`crit` are new (nothing read them as flat fields pre-collapse): this block only
        // ever fires when `isHit` is true, and `isCrit` is already resolved by this point.
        event: {
          family: "attack" as const,
          // Phase 2 A1: `phase: "resolved"` (new field, unread by any predicate/match yet).
          phase: "resolved" as const,
          hit: isHit,
          crit: isCrit,
          rawD20,
          natural20: rawD20 === 20,
          ranged: rangedAttack,
          tech: techAttack,
          weaponType,
          mount,
          firstAttackThisTurn,
          // `ll0-executioner-constrained-followup-attack` Phase 1: the resolving weapon's
          // instance key, so an on_hit `reserve_followup` rider (Executioner's Backswing Cut)
          // can pin its reservation to "the SAME weapon" that scored this hit.
          weaponInstance: weaponInstanceKey(weapon),
          // `system-granted-tech-attacks` D8: the composite/action id this same block gathered
          // handlers off (`handlerId`, above) — now fed onto the event so `AttackMatch.actionId`
          // can discriminate a live resolution, not just a hand-built test fixture.
          actionId: handlerId,
          // The attack verb (`ad-hoc-gm-rulings` 2.4) — the SAME `attackVerb` {@link
          // import("./attackFacts").deriveAttackFacts} settled at S2 and the modifier fold scopes
          // on, so a verb-scoped trigger and a verb-scoped modifier cannot disagree.
          verb: attackVerb,
          // `npc-features-fielded-roster` Phase 8.1: the SAME cover degree S2.5's fold
          // ({@link import("./attackModifiers").foldAttackCover}) handed the to-hit math and
          // the modifier folds, so `match: { family: "attack", cover: "none" }` reads one
          // answer whether it is authored on a `modifier` or on a resolved `triggered` clause.
          cover,
          // The settled fan-out size, so `match: { targetCount: { ">": 1 } }` gates on the SAME
          // number a `{ targetCount: "beyond_first" }` magnitude in the same clause scales by.
          targetCount,
          // The wielder's pre-roll consume answer, so "an attack that consumes Lock On" gates on it.
          consumes,
          // The reaction this attack spends, so "the attack reaction granted by that talent" gates on it.
          ...(reaction !== undefined ? { reaction } : {}),
        },
        // `LL0 DSL Primitives V`, P1: the fact ledger, so an on_hit/on_crit rider's own
        // `condition` can read the SAME `chose` fact the pre-roll modifier fold
        // ({@link import("./attackModifiers").foldAttackModifiers}) did (t_walking_armory:1's
        // Knockback/Arcing riders, gated on the same ammo pick).
        ledger,
        // `ll0-dsl-primitives-6` P1, gap (b3): thread the recorded reaction-direction answer +
        // interactive flag onto the on_hit/on_crit fire point too, mirroring {@link
        // fireMissTriggers} EXACTLY (`intent.reactionToward` → `ctx.toward`, `effects?.interactive`
        // → `ctx.interactive`) — an on_hit-fired `move_self_toward_target{toward:"chosen"}` rider
        // (the hacker's attacker-directed push) needs the SAME halt/resume the on-miss reaction
        // already gets; previously only the on_miss `fireCtx` threaded these two fields, so an
        // on_hit rider's direction choice would silently no-op (a null-position `forced_move`)
        // instead of prompting. `RequestAttack.reactionToward` is a generic mid-resolution
        // direction answer, not on-miss-specific (see its own doc) — reusing it here is not a
        // new wire field, just a second reader.
        ...(intent.reactionToward !== undefined ? { toward: intent.reactionToward as Cell } : {}),
        ...interactiveFire(effects),
      };
      try {
        // `trigger-event-families` Phase 2 A2 — the on_hit/on_crit DISSOLVE (0112 §2): was
        // TWO fires (an unconditional on_hit fire, then a SECOND on_crit fire gated on
        // `isCrit`, both against the SAME gathered handler list) — now ONE fire
        // against the `"attack"` family. A hit-only clause (`match: { hit: true }`) and a
        // crit-only clause (`match: { crit: true }`) both live in `handlers` and both get
        // sorted into the SAME generation-order pass; `fireTrigger`'s own `match` step is what
        // decides which actually fire (`fireCtx.event.hit`/`.crit`, set above). **This changes
        // emitted step order for a carrier with BOTH a hit- and a crit-scoped clause**: the OLD
        // two-fire shape emitted every hit-clause (sorted) THEN every crit-clause (sorted); the
        // NEW one-fire shape interleaves hit- and crit-clauses TOGETHER by initiative/gather-
        // order/priority — see `carrierVectorReach.pin.test.ts`/`firedTriggerPoints.pin.test.ts`
        // for the re-derived pins this reorder required. `isCrit` no longer gates a second call
        // at all — `crit ⇒ hit` is already true on `fireCtx.event`, so a crit-only clause's
        // `match: { crit: true }` naturally fires on THIS one pass exactly when `isCrit`, and a
        // hit-only clause fires whether or not it's also a crit (identical net behavior).
        const fired = fireTrigger("attack", staticHandlers(handlers), fireCtx);
        steps.push(...fired.steps);
        warnings.push(...fired.warnings);
        // `ll0-dsl-primitives-2` Phase E: caps consumed by a fired hit/crit triggered clause.
        consumedResourceCaps.push(...fired.consumedCaps);
        movePath = fired.movePath;
      } catch (sig) {
        // An unanswered on-hit `choose` in interactive mode (step 4): round-trip a
        // prompt to the attacker (iterate-pure — the re-submitted intent re-runs this).
        if (sig instanceof NeedsDecisionSignal) {
          return {
            // `who` defaults to the acting actor (the same-actor `choose` prompt — Custom Paint
            // Job &c.); a cross-actor reaction signal would carry its own `who` (reactive-defenses).
            kind: "needs_decision",
            who: sig.who ?? attacker.id,
            promptId: sig.promptId,
            prompt: sig.prompt,
            options: sig.options,
            answerKind: sig.answerKind,
          };
        }
        throw sig;
      }
    }
  }

  return { steps, warnings, consumedResourceCaps, forcedAttacks, ...(movePath !== undefined ? { movePath } : {}) };
}

/**
 * **S12 — fire the on_miss trigger bus (`decisions/0085`)**, the dormant-trigger dishonesty's
 * on_miss half (`t_ace:1`'s `on_miss_trigger_fires` demand).
 *
 * **Deliberately a SEPARATE function from {@link fireHitTriggers}, not a shared refactor of it**
 * — `attack.ts`'s `resolve.a4.test.ts` &c. pin EXACT step arrays for the hit path, and re-deriving
 * `handlers`/`fireCtx` once for both branches risks reordering/renaming something those pins would
 * silently swallow (mirrors `attack.ts`'s own `ordinalIncrement`/`resourceCapConsumeSteps`
 * precedent for "duplicate rather than risk the pinned hit path"). Same attacker-centric weapon +
 * pilot-effect gather and the same FireContext SHAPE as the hit fire — only the gate flips
 * (`!isHit` instead of `isHit`), the gather widens to the defender's side, and there is no on_crit
 * sibling (a miss is never a crit). The attacker-side gather is scoped deliberately, mirroring the
 * hit fire — a DEFENDER-owned "when an attack misses YOU" reaction (t_ace:1's Ace Pilot demand,
 * its OTHER two demands) needed its own gather-widening, added in P2 below; this wires the bus
 * honestly for the attacker side and reaches the defender's status/pilot/system carriers, but not
 * yet every plausible on_miss author.
 */
export function fireMissTriggers(args: FireMissTriggersArgs): MissTriggerFire | NeedsDecision {
  const { state, attacker, target, intent, weapon, baseWeaponId, overlay, areaSite } = args;
  const { areaAttack, targetCount, ledger, dice, effects, isHit, rawD20 } = args;
  const { rangedAttack, techAttack, weaponType, mount, firstAttackThisTurn, attackVerb, cover, consumes, reaction } = args;

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  const consumedResourceCaps: { carrier: string; key: string }[] = [];

  if (!isHit && overlay) {
    // `system-granted-tech-attacks` D8: `attackHandlerId` — same single derivation as
    // {@link fireHitTriggers} and {@link import("./attack").fireAttackDeclared} (rot-check §2/§3).
    const handlerId = attackHandlerId(intent, baseWeaponId);
    const handlerWeapon = { id: handlerId, ...(weapon.tags ? { tags: weapon.tags } : {}) };
    // NOTE: `seedHandlers`/`seedPilotHandlers` ({@link fireHitTriggers}'s gather) are
    // HARDCODED to on_hit/on_crit at the GATHER layer, not just the fire layer — reusing
    // them here would silently find zero on_miss handlers ever. `gatherHandlers`/
    // `gatherPilotHandlers` are the point-PARAMETERIZED siblings
    // {@link import("./attack").fireAttackDeclared} already uses for `on_attack_declared`;
    // same shape, `point: "on_miss"`.
    // LL0 DSL Primitives III, P2 (#8): widen the gather to ALSO include the DEFENDER's own
    // status- + pilot-effect-borne on_miss handlers — t_ace:1's Acrobatics reaction ("any
    // time an attack misses YOU, you may fly…") is DEFENDER-side, not attacker-side, and P1's
    // gather above only ever reached the ATTACKER's weapon/pilot handlers. Mirrors
    // {@link import("./attack").fireAttackDeclared}'s own attacker-side `gatherStatusHandlers`
    // precedent, sourced off `target` instead of `attacker` —
    // `gatherStatusHandlers`/`gatherPilotHandlers`
    // both stamp `source: target.id` for a target-owned handler, so the fired effect's `self`
    // resolves to the DEFENDER (a self-directed "you may fly" reads correctly), while
    // `fireCtx.attacker`/`primaryTarget` below stay the real attacker/target pair (an
    // attacker-facing predicate on the SAME clause, e.g. `attacker_is`, still resolves right).
    // No weapon-borne gather on the defender side — RAW's reaction isn't carried by a weapon.
    // Order-boundary (Phase 2.2, `effects-gather-generalization`): hand-composed, NOT
    // `gatherHandlersAt` — this interleaves ATTACKER and TARGET sides (weapon(atk), pilot(atk),
    // status(tgt), pilot(tgt), system(atk), system(tgt)), not one carrier's canonical
    // status → pilot → system order. Two sequential `gatherHandlersAt` calls (attacker then
    // target) would produce a different interleaving — observable in replay/pinned-step tests —
    // so this stays hand-composed.
    // `third-party-reactions` Phase 1: exclude `optional: true` clauses here too — see
    // {@link fireHitTriggers}'s identical comment. This one matters even more for that project's
    // OWN Phase 2 (Valiant Aid): that clause lives on the TARGET's own "Exemplar's Mark" status
    // and gathers `match: { hit: false }`, i.e. the SAME `gatherStatusHandlers(state, target.id,
    // overlay)` line just above ALSO reaches it directly (not just a coincidental cross-
    // resolution collision like the turret's) — so without this filter, Phase 2's miss-side
    // window would double-fire on every single miss it's eligible for.
    const handlers = [
      ...gatherHandlers({ state, attackerId: attacker.id, weapon: handlerWeapon, overlay, family: "attack" }),
      ...gatherPilotHandlers({ carrierId: attacker.id, pilotEffectIds: combatantEffectIds(attacker), overlay, family: "attack" }),
      ...gatherStatusHandlers(scratchOf(ledger.loop, state), target.id, overlay).filter((h) => h.effect.on === "attack"),
      ...gatherPilotHandlers({ carrierId: target.id, pilotEffectIds: combatantEffectIds(target), overlay, family: "attack" }),
      // LL0 DSL Primitives IV, P1(a): BOTH sides' frozen equipped-system handlers, mirroring
      // this block's own attacker+target pilot-handler widening (P2 of primitives-III) — a
      // system-carried on_miss reaction (attacker- or defender-owned) is now reachable too.
      ...gatherSystemHandlers({ state, carrierId: attacker.id, overlay, family: "attack" }),
      ...gatherSystemHandlers({ state, carrierId: target.id, overlay, family: "attack" }),
    ].filter((h) => h.effect.optional !== true);
    if (handlers.length > 0) {
      const fireCtx = {
        state,
        primaryTarget: target.id,
        attacker: attacker.id,
        dice,
        ...(areaSite !== undefined ? { site: areaSite } : {}),
        // `area-bonus-damage-halving` Phase 1: the area-mode fact, written out here rather than
        // shared with {@link fireHitTriggers} (this module's doc forbids converging the two).
        // A miss deals a BLAST target nothing at all — a Blast rolls a separate attack per
        // caught target and there is no partial damage on a miss — so nothing an on_miss clause
        // can author is bonus damage today. The field rides anyway, for shape parity with the
        // hit fire and so a future RELIABLE-adjacent on_miss rider can't silently read
        // `undefined` where the hit path reads a real answer.
        areaAttack,
        // The same settled TARGET COUNT the hit fire threads (see {@link fireHitTriggers}),
        // written out here rather than shared — this module's doc forbids converging the two.
        targetCount,
        choices: effects?.interactive ? promptingChoices(intent.choices) : recordedChoices(intent.choices),
        defaultSaveDc: attacker.base.saveTarget ?? 10,
        ...(intent.tech ? { statusCause: "tech" as const } : {}),
        overlay,
        // `trigger-event-families` Phase 1: the typed attack-family event payload — this
        // block only ever fires when `isHit` is false (a miss is never a crit, so `crit`
        // stays unset — the invariant `crit ⇒ hit` holds trivially).
        event: {
          family: "attack" as const,
          // Phase 2 A1: `phase: "resolved"` (new field, unread by any predicate/match yet).
          phase: "resolved" as const,
          hit: false,
          rawD20,
          natural20: rawD20 === 20,
          ranged: rangedAttack,
          tech: techAttack,
          weaponType,
          mount,
          firstAttackThisTurn,
          // `ll0-executioner-constrained-followup-attack` Phase 1: the resolving weapon's
          // instance key on the resolved-phase payload too (shape-consistent with
          // {@link fireHitTriggers}) — no on_miss reserve_followup carrier exists, but the
          // resolved AttackEvent honestly carries which weapon instance resolved, hit or miss.
          weaponInstance: weaponInstanceKey(weapon),
          // `system-granted-tech-attacks` D8: same as {@link fireHitTriggers}.
          actionId: handlerId,
          // The attack verb (`ad-hoc-gm-rulings` 2.4) — the SAME `attackVerb` {@link
          // import("./attackFacts").deriveAttackFacts} settled at S2 and the modifier fold scopes
          // on, so a verb-scoped trigger and a verb-scoped modifier cannot disagree.
          verb: attackVerb,
          // `npc-features-fielded-roster` Phase 8.1: the SAME cover degree S2.5's fold
          // ({@link import("./attackModifiers").foldAttackCover}) handed the to-hit math and
          // the modifier folds, so `match: { family: "attack", cover: "none" }` reads one
          // answer whether it is authored on a `modifier` or on a resolved `triggered` clause.
          cover,
          // The settled fan-out size, so `match: { targetCount: { ">": 1 } }` gates on the SAME
          // number a `{ targetCount: "beyond_first" }` magnitude in the same clause scales by.
          targetCount,
          // The wielder's pre-roll consume answer, so "an attack that consumes Lock On" gates on it.
          consumes,
          // The reaction this attack spends, so "the attack reaction granted by that talent" gates on it.
          ...(reaction !== undefined ? { reaction } : {}),
        },
        // `LL0 DSL Primitives V`, P1: the fact ledger (see {@link fireHitTriggers}).
        ledger,
        // `fire-context-map-click` Phase 1: thread the recorded reaction-direction answer (a
        // mid-resolution spatial decision, distinct from `intent.toward`'s pre-declared
        // area-template aim — see `RequestAttack.reactionToward`'s own doc for why) + whether
        // this firing is the server's live interactive round-trip, so a defender-owned
        // `move_self_toward_target{toward:"chosen"}` reaction (Ace's Acrobatics, `t_ace:1` — RAW's
        // own name; this comment previously said "Hair Trigger", which is not a `t_ace` rank) can
        // halt with a spatial `needs_decision` on the first pass and read the answer on the re-run.
        ...(intent.reactionToward !== undefined ? { toward: intent.reactionToward as Cell } : {}),
        ...interactiveFire(effects),
      };
      try {
        // `trigger-event-families` Phase 2 A2: `on_miss` → `on:"attack"`, `match:{hit:false}` —
        // this stays its OWN separate trigger-bus call (a distinct function, its own wider
        // attacker+target interleave gather, its own order-boundary comment above) — it is NOT
        // folded into the on_hit/on_crit dissolve in {@link fireHitTriggers} (that unification is
        // scoped to hit vs crit only; `on_miss` was already a separate block pre-A2 and remains
        // separate).
        const firedMiss = fireTrigger("attack", staticHandlers(handlers), fireCtx);
        steps.push(...firedMiss.steps);
        warnings.push(...firedMiss.warnings);
        consumedResourceCaps.push(...firedMiss.consumedCaps);
      } catch (sig) {
        if (sig instanceof NeedsDecisionSignal) {
          return {
            kind: "needs_decision",
            who: sig.who ?? attacker.id,
            promptId: sig.promptId,
            prompt: sig.prompt,
            options: sig.options,
            answerKind: sig.answerKind,
          };
        }
        throw sig;
      }
    }
  }

  return { steps, warnings, consumedResourceCaps };
}
