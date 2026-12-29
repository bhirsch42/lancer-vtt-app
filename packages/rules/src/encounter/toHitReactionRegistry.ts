/**
 * **The attack outcome's listeners** (`event-engine-to-hit` Phase 3, `decisions/0212`): the
 * reactions an attack's hit or miss offers, compiled as listeners on its `attack_outcome` event.
 * This was the to-hit interception window; its offers keep their compilers, gates and prompt ids.
 *
 *   - {@link outcomeReplacements}: rewrite the outcome before it lands (Core p.95, p.286, p.290 —
 *     each acts "before" the attack counts). The target's own hit-side reactions (Hunker Down's
 *     Resistance, Barrel Roll's miss, off its pilot effects and NPC features), then Valiant Aid (off
 *     the target's Exemplar's Mark, asked of the Exemplar, then the attacker).
 *   - {@link outcomeReactions}: triggers on the landed outcome, after the attack's own consequences
 *     (Core p.61). Ace's Acrobatics (the missed target's own), Turret Attack (an allied deployer's)
 *     and the bystanders (`ll1-granted-reactions` S1), in the F2a order.
 *
 * **No backend change is needed for a new offer.** `NeedsDecisionSignal.who` carries a third-party
 * decider, and the backend's `isReactionPromptId`/`reactionDefenderId` (`reactionRegistry.ts`)
 * recognize a compiled offer by its **shape** (`<offerId>:<deciderId>`, offerId ending
 * `#<digits>`), not a fixed id list.
 *
 * **Per-target namespacing.** `resolveSingleTarget` runs once per caught target in an area
 * fan-out, so the SAME deployer's turret clause can compile an offer against several targets in
 * one resolution: {@link compileTurretOffers} folds the target id INTO the offer id,
 * `` `${h.source}#${targetId}#${idx}` ``, which `AUTHORED_OFFER_ID_SHAPE` (`/^.+#\d+$/`) still
 * recognizes; `reactionPromptId` escapes any colon a target id folds in, so the decider separator
 * stays unambiguous.
 *
 * **A double-fire hazard.** An `optional: true` `"attack"`-family clause on a combatant who is
 * itself the attacker or target of another resolution would be auto-applied by the production
 * on_hit/on_miss bus, which never checks `optional`. `resolve/attackTriggerFires.ts`'s gathers
 * therefore exclude `optional: true` clauses: an `optional` clause is a reaction, offered here.
 */

import {
  type EncounterState,
  type Combatant,
  type Cell,
  type ResolvedStep,
  objectGroupMembers,
  canUseReaction,
  sideOf,
  isItemDestroyed,
  weaponInstanceKey,
} from "@lancer-vtt/domain";
import {
  NeedsDecisionSignal,
  gatherSystemHandlers,
  gatherStatusHandlers,
  gatherPilotHandlers,
  gatherHandlers,
  combatantEffectIds,
  resolveActorId,
  interpretEffect,
  evaluateMatch,
  evaluatePredicate,
  SEED_OVERLAY,
  type LoadedOverlay,
  type EffectContext,
  type PredicateContext,
  type Handler,
  type ForcedAttackRequest,
} from "./effects";
import { combatantRange, combatantLineOfSight } from "./effects/spatialAnswerer";
import { checkReactionStatusLegality } from "./statusLegality";
import { reactionAvailable, reactionPromptId } from "./reactionRegistry";
import { affordable, spendStepsNow } from "./events/gameEvents";
import { eligiblePickWeapons, findWeaponPick } from "./forcedAttackPick";
import type { DiceSource } from "../dice";
import type { FollowUp, KernelEvent, Replaced, Replacement } from "./events/loop";
import type { AttackOutcomeEvent } from "./events/rollEvents";
import { reactionLinked } from "./reactionLink";

/** The recorded-answer option ids a to-hit reaction offer presents. */
export const TO_HIT_ACCEPT_OPTION = "use";
export const TO_HIT_DECLINE_OPTION = "decline";

/** The facts a to-hit reaction offer reads to decide whether (and how) it fires. */
export type ToHitReactionContext = {
  state: EncounterState;
  /** The attacker whose attack the offers react to (an ALLY of the turret's deployer, for Turret Attack). */
  attacker: Combatant;
  /** The attacker's target — the enemy the drone would also fire on. */
  target: Combatant;
  /** The outcome's verdict: the proposed one for its replacements, the landed one for the reactions to it. */
  isHit: boolean;
  isCrit: boolean;
  /** Recorded answers (`intent.choices`). */
  choices: Record<string, string> | undefined;
  /** Interactive mode: an eligible, unanswered offer throws to round-trip a prompt (else defaults to decline). */
  interactive: boolean;
  /** The authority's dice — threaded so an outcome that draws dice replays. */
  dice: DiceSource;
  /** The loaded overlay. Omitted → {@link SEED_OVERLAY}. */
  overlay?: LoadedOverlay;
  /**
   * **The recorded mid-resolution direction answer** (`RequestAttack.reactionToward`) — this
   * offers' own twin of `resolve/attackTriggerFires.ts`'s on_miss bus thread of the same fact (see that block's
   * identical comment). Needed because {@link compileSelfRoutedMissReactionOffers}'s offer can run
   * a spatial atom (`move_self_toward_target{toward:"chosen"}`, Ace's Acrobatics shape): on accept,
   * the atom reads `EffectContext.toward`, which is empty on the FIRST answered pass (only the
   * accept/decline choice is recorded yet) and halts with its OWN spatial `NeedsDecisionSignal`
   * — the second leg of the offer's two-prompt sequence. Absent
   * for every resolution that never reaches a spatial reaction atom (the turret/Valiant Aid
   * offers never read it).
   */
  toward?: Cell;
  /** `intent.tech`: the attack is a tech attack. Feeds a hit-side clause's `match.tech` (Barrel Roll's tech-attack exclusion). */
  tech?: boolean;
  /**
   * **Combatants that already spent a reaction earlier in THIS resolution** — the area fan-out's
   * in-flight ledger (`area-attack-reaction-offers` Phase 2.3, D5), the twin of {@link
   * import("./reactionRegistry").ReactionContext.spentReactions} on the damage-side window. Both
   * windows read the SAME set, so a deployer who fired a turret volley at the first caught target
   * is not offered a second one against the next. {@link
   * import("./reactionRegistry").reactionAvailable}'s doc carries the full reasoning.
   */
  spentReactions?: ReadonlySet<string>;
  /**
   * **No reaction window opens on this attack** (a `forced_attack` with `reactions: false`,
   * `npc-features-fielded-roster` Phase 11.1) — the twin of {@link
   * import("./reactionRegistry").ReactionContext.offersClosed}.
   */
  offersClosed?: boolean;
  /** The statuses this attack consumes (`settleConsumeChoice`): the `match.consumes` event fact a bystander clause reads (Autopod's "consumes Lock On"). */
  consumes?: string[];
};

