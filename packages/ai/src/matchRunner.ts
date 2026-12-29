/**
 * **The match-runner core** — the loop ABOVE `autoplaySide` (`./autoplay.ts`): pick the side whose turn it genuinely is (from
 * `state.activation`), drive it to completion via `autoplaySide`, advance the round when both
 * sides are done, and repeat across rounds until the fight is `terminationCheck`-decided or a
 * backstop trips. `autoplaySide` already drives ONE side for one round-until-control-passes;
 * this file adds the cross-round loop, the round-boundary `end_round` submission, and the match-
 * level outcome taxonomy — it does not reimplement any of `autoplaySide`'s pick/submit/observe
 * plumbing.
 *
 * **Round transitions are a required, explicit `end_round` command — never automatic**
 * (`packages/domain/src/encounter/reducer.ts`'s `end_round` case; `activation.ts`'s
 * `roundComplete`/`ableUnactedOnSide`). `autoplaySide` returning `"completed"` only means
 * control passed away from the side it was driving — that can mean "the other side's turn,
 * same round" OR "the round is actually complete and waiting on `end_round`." This loop
 * disambiguates by reading `roundComplete(state)` directly after every `autoplaySide` call,
 * submitting `end_round` (as `handle.actorId`, mirroring `autoplaySide`'s own `activate_unit`/
 * `end_turn` attribution) whenever it's true, before picking the next side.
 *
 * **Termination is a thin adapter over `sitrepStatus`, not a forked deathmatch predicate**
 * (`@lancer-vtt/rules`'s pinned read seam). `sitrepStatus`'s no-sitrep branch already composes the SAME shared `sideEliminated`/
 * `livingActors` predicates this project would otherwise have had to author a sibling of — see
 * `sitrepTerminationCheck` below. The default `terminationCheck` is this adapter; a caller may
 * inject a different one (e.g. a test double), but production code should never hand-roll a
 * second deathmatch check.
 *
 * **The three-category outcome taxonomy** — kept honest, with no material-winner heuristic
 * folded into a "win":
 *   - `{ kind: "decided"; winner: Side | "draw" }` — `terminationCheck` fired. `"draw"` is
 *     first-class (mirrors `SitrepStatus.winner`'s own `Side | "draw"` shape — both allegiances
 *     eliminated at once, or a sitrep's own no-victor read).
 *   - `{ kind: "inconclusive"; reason: "round_cap" }` — the hard round-cap backstop tripped
 *     (generous configurable default; real fights rarely run this long). Diagnostically distinct
 *     from a kill — a caller (the Monte-Carlo sweep) must never fold this into a win-rate.
 *   - `{ kind: "aborted"; reason: "watchdog"; detail: string }` — a hard FAILURE, never a
 *     tolerated result: the bot made no progress (a rejected-command loop, an unresolved prompt,
 *     an activation that never reached `end_turn`, activation-pick bookkeeping stuck outside a
 *     round boundary, or a full round that produced zero state delta AND zero real submissions —
 *     see `anyRealSubmission`'s header for why the latter clause requires BOTH: a round where
 *     real attacks were submitted but happened to net zero damage (a miss, a hit reduced to 0 by
 *     resistance) is legitimate combat variance, not a stall, and must NOT trip this). This
 *     is a real engine/policy bug to file and fix — a caller must surface it loudly, never retry
 *     silently or count it as a loss/draw.
 *
 * **Optional per-side `moveSelectorFor`.** The plain `moveSelector` field drives BOTH sides'
 * `autoplaySide` calls; a head-to-head harness needs a search-backed policy on one side and the
 * 1-ply advisor (`argmaxMoveSelector`) on the other, which one shared selector can't express.
 * `moveSelectorFor` is an optional `(side) => MoveSelector | undefined` consulted PER
 * `autoplaySide` call, keyed on whichever side is actually up next (`sideToDrive`'s own read, not
 * a static pc/npc split — mirroring how the engine itself alternates per-activation, not
 * per-side-block). Omitted, the resolved per-side selector is exactly the plain `moveSelector`
 * field and no new branch is exercised (`matchRunner.test.ts`'s "no moveSelectorFor → default
 * path" case pins this). Returning `undefined` for a given side falls back to `moveSelector` too,
 * so a partial map — e.g. only `pc` overridden — is a legitimate caller shape.
 */
import { ableUnactedOnSide, roundComplete, sideOf, type EncounterState, type Side } from "@lancer-vtt/domain";
import type { Compendium } from "@lancer-vtt/compendium";
import { sitrepStatus, type LoadedOverlay, SEED_OVERLAY } from "@lancer-vtt/rules";
import { autoplaySide, DEFAULT_MAX_ACTIVATIONS, DEFAULT_MAX_STEPS, type PromptPolicy } from "./autoplay";
import type { MatchHandle } from "./matchHandle";
import type { FeatureTerm } from "./evaluator";
import type { MoveSelector } from "./moveSelector";

