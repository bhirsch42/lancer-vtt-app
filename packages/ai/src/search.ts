/**
 * **Fixed-depth positional expectiminimax** — an adversarial macro-move search: my macro-move
 * (maximize my side's {@link evaluateState} value) → the opponent's best macro-move REPLY
 * (minimize it) → {@link evaluateState} at the leaf. Fixed shallow depth (2 ply, the default);
 * no alpha-beta, no transposition table, no iterative deepening.
 *
 * **Explicit chance-node bucketing.** An attack-bearing macro-move does not fold its attack
 * analytically at the leaf — it builds a TRUE chance node ({@link "./chanceNode"
 * buildAttackChanceNode}): one REAL post-attack state per non-zero-probability d20 outcome bucket
 * (miss/hit/crit, forced dice through the referee family), weighted by {@link evaluateAttackEv}'s
 * own `pHit`/`pCrit`/`pMiss`, each recursed into independently. A move-only (no-attack)
 * macro-move is a plain deterministic position-swap-then-recurse — chance nodes exist ONLY where
 * an attack is actually declared. See `./chanceNode.ts`'s own header for the full
 * referee-composition + damage-expectation design and its documented scope boundary
 * (melee-action synthetic profiles and `variable`-damage weapons fall back to a folded-leaf
 * projection, mirroring `advisor.ts`'s own same gap) — `minimax` below falls back the same way
 * whenever {@link "./chanceNode" buildAttackChanceNode} returns `null`.
 *
 * **The folded-leaf fallback's known ambiguity** (also true for move-only macro-moves;
 * `search.test.ts`'s no-reply cross-check hits it directly): leaf-only scoring CANNOT distinguish
 * "move to X and declare an attack" from "move to X and don't" — `evDamageOutputTerm` already
 * reads "this position's own best-available attack EV" independent of which specific macro-move a
 * caller chooses at that destination, so the two tie exactly and the argmax picks whichever the
 * generator listed first (`generateMacroMoves` always emits the bare move BEFORE any attack
 * pairing at the same destination — `generator.ts`'s header). `rankMacroMoves` doesn't have this
 * ambiguity (it adds an explicit `attackBonus` for the SPECIFIC attack a plan commits to), and
 * **chance nodes resolve it for every attack-bearing move they cover**: a chance node's weighted
 * value is the average of REAL post-attack outcomes, strictly distinct from the bare
 * "stay"/"move-only" leaf value at the same destination (an actual attack changes
 * HP/heat/status/position — see `chanceNode.test.ts`'s correctness + value-add proofs). Only the
 * melee-action/`variable`-weapon fallback moves still carry the ambiguity.
 *
 * `evaluateAttackEv` (`ev.ts`) also does not range-gate hit/damage math at all (see its own
 * documented scope), so in an empty arena with no terrain,
 * `evDamageOutputTerm`/`evDamageIntakeTerm` are POSITION-INVARIANT for a unit that ISN'T
 * attacking this ply; only cover (terrain) and engagement count (`positionTerm`) actually respond
 * to where a unit ends up. The honesty-check fixture (`search.test.ts`) is built around an
 * engagement-count swing for exactly this reason, not raw weapon range.
 *
 * **Reuses, never re-derives:** {@link generateMacroMoves} (the legal macro-move generator),
 * {@link withHypotheticalActivation} (`./activationPick.ts` — projects a not-yet-activated
 * opponent candidate with a full budget, exactly {@link "./activationPick" pickActivation}'s own
 * trick), {@link withPositionSwap} (`./advisor.ts` — applies a move's deterministic leg),
 * {@link "./chanceNode" buildAttackChanceNode}, and {@link evaluateState} (the pluggable weighted
 * evaluator). `withHypotheticalActivation`/`withPositionSwap` are exported rather than
 * file-private specifically for this reuse: if a needed predicate isn't exported, export it —
 * don't reimplement it.
 *
 * **Ply shape at the default depth 2:** ply 1 is the searching actor's OWN move — the unit is
 * always already `state.activation.turn.actor` (the same invariant `rankMacroMoves` requires), so
 * ply 1's candidate pool is exactly that one unit. Ply 2 is "the opponent's best REPLY": RAW
 * activation alternates per-UNIT, not per-side-block, so only a SINGLE opposing unit gets to act
 * next, and ply 2 searches over every still-activatable opposing unit (`ableUnactedOnSide`) AND
 * every one of its own legal macro-moves, taking the global minimum. That is an adversarial
 * worst-case assumption — it does NOT model the opponent's own `pickActivation` heuristic, which
 * may not actually play the worst-case move; an accepted gap, same spirit as `pickActivation`'s
 * own documented myopia.
 *
 * **The policy seam.** The `MoveSelector` seam (`./moveSelector.ts`) is too thin for search on its
 * own — it only ever receives `rankMacroMoves`'s already-computed top-k, not the raw
 * state/compendium a search needs to generate the OPPONENT's moves. Rather than a second,
 * parallel "search policy" entry point (a second seam autoplay/matchRunner would have to know
 * about), the selector's CONTEXT is widened additively (`./moveSelector.ts`'s
 * `MoveSelectorContext` — every new field optional, so `argmaxMoveSelector`/
 * `epsilonGreedySelector` and every existing call site keep type-checking and behaving the same).
 * {@link makeSearchMoveSelector} is the search's own `MoveSelector`-shaped adapter over
 * {@link searchBestMacroMove}; it is deliberately NOT `autoplayActivation`'s default, which
 * stays the argmax.
 */
