/**
 * The encounter room's **bespoke-intent routing table** — which of the four self-gating referee
 * entry points each bespoke verb is routed off to, before the shared pre-dice gate ladder runs.
 *
 * Pure data plus four type predicates over it, following the shape
 * `./encounterEphemeralBroadcast.ts`'s header settles and `./encounterGateLadder.ts` extends
 * (`decisions/0159`). This module takes **no context at all**: routing reads nothing but
 * `intent.type`, so there are no seams to carry — a context type with nothing in it would be
 * ceremony (the same call `checkHeldActionLockout` makes). `EncounterRoom` stays the single
 * wire-facing object and keeps every `this` field; it asks this module *which* referee a verb
 * belongs to and then calls its own `resolve*ActionIntent` method, which is where `this.dice` /
 * `this.history` / `this.overlay` live.
 *
 * ## Where this table is rung, and why that position is load-bearing
 *
 * The room's `resolveIntentAfterReveal` runs three things in a fixed order, and all three
 * boundaries are observable behavior pinned by `backend/src/encounterGatePrecedence.pin.test.ts`:
 *
 * 1. **Arm 1 of the gate ladder** — the held-action lockout (`checkHeldActionLockout`,
 *    `./encounterGateLadder.ts`). It runs ABOVE this table so the lockout applies to every verb
 *    below, not just the generic attack/activate flow.
 * 2. **This table** — the ~22 bespoke arms. Each verb here rings the same walls itself,
 *    referee-side, in its own gate, which is why it never reaches arms 2-10.
 * 3. **Arms 2-10** — the shared pre-dice ladder (`checkPreDiceGateLadder`), and then the
 *    Dismount/Eject/Reload dispatch BELOW it.
 *
 * A table rung above arm 1, or below the shared ladder, compiles and changes what the table sees
 * mid-fight. Never move it.
 *
 * **Dismount / Eject / Reload are deliberately NOT in this table**, even though they look like
 * siblings of the identity verbs (Mount is here; Dismount is not). They dispatch AFTER arms 2-10
 * so they DO get the shared budget/ledger/status arms — `checkActorStatusLegality`'s
 * `STUNNED_ACTION_EXCEPTIONS` pins `act_dismount`/`act_eject` by id so a Stunned mech may still
 * Eject (RAW p.78). Their referee entry point is `refereeSharedGateAction`, the one that is NOT
 * self-gating, and moving them up into this table is a rules regression that compiles.
 *
 * ## Why the table is exhaustive by construction
 *
 * {@link BESPOKE_INTENT_ROUTES} is typed as a mapped object over
 * `BespokeRoutedIntent["type"]` — the union of the four rules-side referee intent unions'
 * discriminants — with each row's value constrained by {@link RefereeFor} to the family that
 * union actually belongs to. So a **missing** verb is a compile error (an unimplemented key), and
 * a verb pointed at the **wrong** referee is a compile error (the value doesn't match
 * `RefereeFor<K>`). There is no drift window between this table and the referee entry points'
 * own declared intent unions; adding a verb to `SelfActionIntent` et al. reddens tsc here until
 * the row lands.
 */
import type {
  ContestActionIntent,
  DeployActionIntent,
  GmDamageIntent,
  IdentityActionIntent,
  SelfActionIntent,
} from "@lancer-vtt/rules";
import type { EncounterIntent, RequestEndTurn, RequestMove } from "@lancer-vtt/shared";

/**
 * Every intent this table routes — the union of the four self-gating referee entry points' own
 * declared intent unions. Deliberately excludes `SharedGateActionIntent` (Dismount/Eject/Reload):
 * see the header for why those three dispatch off the FAR END of the gate ladder instead.
 */
export type BespokeRoutedIntent = SelfActionIntent | ContestActionIntent | DeployActionIntent | IdentityActionIntent | GmDamageIntent;

/** Which referee entry point a bespoke verb is routed to. */
export type BespokeReferee = "self" | "contest" | "deploy" | "identity" | "gmDamage";

/**
 * What can reach the routing table at runtime: every `EncounterIntent` except `RequestMove` and
 * `RequestEndTurn`, both of which `handle`'s `encounter_intent` case routes off (to
 * `applyMoveIntent`/`applyEndTurnIntent`) long before `resolveIntent` is called
 * (`silent-equipment-autopick` Phase 4 added the second exclusion, mirroring the first exactly).
 */
export type RoutableIntent = Exclude<EncounterIntent, RequestMove | RequestEndTurn>;