/** A termination read: `null` while the fight is still active, otherwise who (if anyone) won. */
export type TerminationCheck = (state: EncounterState) => { winner: Side | "draw" } | null;

/**
 * The default `terminationCheck` — a thin adapter over `@lancer-vtt/rules`'s pinned
 * `sitrepStatus` read seam (see file header). Covers deathmatch (no `sitrep` configured) via
 * that function's own `sideEliminated`-composed branch, and any configured sitrep's own
 * decided/draw semantics, uniformly — this runner never re-derives either.
 */
export function sitrepTerminationCheck(state: EncounterState): { winner: Side | "draw" } | null {
  const status = sitrepStatus(state);
  if (status.phase !== "decided") return null;
  return { winner: status.winner ?? "draw" };
}

/** Generous default hard backstop on rounds played with no `terminationCheck` decision — real fights resolve far below this; it exists only to catch genuine non-termination. */
export const DEFAULT_ROUND_CAP = 30;

export type MatchOutcome =
  | { kind: "decided"; winner: Side | "draw" }
  | { kind: "inconclusive"; reason: "round_cap" }
  | { kind: "aborted"; reason: "watchdog"; detail: string };

export type RunMatchArgs = {
  handle: MatchHandle;
  compendium: Compendium;
  overlay?: LoadedOverlay;
  /** Defaults to {@link sitrepTerminationCheck} — see file header for why a caller should rarely need to override this in production. */
  terminationCheck?: TerminationCheck;
  /** Defaults to {@link DEFAULT_ROUND_CAP}. */
  roundCap?: number;
  /** Forwarded to every `autoplaySide`/`autoplayActivation` call; defaults to `DEATHMATCH_TERMS`. */
  terms?: readonly FeatureTerm[];
  /** Forwarded to `pickActivation`'s and `autoplayActivation`'s destination pruning; default 10. */
  maxDestinations?: number;
  /** Forwarded to each `autoplayActivation` call's own per-unit step ceiling; defaults to `DEFAULT_MAX_STEPS`. */
  maxSteps?: number;
  /** Ceiling on how many units one `autoplaySide` call will activate; defaults to `DEFAULT_MAX_ACTIVATIONS`. */
  maxActivations?: number;
  /** Forwarded to every `autoplayActivation` call; defaults to `./promptPolicy.ts`'s `answerPrompt`. */
  promptPolicy?: PromptPolicy;
  /** Forwarded to every `autoplayActivation` call (`./moveSelector.ts`); defaults to `argmaxMoveSelector`. `simulateFight`'s optional `policyNoise` is what injects a non-default selector here. */
  moveSelector?: MoveSelector;
  /** Per-side override (see file header) — consulted before falling back to `moveSelector` for whichever side is up next. Omit for one selector across both sides. */
  moveSelectorFor?: (side: Side) => MoveSelector | undefined;
};

/** Which side is genuinely up next: the acting actor's side if someone's mid-turn, else `activation.activeSide`. */
function sideToDrive(state: EncounterState): Side {
  const { turn } = state.activation;
  if (turn.phase === "acting") {
    const actor = state.combatants[turn.actor];
    if (actor) return sideOf(actor);
  }
  return state.activation.activeSide;
}

/** A structural fingerprint of the battlefield (positions/HP/heat/statuses) — used only to detect a full round that changed literally nothing (the watchdog's "zero state delta" clause). Not a game-rule read; a plain-data comparison. */
function combatantsFingerprint(state: EncounterState): string {
  return JSON.stringify(state.combatants);
}

/**
 * Did any activation in `activations` actually submit a real intent (a `move` or `attack` leg),
 * as opposed to every activation immediately `end_turn`-ing with nothing to do? Used by the
 * zero-state-delta watchdog clause below to distinguish a GENUINE stall (no legal macro-move
 * anywhere, so nothing was ever submitted — `matchRunner.test.ts`'s "two immobile, weaponless
 * combatants" case) from a round where real intents WERE submitted and real dice WERE rolled,
 * but the net result happened to leave the battlefield unchanged (a miss with no reliable
 * clause, or a hit reduced to 0 damage by resistance/armor) — legitimate combat variance the
 * watchdog must not mistake for the bot making no progress. See file header + the live-room
 * integration proof (`backend/src/autoresolve-cli.integration.test.ts`) that flushed this false
 * positive: two armed combatants, several rounds of real hits, then one round where BOTH sides'
 * attacks happened to net zero damage — a real fight, not a stalled one.
 */
function anyRealSubmission(activations: readonly { steps: readonly { op: "move" | "attack" | "end_turn" }[] }[]): boolean {
  return activations.some((a) => a.steps.some((s) => s.op !== "end_turn"));
}

/**
 * Run one match to an outcome: alternate `autoplaySide` across sides and rounds (submitting
 * `end_round` at every boundary), checking `terminationCheck` after every side's turn, until
 * `decided`, the round-cap backstop (`inconclusive`), or the watchdog (`aborted`) fires. See file
 * header for the full design rationale.
 */
