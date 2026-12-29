/**
 * The encounter room's **pre-dice gate ladder** — the fixed-order rejection arms every gameplay
 * resolution intent must pass before a single die is drawn.
 *
 * Pure over an explicit context, following the shape `./encounterEphemeralBroadcast.ts`'s header
 * settles and `./encounterPreRollProjection.ts` extends (`decisions/0159`): one context type per
 * concern carrying only that concern's *seams* (here: the loaded overlay — the authoritative
 * `EncounterState` is the thing being *read*, so it stays a parameter of its own, exactly as
 * `projectWithPreRollChoices` keeps `state` a parameter); the context first, then the call's own
 * arguments; and the doc comments travel with the code they document.
 *
 * ## What a gate returns, and who turns it into a rejection
 *
 * Every function here answers with a {@link GateVerdict} — the repo's shared `Result`
 * (`CODE_STYLE.md`'s "`Result`, never `throw`") carrying a {@link GateRejection} on the failure
 * arm. **This module never touches a socket.** `EncounterRoom` stays the single wire-facing
 * object: it turns a returned `err` into its own `rejectIntent(actorId, reason, category)` call
 * and returns. The `{reason, category}` pair is the exact observable the player's client
 * receives, and `backend/src/encounterGatePrecedence.pin.test.ts` asserts it verbatim.
 *
 * ## The eleven arms, in order — and where the boundary of this module falls
 *
 * | # | gate | category | lives |
 * |---|---|---|---|
 * | 1 | held-action lockout (`activation.heldActions[source]`) | `illegal` | {@link checkHeldActionLockout} |
 * | 2 | `checkBudget` | `economy` | {@link checkPreDiceGateLadder} |
 * | 3 | `checkActionUseLegality` (the once-per-turn ledger) | `illegal` | {@link checkPreDiceGateLadder} |
 * | 4 | `checkGrantedActionLegality` | `illegal` | {@link checkActivateGates} |
 * | 5 | `checkActivateSiteRange`, then `checkActivateUnitReach`, then `checkCoveringFireCast` | `illegal` | {@link checkActivateGates} |
 * | 6 | the directed-deploy pick count | `illegal` | {@link checkActivateGates} |
 * | 7 | `checkDirectedDeployPlacement` | `illegal` | {@link checkActivateGates} |
 * | 8 | `checkMineAdjacency` | `illegal` | {@link checkActivateGates} |
 * | 9 | `checkActorStatusLegality` | `illegal` | {@link checkPreDiceGateLadder} |
 * | 10 | the mid-attack lock | `illegal` | {@link checkPreDiceGateLadder} |
 * | 11 | `refereeIntent`'s plan rejection | from the plan | stays in `EncounterRoom` |
 *
 * **This order is observable behavior.** An actor tripping two arms at once sees the message of
 * whichever fires FIRST; reordering two arms compiles, keeps `bun test
 * backend/src/encounterRoom.test.ts` at 385/0, and changes what the table sees mid-fight. Every
 * adjacent pair is pinned in `encounterGatePrecedence.pin.test.ts`.
 *
 * **Arms 4-8 are NESTED, not peers.** They run only inside the `request_activate` block — which
 * is why they live in their own function ({@link checkActivateGates}), called from exactly one
 * place: inside `checkPreDiceGateLadder`'s `releaseCtx === undefined && intent.type ===
 * "request_activate"` guard. Arm 5 is nested further (`intent.site !== undefined` for the cell
 * half, `intent.target !== undefined` for the unit half), and 6-8
 * further still (a real `deployRequirement`), with 8 innermost (`deployRequirement.mine`).
 * Flattening any of that into eleven peers would compile and would change which arms are
 * reachable for which intents.
 *
 * ## The two ordering facts this module's boundary encodes
 *
 * Both are pinned in `encounterGatePrecedence.pin.test.ts`, and both are destroyed by an
 * innocuous-looking move:
 *
 *  - **Arm 1 runs BEFORE the bespoke-intent routing ladder; arms 2-10 run AFTER it.** That is why
 *    the lockout is a *separate exported function* rather than the first arm of
 *    `checkPreDiceGateLadder` — the room calls it, then runs its ~22-arm bespoke routing ladder
 *    (Hide/Disengage/Shut Down/Boot Up/Engage COMP/CON/Mount/Self-Destruct, the grapple trio,
 *    Search, the five deploy verbs, the five identity verbs, `end_attack`), then calls the rest of
 *    the ladder. Those bespoke verbs ring the same walls themselves, referee-side, in their own
 *    gates; folding arm 1 into the main ladder would silently stop the lockout applying to them.
 *  - **`request_dismount`/`request_eject`/`request_reload` dispatch AFTER this whole ladder**,
 *    deliberately, so they DO get the shared budget/ledger/status arms — and
 *    `checkActorStatusLegality`'s `STUNNED_ACTION_EXCEPTIONS` pins `act_dismount`/`act_eject` by
 *    id so a Stunned mech may still Eject (RAW p.78). That is why {@link GatedIntent} is wider
 *    than `GenericResolutionIntent`: those three reach here. Moving them up with their bespoke
 *    siblings is a rules regression that compiles.
 */
