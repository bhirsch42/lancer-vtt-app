/**
 * The **scratch-history executor** — the primitive every referee entry point
 * (`refereeIntent`, `refereeMove`) drives to build its `RefereePlan`. This file is the ONE
 * place in `packages/rules/src` allowed to import `EncounterHistory` / drive
 * `applyCommand` — see `./refereeBoundary.pin.test.ts`, which pins that boundary.
 *
 * **What it does.** Wraps a scratch `EncounterHistory` (`@lancer-vtt/domain`) over a
 * DEEP COPY of the caller's `state` (the real state is never mutated — the referee is
 * pure), and lets a caller apply commands to it one at a time through the REAL reducer
 * (`EncounterHistory.applyCommand`, the exact machinery the live room's history uses).
 * Each successful apply is recorded as one {@link RefereePlanEntry} — command + whatever
 * opaque `broadcastRider` the caller supplies — in application order. That's the plan
 * `refereeIntent`/`refereeMove` return: the room later re-applies the SAME commands
 * through its own real history, so the scratch pass here and the room's eventual real
 * apply are **byte-identical by construction** — every entry already embeds any rolled
 * outcome, since the scratch pass is the one drawing `ctx.dice`.
 *
 * **Entry granularity.** One `apply()` call is one plan entry, whatever `command` is —
 * a single leaf or a `batch`. This mirrors today's room: one top-level
 * `history.applyCommand` is one flush/broadcast round-trip, even when it's a batch
 * folding several siblings (`batch[apply_resolved, spend_action, open_attack, …]`)
 * that append MULTIPLE `ForwardLogEntry`s in one shot (`appendLogEntries` recurses into
 * `batch`, `packages/domain/src/encounter/history.ts`). Splitting a batch into one plan
 * entry per leaf would change the round-trip cadence the room already has — not this
 * primitive's call to make. `resolvedLog()` is exposed read-only precisely so a caller
 * that DOES want the leaf-level breakdown (e.g. to decide how many siblings a fold
 * produced) can read it straight off the scratch history rather than the primitive
 * re-deriving it — the source of truth for "what got logged" is always
 * `EncounterHistory.resolvedLog()`, never a shadow copy this executor keeps itself.
 *
 * **What it deliberately does NOT do.** No gate ladder, no `resolve()` invocation, no
 * sibling/batch folding, no hook chaining, no `needsDecision`/`rejection` handling —
 * every one of those is rule COMPOSITION, which belongs to the entry points. This
 * primitive only knows how to drive a scratch history and remember what was applied to
 * it; it has no opinion on what commands a caller chooses to apply or why.
 */
import type { Compendium } from "@lancer-vtt/compendium";
import { EncounterHistory, type EncounterCommand, type EncounterEvent, type EncounterState, type ForwardLogEntry } from "@lancer-vtt/domain";
import type { CommandError, Result } from "@lancer-vtt/shared";
import type { RefereePlanEntry } from "./types";

/** What {@link createScratchExecutor} hands back once a caller is done driving it. */
export type ScratchExecutorResult = {
  entries: RefereePlanEntry[];
  finalState: EncounterState;
};

/**
 * A scratch `EncounterHistory` driver, open for a caller to push commands into in
 * order. See this file's header for the entry-granularity + boundary contract.
 */
export type ScratchExecutor = {
  /** The scratch state as of the last successfully applied command (or the initial copy, pre-apply). */
  readonly state: EncounterState;
  /**
   * Apply one command to the scratch history through the REAL reducer. On success,
   * records `{ command, broadcastRider }` as the next plan entry and returns
   * `ok(events)`; on an expected reducer rejection, records nothing and returns the
   * `err(CommandError)` untouched — the caller's composition decides whether that
   * becomes a `RefereePlan.rejection`, a retry, or something else. A genuine bug
   * still throws out of the reducer and propagates, same as any other `applyCommand`.
   */
  apply(command: EncounterCommand, actorId: string, broadcastRider?: unknown): Result<EncounterEvent[], CommandError>;
  /** The scratch history's retained forward log so far (`EncounterHistory.resolvedLog()`), read-only. */
  resolvedLog(): ForwardLogEntry[];
  /** Close out the drive: the accumulated plan entries (in application order) + the final scratch state. */
  finish(): ScratchExecutorResult;
};

/**
 * Build a {@link ScratchExecutor} over a deep copy of `state` — the referee's starting
 * point for one adjudication. `compendium` is threaded through for `EncounterHistory`
 * constructor shape-parity (no current encounter rule reads it, mirroring
 * `EncounterHistory`'s own doc on the point); omit it when the caller has none.
 */
export function createScratchExecutor(state: EncounterState, compendium?: Compendium): ScratchExecutor {
  const history = new EncounterHistory({ state: structuredClone(state), compendium });
  const entries: RefereePlanEntry[] = [];
  return {
    get state(): EncounterState {
      return history.state;
    },
    apply(command, actorId, broadcastRider) {
      const result = history.applyCommand(command, actorId);
      if (result.ok) entries.push({ command, broadcastRider });
      return result;
    },
    resolvedLog(): ForwardLogEntry[] {
      return history.resolvedLog();
    },
    finish(): ScratchExecutorResult {
      return { entries: [...entries], finalState: history.state };
    },
  };
}
