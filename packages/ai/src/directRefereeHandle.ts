/**
 * `DirectRefereeHandle` — the **headless** `MatchHandle`. Drives the referee family
 * (`refereeIntent`/`refereeMove`/`refereeCommand`, `@lancer-vtt/rules`) **in-process, no
 * transport, no sockets, no auth**. `backend/src/encounterRoom.ts` is a transport shell that
 * walks the referee's returned plan through its own REAL `EncounterHistory`; this handle is the
 * SAME shell shape with the transport stripped out — it owns its own REAL (not the referee's own internal
 * throwaway scratch-executor — see `./scratchExecutor.ts`'s doc) `EncounterHistory`, playing
 * exactly the role `EncounterRoom.history` plays, and applies the SAME plan-walk. Adjudication is
 * therefore identical to the live room **by construction**, not by re-derivation: this file never
 * re-implements a gate, a hook chain, or a resolve() call — it only dispatches to the referee
 * entry point the room would have used for a given op, then walks the returned `RefereePlan`.
 *
 * **Dispatch table** (mirrors `backend/src/encounterRoom.ts`'s `handle`/`resolveIntentAfterReveal`
 * if-chains — see that file's header + `backend/src/refereeDifferential.test.ts`'s `adjudicate`,
 * an existing test-local reproduction of the SAME routing this file makes a real, reusable one):
 *   - `{ kind: "command" }` whose `command.type` is one of the **nine `refereeCommand`-hooked
 *     types** (`activate_unit`/`end_turn`/`end_round`/`move_token`/`teleport_token`/`place_token`/
 *     `boost`/`prepare`/`set_door_state`, `@lancer-vtt/rules`'s exported `HOOKED_COMMAND_TYPES`,
 *     the single source of truth) → `refereeCommand`. Any
 *     other command type (`add_combatant`, `set_activation`, …) → a plain `history.applyCommand`,
 *     no referee involved — the room's own trailing fallback (`handle`'s last line).
 *   - `{ kind: "intent" }` whose `intent.type` is `request_move` → `refereeMove`; `request_end_turn`
 *     (the echo an `end_turn` prompt carries back, Panopticon's turn-end Lock On) →
 *     `refereeEndTurn`. Whose
 *     `intent.type` is one of the **`GenericResolutionIntent` family** (`request_attack`/
 *     `request_barrage`/`request_activate`/`request_stabilize`/
 *     `request_overcharge`/`request_full_tech`, `@lancer-vtt/rules`'s exported
 *     `GENERIC_INTENT_TYPES`) → `refereeIntent`.
 *     Anything else **throws** — a deliberate, narrow scope boundary (see below), not a silent
 *     no-op.
 *
 * **Why this scope is enough (and what's deliberately NOT covered).** Today's bot policy
 * (`./autoplay.ts`/`./promptPolicy.ts`) only ever submits `request_move`, `request_attack`
 * (ram/grapple/improvised all ride the SAME `RequestAttack` shape), a lone-Superheavy
 * `request_barrage` (the referee auto-closes its lock), the three turn-lifecycle
 * commands, and prompt re-submits of those SAME two intent types (`withRecordedChoice` merges an
 * answer into any choices-bearing shape as of `silent-equipment-autopick`, but this policy only
 * ever SUBMITS those two). The four bespoke
 * pre-ladder families
 * (`refereeSelfAction`/`refereeContestAction`/`refereeDeployAction`/`refereeIdentityAction`) and
 * the post-ladder `refereeSharedGateAction` cover intents (Hide, Grapple, Deploy Drone/Mine,
 * Mount/Jockey, Dismount/Eject/Reload, …) today's policy never emits — routing them is future
 * scope (a policy that emits them needs new dispatch branches here, not a re-derivation of the
 * referee itself).
 *
 * **The room's pre-referee "shared gate ladder" is deliberately SKIPPED here** (budget /
 * once-per-turn ledger / granted-activate legality / actor-status legality / mid-attack-lock /
 * held-action lockout — `resolveIntentAfterReveal`'s own inline checks, NEVER composed inside any
 * `refereeXxx` function or exported from `packages/rules`). This is the SAME sanctioned shortcut
 * `refereeDifferential.test.ts`'s header documents and justifies: the ladder is a fast pre-dice
 * reject in front of machinery the underlying reducer independently re-enforces when the
 * referee's own scratch pass actually applies `spend_action`/`apply_resolved` — so an illegal op
 * doesn't silently succeed here, it surfaces as a `plan.rejection` (or an `applyCommand` failure)
 * from *further down* the SAME call, just without the ladder's faster/friendlier pre-check
 * message. The bot policy is itself expected to only ever propose legal ops (`./legality.ts`'s own
 * budget/turn-aware generation), so in practice this ladder is a pass-through for autoresolution
 * exactly like the differential test's pre-verified-legal script — but a general-purpose caller
 * that wants the room's exact fast-reject messages/categories for a candidate ILLEGAL op would
 * need this ladder composed. Also skipped: `revealConcealed`'s
 * pre-referee auto-reveal (fog-of-war-only, irrelevant to a full-information deathmatch engine).
 * Both gaps are flagged here for the same reason the differential test flags its own: so a future
 * reader doesn't mistake "not built" for "forgotten."
 */