import {
  activeAttack,
  heldLockoutReason,
  weaponInstanceKey,
  type Cell,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  intentCost,
  checkBudget,
  isAttackLockContinuation,
  actionIdForIntent,
  checkActionUseLegality,
  backswingExcludedPartnerRefusal,
  checkActivateSiteRange,
  checkActivateUnitReach,
  checkCoveringFireCast,
  checkDirectedDeployPlacement,
  checkMineAdjacency,
  directedDeployRequirement,
  checkGrantedActionLegality,
  checkActorStatusLegality,
  usableWhileJammed,
  type LoadedOverlay,
  type GenericResolutionIntent,
  type ReleaseContext,
} from "@lancer-vtt/rules";
import {
  err,
  ok,
  resolutionSource,
  type EncounterIntent,
  type EncounterRejectionCategory,
  type RequestActivate,
  type RequestDismount,
  type RequestEject,
  type RequestMove,
  type RequestReload,
  type Result,
} from "@lancer-vtt/shared";
import { statusLegalityShape } from "./encounterIntentShapes";

/**
 * The exact pair a tripped gate hands back — and the exact pair the player's client receives,
 * because `EncounterRoom.rejectIntent` passes both straight through to
 * `encounter_command_rejected`. Asserted verbatim (never by substring) in
 * `encounterGatePrecedence.pin.test.ts`.
 */
export type GateRejection = {
  /** The player-facing message. */
  reason: string;
  /** The rejection class the client renders it as. */
  category: EncounterRejectionCategory;
}

/** A gate's answer: `ok(undefined)` to fall through to the next arm, `err(...)` to reject. */
export type GateVerdict = Result<void, GateRejection>;

/**
 * The seams the gate ladder needs, and nothing else — just the one.
 *
 * - `overlay` — the loaded action overlay (`EncounterRoomArgs.overlay`), a `readonly` injected
 *   collaborator. It is **required**, not optional, at every call site that takes it: every
 *   non-Protocol granted `request_activate` derives a ledger id unconditionally, so omitting it
 *   would silently fall back to the small engine-test `SEED_OVERLAY` fixture (which knows no real
 *   pack content) and misjudge a REAL Protocol action as non-Protocol.
 *
 * The authoritative `EncounterState` is deliberately NOT in here: it is the thing being read, not
 * a seam, so it travels as its own parameter (the shape `projectWithPreRollChoices` settled).
 */
export type GateLadderContext = {
  overlay: LoadedOverlay;
}

/**
 * The intent shapes that actually reach arms 2-10 at runtime: `GenericResolutionIntent` (what
 * survives to `refereeIntent`) **plus the Dismount/Eject/Reload trio**, which the room dispatches
 * off the far END of this ladder rather than routing off before it — see this module's header for
 * why that is a real rule and not an accident.
 */