/**
 * What one answered offer produced: its steps, the reactions it spends and the attacks it queues.
 * Leaner than {@link import("./reactionRegistry").ReactionOutcome} on purpose: no damage exists yet
 * at this point in resolution. What an offer does to the outcome itself (Valiant Aid's reroll,
 * Barrel Roll's miss, Hunker Down's Resistance) is its {@link ToHitReactionOffer.rewrite}.
 */
export type ToHitReactionOutcome = {
  /** Grounded steps to splice into the attack resolution (Turret Attack's `extra_damage`-shaped steps). */
  steps: ResolvedStep[];
  /** Every reactor whose reaction the room must spend as a batch sibling (mirrors `reactionSpentBy`'s own shape). */
  spendReactionBy?: { combatantId: string; name: string }[];
  /** Attacks an accepted offer queued (Punishment's Overwatch), carried to `Resolved.forcedAttacks` for the referee. */
  forcedAttacks?: ForcedAttackRequest[];
};

const NO_TO_HIT_REACTION: ToHitReactionOutcome = { steps: [] };

/** One compiled to-hit reaction offer (mirrors `reactionRegistry.ts`'s `ReactionOffer` shape, minus damage-only fields). */
type ToHitReactionOffer = {
  readonly id: string;
  who(ctx: ToHitReactionContext): string;
  promptId(ctx: ToHitReactionContext): string;
  prompt(ctx: ToHitReactionContext): string;
  /** The reaction's short name — see `reactionRegistry.ts`'s `ReactionOffer.title`. */
  readonly title: string;
  readonly options: { id: string; label: string }[];
  outcome(ctx: ToHitReactionContext, answer: string): ToHitReactionOutcome;
  /** The verdict an outcome replacement applies to: a hit-side offer stops once the outcome is a miss, and the reverse. */
  readonly on?: "hit" | "miss";
  /**
   * What an accepted outcome replacement does to the outcome (`event-engine-to-hit` R1): Valiant
   * Aid redraws the attack (`reroll`), Barrel Roll turns the hit into a miss (`miss`), Hunker Down
   * grants Resistance to the attack's damage (`resist`). Absent: the offer only spends and splices
   * (the Exemplar's half of Valiant Aid).
   */
  readonly rewrite?: "reroll" | "miss" | "resist";
};

/**
 * {@link import("./reactionRegistry").reactionAvailable}'s four-gate check, but with a
 * CALLER-DERIVED allowance instead of the hardcoded default of 1 — derived from live group
 * members rather than N-cap machinery (`ms_turret_drones` ships `sectionCount: 1`, so `allowance`
 * is 1 in practice today, honestly computed rather than assumed). A local duplicate of
 * `reactionAvailable`'s body rather than widening that function's signature: `reactionAvailable`
 * is a 3-param helper already at the lint's max-params-3 ceiling, and it has other call sites that
 * want the plain 1-allowance default — duplicating four lines is cheaper than reshaping a shared,
 * already-used helper.
 */
function turretDeployerAvailable(
  state: EncounterState,
  id: string,
  opts: { name: string; allowance: number; spentReactions?: ReadonlySet<string> },
): boolean {
  return (
    // The fan-out's in-flight gate, mirrored from `reactionAvailable` along with the four below
    // (`area-attack-reaction-offers` Phase 2.3, D5) — this duplicate must stay in step with it.
    opts.spentReactions?.has(id) !== true &&
    affordable({ kind: "reaction_use", carrier: id, name: opts.name, allowance: opts.allowance }, state, undefined) &&
    checkReactionStatusLegality(state, id).ok &&
    state.activation.heldActions[id] === undefined
  );
}

/**
 * The `deploy_object` groupId suffix `ms_turret_drones.json` ships (`` `${near.id}:turret_drones` ``,
 * `interpretDeployObject`'s own `` `${near.id}:${atom.groupId}` `` mint). Scoping the candidate
 * scan to this specific suffix (rather than every deployed object in play) is deliberate: without
 * it, a deployer who ALSO has an unrelated deployed object group (a Jericho-cover-class entry, say)
 * would have that unrelated object misread as "the turret drone" the moment their own
 * `ms_turret_drones` system carries a matching clause — an anchor/LoS mix-up, not just an
 * over-offer. A second deployed-object-reaction carrier, if one is ever authored, needs either its
 * own suffix added here or a real per-group carrier link.
 */
const TURRET_DRONE_GROUP_SUFFIX = "turret_drones";

/** Is `groupId` (a live combatant's `objectGroupId`) a turret-drone deploy group? Returns the deployer id, or `undefined`. */
function turretDeployerOf(groupId: string): string | undefined {
  const colon = groupId.indexOf(":");
  if (colon === -1) return undefined;
  if (groupId.slice(colon + 1) !== TURRET_DRONE_GROUP_SUFFIX) return undefined;
  return groupId.slice(0, colon);
}

/** Is `c` a live (non-Destroyed) combatant? A wrecked drone can't fire, and a wrecked drone shouldn't count toward the deployer's own allowance either. */
function isLive(c: Combatant): boolean {
  return !c.statuses.some((s) => s.name === "Destroyed");
}

/**
 * The **turret offer compiler** — the `compileProtectorOffers` idiom, candidate-scanning
 * DEPLOYED TURRET-DRONE object-group members instead of other combatants' own statuses. Each
 * candidate drone is condition-gated before it ever becomes an offer:
 *   1. the drone is **live** (not Destroyed),
 *   2. its **deployer** is an **ally** of the attacker ({@link sideOf}),
 *   3. **Range 10** measured from the ATTACKER to the drone ({@link combatantRange}),
 *   4. **line of sight** from the drone to the attacker's TARGET ({@link combatantLineOfSight}),
 *   5. the deployer's own **reaction availability**, allowance derived from live group
 *      members ({@link turretDeployerAvailable}).
 * The clause itself is gathered off the DEPLOYER's own equipped systems ({@link
 * gatherSystemHandlers}) — the reaction is the deployer's, the drone is the damage source and
 * LoS anchor — filtered to an `optional: true` (offered) `"attack"`-family clause whose own
 * `match`/`condition` also holds.
 */