/** The referee a given verb's own rules-side intent union assigns it — the constraint that makes {@link BESPOKE_INTENT_ROUTES} checkable rather than a hand-maintained list. */
type RefereeFor<K extends BespokeRoutedIntent["type"]> = K extends SelfActionIntent["type"]
  ? "self"
  : K extends ContestActionIntent["type"]
    ? "contest"
    : K extends DeployActionIntent["type"]
      ? "deploy"
      : K extends IdentityActionIntent["type"]
        ? "identity"
        : K extends GmDamageIntent["type"]
          ? "gmDamage"
          : never;

/**
 * **The routing table** — one row per bespoke verb, in the four families the room used to spell
 * out as ~22 hand-written `if (intent.type === "…") return this.resolveXActionIntent(…)` arms.
 * The arms were mutually exclusive (each keyed on a distinct `intent.type`), so their relative
 * order was never observable — only the table's position as a whole is (see the header).
 *
 * **`"self"` — `refereeSelfAction`: the seven self-gating, no-interactive-dice verbs** (eight
 * rows: Hide has both tiers). Hide carries its own cover precondition, and its GM force tier —
 * a separate command, never a flag — skips the budget entirely; Disengage and Shut Down carry no
 * legality precondition; Boot Up rejects an actor that isn't Shut Down; Engage COMP/CON rejects a
 * non-cascade-immune-AI carrier or an already-Engaged actor (priced as a 0-point protocol,
 * mirroring Overcharge); Self-Destruct rejects a malformed `at`; End Attack is the explicit
 * abandon-after-one path — close the mid-attack lock, no resolution — and like Hide it carries
 * its own precondition (the actor must actually be mid-attack), draws no dice and fits no
 * budget/range flow, with a plan entry that carries no broadcast rider, so
 * `applyRefereePlanEntries` falls through to a plain `broadcastChange`. `refereeSelfAction`
 * composes each verb's own gate + step-build + economy fold as a `RefereePlan`. None of the seven
 * can return a `needsDecision`.
 *
 * **`"contest"` — `refereeContestAction`: the four contest-drawing, no-interactive-dice verbs**
 * (five rows: Grapple release has both tiers). The Grapple break draws its own HULL-vs-HULL contest; the release pair (gameplay + GM force)
 * mirrors Hide's own two-tier shape; the Grapple contest is the same-Size turn-start HULL-vs-HULL
 * tiebreak; Search is the stealth-countering Quick action (Sensors-range + LoS gate,
 * SYSTEMS-vs-AGILITY contest). `refereeContestAction` composes each verb's own gate + contest
 * draw (over the room's dice, keeping the apply itself roll-free) + step-build + economy fold as
 * a `RefereePlan`. None of the four can return a `needsDecision`.
 *
 * **`"deploy"` — `refereeDeployAction`: the five drone/mine verbs.** Deploy Drone/Mine carry
 * their own placement legality (adjacency + free-cell, mine ALSO not-adjacent-to-another-mine)
 * and mint a fresh combatant as a step of their atomic batch; Detect/Disarm Mine draw their own
 * non-interactive SYSTEMS-vs-DC check dice; Detonate Mine reuses the SAME burst the proximity
 * trigger sweep fires. `refereeDeployAction` composes each verb's own gate + step-build (+
 * combatant mint / destruction-consequence chain) + economy fold as a `RefereePlan`. **Disarm
 * Mine can return a `needsDecision`**: a failed check detonates the mine with `interactive: true`,
 * so a caught mech's System Trauma pick round-trips to its owner (`mine-detect-disarm` 2.2). The
 * other four cannot.
 *
 * **`"identity"` — `refereeIdentityAction`: the six PRE-LADDER pilot↔mech identity verbs.**
 * Mount is routed off here rather than through the shared ladder because a Mount intent is
 * dispatched by the ON-FOOT PILOT (never the Stunned mech `STUNNED_ACTION_EXCEPTIONS` gates), so
 * it never needs the generic status-legality seam — unlike Dismount/Eject, which do (see the
 * header). Jockey/Shake-Off draw their own HULL/GRIT contest non-interactively, and Jockey Menu
 * its own heat/damage cascade; Ride/Ride-Dismount draw no dice at all (a willing ally always
 * attaches/detaches). `refereeIdentityAction` composes each verb's own gate + contest/cascade draw
 * + step-build (+ destruction-consequence chain for Jockey Menu) + economy fold as a
 * `RefereePlan`. **Jockey Menu's Damage option CAN return a `needsDecision`** — its cascade runs
 * `interactive: true`, so a carrier driven to 0 HP raises the CARRIER owner's System Trauma pick
 * (Core p.80) rather than the engine auto-picking (`silent-equipment-autopick` Phase 3). The other
 * five verbs, and Jockey Menu's Distract and Shred options, cannot.
 *
 * **`"gmDamage"` — `refereeGmDamage`: the one GM-adjudicated damage verb, and the odd one out of
 * the five families in two ways that matter here.** First, it is the ONLY bespoke verb with **no
 * actor at all** — the GM is the source, so the intent names only its target and there is no
 * budget, turn or status gate for it to ring; its "gate" is a shape check (target exists, amount
 * is a sane non-negative integer) plus the GM-only wall `canResolveIntent` holds in front of the
 * room. Second, **it CAN return a `needsDecision`**, as Jockey Menu and Disarm Mine above can: it
 * threads `interactive: true` into the damage cascade, so a Structure check's System Trauma row
 * genuinely round-trips a prompt to the target's owner instead of silently auto-picking which of
 * their systems explodes. Its room-side method, like the identity and deploy ones, routes
 * `plan.needsDecision`; the self and contest methods may ignore it.
 */