export type GatedIntent = GenericResolutionIntent | RequestDismount | RequestEject | RequestReload;

/**
 * What {@link checkPreDiceGateLadder} is gating — the intent, and the held-action release it is
 * resolving under (`undefined` for an ordinary dispatch). One argument rather than two: see that
 * function's doc for why these two are genuinely one fact.
 */
export type GatedRequest = {
  intent: GatedIntent;
  /** Required, not optional: an ordinary dispatch states `undefined` rather than omitting it. */
  releaseCtx: ReleaseContext | undefined;
}

/**
 * **Arm 1 — the held-action lockout** (RAW Core pp. 71-72, "cannot move, act, or take reactions"
 * while holding).
 *
 * Runs ahead of EVERY routing branch in the room (Hide/Disengage/Search/Grapple/… included, not
 * just the generic attack/activate flow), which is why it is its own exported function rather
 * than the first arm of {@link checkPreDiceGateLadder} — see this module's header.
 *
 * GM `force_*` overrides are exempt: the two-tier discipline means a force command deliberately
 * bypasses tactical constraints like this one, never a hard-enforced player command. Reaction
 * intents (Overwatch) land here too via `resolutionSource`, but Overwatch's OWN dedicated held
 * check (room-side, mirroring `checkReactionStatusLegality`'s two landing sites) makes this one
 * redundant-but-armed for it specifically — no harm, one less special case to carve out.
 * **`releaseCtx`** is the one deliberate exception: a release resolves the readied intent WHILE
 * the hold is still armed by design (cleared as part of that same batch) — so the preparer's own
 * release is exempted, but nothing else is (a release intent naming some OTHER held combatant as
 * its source would still trip this wall).
 *
 * Takes no {@link GateLadderContext}: this arm needs no seams at all, only the state and the
 * request. A context type with nothing in it would be ceremony.
 */
export function checkHeldActionLockout(
  state: EncounterState,
  intent: Exclude<EncounterIntent, RequestMove>,
  releaseCtx: ReleaseContext | undefined,
): GateVerdict {
  if (!intent.type.startsWith("force_")) {
    const source = resolutionSource(intent);
    const held = state.activation.heldActions[source];
    if (held !== undefined && releaseCtx?.preparer !== source) {
      return err({
        reason: heldLockoutReason(source, held),
        category: "illegal",
      });
    }
  }
  return ok(undefined);
}

/**
 * **Arms 4-8 — the `request_activate`-only sub-ladder**, in order: granted-action legality, the
 * activate reach (a thrown site, or a unit target), the directed-deploy pick count, the directed-deploy placement
 * wall, and the mine-adjacency addition.
 *
 * These five are **nested**, not peers — see this module's header. This function is called from
 * exactly one place ({@link checkPreDiceGateLadder}'s `releaseCtx === undefined && intent.type ===
 * "request_activate"` guard), and the nesting *inside* it (arm 5 under `intent.site !==
 * undefined`; 6-8 under a real `deployRequirement`; 8 under `deployRequirement.mine`) is the
 * source-order contract the precedence pin's rows 4-5 through 8-9 assert.
 */
