/**
 * **The `MatchHandle` seam.** Abstracts "a live match" so the autoplay policy loop (`./autoplay.ts`) is written ONCE, transport-agnostic: submit an
 * intent/command, observe the resulting authoritative state + any `prompt`/`rejection`.
 *
 * Two implementations are expected to exist, never a third copy of the policy:
 *   - **`WsMatchHandle`** (`cli/src/wsMatchHandle.ts`) — wraps `runEncounterOnce`, one
 *     short-lived ws round trip per submission, exactly like every other `lvtt encounter` verb.
 *     Lives in `cli`, never here — **this package must add no backend/frontend/cli dependency
 *     edge.**
 *   - **`DirectRefereeHandle`** (`./directRefereeHandle.ts`) — composes the referee family
 *     (`refereeIntent`/`refereeMove`/`refereeCommand`, `@lancer-vtt/rules`) in-process, no ws
 *     round trip. Same interface, same policy, zero refactor.
 *
 * **Answering a prompt is NOT a separate primitive.** The wire precedent (every mutating verb's
 * `needs_decision` handling, `cli/src/encounter-cli.ts`) is: re-submit the SAME intent with
 * `choices[promptId] = optionId` merged in. `submit()` already accepts an arbitrary intent, so
 * "answer a prompt" composes as "build a new intent with `choices` set and `submit()` it again"
 * — `./promptPolicy.ts` does exactly this on top of `submit()`, no new method needed.
 */
import type { EncounterCommand, EncounterState, ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";
import type { EncounterIntent, PromptRequest } from "@lancer-vtt/shared";

/** One thing a `MatchHandle` can submit: a resolution intent (the authority rolls dice/resolves it) or a manual command (e.g. `end_turn`). */
export type MatchOp = { kind: "intent"; intent: EncounterIntent } | { kind: "command"; command: EncounterCommand };

/** What one `submit()` produced, observed from the authoritative side — mirrors `EncounterResult`'s decision-relevant fields (`cli/src/encounter-session.ts`), transport-agnostic. */
export type MatchObservation = {
  /** The authoritative state after the operation settled. */
  state: EncounterState;
  /** The recorded resolved steps (to_hit/damage/table_check/…) from this submission, if any. */
  resolutionSteps: ResolvedStep[];
  /**
   * The resolution's `about` breadcrumb — who acted, which action, which weapon, at what
   * (`ResolutionAbout`, `resolution-narration` 1.1/2.1/2.2) — read off the SAME primary broadcast
   * rider `resolutionSteps` comes from. Absent for a non-resolving op, and for any resolution
   * whose referee builder doesn't populate one (the four non-weapon-attack rider builders).
   *
   * Added by `resolution-narration` 2.4 so a caller's one-line trace can be written by the SHARED
   * narrator (`narrateResolution`, `@lancer-vtt/rules`) rather than a second summarizer with its
   * own phrasing — `about` is the narrator's only cross-surface channel, and a narrator that
   * can't see it degrades to "attacks" with no weapon name. Optional and purely additive: the
   * decision-relevant fields above are unchanged, and no policy/search code reads this.
   */
  about?: ResolutionAbout;
  /**
   * Set when resolution halted on an unanswered `needs_decision` — the op did NOT apply.
   * **Load-bearing:** a caller must check this field, never infer "nothing happened" from a
   * lack of thrown error or a wrapping CLI's exit code.
   */
  prompt: PromptRequest | null;
  /** Set when the op was rejected outright (a legality-gate failure) before any state change. */
  rejection: { reason: string; category?: string } | null;
};

/** Abstracts a live match: submit an intent/command, observe the authoritative result. */
export type MatchHandle = {
  /**
   * The identity this handle's submissions are attributed as (e.g. the GM slot id for a
   * ws-authenticated bot). Commands that carry an explicit `actorId` field (like `end_turn`)
   * are stamped with this; the authority re-validates/re-stamps server-side regardless
   * (`EncCtx`'s doc, `cli/src/encounter-cli.ts`) — this is for command construction, not trust.
   */
  readonly actorId: string;
  /** A fresh read of the authoritative state (no submission). */
  getState(): Promise<EncounterState>;
  /** Submit one intent/command; resolves once the authority's result has settled. */
  submit(op: MatchOp): Promise<MatchObservation>;
};