import { ableUnactedOnSide, sideOf, type Combatant, type EncounterState, type Side } from "@lancer-vtt/domain";
import { SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import type { Compendium } from "@lancer-vtt/compendium";
import { withHypotheticalActivation } from "./activationPick";
import { withPositionSwap } from "./advisor";
import { buildAttackChanceNode } from "./chanceNode";
import { DEATHMATCH_TERMS, evaluateState, type FeatureTerm } from "./evaluator";
import { generateMacroMoves, type MacroMove } from "./generator";
import type { MoveSelector } from "./moveSelector";

function otherSide(side: Side): Side {
  return side === "pc" ? "npc" : "pc";
}

type MinimaxArgs = {
  state: EncounterState;
  /** Whose ply this is — alternates from the root (my side, then the opponent, then me again for a future >2-ply search). */
  mover: Side;
  /** Whose value we're always scoring FOR (positive favors them) — fixed for the whole search. */
  perspective: Side;
  /** Plies of lookahead still to search FROM this node, this ply included. `<= 0` is the recursion's base case. */
  depth: number;
  compendium: Compendium;
  overlay: LoadedOverlay;
  terms: readonly FeatureTerm[];
  maxDestinations: number;
  /** The one already-known acting unit for THIS ply (ply 1 — the real searching actor, already mid-activation per `state.activation.turn`). Omit to let this ply choose freely among `ableUnactedOnSide(state, mover)` (ply 2 — the opponent hasn't activated anyone yet). */
  fixedActor?: string;
};

type MinimaxChoice = { responderId: string; move: MacroMove };
type MinimaxResult = { value: number; choice: MinimaxChoice | null };

/**
 * The recursive value of committing to `move` from `state` (already the position-swapped state
 * AFTER `move`'s deterministic leg — the caller applies {@link withPositionSwap} before calling
 * this). A move-only macro-move (`move.attack === null`) is one more deterministic ply. An
 * attack-bearing macro-move builds a TRUE chance node ({@link "./chanceNode"
 * buildAttackChanceNode}) — one real post-attack state per non-zero bucket, weighted-summed over
 * an INDEPENDENT recursive call per bucket — unless the attack falls outside the chance node's
 * scope (`chanceNode.ts`'s header — a melee-action synthetic profile or a `variable`-damage
 * weapon), in which case it falls back to the SAME deterministic recursion a move-only
 * macro-move gets (the folded-leaf path).
 */
function valueOfMacroMove(args: {
  state: EncounterState;
  actorId: string;
  move: MacroMove;
  mover: Side;
  perspective: Side;
  depth: number;
  compendium: Compendium;
  overlay: LoadedOverlay;
  terms: readonly FeatureTerm[];
  maxDestinations: number;
}): number {
  const { state, actorId, move, mover, perspective, depth, compendium, overlay, terms, maxDestinations } = args;
  const recurse = (s: EncounterState): number =>
    minimax({ state: s, mover: otherSide(mover), perspective, depth: depth - 1, compendium, overlay, terms, maxDestinations }).value;

  if (!move.attack) return recurse(state);

  const node = buildAttackChanceNode({ state, actorId, move, compendium, overlay });
  if (!node) return recurse(state); // outside the chance node's scope (chanceNode.ts's header) — the folded-leaf path.

  return node.buckets.reduce((sum, b) => sum + b.weight * recurse(b.state), 0);
}

/**
 * The recursive minimax value of `state`, `depth` plies of lookahead from here, from
 * `perspective`'s point of view. `mover` maximizes when it's `perspective` itself, minimizes
 * otherwise (an adversarial worst-case read for `perspective`).
 *
 * **Base case (`depth <= 0`): no move is applied at all** — the value is a direct, UNMODIFIED
 * {@link evaluateState} read of `state` (the "depth-0 reduces to evaluateState" primitive,
 * `search.test.ts`). Every recursive call bottoms out here, whether it arrived via a plain
 * position-swap (a move-only macro-move) or via one of {@link valueOfMacroMove}'s chance-node
 * buckets — this function itself never rolls dice or picks a bucket; by the time `state`
 * reaches here, any attack this ply committed to has ALREADY been resolved for real (or, for a
 * move-only ply, never happened at all) — the base case is a pure read either way.
 *
 * Exported module-level only, deliberately NOT part of the package's curated `index.ts` surface
 * (an internal primitive any alpha-beta/iterative-deepening work would reshape), so
 * `search.test.ts` can probe the base case and the ply-2 degenerate-to-ply-1 case directly.
 */
export function minimax(args: MinimaxArgs): MinimaxResult {
  const { state, mover, perspective, depth, compendium, overlay, terms, maxDestinations, fixedActor } = args;
  if (depth <= 0) return { value: evaluateState({ state, side: perspective, overlay }, terms).total, choice: null };

  const maximizing = mover === perspective;
  const candidates: Combatant[] =
    fixedActor !== undefined
      ? ((state.combatants[fixedActor] ? [state.combatants[fixedActor]] : []) as Combatant[])
      : ableUnactedOnSide(state, mover);

  let best: { value: number; responderId: string; move: MacroMove } | undefined;
  for (const c of candidates) {
    const turn = state.activation.turn;
    const alreadyActing = turn.phase === "acting" && turn.actor === c.id;
    // Ply 1 (the searching actor) is already mid-activation — project via
    // `withHypotheticalActivation` ONLY for a not-yet-activated ply-2+ candidate, mirroring
    // `pickActivation`'s own "only hypothetically-activate who genuinely needs it" discipline.
    const projected = alreadyActing ? state : withHypotheticalActivation(state, c);
    for (const m of generateMacroMoves({ state: projected, actorId: c.id, compendium, overlay, maxDestinations })) {
      const after = withPositionSwap(projected, c.id, m.destination);
      const value = valueOfMacroMove({ state: after, actorId: c.id, move: m, mover, perspective, depth, compendium, overlay, terms, maxDestinations });
      if (!best || (maximizing ? value > best.value : value < best.value)) best = { value, responderId: c.id, move: m };
    }
  }
  // Nobody could legally move this ply (no able candidates, or every candidate's own
  // `generateMacroMoves` came back empty — shouldn't happen once a candidate is placed and
  // hypothetically activated, since "stay" is always offered, but this ply genuinely can't look
  // any deeper if it does) — degenerate to the CURRENT state's own leaf read, one ply short of
  // what was asked, rather than fabricating a move that doesn't exist.
  if (!best) return { value: evaluateState({ state, side: perspective, overlay }, terms).total, choice: null };
  return { value: best.value, choice: { responderId: best.responderId, move: best.move } };
}

/** The opponent's single worst-case (for me) reply this search found at the root's chosen move — `null` when depth < 2 or nobody on the opposing side could legally reply (the search degenerated to the depth-1 leaf value at that node). */
export type OpponentReply = { responderId: string; move: MacroMove; value: number };

export type SearchedMove = {
  move: MacroMove;
  /** The minimax value, side-relative to the searching actor's side (higher is better for them): at `depth: 2` this is the WORST-CASE value after the opponent's best reply; at `depth: 1` it's the immediate leaf value with no reply modeled at all. */
  value: number;
  /** See {@link OpponentReply}'s doc. */
  worstCaseReply: OpponentReply | null;
};

export type SearchArgs = {
  state: EncounterState;
  actorId: string;
  compendium: Compendium;
  overlay?: LoadedOverlay;
  terms?: readonly FeatureTerm[];
  maxDestinations?: number;
  /**
   * Total plies to search, INCLUDING the searching actor's own move (ply 1): `1` is "my move
   * only, no opponent reply modeled" (a sanity/regression mode, not a real caller choice — see
   * file header); `2` (the default) adds the opponent's single best macro-move reply, minimized.
   */
  depth?: 1 | 2;
};

/**
 * The search's one entry point — search `actorId`'s legal macro-moves to `depth` plies
 * (default 2: my move, then the opponent's best reply) and return the one with the best worst-case value, or `undefined`
 * when `actorId` has no legal macro-move at all (mirrors `rankMacroMoves`'s own empty-ranking
 * case: not this actor's turn, unplaced, Stunned, …).
 */
export function searchBestMacroMove(args: SearchArgs): SearchedMove | undefined {
  const { state, actorId, compendium, overlay = SEED_OVERLAY, terms = DEATHMATCH_TERMS, maxDestinations = 10, depth = 2 } = args;
  const actor = state.combatants[actorId];
  if (!actor) return undefined;
  const mySide = sideOf(actor);

  const root = minimax({ state, mover: mySide, perspective: mySide, depth, compendium, overlay, terms, maxDestinations, fixedActor: actorId });
  if (!root.choice) return undefined;
  const { move } = root.choice;

  // Recover a REPRESENTATIVE opponent reply for the diagnostic/test-facing field — a cheap
  // one-ply re-walk from the state after committing to the chosen move's POSITION only (NOT a
  // re-search of the whole tree; `minimax`'s own root walk already did the real work computing
  // `root.value`, this just names a plausible reply). Note: when `move.attack` is set,
  // `root.value` is a chance-node weighted average over miss/hit/crit's own REAL post-attack
  // states (`valueOfMacroMove`), so this single position-only re-walk is NOT the exact per-bucket
  // worst case — it's a representative "what could the opponent do against me here" reading from
  // the pre-attack position. Reconstructing it per-bucket would mean threading which bucket the
  // diagnostic wants, which no caller has needed.
  let worstCaseReply: OpponentReply | null = null;
  if (depth >= 2) {
    const afterMe = withPositionSwap(state, actorId, move.destination);
    const reply = minimax({ state: afterMe, mover: otherSide(mySide), perspective: mySide, depth: 1, compendium, overlay, terms, maxDestinations });
    if (reply.choice) worstCaseReply = { responderId: reply.choice.responderId, move: reply.choice.move, value: reply.value };
  }

  return { move, value: root.value, worstCaseReply };
}

export type SearchMoveSelectorArgs = {
  /** Forwarded to `searchBestMacroMove`; defaults to 2 (my move + the opponent's best reply). */
  depth?: 1 | 2;
};

/**
 * A `MoveSelector` (`./moveSelector.ts`) backed by {@link searchBestMacroMove} instead of the
 * bare argmax over `ranked`'s already-computed top-k — the search's own composition into the
 * seam (see file header's "the policy seam" section). NOT wired in anywhere as a default; a
 * caller opts in explicitly (`autoplayActivation({ ..., moveSelector: makeSearchMoveSelector() })`).
 *
 * **Requires the widened `MoveSelectorContext`** (`state`/`actorId`/`compendium`) — a search
 * cannot generate the opponent's own reply moves from `ranked` alone, so calling this with only
 * `{ ranked }` (the argmax/epsilon-greedy selectors' own minimal contract) is a programmer
 * error, thrown loudly rather than silently degrading to the argmax.
 */
export function makeSearchMoveSelector(args: SearchMoveSelectorArgs = {}): MoveSelector {
  const { depth = 2 } = args;
  return (ctx) => {
    const { ranked, state, actorId, compendium, overlay, terms, maxDestinations } = ctx;
    if (!state || !actorId || !compendium) {
      throw new Error(
        "makeSearchMoveSelector: the widened MoveSelectorContext (state/actorId/compendium) is required — a search cannot generate the opponent's own reply moves from `ranked` alone. A bare {ranked} call (the argmax/epsilon-greedy selectors' own minimal contract) is a programmer error here.",
      );
    }
    const actor = state.combatants[actorId];
    const searched = searchBestMacroMove({ state, actorId, compendium, overlay, terms, maxDestinations, depth });
    if (!searched || !actor) return ranked[0];

    const side = sideOf(actor);
    const evalTerms = terms ?? DEATHMATCH_TERMS;
    const evalOverlay = overlay ?? SEED_OVERLAY;
    const positionBreakdown = evaluateState({ state: withPositionSwap(state, actorId, searched.move.destination), side, overlay: evalOverlay }, evalTerms);
    const replyNote = searched.worstCaseReply
      ? `, worst-case reply by ${searched.worstCaseReply.responderId} (${searched.worstCaseReply.move.label}) → ${searched.worstCaseReply.value.toFixed(2)}`
      : "";
    return {
      move: searched.move,
      score: searched.value,
      positionBreakdown,
      reasoning: `${searched.move.label} — search(depth=${depth}) minimax value=${searched.value.toFixed(2)}${replyNote}`,
    };
  };
}