import { EncounterHistory, withFeatureReveals, type EncounterCommand, type EncounterState, type ForwardLogEntry } from "@lancer-vtt/domain";
import type { Compendium } from "@lancer-vtt/compendium";
import {
  GENERIC_INTENT_TYPES,
  HOOKED_COMMAND_TYPES,
  refereeCommand,
  refereeIntent,
  refereeEndTurn,
  refereeMove,
  isResolutionBroadcastRider,
  MOVE_CHECKPOINT_CONSUMERS,
  SEED_OVERLAY,
  type DiceSource,
  type GenericResolutionIntent,
  type LoadedOverlay,
  type RefereeHookedCommand,
  type RefereePlan,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { EncounterIntent, RequestEndTurn, RequestMove } from "@lancer-vtt/shared";
import type { MatchHandle, MatchObservation, MatchOp } from "./matchHandle";
import { timeReferee } from "./perfHooks";

export type DirectRefereeHandleArgs = {
  /** The starting encounter state — this handle owns it from here; the caller should not mutate or reuse the object afterward (mirrors `EncounterRoom`'s own constructor contract). */
  state: EncounterState;
  /**
   * The dice source every referee call draws from. Inject `seededDiceSource(seed)`
   * (`@lancer-vtt/rules`) for byte-reproducible runs, or `randomDiceSource()` for a live-feeling
   * one-off. This handle never constructs its own — seeding is entirely the caller's call.
   */
  dice: DiceSource;
  /** Forwarded to `refereeDeployAction`-style compendium reads — unused by this handle's current dispatch scope (no bespoke families routed yet) but threaded through `EncounterHistory` for constructor shape-parity, exactly like the referee's own scratch executor. */
  compendium?: Compendium;
  /** Defaults to `SEED_OVERLAY` (mirrors every other referee ctx default in this codebase). */
  overlay?: LoadedOverlay;
  /** The attribution identity every submission is stamped as (mirrors `WsMatchHandle`'s GM-slot `actorId` — there's no auth here, so this is just a command-log label). Defaults to `"gm"`. */
  actorId?: string;
};

/** Build the `MatchObservation` for a resolved `RefereePlan`, once its `entries` have already been applied to the REAL history. `resolutionSteps` is read off the primary entry's resolution rider exactly like the room's own `applyRefereePlanEntries` does (`isResolutionBroadcastRider`) — absent on every non-generic-resolve plan (the nine hooked commands, a halted/rejected plan), which is why it defaults to `[]` rather than assuming one. */
function observationFor(state: EncounterState, plan: RefereePlan): MatchObservation {
  const primaryRider = plan.entries[0]?.broadcastRider;
  const resolutionSteps = isResolutionBroadcastRider(primaryRider) ? primaryRider.resolution.steps : [];
  // The `about` breadcrumb off the SAME primary rider (`resolution-narration` 2.4) — omitted
  // entirely (never `about: undefined`) when the rider carries none, so an `exactOptionalPropertyTypes`
  // consumer sees the field's absence, not an explicit undefined.
  const about = isResolutionBroadcastRider(primaryRider) ? primaryRider.resolution.about : undefined;
  return {
    state,
    resolutionSteps,
    ...(about ? { about } : {}),
    prompt: plan.needsDecision ?? null,
    rejection: plan.rejection ? { reason: plan.rejection.message, category: plan.rejection.category } : null,
  };
}

/**
 * The direct-referee `MatchHandle` — headless, pure `@lancer-vtt/ai`/`@lancer-vtt/rules`/
 * `@lancer-vtt/domain` composition, no backend/ws/cli edge — this package stays backend-free.
 * See this file's header for the full dispatch + scope-boundary rationale.
 */
export class DirectRefereeHandle implements MatchHandle {
  private readonly history: EncounterHistory;
  private readonly dice: DiceSource;
  private readonly overlay: LoadedOverlay;
  readonly actorId: string;

  constructor(args: DirectRefereeHandleArgs) {
    const { state, dice, compendium, overlay = SEED_OVERLAY, actorId = "gm" } = args;
    this.history = new EncounterHistory({ state, compendium });
    this.dice = dice;
    this.overlay = overlay;
    this.actorId = actorId;
  }

  async getState(): Promise<EncounterState> {
    return this.history.state;
  }

  /**
   * The retained forward log so far (`EncounterHistory.resolvedLog()`) — a superset of the
   * `MatchHandle` interface, exposed for the byte-reproducibility proof (`./directRefereeHandle.
   * test.ts`) and any caller that wants the full trace, not just the final state.
   */
  resolvedLog(): ForwardLogEntry[] {
    return this.history.resolvedLog();
  }

  async submit(op: MatchOp): Promise<MatchObservation> {
    return this.submitSync(op);
  }

  /**
   * `submit`'s genuinely synchronous core (no `await` inside — the `async` above is purely for
   * `MatchHandle`'s Promise-returning contract). Exposed directly for `search.ts`'s chance-node
   * bucketing: a tight search recursion applying thousands of forced-dice referee submissions
   * can't afford Promise microtask overhead in the hot loop, and calling THIS SAME method (not a
   * re-derived copy, not a second dispatch table) keeps adjudication identical to the live room by
   * construction. `timeReferee` (`./perfHooks.ts`) is a no-op wrapper unless explicitly enabled —
   * a single boolean check when disabled.
   */
  submitSync(op: MatchOp): MatchObservation {
    return timeReferee(() => (op.kind === "command" ? this.submitCommand(op.command) : this.submitIntent(op.intent)));
  }

  /** Apply `plan.entries`, in order, through the REAL history — byte-identical to the referee's own scratch pass by construction: the SAME commands through the SAME reducer in the SAME order, plus the room's `features_revealed` fold on each resolution entry. Runs unconditionally — safe even when `plan.rejection` is also set, since `refereeMove`'s one genuinely mixed mode (an authored `on_move` commits before `move_token` re-validates and reducer-rejects) needs its already-committed entries applied for real too (mirrors `applyMoveIntent`'s own "entries then check rejection" order); every other referee entry point's rejection mode carries empty `entries` anyway, so applying is a no-op there. */
  private applyPlan(plan: RefereePlan): MatchObservation {
    for (const entry of plan.entries) {
      // The room's reveal on use (`decisions/0207`), folded the same way so the two logs stay one.
      const rider = isResolutionBroadcastRider(entry.broadcastRider) ? entry.broadcastRider : undefined;
      const command = rider === undefined ? entry.command : withFeatureReveals({ command: entry.command, resolution: rider.resolution, state: this.history.state, actorId: this.actorId });
      unwrap(this.history.applyCommand(command, this.actorId));
    }
    return observationFor(this.history.state, plan);
  }

  private submitCommand(command: EncounterCommand): MatchObservation {
    if (!HOOKED_COMMAND_TYPES.has(command.type)) {
      // The room's own trailing fallback (`handle`'s last line): a plain apply, no referee
      // composition at all (e.g. `add_combatant`, `set_activation`).
      const result = this.history.applyCommand(command, this.actorId);
      if (!result.ok) {
        return { state: this.history.state, resolutionSteps: [], prompt: null, rejection: { reason: result.error.message } };
      }
      return { state: this.history.state, resolutionSteps: [], prompt: null, rejection: null };
    }
    const plan = refereeCommand(this.history.state, command as RefereeHookedCommand, {
      actorId: this.actorId,
      dice: this.dice,
      overlay: this.overlay,
    });
    return this.applyPlan(plan);
  }

  private submitIntent(intent: EncounterIntent): MatchObservation {
    if (intent.type === "request_move") {
      const plan = refereeMove(this.history.state, intent as RequestMove, {
        actorId: this.actorId,
        dice: this.dice,
        overlay: this.overlay,
        checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS,
      });
      return this.applyPlan(plan);
    }
    if (intent.type === "request_end_turn") {
      const plan = refereeEndTurn(this.history.state, intent as RequestEndTurn, { actorId: this.actorId, dice: this.dice, overlay: this.overlay });
      return this.applyPlan(plan);
    }
    if (GENERIC_INTENT_TYPES.has(intent.type)) {
      const plan = refereeIntent(this.history.state, intent as GenericResolutionIntent, {
        actorId: this.actorId,
        dice: this.dice,
        overlay: this.overlay,
        checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS,
      });
      return this.applyPlan(plan);
    }
    // Deliberately out of scope, not a silent no-op — see this file's header "why this scope is
    // enough." A future caller that needs a bespoke-family intent (Hide, Grapple, Deploy Drone,
    // Mount, …) adds its own dispatch branch here; it must not be guessed at.
    throw new Error(
      `DirectRefereeHandle: unrouted intent type "${intent.type}" — only "request_move" and the GenericResolutionIntent family are dispatched (the v1 autoresolution bot policy's own submission surface); see this file's header for the documented scope boundary.`,
    );
  }
}
