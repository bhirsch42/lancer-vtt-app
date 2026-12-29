/**
 * **`refereeEndTurn`** — the referee for the room's **`request_end_turn` PLAY-mode
 * counterpart to the raw `end_turn` command** (`silent-equipment-autopick` Phase 4,
 * `decisions/0164` Decision 2). Burn and reactor meltdown are reachable ONLY from `end_turn`'s
 * own hook chain (`driveEndTurn`, `./refereeCommand.ts`), and once either can raise the
 * System Trauma "of your choice" destruction pick (Core p.80), that chain needs an answer
 * channel a bare `EncounterCommand` cannot carry — no `choices`, no `recordedDice`. Rather than
 * widen the prompt echo to accept a command (which would teach `sendDecisionPrompt`/
 * `resolutionSource`/`resolutionParticipants`/`withRecordedChoice` a second echo shape for one
 * caller), this intent gives the chain the SAME wire shape `RequestMove`/`refereeMove` already
 * opened for `move_token` — the identical relocation, for the identical reason.
 *
 * **The smallest correct thing: synthesize the unchanged `end_turn` command and drive it through
 * `refereeCommand` inside a `try`.** `refereeCommand` never wraps its own body in a
 * catch — its raw command-tier callers (`applyHookedPlan`) supply no `choices`/`interactive`, so
 * nothing on that path can throw a `NeedsDecisionSignal` it has no catch for (`RefereeCommandCtx`'s
 * own doc explains why). Supplying `interactive: true` here is what makes `driveEndTurn`'s burn
 * tick / dangerous-terrain check / meltdown detonation able to throw one, and this function's
 * `try` is what turns that throw into a halted `RefereePlan` instead of an uncaught escape. That
 * reuses the `end_turn` PRE-apply `lostAtTurnEnd` capture and the scratch executor
 * `refereeCommand` already builds, instead of duplicating either.
 *
 * **One recording dice source, built here, mirroring `refereeGmDamage`'s own shape** (D1's
 * one-instance-per-chain rule) — `end_turn`'s hook chain has no checkpoint gather ahead of it
 * (unlike `refereeMove`'s three paths), so there is exactly one wrapper to build, over
 * `intent.recordedDice ?? []`, and it is passed as `ctx.dice` for the whole `driveEndTurn` walk.
 *
 * **`who` defaults to `intent.combatantId`** — the ending combatant — mirroring
 * `haltedMovePlan`'s own mover fallback, but a hazard halt supplies its own: `resolveStructureDamage`
 * throws with `who: target.id`, which for burn/meltdown IS the ending combatant (burn ticks the
 * ending mech itself; a meltdown blast can also hit OTHER combatants in its BURST 2, and their own
 * `who` rides the signal, never substituted).
 */
import type { EncounterState, EndTurnCommand } from "@lancer-vtt/domain";
import type { RequestEndTurn } from "@lancer-vtt/shared";
import { recordingDiceSource, type DiceSource, type RecordingDiceSource } from "../../dice";
import { createEventLoop, type EventLoop } from "../events/loop";
import { NeedsDecisionSignal } from "../effects";
import type { LoadedOverlay } from "../effects";
import { adjudicateCommand } from "./refereeCommand";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";

/** `refereeEndTurn`'s bounded call context — the log attribution plus the dice source and loaded overlay `refereeCommand`'s `driveEndTurn` chain needs. No `checkpointConsumers` (end-of-turn hooks gather no movement checkpoint) and no `compendium`, mirroring `RefereeGmDamageCtx`'s own narrow shape. */
export type RefereeEndTurnCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
};

/** {@link adjudicateEndTurn} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeEndTurn(state: EncounterState, intent: RequestEndTurn, ctx: RefereeEndTurnCtx): RefereePlan {
  const dice = recordingDiceSource(intent.recordedDice ?? [], ctx.dice);
  const loop = createEventLoop({ dice });
  return observeTrackChanges({ before: state, plan: adjudicateEndTurn(state, intent, { ...ctx, dice, loop }), ctx: { ...ctx, loop } });
}

function adjudicateEndTurn(state: EncounterState, intent: RequestEndTurn, ctx: RefereeEndTurnCtx & { dice: RecordingDiceSource; loop: EventLoop }): RefereePlan {
  const { actorId, dice, loop } = ctx;
  const command: EndTurnCommand = { type: "end_turn", actorId, combatantId: intent.combatantId };
  try {
    return adjudicateCommand(state, command, {
      actorId,
      dice,
      overlay: ctx.overlay,
      choices: intent.choices,
      interactive: true,
      loop,
    });
  } catch (err) {
    if (err instanceof NeedsDecisionSignal) {
      // Replay-then-fresh: echo the intent with the dice drawn so far so the answered re-submit
      // reproduces this exact roll before continuing — the same contract `haltedMovePlan`/
      // `refereeGmDamage`'s own catch use.
      return {
        entries: [],
        needsDecision: {
          who: err.who ?? intent.combatantId,
          promptId: err.promptId,
          prompt: err.prompt,
          options: err.options,
          answerKind: err.answerKind,
          ...(err.title !== undefined ? { title: err.title } : {}),
          intent: { ...intent, recordedDice: dice.log() },
        },
        finalState: state,
      };
    }
    throw err;
  }
}
