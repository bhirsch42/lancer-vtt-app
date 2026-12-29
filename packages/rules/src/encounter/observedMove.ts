/**
 * **The observed-move window** (`npc-gaps` 1.1): reactions a WATCHER takes when another character
 * moves. Rapid Response is the first carrier ("Trigger: An enemy character in line of sight moves.
 * You may Boost."). The `move` family's own fire (`resolveMoveTrigger`) is the mover's alone, so a
 * clause carried by somebody else needed this second scan.
 *
 * **The clause shape** is the attack windows' bystander one, on the `move` family:
 * `{ kind: "triggered", on: "move", optional: true, bystander: true }`. `self` binds to the
 * watcher and `target` to the mover, so "hostile" and "in line of sight" are ordinary `condition`
 * predicates (`hostile_to`, `line_of_sight`), and `match` reads the move's own facts (`distance`,
 * `voluntary`). `resolveMoveTrigger` and the mover-status offer compiler both skip a bystander
 * clause, so it is never fired for its own carrier's move.
 *
 * **When it runs.** After the mover's movement ends: the last link of `refereeMove`'s post-move
 * chain (`observedMoveInto`, `referee/moveFollowups.ts`), once per movement, for a `request_move`
 * only. The raw `move_token` command and a resolution's own walk (Charge, Impale) are
 * non-interactive and would decline every offer, so they do not run it.
 *
 * **Who may react.** Every placed, live combatant other than the mover, in id order, while the
 * mover is a character and not Disengaged (RAW: Disengaged movement "does not provoke
 * reactions"), and not naming the watcher with a Feint. Each clause must pass its `match` on the
 * move event, and its `condition` with the mover at SOME cell of its route (the start, the end or
 * any anchor between): the trigger is that the character moved while in line of sight, not that
 * it ended there. A Recharge-gated carrier must be charged, and use discharges it. Its reaction budget must be open ({@link reactionAvailable}, keyed like a
 * bystander offer: the carrying entity's id, else the clause's `name`), plus every `alsoSpends` cap.
 *
 * **One halt at a time.** An eligible, unanswered offer throws a {@link NeedsDecisionSignal} to
 * the watcher. The whole move re-runs on the answered re-submit (`refereeMove`'s mode 2), and the
 * recorded answer lets it past. An accepted clause's effect runs with `self` = the watcher; a
 * board pick inside it (`move_spaces`) halts the same way, asked of the watcher. Its steps and
 * reaction spends apply before the next watcher is scanned, so a reaction taken earlier in the
 * pass is seen by the later ones.
 */