export function checkActivateGates(
  ctx: GateLadderContext,
  state: EncounterState,
  intent: RequestActivate,
): GateVerdict {
  // Granted-`request_activate` legality: the granted-action sibling of the once-per-turn wall
  // in the caller —
  // Protocol start-of-turn timing (whenever the action IS Protocol-activation, cap or no
  // cap) AND the resolved affordance's frozen `cap` frequency (round/scene via the shared predicate;
  // a Protocol's rare `1/turn` cap via the protocol-safe ledger). A non-Protocol `1/turn`
  // granted action is already covered by `checkActionUseLegality` in the caller (the same
  // `actionUses` ledger) — this predicate stands down for it.
  const grantedVerdict = checkGrantedActionLegality({
    state,
    actor: intent.actor,
    action: intent.action,
    overlay: ctx.overlay,
  });
  if (!grantedVerdict.ok) return err({ reason: grantedVerdict.error, category: "illegal" });
  // Thrown-deployable reach: when the activate carries a `site` (the
  // cell-pick throw path — Smoke/HEX Charges), that cell must sit inside the action's own RAW
  // reach, frozen at spawn on `base.actionRanges`. Rung here, beside the other pre-dice activate
  // walls, so an out-of-range throw is a rejected no-op. An action with no frozen reach stands
  // the gate down.
  if (intent.site !== undefined) {
    const siteVerdict = checkActivateSiteRange({
      state,
      actor: intent.actor,
      action: intent.action,
      site: intent.site as Cell,
    });
    if (!siteVerdict.ok) return err({ reason: siteVerdict.error, category: "illegal" });
  }
  // The unit-target half of arm 5 (`npc-features-fielded-roster` Phase 16.1): an action aimed at a
  // combatant (Sniper's Mark, Crush Targeting) must reach it by the same frozen reach, with line of
  // sight. Runs after the site check, so an intent carrying both reads the site reason first.
  if (intent.target !== undefined) {
    const unitVerdict = checkActivateUnitReach({
      state,
      actor: intent.actor,
      action: intent.action,
      target: intent.target,
    });
    if (!unitVerdict.ok) return err({ reason: unitVerdict.error, category: "illegal" });
  }
  // Covering Fire's cast reach (Core p.97): the target within line of sight and Range of one of
  // the caster's Heavy ranged weapons, and within 10. Measured live off the loadout, not frozen.
  const coveringFire = checkCoveringFireCast({ state, actor: intent.actor, action: intent.action, ...(intent.target !== undefined ? { target: intent.target } : {}) });
  if (!coveringFire.ok) return err({ reason: coveringFire.error, category: "illegal" });
  // Directed-deploy placement: when `intent.action` gathers a
  // `deploy_object`/`deploy_mine` atom (Jericho's two cover sections, the turret drone's
  // single spawn cell, a mine's fixed 1-pick), `intent.sites` must be present, exactly the
  // atom's own pick count long, and each cell legal per `checkDirectedDeployPlacement` — the
  // SAME wall `interpretDeployObject`/`interpretDeployMine` itself runs (one shared
  // derivation, `deploy.ts`). Rung here, beside the sibling `site`-range gate just above, so
  // an illegal/missing/miscounted directed deploy is a REJECTED no-op (right category,
  // unchanged state) rather than the honest-no-op-with-warning `interpretDeployObject`/
  // `interpretDeployMine` alone would produce further down the pipeline (accepted intent, no
  // state change, no client-visible rejection).
  // `directedDeployRequirement` reads the SAME overlay+id `targetingFromOverlay`'s
  // browser row classification derives from, so the two can never independently
  // disagree about the pick count/size (or, for a mine, whether the mine-only wall below
  // applies). Stands down for a non-`deploy_object`/`deploy_mine` action (`undefined`) and
  // for the unresolved-template case (`"advisory"` — nothing here to validate a placement
  // against), which no real content reaches today: every authored `deploy_object` atom
  // carries a literal `sectionCount`, and `deploy_mine` never takes this arm at all.
  const deployRequirement = directedDeployRequirement({ ownerId: intent.actor, id: intent.action, overlay: ctx.overlay, state });
  if (deployRequirement !== undefined && deployRequirement !== "advisory") {
    const sites = intent.sites as Cell[] | undefined;
    if (!sites || sites.length !== deployRequirement.count) {
      return err({
        reason: `${intent.action}: expected ${deployRequirement.count} picked site(s), got ${sites?.length ?? 0}`,
        category: "illegal",
      });
    }
    const placementVerdict = checkDirectedDeployPlacement({
      state,
      deployerId: intent.actor,
      cells: sites,
      size: deployRequirement.size,
      ...(deployRequirement.placement ? { placement: deployRequirement.placement } : {}),
      // A ranged mine placement keeps its own picks apart ("not adjacent to each other"); the
      // adjacent-placement mine rule stays with `checkMineAdjacency` below, which names it.
      ...(deployRequirement.mine && deployRequirement.placement !== undefined ? { mine: true } : {}),
    });
    if (!placementVerdict.ok) return err({ reason: placementVerdict.error, category: "illegal" });
    // The mine-only ADDITION to the generic wall just above: Core p.106's "not adjacent to
    // any other mines," which Jericho's/the turret drone's
    // `checkDirectedDeployPlacement` has no reason to implement. Rung in the SAME pre-dice
    // ladder, right beside it, gated on `deployRequirement.mine` (set only for a `deploy_mine`
    // atom). `legalDirectedDeployCells`'s own
    // `mine` filter (the enumeration this same `checkDirectedDeployPlacement` call is built
    // on) already excludes a mine-adjacent cell from the wash the browser paints — this
    // explicit call is what turns that same wall into a REJECTED,
    // specifically-worded no-op here, rather than relying solely on the enumeration's
    // generic "not a legal placement" message.
    if (deployRequirement.mine) {
      const mineVerdict = checkMineAdjacency(state, sites[0]!);
      if (!mineVerdict.ok) return err({ reason: mineVerdict.error, category: "illegal" });
    }
  }
  return ok(undefined);
}

