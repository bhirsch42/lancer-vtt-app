/**
 * `PacedMatchHandle` — a thin CLI-only decorator around any `MatchHandle`. Adds exactly two
 * things neither `packages/ai`'s pure
 * runner/policy nor the ws-concrete `WsMatchHandle` (`./wsMatchHandle.ts`) should own:
 *
 *   - a **fixed think-time delay** before every submission — the watchable "paced" cadence
 *     `lvtt encounter autoresolve` wants so a spectator in COMBAT.app (or a terminal watcher)
 *     can actually follow the fight, rather than it resolving instantly. This is deliberately
 *     NOT baked into `runMatch`/`autoplaySide`/`autoplayActivation` (`packages/ai` stays
 *     timing-free) and NOT baked into
 *     `WsMatchHandle` (which stays a plain transport wrapper, reusable by callers — like the
 *     `autoplay`/`autoplay --side` verbs — that want NO delay). The delay is applied
 *     BEFORE each submission (not after, and not on `getState` reads) so the pacing is felt as
 *     "the bot is thinking" rather than "the bot acted, then paused."
 *   - an optional **per-submission trace hook** (`onSubmit`) — fired with the raw `MatchOp` and
 *     the settled `MatchObservation` after every `submit()`, so a caller can print a readable
 *     narration line as the match progresses. This is CLI-report shaping, exactly like
 *     `encounter-cli.ts`'s `summarizeAutoplayStep`/`summarizeAutoplayOutcomeCause` —
 *     nothing about it belongs in the transport-agnostic runner either.
 *
 * Delegates every read straight to the wrapped handle; holds no state of its own beyond the two
 * options above. Composes over ANY `MatchHandle` — never assumes a transport.
 */
import type { EncounterState } from "@lancer-vtt/domain";
import type { MatchHandle, MatchObservation, MatchOp } from "@lancer-vtt/ai";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type PacedMatchHandleArgs = {
  inner: MatchHandle;
  /** Milliseconds to wait BEFORE each `submit()` — the "thinking" pause. `0`/negative-clamped-to-0 disables pacing entirely (instant). */
  thinkMs: number;
  /** Fired after every settled `submit()` with the op that was sent and its observation — trace/narration only, never consulted for control flow. */
  onSubmit?: (op: MatchOp, observation: MatchObservation) => void;
};

export class PacedMatchHandle implements MatchHandle {
  private readonly inner: MatchHandle;
  private readonly thinkMs: number;
  private readonly onSubmit?: (op: MatchOp, observation: MatchObservation) => void;

  constructor(args: PacedMatchHandleArgs) {
    this.inner = args.inner;
    this.thinkMs = Math.max(0, args.thinkMs);
    this.onSubmit = args.onSubmit;
  }

  get actorId(): string {
    return this.inner.actorId;
  }

  async getState(): Promise<EncounterState> {
    return this.inner.getState();
  }

  async submit(op: MatchOp): Promise<MatchObservation> {
    if (this.thinkMs > 0) await sleep(this.thinkMs);
    const observation = await this.inner.submit(op);
    this.onSubmit?.(op, observation);
    return observation;
  }
}