export const BESPOKE_INTENT_ROUTES: { readonly [K in BespokeRoutedIntent["type"]]: RefereeFor<K> } = {
  request_hide: "self",
  request_disengage: "self",
  request_shutdown: "self",
  request_boot_up: "self",
  request_engage_compcon: "self",
  request_take_back_compcon: "self",
  request_self_destruct: "self",
  end_attack: "self",
  stop_barrage_as_skirmish: "self",

  request_grapple_break: "contest",
  request_grapple_release: "contest",
  request_grapple_contest: "contest",
  request_search: "contest",

  request_deploy_drone: "deploy",
  request_deploy_mine: "deploy",
  request_detect_mine: "deploy",
  request_disarm_mine: "deploy",
  request_detonate_mine: "deploy",

  request_mount: "identity",
  request_jockey: "identity",
  request_jockey_menu: "identity",
  request_shake_off: "identity",
  request_ride: "identity",
  request_ride_dismount: "identity",

  request_gm_damage: "gmDamage",
};

/**
 * The table as a runtime lookup. Built off {@link BESPOKE_INTENT_ROUTES} rather than restated, so
 * the compile-checked rows above stay the only place a verb's referee is written down; a
 * non-bespoke verb (an attack, an activate, Dismount/Eject/Reload) simply misses and falls
 * through to the shared gate ladder.
 */
const ROUTE_OF: ReadonlyMap<string, BespokeReferee> = new Map(Object.entries(BESPOKE_INTENT_ROUTES));

/**
 * Which referee entry point routes this verb, or `undefined` for an intent that belongs to the
 * generic pipeline (and therefore takes the shared pre-dice gate ladder).
 */
export function bespokeRefereeFor(intent: RoutableIntent): BespokeReferee | undefined {
  return ROUTE_OF.get(intent.type);
}

/*
 * The four predicates below are the room's whole routing ladder. Each is a one-line table read
 * plus a `intent is …` narrowing assertion — the assertion is what lets the room keep calling its
 * strongly-typed `resolve*ActionIntent` methods with no cast, AND what leaves `intent` narrowed
 * to exactly `GenericResolutionIntent | RequestDismount | RequestEject | RequestReload` below the
 * ladder, which is the shape `checkPreDiceGateLadder` takes. The assertions are safe by the
 * construction in this module's header: `RefereeFor<K>` makes a row that names the wrong family
 * a compile error, so `bespokeRefereeFor(intent) === "self"` cannot be true for an intent outside
 * `SelfActionIntent`.
 */

/** Routed to `refereeSelfAction` — see {@link BESPOKE_INTENT_ROUTES}'s `"self"` paragraph. */
export function isSelfActionIntent(intent: RoutableIntent): intent is SelfActionIntent {
  return bespokeRefereeFor(intent) === "self";
}

/** Routed to `refereeContestAction` — see {@link BESPOKE_INTENT_ROUTES}'s `"contest"` paragraph. */
export function isContestActionIntent(intent: RoutableIntent): intent is ContestActionIntent {
  return bespokeRefereeFor(intent) === "contest";
}

/** Routed to `refereeDeployAction` — see {@link BESPOKE_INTENT_ROUTES}'s `"deploy"` paragraph. */
export function isDeployActionIntent(intent: RoutableIntent): intent is DeployActionIntent {
  return bespokeRefereeFor(intent) === "deploy";
}

/** Routed to `refereeIdentityAction` — see {@link BESPOKE_INTENT_ROUTES}'s `"identity"` paragraph. */
export function isIdentityActionIntent(intent: RoutableIntent): intent is IdentityActionIntent {
  return bespokeRefereeFor(intent) === "identity";
}

/** Routed to `refereeGmDamage` — see {@link BESPOKE_INTENT_ROUTES}'s `"gmDamage"` paragraph, including why this is the one bespoke family whose room-side method must route a `needsDecision`. */
export function isGmDamageIntent(intent: RoutableIntent): intent is GmDamageIntent {
  return bespokeRefereeFor(intent) === "gmDamage";
}