/**
 * **Arms 2-10 — the shared pre-dice ladder**, run AFTER the room's bespoke-intent routing ladder
 * and BEFORE the Dismount/Eject/Reload dispatch (this module's header explains why both of those
 * boundaries are load-bearing).
 *
 * The order is: `checkBudget` (2) → `checkActionUseLegality` (3) → the `request_activate`
 * sub-ladder (4-8, via {@link checkActivateGates}) → `checkActorStatusLegality` (9) → the
 * mid-attack lock (10). Arm 11 is `refereeIntent`'s own plan rejection and stays in the room.
 *
 * The lock/continuation/cost/ledger-id derivations at the top are **ladder-local by measurement**
 * — nothing after the ladder in `resolveIntentAfterReveal` reads `turn`, `lock`, `midAttack`,
 * `followupReservation`, `cost` or `actionId` — so they live here with the arms that consume
 * them, rather than being computed room-side and threaded in as a fourth parameter.
 *
 * `intent` and `releaseCtx` fold into one {@link GatedRequest} argument rather than becoming a
 * fourth parameter (the repo's `max-params-3` oxlint rule, gated on push): they are genuinely one
 * fact — *what is being resolved, and under whose held-action release* — and the room already
 * carries them as a pair from `resolveIntent` down through `resolveIntentAfterReveal`.
 */