function compileTurretOffers(ctx: ToHitReactionContext): ToHitReactionOffer[] {
  if (!ctx.isHit) return []; // RAW: "makes a SUCCESSFUL attack" — a miss never offers Turret Attack.
  const overlay = ctx.overlay ?? SEED_OVERLAY;
  const out: ToHitReactionOffer[] = [];
  const seenGroups = new Set<string>();
  const candidateIds = Object.keys(ctx.state.combatants).sort();
  for (const droneId of candidateIds) {
    const drone = ctx.state.combatants[droneId];
    const groupId = drone?.objectGroupId;
    if (!drone || groupId === undefined || seenGroups.has(groupId)) continue;
    const deployerId = turretDeployerOf(groupId);
    if (deployerId === undefined) continue; // not a turret-drone group.
    seenGroups.add(groupId);
    if (!isLive(drone)) continue; // a wrecked drone can't fire.
    const deployer = ctx.state.combatants[deployerId];
    if (!deployer) continue; // defensive: the deployer is no longer in state.
    if (sideOf(deployer) !== sideOf(ctx.attacker)) continue; // the attacker must be the deployer's ally.
    const range = combatantRange(ctx.state, ctx.attacker.id, droneId);
    if (range === null || range > 10) continue; // Range 10, measured from the ATTACKER (RAW).
    if (!combatantLineOfSight(ctx.state, droneId, ctx.target.id)) continue; // drone -> the attacker's target.

    const liveMembers = objectGroupMembers(ctx.state, groupId).filter(isLive);
    const handlers: Handler[] = gatherSystemHandlers({ state: ctx.state, carrierId: deployerId, overlay, family: "attack" });
    const pctx: PredicateContext = {
      state: ctx.state,
      actors: { self: deployerId, target: ctx.target.id, attacker: ctx.attacker.id },
      event: { family: "attack", phase: "resolved", hit: ctx.isHit, crit: ctx.isCrit },
    };
    handlers.forEach((h, idx) => {
      if (h.effect.optional !== true || h.effect.bystander === true) return; // an OFFERED reaction, not an automatic on-hit rider.
      if (h.effect.match && !evaluateMatch(h.effect.match, pctx.event)) return;
      if (h.effect.condition && !evaluatePredicate(h.effect.condition, pctx)) return;
      // Named-cap key: the clause's own `name` (e.g. `"turret_attack"`), falling back to the
      // deployer's own id — `handlersFromRefs` (the system-vector gather) doesn't thread a
      // `Handler.name` fallback the way the status vector's gather does, so an un-named clause's
      // cap key is just the deployer: harmless with one deployer and one live turret group, but
      // not descriptive.
      const reactionName = h.effect.name ?? deployerId;
      if (!turretDeployerAvailable(ctx.state, deployerId, { name: reactionName, allowance: liveMembers.length, ...(ctx.spentReactions ? { spentReactions: ctx.spentReactions } : {}) })) return;
      // Per-target namespacing folded into the offer id itself (see this module's header doc).
      const offerId = `${h.source}#${ctx.target.id}#${idx}`;
      const promptId = reactionPromptId(offerId, deployerId);
      out.push({
        id: offerId,
        who: () => deployerId,
        promptId: () => promptId,
        prompt: () => `${deployer.name}'s turret drone may fire on ${ctx.target.name} — use the Turret Attack reaction?`,
        title: "Turret Attack",
        options: [
          { id: TO_HIT_ACCEPT_OPTION, label: "Fire" },
          { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
        ],
        outcome: (c, answer) => {
          if (answer !== TO_HIT_ACCEPT_OPTION) return NO_TO_HIT_REACTION;
          const effectCtx: EffectContext = {
            state: c.state,
            actors: { self: deployerId, target: c.target.id, attacker: c.attacker.id },
            dice: c.dice,
            overlay,
          };
          const r = interpretEffect(h.effect.effect, effectCtx);
          return { steps: r.steps, spendReactionBy: [{ combatantId: deployerId, name: reactionName }] };
        },
      });
    });
  }
  return out;
}

/**
 * Compile the **Valiant Aid** offers — the miss-side sibling of {@link compileTurretOffers}, in
 * the `compileAuthoredMoveReactionOffers` idiom (`checkpointRegistry.ts`): gathered off the
 * **marked TARGET's** own active-status handlers (the Exemplar's Mark — carried by the target,
 * not the Exemplar), routed to `h.carrierSource` (the Exemplar who applied the mark; without it a
 * GM-applied mark has nobody to route the offer to, and this compiler silently skips it,
 * mirroring `compileAuthoredMoveReactionOffers`'s own "no source, no offer" gate).
 *
 * RAW: "Ally attacks your mark and misses… **they** may reroll" — the reaction is the
 * EXEMPLAR's (they spend it), the reroll permission is the ALLY's (the attacker). Two
 * **chained** offers per eligible mark, not one:
 *   1. **The Exemplar's offer** — `who` = the Exemplar (`carrierSource`), a genuine cross-actor
 *      halt exactly like Turret Attack's. On accept: spends the Exemplar's named reaction
 *      unconditionally — a declining ally still cost the Exemplar their reaction. No steps, no
 *      reroll yet.
 *   2. **The ally's own reroll offer** — `who` = the attacker (the acting actor, an ORDINARY
 *      same-actor prompt, not cross-actor at all: `resolutionSource` already IS the attacker for
 *      this resolution). **Only appended to the compiled list once the Exemplar's offer above has
 *      been recorded "use"**, read straight off `ctx.choices`: the resolution halts on offer 1 first
 *      (Exemplar unanswered), then — once answered — re-runs, recompiles the list (offer 2 now
 *      present) and halts on THAT instead. A DECLINED
 *      Exemplar offer never adds offer 2 at all, so the ally is never even asked. On accept:
 *      draws the reroll through the SAME recording dice source.
 *
 * Only raised on a **miss** (`!ctx.isHit`) — RAW's own trigger. Eligibility otherwise mirrors
 * `compileAuthoredMoveReactionOffers`'s shape: the clause's own `match`/`condition` (evaluated
 * eagerly, same `pctx.event` shape `compileTurretOffers` builds) plus the Exemplar's own
 * {@link reactionAvailable} (the plain 1/round cap — unlike the turret's group-derived allowance,
 * Valiant Aid has no analogous group to derive from).
 */
function compileValiantAidOffers(ctx: ToHitReactionContext): ToHitReactionOffer[] {
  if (ctx.isHit) return []; // RAW: "misses" — a hit never offers Valiant Aid.
  const overlay = ctx.overlay ?? SEED_OVERLAY;
  const out: ToHitReactionOffer[] = [];
  const handlers: Handler[] = gatherStatusHandlers(ctx.state, ctx.target.id, overlay);
  const pctx: PredicateContext = {
    state: ctx.state,
    actors: { self: ctx.target.id, target: ctx.target.id, attacker: ctx.attacker.id },
    event: { family: "attack", phase: "resolved", hit: ctx.isHit, crit: ctx.isCrit },
  };
  handlers.forEach((h, idx) => {
    if (h.effect.on !== "attack" || h.effect.optional !== true || h.effect.bystander === true) return;
    if (h.effect.match && !evaluateMatch(h.effect.match, pctx.event)) return;
    if (h.effect.condition && !evaluatePredicate(h.effect.condition, pctx)) return;
    const exemplarId = h.carrierSource;
    if (exemplarId === undefined) return; // no source stamped — nobody to route the offer to.
    const exemplar = ctx.state.combatants[exemplarId];
    if (!exemplar) return; // defensive: the caster is since-removed.
    const reactionName = h.name ?? h.source;
    if (!reactionAvailable(ctx.state, exemplarId, { name: reactionName, ...(ctx.spentReactions ? { spentReactions: ctx.spentReactions } : {}) })) return;

    const exemplarOfferId = `${h.source}#${ctx.attacker.id}#${idx}`;
    const exemplarPromptId = reactionPromptId(exemplarOfferId, exemplarId);
    out.push({
      id: exemplarOfferId,
      who: () => exemplarId,
      promptId: () => exemplarPromptId,
      prompt: () => `${exemplar.name} may spend Valiant Aid — let ${ctx.attacker.name} reroll the missed attack?`,
      title: "Valiant Aid",
      options: [
        { id: TO_HIT_ACCEPT_OPTION, label: "Use" },
        { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
      ],
      on: "miss",
      outcome: (_c, answer) => {
        if (answer !== TO_HIT_ACCEPT_OPTION) return NO_TO_HIT_REACTION;
        // Spent on the EXEMPLAR's own accept — a declining ally has still consumed the
        // offered aid (the reaction, not the reroll, is what's gated here).
        return { steps: [], spendReactionBy: [{ combatantId: exemplarId, name: reactionName }] };
      },
    });

    // The chained second prompt: only raised once offer 1 is recorded "use".
    if (ctx.choices?.[exemplarPromptId] !== TO_HIT_ACCEPT_OPTION) return;
    const rerollOfferId = `${h.source}#${ctx.attacker.id}#reroll#${idx}`;
    const rerollPromptId = reactionPromptId(rerollOfferId, ctx.attacker.id);
    out.push({
      id: rerollOfferId,
      who: () => ctx.attacker.id, // the acting actor — an ORDINARY same-actor prompt.
      promptId: () => rerollPromptId,
      prompt: () => `Reroll the missed attack (Valiant Aid)? You must use the new result, even if it's worse.`,
      title: "Valiant Aid",
      options: [
        { id: TO_HIT_ACCEPT_OPTION, label: "Reroll" },
        { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
      ],
      on: "miss",
      // The redraw is the to-hit draw's own (`ToHitDraw.reroll`): only it holds the net accuracy
      // and the roll's replacements, so "reroll the attack" (Core p.95; p.13 makes the
      // accuracy/difficulty dice part of the attack roll) redraws the whole expression.
      rewrite: "reroll",
      outcome: () => NO_TO_HIT_REACTION,
    });
  });
  return out;
}

/**
 * Compile the **self-routed miss-side reaction** offers — a reaction to the landed outcome, and a
 * genuinely different routing shape from its two siblings: {@link compileTurretOffers} routes to a
 * third-party DEPLOYER, {@link compileValiantAidOffers} routes to a third-party EXEMPLAR — this
 * one routes to the MISSED TARGET ITSELF. The decider IS the defender (the same degenerate
 * "decider === target" shape {@link import("./reactionRegistry").BRACE_OFFER} uses on the
 * damage-side window), just reached through this to-hit-side window instead because the reaction
 * fires on the MISS itself, before any damage exists to intercept.
 *
 * **Carrier: Ace Pilot, rank 1** (`t_ace:1`, RAW: "Any time an attack misses you, you may fly
 * up to 2 spaces in any direction as a reaction."). The offer shape is what makes it RAW-legal:
 * every incoming miss becomes an OFFER (never an automatic reposition), capped at the ordinary
 * 1/round reaction budget, and accepting spends the reaction.
 *
 * **Pilot-effect vector only — deliberately narrower than the on_miss production bus's own
 * DEFENDER-side gather** (`resolve/attackTriggerFires.ts`'s on_miss block, `combatantEffectIds`/{@link
 * gatherPilotHandlers} + {@link gatherStatusHandlers} + {@link gatherSystemHandlers} on the
 * target). RAW's reaction is TALENT-borne (a rank-1 Pilot Talent), never weapon- or
 * status-borne, so gathering only {@link gatherPilotHandlers} off the target's own frozen
 * `pilotEffectIds`/`frameEffectIds`/`pilotGearEffectIds} ({@link combatantEffectIds}) is the
 * honest vector for THIS carrier — a future optional on-miss reaction authored on a status or
 * system would need its own widening here, exactly like {@link compileValiantAidOffers} (status-
 * only) and {@link compileTurretOffers} (system-only) are each scoped to their own one vector
 * rather than the production bus's every-vector union.
 *
 * **Eligibility, mirroring {@link compileValiantAidOffers}'s shape:** miss-side only
 * (`!ctx.isHit`); the clause's own `match`/`condition` evaluated eagerly against a
 * `PredicateContext` whose `actors.self` is the TARGET (so a `has_status(self,"Flying")`
 * condition correctly reads the DEFENDER's own Flying, not the attacker's) while
 * `attacker`/`target` stay the real pair (an attacker-facing predicate on the same clause still
 * resolves right); the target's own {@link reactionAvailable} (the plain 1/round cap — no
 * group-derived allowance the way Turret Attack's deployer-side cap is).
 *
 * **Offer id namespaced against the ATTACKER** (`` `${h.source}#${ctx.attacker.id}#${idx}` ``,
 * the SAME shape {@link compileValiantAidOffers}'s Exemplar offer uses) — `h.source` is always
 * the target's own id here (the pilot-effect vector's `ref.carrier`), so without the attacker
 * folded in, two attackers missing the SAME defender in the SAME resolution window (a barrage,
 * an AoE fan-out) would mint colliding offer ids. `promptId` is `reactionPromptId(offerId, deciderId)`,
 * satisfying `AUTHORED_OFFER_ID_SHAPE` with no backend changes (this module's header doc).
 *
 * **On accept, the spend is UNCONDITIONAL** — RAW spends the reaction to USE the ability, not
 * to cover a minimum travelled distance; a `move_self_toward_target` that lands `to: null` (no
 * open cell — an honest no-op) still cost the reaction, exactly like Brace's Resistance still
 * applies even when the incoming hit turns out to deal 0 damage after other mitigation. `toward`/
 * `interactive` are threaded from the context onto the built {@link EffectContext} so the atom's
 * own spatial halt (this module's header doc, the two-prompt sequence) can round-trip — this
 * offer's `outcome` is the ONLY one of the three carriers that needs to thread either field,
 * since Turret Attack and Valiant Aid's atoms are never spatial.
 */
function compileSelfRoutedMissReactionOffers(ctx: ToHitReactionContext): ToHitReactionOffer[] {
  if (ctx.isHit) return []; // miss-side only — RAW: "any time an attack misses you."
  const overlay = ctx.overlay ?? SEED_OVERLAY;
  const out: ToHitReactionOffer[] = [];
  const handlers: Handler[] = gatherPilotHandlers({
    carrierId: ctx.target.id,
    pilotEffectIds: combatantEffectIds(ctx.target),
    overlay,
    family: "attack",
  });
  const pctx: PredicateContext = {
    state: ctx.state,
    actors: { self: ctx.target.id, target: ctx.target.id, attacker: ctx.attacker.id },
    event: { family: "attack", phase: "resolved", hit: ctx.isHit, crit: ctx.isCrit },
  };
  handlers.forEach((h, idx) => {
    if (h.effect.on !== "attack" || h.effect.optional !== true || h.effect.bystander === true) return; // an OFFERED reaction, not an automatic on-miss rider.
    if (h.effect.match && !evaluateMatch(h.effect.match, pctx.event)) return;
    if (h.effect.condition && !evaluatePredicate(h.effect.condition, pctx)) return;
    // Named-cap key: the clause's own `name`, else `h.name` (populated only off the status
    // vector — see `Handler.name`'s own doc), else the target's own id — mirrors
    // `compileTurretOffers`'s identical fallback chain. **This chain treats `h.name` as a
    // reaction-BUDGET key, not a display id** (`Handler.entityId`'s own doc carries the full
    // incident): `gatherPilotHandlers` above must never be changed to populate `Handler.name`
    // from the carrying entity's id (`ref.name`) — an un-named optional pilot-effect on-miss
    // clause has ALWAYS fallen through to `h.source` here, and populating `name` off the
    // pilot/system vectors would silently renamespace this cap to the entity id instead. A
    // future need for a display id on a pilot/system handler reads `Handler.entityId`, never
    // `Handler.name`.
    const reactionName = h.effect.name ?? h.name ?? h.source;
    if (!reactionAvailable(ctx.state, ctx.target.id, { name: reactionName, ...(ctx.spentReactions ? { spentReactions: ctx.spentReactions } : {}) })) return;
    // Namespaced against the ATTACKER (see this function's own doc) — `h.source` alone (always
    // the target's own id, the pilot vector's carrier) can't disambiguate two attackers missing
    // the same defender in the same window.
    const offerId = `${h.source}#${ctx.attacker.id}#${idx}`;
    const promptId = reactionPromptId(offerId, ctx.target.id);
    out.push({
      id: offerId,
      who: () => ctx.target.id, // a genuine cross-actor halt routed to the DEFENDER (the decider IS the missed target).
      promptId: () => promptId,
      prompt: () => `${ctx.target.name} may react to ${ctx.attacker.name}'s missed attack — use ${h.effect.name ?? "the reaction"}?`,
      title: h.effect.name ?? h.source,
      options: [
        { id: TO_HIT_ACCEPT_OPTION, label: "Use" },
        { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
      ],
      outcome: (c, answer) => {
        if (answer !== TO_HIT_ACCEPT_OPTION) return NO_TO_HIT_REACTION;
        const effectCtx: EffectContext = {
          state: c.state,
          actors: { self: c.target.id, target: c.target.id, attacker: c.attacker.id },
          dice: c.dice,
          overlay,
          // Threaded so an accepted spatial atom (`move_self_toward_target{toward:"chosen"}`)
          // can complete the direction round-trip — see this function's own doc.
          ...(c.toward !== undefined ? { toward: c.toward } : {}),
          ...(c.interactive !== undefined ? { interactive: c.interactive } : {}),
        };
        const r = interpretEffect(h.effect.effect, effectCtx);
        // Unconditional on accept (see this function's own doc) — never gated on whether the
        // move covered any distance.
        return { steps: r.steps, spendReactionBy: [{ combatantId: ctx.target.id, name: reactionName }] };
      },
    });
  });
  return out;
}

/**
 * Compile the **self-routed HIT-side reaction** offers — Hunker Down's carrier
 * (`npc-features-fielded-roster` Phase 7.3) and Barrel Roll's: replacements on the outcome, before
 * it lands (RAW: they act on the hit before damage is rolled). Routing-wise it is {@link
 * compileSelfRoutedMissReactionOffers}'s hit-side mirror (decider IS the target, a genuine
 * cross-actor halt routed to the combatant the incoming attack just hit).
 *
 * **Carrier: Hunker Down** (`npcf_hunker_down_assault`, RAW: "[rules text omitted]
 *  — gain Resistance to all damage from that attack"). Authored (Phase 7.4)
 * as `on: "attack", match: { family: "attack", hit: true }, optional: true` — the SAME `"attack"` family
 * `compileTurretOffers`/`compileValiantAidOffers` already gather (never `"damage"`; no `damage`
 * step exists yet, this function's own doc and Q3(a)'s pin), carried by the TARGET
 * via the **npc-feature vector** ({@link gatherPilotHandlers} over {@link combatantEffectIds}'s
 * `npcFeatureEffectIds}, the SAME vector {@link compileSelfRoutedMissReactionOffers} reads).
 *
 * **A genuine RAW Reaction (1/round) — gates and spends exactly like a pilot/npc-feature-vector
 * damage-window offer does** (`reactionRegistry.ts`'s `compileAuthoredOffers`, widened
 * Phase 7.2), NOT the bare `eligible: () => true` a status-borne compiler uses: Hunker Down is
 * RAW-tagged Reaction, so an eligible clause still has to clear {@link reactionAvailable} before
 * it becomes an offer, and accepting spends it. Budget key and offer-id shape are BORROWED
 * verbatim from that same widening — `h.effect.name ?? h.name ?? h.source` for the reaction-use
 * cap, `` `${h.source}#${idx}` `` for the offer id (`h.source` is the CARRYING COMBATANT's own id,
 * the pilot vector's carrier, never the feature id) — not re-derived here.
 *
 * **On accept, Hunker Down marks the outcome `resistant`, with no steps of its own.** Its authored
 * clause is never interpreted: RAW's whole effect IS "gain Resistance", which the outcome carries to
 * the damage window (`attack.ts` ORs it into the window's own `resistant`). Barrel Roll's accept
 * runs its clause (the flight), discharges its Recharge record, and makes the outcome a miss; its
 * steps land right after `to_hit` as the replacement's follow-up.
 */
function compileHitOffers(ctx: ToHitReactionContext): ToHitReactionOffer[] {
  if (!ctx.isHit) return []; // hit-side only — RAW: "an attack hits you."
  const overlay = ctx.overlay ?? SEED_OVERLAY;
  const out: ToHitReactionOffer[] = [];
  const handlers: Handler[] = gatherPilotHandlers({
    carrierId: ctx.target.id,
    pilotEffectIds: combatantEffectIds(ctx.target),
    overlay,
    family: "attack",
  });
  const pctx: PredicateContext = {
    state: ctx.state,
    actors: { self: ctx.target.id, target: ctx.target.id, attacker: ctx.attacker.id },
    event: { family: "attack", phase: "resolved", hit: ctx.isHit, crit: ctx.isCrit, ...(ctx.tech !== undefined ? { tech: ctx.tech } : {}) },
  };
  handlers.forEach((h, idx) => {
    if (h.effect.on !== "attack" || h.effect.optional !== true || h.effect.bystander === true) return; // an OFFERED reaction, not an automatic on-hit rider.
    if (h.effect.match && !evaluateMatch(h.effect.match, pctx.event)) return;
    if (h.effect.condition && !evaluatePredicate(h.effect.condition, pctx)) return;
    // Same fallback chain as `compileAuthoredOffers`'s pilot-vector widening (reactionRegistry.ts)
    // and `compileSelfRoutedMissReactionOffers` above — do not re-derive.
    const reactionName = h.effect.name ?? h.name ?? h.source;
    if (!reactionAvailable(ctx.state, ctx.target.id, { name: reactionName, ...(ctx.spentReactions ? { spentReactions: ctx.spentReactions } : {}) })) return;
    // A Recharge-gated reaction (Barrel Roll, `tg_recharge 5`) offers only while charged. The
    // record is the carrier's own granted affordance minted off this clause's feature.
    const rechargeRecord = h.effect.causesMiss
      ? ctx.target.base.affordances?.find((a) => a.source.kind === "granted" && a.source.itemId === h.entityId && a.recharge !== undefined)
      : undefined;
    if (rechargeRecord && ctx.target.current.affordanceState?.[rechargeRecord.key]?.discharged) return;
    const offerId = `${h.source}#${idx}`;
    const promptId = reactionPromptId(offerId, ctx.target.id);
    const title = h.effect.causesMiss ? (h.effect.name ?? "Reaction") : "Hunker Down";
    out.push({
      id: offerId,
      who: () => ctx.target.id, // a genuine cross-actor halt routed to the DEFENDER (the decider IS the hit target).
      promptId: () => promptId,
      prompt: () => `${ctx.target.name} may use its reaction — ${title} against ${ctx.attacker.name}'s hit?`,
      title,
      options: [
        { id: TO_HIT_ACCEPT_OPTION, label: "Use" },
        { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
      ],
      on: "hit",
      rewrite: h.effect.causesMiss ? "miss" : "resist",
      outcome: (c, answer) => {
        if (answer !== TO_HIT_ACCEPT_OPTION) return NO_TO_HIT_REACTION;
        if (!h.effect.causesMiss) {
          // No `effect` interpretation — RAW's whole grant is "gain Resistance", which the
          // outcome carries as `resistant` (the offer's `rewrite`).
          return { steps: [], spendReactionBy: [{ combatantId: ctx.target.id, name: reactionName }] };
        }
        // Barrel Roll shape: run the clause's effect (its flight, threading the recorded direction
        // exactly as the miss-side offer does), spend the reaction, discharge the Recharge record,
        // and turn the hit into a miss.
        const effectCtx: EffectContext = {
          state: c.state,
          actors: { self: c.target.id, target: c.target.id, attacker: c.attacker.id },
          dice: c.dice,
          overlay,
          ...(c.toward !== undefined ? { toward: c.toward } : {}),
          ...(c.interactive !== undefined ? { interactive: c.interactive } : {}),
        };
        const r = interpretEffect(h.effect.effect, effectCtx);
        const discharge: ResolvedStep[] = rechargeRecord ? spendStepsNow([{ kind: "weapon", carrier: ctx.target.id, key: rechargeRecord.key, spend: "discharge" }], c.state, undefined) : [];
        return { steps: [...r.steps, ...discharge], spendReactionBy: [{ combatantId: ctx.target.id, name: reactionName }] };
      },
    });
  });
  return out;
}

/**
 * Every handler a bystander carries, in vector order: statuses, pilot effects, systems, then the
 * clauses on its frozen weapons (a destroyed weapon carries none). Offer ids index this list.
 */
function bystanderHandlers(state: EncounterState, c: Combatant, overlay: LoadedOverlay): Handler[] {
  const weapons = (c.base.weapons ?? []).filter((w) => !isItemDestroyed(c.current.resources, weaponInstanceKey(w)));
  return [
    ...gatherStatusHandlers(state, c.id, overlay),
    ...gatherPilotHandlers({ carrierId: c.id, pilotEffectIds: combatantEffectIds(c), overlay, family: "attack" }),
    ...gatherSystemHandlers({ state, carrierId: c.id, overlay, family: "attack" }),
    ...weapons.flatMap((w) => gatherHandlers({ state, attackerId: c.id, weapon: w, overlay, family: "attack" }).map((h) => ({ ...h, entityId: w.id }))),
  ];
}

/** One bystander clause whose gates all hold: who carries it, the handler, and its budget keys. */
export type BystanderCandidate = {
  id: string;
  bystander: Combatant;
  handler: Handler;
  /** The handler's index in {@link bystanderHandlers}' list — the offer id's last part. */
  idx: number;
  /** The named reaction cap accepting spends: the carrying entity's id, else the clause or status name. */
  reactionName: string;
  alsoSpends: string[];
  actors: { self: string; target: string; attacker: string };
};

/**
 * The **bystander scan** both attack windows share (`ll1-granted-reactions` S1): every placed,
 * live combatant other than the attacker (and, unless `includeTarget`, the target), in id order,
 * and each `on: "attack"`, `optional`, `bystander` clause it carries whose `match` holds on
 * `event`, whose `condition` holds with `self` bound to it, and whose reaction budget is open
 * ({@link reactionAvailable}, plus every `alsoSpends` cap).
 */
export function bystanderCandidates(args: {
  state: EncounterState;
  attacker: string;
  target: string;
  event: PredicateContext["event"];
  overlay: LoadedOverlay;
  spentReactions?: ReadonlySet<string>;
  includeTarget?: boolean;
}): BystanderCandidate[] {
  const { state, event, overlay, spentReactions } = args;
  const out: BystanderCandidate[] = [];
  for (const id of Object.keys(state.combatants).sort()) {
    if (id === args.attacker || (id === args.target && args.includeTarget !== true)) continue;
    const bystander = state.combatants[id];
    if (!bystander?.pos || !isLive(bystander)) continue;
    const actors = { self: id, target: args.target, attacker: args.attacker };
    const pctx: PredicateContext = { state, actors, ...(event !== undefined ? { event } : {}) };
    bystanderHandlers(state, bystander, overlay).forEach((handler, idx) => {
      const e = handler.effect;
      if (e.on !== "attack" || e.optional !== true || e.bystander !== true) return;
      if (e.match && (event === undefined || !evaluateMatch(e.match, event))) return;
      if (e.condition && !evaluatePredicate(e.condition, pctx)) return;
      const reactionName = handler.entityId ?? e.name ?? handler.name ?? handler.source;
      if (!reactionAvailable(state, id, { name: reactionName, ...(e.frequency === "unlimited" ? { unlimited: true } : {}), ...(spentReactions ? { spentReactions } : {}) })) return;
      const alsoSpends = e.alsoSpends ?? [];
      if (!alsoSpends.every((key) => canUseReaction(state.activation.reactionUses[id], key))) return;
      out.push({ id, bystander, handler, idx, reactionName, alsoSpends, actors });
    });
  }
  return out;
}

/**
 * Compile the **bystander** offers (`ll1-granted-reactions` S1): reactions carried by a combatant
 * who is neither the attacker nor the target. Every other placed, live combatant is scanned in id
 * order, and each of its `on: "attack"`, `optional`, {@link import("./effects").TriggeredEffect.bystander}
 * clauses is offered to it when its `match` and `condition` hold. `self` is the bystander and
 * `attacker`/`target` are the triggering attack's, so geometry ("within Range 3 of you") and
 * relationships ("the character with your Mark") are ordinary predicates.
 *
 * The budget is the bystander's own {@link reactionAvailable}, keyed by the carrying entity's id
 * (a status clause by its `name`, else the status name), plus every `alsoSpends` cap; accepting
 * spends them all. Two spends for one combatant leave its global slot at 0, not below, because
 * `spend_reaction` floors at 0 and the slot allowance is 1. A weapon-picked `forced_attack` offers
 * one option per eligible weapon instead of Use, and no offer when none is eligible; the queued
 * attack resolves after the triggering one (`referee/forcedAttacks.ts`). Offer ids fold in the
 * target, as {@link compileTurretOffers}'s do, so an area attack offers once per caught target
 * until the bystander's reaction is spent.
 */
function compileBystanderOffers(ctx: ToHitReactionContext): ToHitReactionOffer[] {
  const overlay = ctx.overlay ?? SEED_OVERLAY;
  const out: ToHitReactionOffer[] = [];
  const event = {
    family: "attack" as const,
    phase: "resolved" as const,
    hit: ctx.isHit,
    crit: ctx.isCrit,
    ...(ctx.tech !== undefined ? { tech: ctx.tech } : {}),
    ...(ctx.consumes !== undefined ? { consumes: ctx.consumes } : {}),
  };
  const candidates = bystanderCandidates({
    state: ctx.state,
    attacker: ctx.attacker.id,
    target: ctx.target.id,
    event,
    overlay,
    ...(ctx.spentReactions ? { spentReactions: ctx.spentReactions } : {}),
  });
  for (const { id, bystander, handler: h, idx, reactionName, alsoSpends, actors } of candidates) {
    const e = h.effect;
    const pick = findWeaponPick(e.effect);
    let accept = [{ id: TO_HIT_ACCEPT_OPTION, label: "Use" }];
    if (pick !== undefined) {
      const reactor = resolveActorId(pick.attacker ?? "self", actors);
      const victim = resolveActorId(pick.target ?? "target", actors);
      const weapons = reactor !== undefined && victim !== undefined ? eligiblePickWeapons({ state: ctx.state, attacker: reactor, target: victim, pick: pick.weapon.pick }) : [];
      if (weapons.length === 0) continue;
      accept = weapons.map((w) => ({ id: weaponInstanceKey(w), label: w.name }));
    }
    const title = e.name ?? reactionName;
    const offerId = `${h.source}#${ctx.target.id}#${idx}`;
    const promptId = reactionPromptId(offerId, id);
    out.push({
      id: offerId,
      who: () => id,
      promptId: () => promptId,
      prompt: () => `${bystander.name} may react to ${ctx.attacker.name}'s attack on ${ctx.target.name} — use ${title}?`,
      title,
      options: [...accept, { id: TO_HIT_DECLINE_OPTION, label: "Decline" }],
      outcome: (c, answer) => {
        if (!accept.some((o) => o.id === answer)) return NO_TO_HIT_REACTION;
        const forcedAttacks: ForcedAttackRequest[] = [];
        const effectCtx: EffectContext = {
          state: c.state,
          actors,
          dice: c.dice,
          overlay,
          forcedAttacks,
          ...(pick !== undefined ? { pickedWeapon: answer } : {}),
        };
        const r = interpretEffect(e.effect, effectCtx);
        return {
          steps: r.steps,
          spendReactionBy: [reactionName, ...alsoSpends].map((name) => ({ combatantId: id, name })),
          ...(forcedAttacks.length > 0 ? { forcedAttacks } : {}),
        };
      },
    });
  }
  return out;
}

/**
 * The answer an offer takes: the recorded one when it is a valid option; interactive and
 * unanswered, a {@link NeedsDecisionSignal} naming the offer's decider (the resolution re-runs from
 * the top once it is answered, `decisions/0212` item 6); otherwise the deterministic default,
 * decline (replay, the CLI, and the forecast's dry run, F-TH1).
 */
function answerOf(offer: ToHitReactionOffer, ctx: ToHitReactionContext): string {
  const promptId = offer.promptId(ctx);
  const recorded = ctx.choices?.[promptId];
  if (recorded !== undefined && offer.options.some((o) => o.id === recorded)) return recorded;
  if (ctx.interactive) throw new NeedsDecisionSignal(promptId, offer.prompt(ctx), { options: offer.options, who: offer.who(ctx), title: offer.title });
  return TO_HIT_DECLINE_OPTION;
}

/** Whether reactions can answer this attack at all: only in sequenced combat, and not on an attack that opens none (Rebound's reflection). */
function reactionsOpen(ctx: ToHitReactionContext): boolean {
  return ctx.state.activation.turn.phase === "acting" && ctx.offersClosed !== true;
}

/** What an outcome replacement hands back to the resolution: an accepted offer's spends and its steps, in acceptance order. */
export type OutcomeReplacementSink = {
  /** Redraw the attack (Valiant Aid); the to-hit draw's own reroll. */
  reroll(outcome: AttackOutcomeEvent): AttackOutcomeEvent;
  /** An answered offer's outcome: the caller keeps its spends and queued attacks (its steps land through {@link land}). */
  accepted(outcome: ToHitReactionOutcome): void;
  /** Lands an accepted offer's steps right after the outcome's own `to_hit` (Barrel Roll's flight). */
  land(steps: readonly ResolvedStep[]): void;
};

/**
 * **The outcome's replacements** (`event-engine-to-hit` R1, R9): the target's own hit-side
 * reactions (Hunker Down's Resistance, Barrel Roll's miss, off its pilot effects and NPC features),
 * then Valiant Aid (off the target's Exemplar's Mark, routed to the Exemplar, then the attacker),
 * which is the F2a order (the target's own first, gather order within it: pilot effects before
 * statuses). Each rewrites the proposed outcome before it lands, asking its decider first. They are
 * compiled on the proposed outcome and each checks the outcome as rewritten so far: a hit Barrel Roll
 * turned into a miss offers no Hunker Down, and Valiant Aid rerolls only a rolled miss (not Barrel
 * Roll's, nor Invisible's coin's, nor a forced one).
 */
export function outcomeReplacements(ctx: ToHitReactionContext, sink: OutcomeReplacementSink): Replacement[] {
  if (!reactionsOpen(ctx)) return [];
  const offers = [...compileHitOffers(ctx), ...compileValiantAidOffers(ctx)];
  return offers.map((offer) => ({
    id: offer.promptId(ctx),
    replace: (event): KernelEvent | Replaced => {
      if (event.kind !== "attack_outcome") return event;
      if (offer.on === "hit" && event.verdict === "miss") return event;
      if (offer.on === "miss" && (event.verdict !== "miss" || event.missedBy !== undefined || event.missChance !== undefined || event.forced !== undefined)) return event;
      const answer = answerOf(offer, ctx);
      const out = offer.outcome(ctx, answer);
      sink.accepted(out);
      if (answer === TO_HIT_DECLINE_OPTION) return event;
      const then = out.steps.length > 0 ? [landing(ctx, out, sink)] : [];
      switch (offer.rewrite) {
        case "reroll":
          return sink.reroll(event);
        case "resist":
          return { event: { ...event, resistant: true }, then };
        case "miss":
          return { event: { ...event, verdict: "miss", missedBy: offer.id }, then };
        default:
          return { event, then };
      }
    },
  }));
}

/** An accepted replacement's steps as a follow-up event: the reactor's move, its own link handing back to the attacker. */
function landing(ctx: ToHitReactionContext, out: ToHitReactionOutcome, sink: OutcomeReplacementSink): FollowUp {
  const steps = reactionLinked(out, ctx.attacker.id);
  const reactor = out.spendReactionBy?.[0]?.combatantId ?? ctx.target.id;
  return { event: { kind: "family", family: "move", subject: reactor, actor: reactor }, stage: { happen: () => sink.land(steps), trigger: () => undefined } };
}

/**
 * **The reactions to the outcome** (`event-engine-to-hit` R1, R4, R5, R9): Ace's Acrobatics (the
 * missed target's own), Turret Attack (an allied deployer's) and the bystanders, as triggers on the
 * landed outcome. They run after the attack's own consequences (Core p.61: "reactions resolve after
 * the action that triggers them"), read the outcome's final verdict, and are asked in the F2a order:
 * the target's own first, then everyone else's by initiative, then compile order. Each returns its
 * answered outcome, for the caller to link and splice.
 */
export function outcomeReactions(ctx: ToHitReactionContext): ToHitReactionOutcome[] {
  if (!reactionsOpen(ctx)) return [];
  const offers = [...compileSelfRoutedMissReactionOffers(ctx), ...compileTurretOffers(ctx), ...compileBystanderOffers(ctx)];
  const initiative = (id: string): number => {
    const i = ctx.state.order.indexOf(id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  const key = (offer: ToHitReactionOffer, idx: number): number[] => {
    const who = offer.who(ctx);
    return [who === ctx.target.id ? 0 : 1, initiative(who), idx];
  };
  const ordered = offers
    .map((offer, idx) => ({ offer, k: key(offer, idx) }))
    .sort((a, b) => a.k[0]! - b.k[0]! || a.k[1]! - b.k[1]! || a.k[2]! - b.k[2]!)
    .map(({ offer }) => offer);
  return ordered.map((offer) => offer.outcome(ctx, answerOf(offer, ctx)));
}
