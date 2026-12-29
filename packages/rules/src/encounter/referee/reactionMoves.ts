/**
 * The landing pick a held reaction move (`REACTION_MOVES`, `../observedMove.ts`) ends a plan on:
 * shared by `refereeMove` (a `request_move` a watcher reacted to) and `refereeIntent` (a
 * resolution's own walk, Charge or Impale, a watcher reacted to).
 */
import { worldFor, type EncounterState } from "@lancer-vtt/domain";
import { moveSpacesPromptId } from "../effects";
import { heldReactionMove, pendingReactionMove, reactionMoveLandings } from "../observedMove";
import type { RefereePlan } from "./types";

/**
 * A plan that leaves a unit holding an unspent reaction move (`REACTION_MOVES`, planted by an
 * accepted Rapid Response or Relocation) ends on that unit's landing pick: the committed entries
 * stand, and the prompt echoes a `request_move` for the reactor, which `refereeMove`'s
 * `refereeReactionMove` runs. A halted or rejected plan is left alone; so is one that already asks.
 */
export function askPendingReactionMove(plan: RefereePlan): RefereePlan {
  if (plan.needsDecision !== undefined || plan.rejection !== undefined) return plan;
  const moverId = pendingReactionMove(plan.finalState);
  if (moverId === undefined) return plan;
  const ask = landingPick(plan.finalState, moverId);
  return ask === undefined ? plan : { ...plan, needsDecision: ask };
}

/** The held reaction move's landing pick for `moverId`: a board cell pick, its own space to stay. */
export function landingPick(state: EncounterState, moverId: string): RefereePlan["needsDecision"] {
  const mover = state.combatants[moverId];
  const move = mover !== undefined ? heldReactionMove(mover) : undefined;
  if (!mover?.pos || move === undefined) return undefined;
  const world = worldFor(state);
  const stay = world.key(mover.pos);
  const landings = reactionMoveLandings(state, moverId);
  return {
    who: moverId,
    promptId: moveSpacesPromptId(moverId),
    prompt: move.prompt(mover),
    title: move.title,
    answerKind: "cell",
    options: landings.map((c) => {
      const key = world.key(c);
      return { id: key, label: key === stay ? `${key} (stay)` : key, cell: c };
    }),
    intent: { type: "request_move", combatantId: moverId, to: mover.pos },
  };
}