export function checkPreDiceGateLadder(
  ctx: GateLadderContext,
  state: EncounterState,
  request: GatedRequest,
): GateVerdict {
  const { intent, releaseCtx } = request;
  // Attack-lock opener vs continuation: a Barrage shot is the OPENER
  // (charge the Full action) UNLESS this actor is already mid-attack, in which case it is a
  // CONTINUATION (no second charge) — and a Skirmish's Aux-rider shot is likewise a zero-charge
  // continuation of its own lock-open primary. The synced lock — not a wire flag — disambiguates
  // both, via the shared `isAttackLockContinuation` predicate. Read off the pre-apply state.
  const turn = state.activation.turn;
  const lock = activeAttack(state.activation);
  const midAttack = isAttackLockContinuation({ state, intent, lock });
  // Action-economy enforcement: a resolution intent is
  // gated by the per-actor action budget BEFORE any dice are drawn. An out-of-turn /
  // over-budget intent is a logged no-op (no resolve, no broadcast). The budget is
  // inert (always allows) on a state with no `turnBudget`. Manual GM-fiat
  // commands stay loose-validated — enforcement is for resolution intents only.
  // A mid-attack-lock **continuation** costs nothing — the action was charged on the
  // opener/primary — so the room zeroes the cost (intentCost is pure on the intent and can't see
  // the lock); the opener/primary and every other intent cost by `intentCost`.
  // Executioner's Backswing Cut follow-up is a FREE action — `stampBackswingFollowup` already
  // matched the reservation and
  // stamped `intent.consumeReservation`. Zero its cost here too (mirroring `midAttack`), so this
  // pre-dice budget/action-use gate passes; `refereeIntent` independently re-zeroes its own spend
  // sibling off the SAME stamped field.
  const followupReservation = intent.type === "request_attack" && intent.consumeReservation !== undefined;
  const cost =
    midAttack || followupReservation
      ? {
          actor: resolutionSource(intent),
          points: 0,
          reaction: false,
          label: followupReservation ? "backswing (follow-up)" : intent.type === "request_barrage" ? "barrage (continuation)" : intent.type === "request_full_tech" ? "full tech (continuation)" : "skirmish (rider)",
        }
      : intentCost(intent, ctx.overlay, state);
  // A release skips EVERY paid-at-prepare gate:
  // no action-point charge (the Quick action was already charged and ledgered AT `prepare`), no
  // once-per-turn re-stamp, and (in `refereeIntent`) no Ordnance re-check. It also structurally
  // CANNOT run `checkBudget`'s normal turn-gate — the preparer isn't `turn.actor` (someone else is
  // acting, out of turn is the whole point) and the shared `TurnBudget` belongs to whoever IS
  // acting, not the preparer, so charging it here would silently decrement a stranger's budget.
  // The `spend`/`actionId` fold in `refereeIntent` (siblings) is separately gated on
  // `releaseCtx === undefined` for the same reason.
  if (releaseCtx === undefined) {
    const verdict = checkBudget(state, cost);
    if (!verdict.ok) return err({ reason: verdict.error, category: "economy" });
  }
  // The once-per-turn action-use ledger: gated alongside the point budget above, before any
  // dice. Boost and
  // Overcharge are NOT re-checked here — Boost self-enforces in the domain reducer, and
  // Overcharge keeps its own dedicated `checkOverchargeLegality` referee-side (same ledger, its
  // own mech-only/on-turn walls + message). `actionIdForIntent` returns `null` (a no-op
  // `ok`) for a reaction, a mid-attack-lock continuation (a Barrage continuation or a
  // Skirmish's Aux rider), a Protocol-activation granted action, and `request_overcharge`
  // itself — that last `null` is what keeps this block's generic message from shadowing the
  // dedicated one referee-side.
  // `overlay: ctx.overlay` is REQUIRED here: every
  // non-Protocol granted `request_activate` derives a ledger id unconditionally,
  // so its Protocol carve-out check runs for every one of
  // them, not just the rare turn-grain-capped ones — omitting `overlay` silently falls back to
  // the small engine-test `SEED_OVERLAY` fixture (which knows no real pack content), so a REAL
  // Protocol action (e.g. Active Camouflage) would misjudge as non-Protocol and wrongly start
  // touching `actionUses`, dirtying the turn-virgin window Ordnance/Protocol timing depends on.
  const actionId = actionIdForIntent(intent, { midAttack, followupReservation, state, overlay: ctx.overlay });
  if (releaseCtx === undefined) {
    const actionUseVerdict = checkActionUseLegality({
      state,
      intent,
      actor: cost.actor,
      midAttack,
      followupReservation,
      overlay: ctx.overlay,
    });
    if (!actionUseVerdict.ok) {
      // A Backswing Cut follow-up aimed at the reservation's excluded partner never matched
      // `stampBackswingFollowup`, so it lands here as an ordinary second Skirmish. Name the real
      // reason (wrong target) instead of the generic once-per-turn text.
      const backswing =
        intent.type === "request_attack" && intent.target.kind === "unit"
          ? backswingExcludedPartnerRefusal(state, { attacker: intent.attacker, weapon: intent.weapon, targetId: intent.target.id })
          : undefined;
      return err({ reason: backswing ?? actionUseVerdict.error, category: "illegal" });
    }
  }
  // Arms 4-8 — the `request_activate`-only sub-ladder. NESTED inside this guard, never peers of
  // the arms around it: this is the only call site, and moving it out would change which arms are
  // reachable for which intents.
  if (releaseCtx === undefined && intent.type === "request_activate") {
    const activateVerdict = checkActivateGates(ctx, state, intent);
    if (!activateVerdict.ok) return activateVerdict;
  }
  // Status-keyed action legality: the
  // SAME generic seam as the once-per-turn ledger above — every core-verb intent reaching this
  // point (a reaction attack is routed separately, referee-side, through
  // `checkReactionStatusLegality`)
  // is gated on Stunned/Down-and-Out's can't-act + Jammed's legal-attack-set/tech-ban BEFORE any
  // dice. Hide/Disengage/Shut Down/Boot Up/Engage COMP/CON/Self-Destruct/Search/Grapple
  // break-release/the deploy-mine family/the six pilot↔mech identity verbs/`end_attack` never
  // reach here at all — they dispatch off `resolveIntentAfterReveal` BEFORE this ladder runs and
  // ring this SAME wall themselves, referee-side, in their own gates;
  // `end_attack` is the deliberate exception
  // there (bookkeeping, documented at its own dispatch site). A GM `gm_force`
  // never reaches this ladder (the room routes it to `refereeForce` first). A release (`releaseCtx`)
  // skips this too — "status legality for the readied verb" is among what
  // `prepare` already checked; re-running it at release would just re-gate the same fact a
  // second time (a status the preparer picked up mid-hold, e.g. Jammed, is a fire-time-VARIABLE
  // fact about the target/weapon, not the actor's own eligibility to have taken the action).
  if (releaseCtx === undefined && !(intent.type === "request_attack" && intent.reaction)) {
    const shape = statusLegalityShape(intent, ctx.overlay);
    // A weapon whose entry says it can be used while Jammed (the Tiger-Hunter Combat Sheathe).
    const firing = shape.weapon === undefined ? undefined : state.combatants[cost.actor]?.base.weapons?.find((w) => weaponInstanceKey(w) === shape.weapon || w.id === shape.weapon);
    const statusVerdict = checkActorStatusLegality({
      state,
      actor: cost.actor,
      actionId,
      ...shape,
      ...(firing !== undefined && usableWhileJammed(ctx.overlay, firing.id) ? { weaponUsableWhileJammed: true } : {}),
    });
    if (!statusVerdict.ok) return err({ reason: statusVerdict.error, category: "illegal" });
  }
  // Mid-attack lock: while the acting actor has an OPEN attack lock,
  // its OWN further actions are blocked (RAW Core p.62/p.70 — complete the attack before another
  // action) — EXCEPT continuing it (a Barrage continuation, or a Skirmish's eligible Aux-rider
  // shot — `midAttack`, `isAttackLockContinuation`) or ending it (`end_attack`, routed off
  // room-side before this ladder).
  // This gate catches Overcharge / free activations / Stabilize / Full Tech / an ineligible
  // second Skirmish weapon that would otherwise bypass the zeroed action-point budget. The
  // standard `move_token` is NOT gated (deliberately allowed mid-lock:
  // it's a move, not an action, so `barrage → fire ordnance → move → fire secondary` is legal).
  // It is scoped to the lock-HOLDER's own actions — another
  // actor's reaction (a different source) is never blocked, so a Brace/Overwatch triggered by a
  // shot resolves between shots.
  if (lock !== null && turn.phase === "acting") {
    const isReaction = intent.type === "request_attack" && intent.reaction === true;
    if (resolutionSource(intent) === turn.actor && !midAttack && !isReaction) {
      return err({
        reason: `mid-attack: ${turn.actor} must finish or end the attack before taking another action`,
        category: "illegal",
      });
    }
  }
  return ok(undefined);
}