import { DISENGAGED_STATUS, canUseReaction, encounterGridMode, feintedBy, grantedMoveLandings, hasStatus, isCharacter, tagCell, teleportLandings, worldFor, type Cell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { spendStepsNow } from "./events/gameEvents";
import type { DiceSource } from "../dice";
import {
  NeedsDecisionSignal,
  combatantEffectIds,
  evaluateMatch,
  evaluatePredicate,
  gatherPilotHandlers,
  gatherStatusHandlers,
  gatherSystemHandlers,
  interpretEffect,
  promptingChoices,
  recordedChoices,
  type Handler,
  type LoadedOverlay,
  type MoveEvent,
  type PredicateContext,
} from "./effects";
import { reactionAvailable, reactionPromptId } from "./reactionRegistry";

/** The recorded-answer option ids an observed-move offer presents. */
export const OBSERVED_MOVE_ACCEPT_OPTION = "use";
export const OBSERVED_MOVE_DECLINE_OPTION = "decline";

/** A finished movement the window scans against. */
export type ObservedMove = {
  moverId: string;
  /** The movement's first and last cells. */
  from: Cell;
  to: Cell;
  /** The route walked, `from` first and `to` last. Absent when the engine had no route. */
  path?: readonly Cell[];
};

/** One accepted reaction, ready to apply. */
export type ObservedMoveReaction = {
  watcherId: string;
  /** The clause's display name ("Rapid Response"). */
  title: string;
  /** The carrying entity's id, for the COMMS card. */
  entityId: string;
  steps: ResolvedStep[];
  warnings: string[];
  /** The named reaction caps the reaction spends. */
  spends: string[];
};

/** Is this clause an observed-move offer? A declared-phase one is an interrupt (`moveInterrupts.ts`), not this window's. */
export function isObservedMoveClause(effect: Handler["effect"]): boolean {
  return effect.on === "move" && effect.optional === true && effect.bystander === true && !(effect.match?.family === "move" && effect.match.phase === "declared");
}

/** A watcher's handlers in carrier order: statuses, then pilot effects (talents, NPC features), then systems. */
function watcherHandlers(state: EncounterState, c: Combatant, overlay: LoadedOverlay): Handler[] {
  return [
    ...gatherStatusHandlers(state, c.id, overlay),
    ...gatherPilotHandlers({ carrierId: c.id, pilotEffectIds: combatantEffectIds(c), overlay, family: "move" }),
    ...gatherSystemHandlers({ state, carrierId: c.id, overlay, family: "move" }),
  ];
}

/** The move event the clauses' `match` reads. */
function moveEvent(state: EncounterState, move: ObservedMove): MoveEvent {
  const distance = move.path !== undefined ? move.path.length - 1 : worldFor(state).distance(move.from, move.to);
  return { family: "move", distance, from: move.from, to: move.to, voluntary: true, ...(move.path !== undefined ? { path: move.path } : {}) };
}

/** `state` with the mover standing at `cell`: where a route-wide condition is tested. */
function withMoverAt(state: EncounterState, moverId: string, cell: Cell): EncounterState {
  const mover = state.combatants[moverId]!;
  return { ...state, combatants: { ...state.combatants, [moverId]: { ...mover, pos: cell } } };
}

/** Does `condition` hold with the mover at some cell of its route? Tested against the pre-move state. */
function heldAlongRoute(args: { before: EncounterState; move: ObservedMove; condition: NonNullable<Handler["effect"]["condition"]>; actors: PredicateContext["actors"]; event: MoveEvent }): boolean {
  const { before, move, condition, actors, event } = args;
  const cells = move.path ?? [move.from, move.to];
  return cells.some((cell) => evaluatePredicate(condition, { state: withMoverAt(before, move.moverId, cell), actors, event }));
}

/**
 * The prompt id an observed-move offer asks under: the carrying entity (a pilot/NPC-feature
 * handler's `name` is its entry id; a status handler's `source` is the status), the clause's
 * index in the watcher's gather, and the watcher. A movement is its own intent, so ids never
 * collide across moves.
 */
export function observedMovePromptId(handler: Handler, idx: number, watcherId: string): string {
  return reactionPromptId(`${handler.name ?? handler.source}#move#${idx}`, watcherId);
}

/**
 * Scan for the next observed-move reaction: the first eligible offer in watcher-id then clause
 * order. Returns the accepted reaction to apply, or `undefined` when every offer is answered
 * "decline" or there is none. Throws a {@link NeedsDecisionSignal} for an unanswered offer when
 * `interactive`, and for an accepted effect's own unanswered pick.
 *
 * `answered` names the prompts already applied in this pass, so the caller loops: apply the
 * result to `state`, add its prompt id, scan again.
 */
export function nextObservedMoveReaction(args: {
  /** The state now: after the move and every reaction applied so far. */
  state: EncounterState;
  /** The state before the move: where the route-wide condition is tested. */
  before: EncounterState;
  move: ObservedMove;
  overlay: LoadedOverlay;
  dice: DiceSource;
  choices: Record<string, string> | undefined;
  interactive: boolean;
  answered: ReadonlySet<string>;
}): (ObservedMoveReaction & { promptId: string }) | undefined {
  const { state, before, move, overlay, dice, choices, interactive, answered } = args;
  if (state.activation.turn.phase !== "acting") return undefined;
  const mover = state.combatants[move.moverId];
  if (mover === undefined || before.combatants[move.moverId] === undefined || !isCharacter(mover)) return undefined;
  if (hasStatus(mover.statuses, DISENGAGED_STATUS)) return undefined;
  const event = moveEvent(state, move);
  for (const watcherId of Object.keys(state.combatants).sort()) {
    if (watcherId === move.moverId) continue;
    const watcher = state.combatants[watcherId]!;
    if (!watcher.pos || hasStatus(watcher.statuses, "Destroyed")) continue;
    if (feintedBy(mover, watcherId)) continue;
    const actors = { self: watcherId, target: move.moverId };
    const handlers = watcherHandlers(state, watcher, overlay);
    for (const [idx, h] of handlers.entries()) {
      const e = h.effect;
      if (!isObservedMoveClause(e)) continue;
      const promptId = observedMovePromptId(h, idx, watcherId);
      if (answered.has(promptId)) continue;
      if (e.match && !evaluateMatch(e.match, event)) continue;
      if (e.condition && !heldAlongRoute({ before, move, condition: e.condition, actors, event })) continue;
      const reactionName = h.entityId ?? e.name ?? h.name ?? h.source;
      if (!reactionAvailable(state, watcherId, { name: reactionName, ...(e.frequency === "unlimited" ? { unlimited: true } : {}) })) continue;
      // A Recharge-gated reaction (Defensive Grapple's Relocation, Recharge 4+) is offered only while
      // its carrier's first Recharge record is charged, and using it discharges that record: the
      // reaction "uses" the system, so the system's own record is the one spent (Barrel Roll's lookup).
      const recharge = watcher.base.affordances?.find((a) => a.source.kind === "granted" && a.source.itemId === h.entityId && a.recharge !== undefined);
      if (recharge !== undefined && watcher.current.affordanceState?.[recharge.key]?.discharged === true) continue;
      const alsoSpends = e.alsoSpends ?? [];
      if (!alsoSpends.every((key) => canUseReaction(state.activation.reactionUses[watcherId], key))) continue;
      const title = e.name ?? reactionName;
      const answer = choices?.[promptId];
      if (answer !== OBSERVED_MOVE_ACCEPT_OPTION) {
        if (answer === undefined && interactive) {
          throw new NeedsDecisionSignal(promptId, `${watcher.name} may react to ${mover.name}'s move — use ${title}?`, {
            options: [
              { id: OBSERVED_MOVE_ACCEPT_OPTION, label: "Use" },
              { id: OBSERVED_MOVE_DECLINE_OPTION, label: "Decline" },
            ],
            who: watcherId,
            title,
          });
        }
        continue;
      }
      const picks = interactive ? promptingChoices(choices) : recordedChoices(choices);
      const r = interpretEffect(e.effect, { state, actors, dice, overlay, event, ...(picks !== undefined ? { choices: picks } : {}), ...(interactive ? { interactive: true } : {}) });
      const discharge: ResolvedStep[] = recharge !== undefined ? spendStepsNow([{ kind: "weapon", carrier: watcherId, key: recharge.key, spend: "discharge" }], state, undefined) : [];
      return { promptId, watcherId, title, entityId: h.entityId ?? h.name ?? h.source, steps: [...r.steps, ...discharge], warnings: r.warnings, spends: [reactionName, ...alsoSpends] };
    }
  }
  return undefined;
}

// ── reaction moves: a real move, off-turn ──────────────────────────────────────────────

/**
 * **A move taken as a reaction** (Rapid Response's "you may Boost", Defensive Grapple's
 * Relocation): the marker an accepted reaction plants on the watcher, `this_turn`. A reaction move
 * is a move under the movement rules, so it provokes reactions (Overwatch), walks into mines and
 * hazards, and fires its own `move` family; `move_spaces` does none of that. So the reaction only
 * plants a marker, the triggering move commits, and the marked unit's move runs as its own
 * `request_move` through `refereeMove` (`refereeReactionMove`): a board pick of where it ends,
 * then the movement checkpoint (Overwatch offers with the reactor as the mover), then the move and
 * its post-move chain. It leaves the turn's move budget alone.
 *
 * Each marker names its move: {@link REACTION_MOVES}.
 */
export const REACTION_BOOST_STATUS = "Reaction Boost";
/** Defensive Grapple's reaction: "pull yourself to any point within range 5 … as though you are flying". */
export const REACTION_GRAPPLE_STATUS = "Reaction Grapple";

/** One reaction move: its marker, the prompt's title and sentence, and where it can end. */
export type ReactionMove = {
  status: string;
  title: string;
  prompt(mover: Combatant): string;
  /** Every anchor it can end on, other than the mover's own. */
  reach(state: EncounterState, mover: Combatant): Cell[];
};

/** The reaction moves, by marker. */
export const REACTION_MOVES: readonly ReactionMove[] = [
  {
    status: REACTION_BOOST_STATUS,
    title: "Boost",
    prompt: (m) => `${m.name}: Boost up to ${m.base.speed} spaces (pick its own space to stay)`,
    // A Boost is an ordinary move of Speed: obstructions and difficult terrain count, and becoming Engaged stops it.
    reach: (state, m) => grantedMoveLandings(state, m, { budget: m.base.speed, engagementStops: true }),
  },
  {
    status: REACTION_GRAPPLE_STATUS,
    title: "Defensive Grapple",
    prompt: (m) => `${m.name}: grapple to any space within 5 (pick its own space to stay)`,
    // "As though you are flying": over obstructions and characters, to any free space within 5.
    reach: (state, m) => teleportLandings({ state, mover: m, range: 5 }),
  },
];

/** The reaction move `c` holds, if any. */
export function heldReactionMove(c: Combatant): ReactionMove | undefined {
  return REACTION_MOVES.find((m) => hasStatus(c.statuses, m.status));
}

/** The unit holding an unspent reaction move, first in id order; `undefined` when none. */
export function pendingReactionMove(state: EncounterState): string | undefined {
  return Object.keys(state.combatants)
    .sort()
    .find((id) => heldReactionMove(state.combatants[id]!) !== undefined);
}

/** Where `moverId`'s held reaction move can end, its own space first (to stay). */
export function reactionMoveLandings(state: EncounterState, moverId: string): Cell[] {
  const mover = state.combatants[moverId];
  const move = mover !== undefined ? heldReactionMove(mover) : undefined;
  if (!mover?.pos || move === undefined) return [];
  const world = worldFor(state);
  const reach = move.reach(state, mover).filter((c) => !world.equals(c, mover.pos!));
  return [mover.pos, ...reach].map((c) => tagCell(encounterGridMode(state), c));
}
