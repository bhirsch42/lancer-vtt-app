/**
 * The headless referee's **plan/executor types**. The referee is a pure function
 * `(state, intent | command, ctx) → RefereePlan` — it never drives the room's real
 * history and never touches transport. It returns an ORDERED PLAN OF COMMANDS rather
 * than an imperative driver (a generator/coroutine was deliberately rejected, on
 * "everything is a command" grounds): the caller (today, `backend/src/encounterRoom.ts`;
 * eventually a headless test/balance script/the unit-AI planner) walks `entries` and
 * applies each through its OWN real `EncounterHistory.applyCommand`, in order —
 * byte-identical to the room's behavior by construction, since it's the same commands
 * through the same reducer in the same order.
 *
 * **This file defines the SHAPE only** — no composition (gate ladder, `resolve()`
 * batch/sibling folding, hook chaining) lives here; that belongs to `refereeIntent` /
 * `refereeMove` over the scratch-history executor (`./scratchExecutor.ts`). The module
 * boundary is pinned against drift by `./refereeBoundary.pin.test.ts`.
 *
 * **The four invariants a `RefereePlan` producer must hold** — every referee entry point
 * answers to them:
 *
 *   1. **Roll-free apply.** A plan's `entries[].command` already embeds any rolled
 *      outcomes (the scratch pass that built the plan consumed `ctx.dice`, the same
 *      way `apply_resolved` already carries a drawn-and-recorded step list) — nothing
 *      in an entry may cause the room's REAL apply to roll again. This is what makes
 *      the scratch-pass-then-real-apply double-apply byte-identical.
 *   2. **`entries` and `needsDecision` coexist in exactly two modes, never a third:**
 *      a halted move returns applied-`entries`-so-far **and** `needsDecision`; a
 *      whole-resolution re-run (an attack's mid-resolve `choose`/Brace) returns
 *      `needsDecision` with **no** `entries`. Which mode an intent takes mirrors the
 *      room's existing behavior, not a fresh invention.
 *   3. **`finalState` is always returned** — a planner (the unit-AI search, in
 *      particular) wants state-after without replaying `entries` itself.
 *   4. **`broadcastRider` is opaque to the referee.** Per-socket projection / feed
 *      suppression (`projectEncounterFor`/`visibleTo`/`feedOmitted`) is room-side; the
 *      referee never inspects or branches on it — it only carries whatever the room-side
 *      composition chooses to stash there, untouched, back out to the caller.
 */
import type { EncounterCommand, EncounterState } from "@lancer-vtt/domain";
import type { EncounterRejectionCategory, PromptRequest } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import type { LoadedOverlay } from "../effects";
import type { MoveCheckpointConsumer } from "../checkpointRegistry";

/**
 * The referee's bounded read-only context: dice for the scratch pass, the loaded overlay
 * entries statuses/modifiers/handlers gather off, and the movement checkpoint-consumer
 * registry `refereeMove` gathers against. Deliberately **no `compendium`** (the
 * resolution/hook/spawn path
 * reads a combatant's frozen `base`, never the compendium) and **no `roleOf`** (prompt
 * routing — who a `needsDecision` actually reaches — is transport, room-side only; the
 * referee only ever names `needsDecision.who`). `actorId` and any recorded `choices`
 * ride the call itself (per-intent), not this shared ctx, since they vary per call.
 */
export type RefereeCtx = {
  dice: DiceSource;
  overlay: LoadedOverlay;
  checkpointConsumers: readonly MoveCheckpointConsumer[];
};

/**
 * One step of the referee's returned plan: a command the caller applies through its
 * REAL `EncounterHistory.applyCommand`, plus an opaque rider the room-side composition
 * may stash (invariant #4 above — the referee never reads it back, only forwards it).
 */
export type RefereePlanEntry = {
  command: EncounterCommand;
  broadcastRider?: unknown;
};

/**
 * A mid-adjudication prompt the referee can't answer itself — the room routes it to
 * its decider(s) (`sendDecisionPrompt`'s socket + GM backstop via `roleOf`, transport-
 * side, not the referee's concern). This is exactly the shape `EncounterRoom` already
 * ships as `PromptRequest`/`encounter_prompt` (`shared/src/index.ts`) and constructs
 * today from a caught `NeedsDecisionSignal` (`packages/rules/src/encounter/effects/
 * interpret.ts`) or a halted checkpoint gather — reused verbatim rather than
 * re-declared, since the referee's `needsDecision` IS that same prompt, just returned
 * instead of thrown/shipped.
 */
export type RefereeNeedsDecision = PromptRequest;

/**
 * A hard-rejected intent/command — the referee's counterpart to the room's
 * `encounter_command_rejected` wire message (`EncounterCommandRejectedMessage`,
 * `shared/src/index.ts`), returned instead of sent: `message` is the precise,
 * human-readable reason (the wire message's `reason`, renamed here since this is a
 * return value the caller reads, not a wire frame); `category` is the same coarse,
 * machine-branchable class (`EncounterRejectionCategory`) so a caller can branch an
 * affordance without re-parsing the prose.
 */
export type RefereeRejection = {
  message: string;
  category: EncounterRejectionCategory;
};

/**
 * The referee's return shape: an ordered plan of commands, an optional mid-adjudication
 * prompt, an optional hard rejection, and the state the plan produces. See this file's
 * header for the four invariants every producer must hold.
 */
export type RefereePlan = {
  entries: RefereePlanEntry[];
  needsDecision?: RefereeNeedsDecision;
  rejection?: RefereeRejection;
  finalState: EncounterState;
};