export async function runMatch(args: RunMatchArgs): Promise<MatchOutcome> {
  const {
    handle,
    compendium,
    overlay = SEED_OVERLAY,
    terminationCheck = sitrepTerminationCheck,
    roundCap = DEFAULT_ROUND_CAP,
    terms,
    maxDestinations,
    maxSteps = DEFAULT_MAX_STEPS,
    maxActivations = DEFAULT_MAX_ACTIVATIONS,
    promptPolicy,
    moveSelector,
    moveSelectorFor,
  } = args;

  let state = await handle.getState();

  const initial = terminationCheck(state);
  if (initial) return { kind: "decided", winner: initial.winner };

  let roundStartFingerprint = combatantsFingerprint(state);
  // Whether ANY real intent (move/attack) has been submitted so far this round — see
  // `anyRealSubmission`'s header for why this, not just the fingerprint, gates the watchdog.
  let roundHadActivity = false;

  for (;;) {
    const side = sideToDrive(state);
    // With no `moveSelectorFor`, `sideSelector` is exactly `moveSelector` — the same value the
    // spread guard below keys on (see file header).
    const sideSelector = moveSelectorFor ? (moveSelectorFor(side) ?? moveSelector) : moveSelector;
    const outcome = await autoplaySide({
      handle,
      side,
      compendium,
      overlay,
      ...(terms ? { terms } : {}),
      ...(maxDestinations !== undefined ? { maxDestinations } : {}),
      maxSteps,
      maxActivations,
      ...(promptPolicy !== undefined ? { promptPolicy } : {}),
      ...(sideSelector !== undefined ? { moveSelector: sideSelector } : {}),
    });

    if (outcome.kind === "halted") {
      const { cause } = outcome;
      const detail =
        cause.kind === "rejected"
          ? `a submission was rejected outright: ${cause.rejection.reason}`
          : cause.kind === "prompted"
            ? `an unanswered prompt (id "${cause.prompt.promptId}") — the prompt policy declined to resolve it`
            : cause.kind === "max_steps"
              ? "an activation hit its max-steps ceiling without ever reaching end_turn"
              : "activation-pick chose a unit that was not the acting combatant (internal inconsistency)";
      return { kind: "aborted", reason: "watchdog", detail: `side "${side}" made no progress — ${detail}` };
    }

    if (outcome.kind === "max_activations") {
      return {
        kind: "aborted",
        reason: "watchdog",
        detail: `side "${side}" hit the max-activations ceiling (${maxActivations}) without control passing away`,
      };
    }

    if (anyRealSubmission(outcome.activations)) roundHadActivity = true;

    state = await handle.getState();

    if (outcome.kind === "not_acting") {
      // Zero activations attempted. Legitimate only when the round is genuinely over (the
      // engine's own uneven-sides carve-out already keeps `activeSide` pointed at whoever has
      // actual work, so a "nothing to do" read for the side we just picked, while the round
      // isn't complete, means activation bookkeeping is stuck — a real bug, not a quiet no-op).
      if (!roundComplete(state)) {
        return {
          kind: "aborted",
          reason: "watchdog",
          detail: `side "${side}" had nothing to activate but the round is not complete (activeSide "${state.activation.activeSide}", pc-able ${ableUnactedOnSide(state, "pc").length}, npc-able ${ableUnactedOnSide(state, "npc").length})`,
        };
      }
    }

    const termination = terminationCheck(state);
    if (termination) return { kind: "decided", winner: termination.winner };

    if (roundComplete(state)) {
      const endOfRoundFingerprint = combatantsFingerprint(state);
      // A genuine stall needs BOTH the fingerprint unchanged AND zero real submissions all
      // round — a round where real attacks were submitted (dice rolled) but happened to net
      // zero damage (a miss, a hit reduced to 0 by resistance) is legitimate combat variance,
      // not the bot making no progress (see `anyRealSubmission`'s header).
      if (endOfRoundFingerprint === roundStartFingerprint && !roundHadActivity) {
        return {
          kind: "aborted",
          reason: "watchdog",
          detail: `round ${state.activation.round} produced zero state delta with no termination AND no real submission (every activation end_turned immediately)`,
        };
      }

      const obs = await handle.submit({ kind: "command", command: { type: "end_round", actorId: handle.actorId } });
      if (obs.rejection) {
        return {
          kind: "aborted",
          reason: "watchdog",
          detail: `end_round was rejected despite roundComplete(state) reading true: ${obs.rejection.reason}`,
        };
      }
      if (obs.prompt) {
        return { kind: "aborted", reason: "watchdog", detail: "end_round unexpectedly halted on a prompt" };
      }
      state = obs.state;

      const afterEndRound = terminationCheck(state);
      if (afterEndRound) return { kind: "decided", winner: afterEndRound.winner };

      if (state.activation.round > roundCap) {
        return { kind: "inconclusive", reason: "round_cap" };
      }
      roundStartFingerprint = combatantsFingerprint(state);
      roundHadActivity = false;
    }
  }
}
