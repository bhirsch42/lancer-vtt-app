/**
 * The encounter room's **pending-decision ledger** — the three per-`promptId` caches a raised
 * decision writes and its answer tears down, behind one object.
 *
 * ## Why this one IS an object, when the rest of the decomposition is pure functions
 *
 * `decisions/0159` decomposes `EncounterRoom` by its pipeline, not by state ownership: what leaves
 * the class is stateless code taking an explicit context, and a context carries seams, never
 * mutable state. This module is the *one* sanctioned exception that ruling names. The maps
 * below share ONE lifecycle — written together by `EncounterRoom.sendDecisionPrompt` the moment
 * the server raises a cross-actor prompt, read by
 * `resolutionAttribution`/`isVerifiedAnswer`/`teardownAnsweredDecisions`, and dropped together by
 * `teardownDecision` once the answer has taken effect. That is a genuinely cohesive object;
 * nothing else in the class is.
 *
 * ## Cache, not state — the posture that must survive being collected here
 *
 * Every entry is a **transport/attribution cache keyed on `promptId`, never authoritative game
 * state**: never read by the reducer, never persisted, never folded into `EncounterState`, never
 * put on the wire, and with no effect on replay or undo. A persisted "pending decision" would be a
 * restart/replay zombie — the prompt is re-derived fresh on each resolve attempt, never restored.
 * The per-map doc comments below carry each cache's own reason for existing, unchanged from the
 * fields they replace; they are the contract, not commentary.
 *
 * ## The map itself never leaves
 *
 * The direction-answer corroboration (`pendingDirectionDecision`) used to take the raw decider
 * `Map` as an argument from three call sites. It is now reached through
 * {@link PendingDecisionLedger.directionDecision} instead, so no caller ever holds a mutable
 * reference to a cache this object owns.
 */
import { pendingDirectionDecision } from "@lancer-vtt/rules";
import { unwrapForced, type DirectiveTarget, type EncounterIntent, type GameDecisionMessage, type PromptRequest } from "@lancer-vtt/shared";

/** `intent` minus its answers and parked roll, with keys sorted — equal for the same resolution. */
function resolutionKey(wire: EncounterIntent): string {
  // A forced resolution (`gm_force`) parks under its wrapped intent: its answers ride inside the
  // wrapper, and the room checks the parked request's own type for the forced bit.
  const intent = unwrapForced(wire);
  const { choices: _choices, recordedDice: _dice, ...rest } = intent as EncounterIntent & { choices?: unknown; recordedDice?: unknown };
  return JSON.stringify(rest, (_k, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

/**
 * A pending decision's **display facts** — the decider's name, the decision's short title (or its
 * prompt sentence when it has none), its option labels, and the slots that may answer it. Cached so
 * `teardownDecision` can compose the durable `event: "decision"` feed line
 * (`<unit> · <title>: <option label>`) without re-deriving what only the raise site knew.
 */
export type PendingDecisionMeta = {
  prompt: string;
  /** The decision's short name (`Brace`), when the raising registry authored one. */
  title?: string;
  /** The decider combatant's display name at raise time. */
  deciderName: string;
  options: { id: string; label: string }[];
  deciderSlots?: string[];
}

/** What one raised decision records — the three caches' entries, always written together. */
export type PendingDecisionEntry = {
  /**
   * The exact `DirectiveTarget` this decision's `game_decision` card was sent to — so the teardown
   * `game_decision_resolved` reaches PRECISELY whoever saw the card (fog-suppressed or not),
   * without re-deriving the fog check at resolve time. Purely a transport-routing cache. A
   * same-actor prompt (no card sent) never gets an entry, so its resolution correctly emits no
   * teardown either.
   */
  target: DirectiveTarget;
  /**
   * The decision's bound **decider combatant id** — for `resolutionAttribution`'s cross-actor
   * discovery rather than the feed-card transport. Exists because a bare `choose` atom's
   * `promptId` is author content (`atom.prompt`, e.g. `"hacker:heat_or_push"`) — unlike the
   * reaction registry's self-describing `<offerId>:<deciderId>` shape
   * (`isReactionPromptId`/`reactionDefenderId`) or the checkpoint registry's
   * `move_checkpoint:<consumerId>:<watcherId>` shape
   * (`isMoveCheckpointPromptId`/`moveCheckpointWatcherId`), a `choose_target`-routed prompt's key
   * carries NO decider id of its own to parse back out. The room already knows the decider the
   * moment it sends the prompt (`decision.who`) — caching it here (mirroring the `target` cache's
   * own "cache at send time, consult at resolve time" shape) lets attribution recognize a
   * re-submitted `choices[promptId]` answer as the SAME target-routed decision, without inventing
   * a new self-describing key convention (which would also break the `interpretChoose` pin:
   * `sig.promptId` is the bare `atom.prompt`).
   */
  decider: string;
  /** The room's turn key (ordinal and phase) when the decision was raised; a different one makes it stale. */
  turn: string;
  /** See {@link PendingDecisionMeta}. */
  meta: PendingDecisionMeta;
  /**
   * The exact `encounter_prompt` payload the decider was sent, echoed intent included — so a GM can
   * list what is outstanding and force-answer it (`encounter_list_decisions` /
   * `encounter_force_decision`) after the decider's client, or the GM's own, has gone away and taken
   * its only copy with it. Without this a resolution parked on an absent decider can never resume.
   * Same cache posture as the rest: dropped with the others at teardown, never persisted.
   */
  request: PromptRequest;
  /**
   * The exact `game_decision` card payload the table was sent, so a slot whose `/ws/game` socket
   * dropped and came back can be re-sent the card it lost (`connection-grace` 2.4). Re-sent only to
   * a slot inside {@link target}, so the fog narrowing the raise applied still holds.
   */
  card: Omit<GameDecisionMessage, "type">;
  /**
   * The unit the RAISING resolution was going to auto-activate (`./encounterActivationFold`'s
   * `"activate"` arm), when it was. The answer's re-submit may come from a different slot than the
   * one that raised the prompt, most often a player answering a Brace or an Overwatch offer against
   * a GM-owned unit the GM started with `startTurn`. That player's own disposition never folds
   * (they do not control the unit), so without this record the answered resolution committed with
   * no `activate_unit` in front of it. The room reads it back, re-validated against live state, in
   * `EncounterRoom.foldTarget`.
   */
  fold?: string;
}

/**
 * The three sibling caches for the decisions this room currently has in flight, keyed by
 * `promptId`. See the module header for why this is an object rather than a context, and for the
 * "cache, not state" posture every entry keeps.
 */
export class PendingDecisionLedger {
  /** promptId → {@link PendingDecisionEntry.target}. */
  private readonly targets = new Map<string, DirectiveTarget>();
  /** promptId → {@link PendingDecisionEntry.decider}. */
  private readonly deciders = new Map<string, string>();
  /** promptId → {@link PendingDecisionMeta}. */
  private readonly meta = new Map<string, PendingDecisionMeta>();
  /** promptId → {@link PendingDecisionEntry.request}. Insertion order is raise order. */
  private readonly requests = new Map<string, PromptRequest>();
  /** promptId → {@link PendingDecisionEntry.fold}. */
  private readonly folds = new Map<string, string>();
  /** promptId → {@link PendingDecisionEntry.card}. */
  private readonly cards = new Map<string, Omit<GameDecisionMessage, "type">>();
  /** promptId → {@link PendingDecisionEntry.turn}. */
  private readonly turns = new Map<string, string>();
  /** Decisions withdrawn under their resolution, by `promptId` ({@link noteWithdrawn}). Not a pending decision: nothing else reads it. */
  private readonly withdrawn = new Map<string, PromptRequest>();

  /**
   * Record a decision the server has just raised and carded — all three caches at once, because
   * they share one lifecycle. Called from `EncounterRoom.sendDecisionPrompt`'s cross-actor branch
   * only: a same-actor prompt returns before this line and so is never recorded, which is what
   * makes "is this promptId in the ledger?" mean "did the SERVER raise a cross-actor prompt with
   * this id?" — the non-forgeability every read below depends on.
   */
  record(promptId: string, entry: PendingDecisionEntry): void {
    this.withdrawn.delete(promptId);
    this.targets.set(promptId, entry.target);
    this.deciders.set(promptId, entry.decider);
    this.meta.set(promptId, entry.meta);
    this.requests.set(promptId, entry.request);
    this.cards.set(promptId, entry.card);
    this.turns.set(promptId, entry.turn);
    // Replace, never inherit: promptIds are deterministic (`brace:<id>`), so a re-raise without a
    // fold must not keep an earlier, never-answered raise's auto-activation (rv2-ledger-fold-reraise).
    if (entry.fold !== undefined) this.folds.set(promptId, entry.fold);
    else this.folds.delete(promptId);
  }

  /**
   * Remember a decision the room withdrew (`EncounterRoom.withdrawDecision`), so a client that
   * answers it before hearing of the withdrawal can be ignored rather than refused. Kept until the
   * same `promptId` is raised again or a late answer to it arrives.
   */
  noteWithdrawn(request: PromptRequest): void {
    this.withdrawn.set(request.promptId, request);
  }

  /**
   * The withdrawn decision `intent` answers late, if it is one: none of `answeredIds` is pending,
   * one of them was withdrawn, and `intent` is that decision's resolution with the answer added.
   * The match is consumed, so a second identical answer goes through the ordinary path.
   */
  takeWithdrawnAnswer(intent: EncounterIntent, answeredIds: readonly string[]): PromptRequest | undefined {
    if (answeredIds.some((id) => this.requests.has(id))) return undefined;
    const key = resolutionKey(intent);
    for (const id of answeredIds) {
      const request = this.withdrawn.get(id);
      if (request === undefined || resolutionKey(request.intent) !== key) continue;
      this.withdrawn.delete(id);
      return request;
    }
    return undefined;
  }

  /** The auto-activation recorded for `promptId`'s raising resolution, or `undefined`. */
  foldFor(promptId: string): string | undefined {
    return this.folds.get(promptId);
  }

  /** The prompt payload recorded for `promptId`, or `undefined` if it was never raised or is answered. */
  requestFor(promptId: string): PromptRequest | undefined {
    return this.requests.get(promptId);
  }

  /** The turn key `promptId` was raised on, or `undefined`. */
  turnFor(promptId: string): string | undefined {
    return this.turns.get(promptId);
  }

  /** The card target recorded for `promptId` — who saw its `game_decision` — or `undefined`. */
  targetFor(promptId: string): DirectiveTarget | undefined {
    return this.targets.get(promptId);
  }

  /**
   * The outstanding decision parked on this same resolution, if any: a request whose echoed intent
   * is `intent` once the answer channel (`choices`) and the parked roll (`recordedDice`) are set
   * aside. A repeat click on an attack that is waiting for a Brace lands here, and must re-offer
   * that Brace rather than roll the attack a second time.
   */
  parkedFor(intent: EncounterIntent): PromptRequest | undefined {
    const key = resolutionKey(intent);
    for (const request of this.requests.values()) if (resolutionKey(request.intent) === key) return request;
    return undefined;
  }

  /** Every outstanding decision's prompt payload, oldest first — the GM's recovery list. */
  outstanding(): PromptRequest[] {
    return [...this.requests.values()];
  }

  /**
   * The outstanding `game_decision` cards `slotId` was sent (a target of `"all"`, or one naming the
   * slot), oldest first — what a slot's reconnected `/ws/game` socket must be re-sent.
   */
  cardsFor(slotId: string): Omit<GameDecisionMessage, "type">[] {
    const out: Omit<GameDecisionMessage, "type">[] = [];
    for (const [promptId, card] of this.cards) {
      const target = this.targets.get(promptId);
      if (target === "all" || target?.slotIds.includes(slotId) === true) out.push(card);
    }
    return out;
  }

  /**
   * The decider combatant id the server recorded for `promptId`, or `undefined` for a promptId it
   * never raised (or already tore down). The corroboration read: a forged `choices` key simply
   * misses.
   */
  deciderFor(promptId: string): string | undefined {
    return this.deciders.get(promptId);
  }

  /** The display facts recorded for `promptId`, for composing an answer's outcome label. */
  metaFor(promptId: string): PendingDecisionMeta | undefined {
    return this.meta.get(promptId);
  }

  /**
   * The corroborated lookup for the **keyless direction answer** (`reactionToward`, which rides no
   * `choices` key of its own): which of `candidateIds` this ledger records as the pending decider
   * of a live `move_toward:*`/`forced_move_toward:*` halt. Wraps `@lancer-vtt/rules`'
   * `pendingDirectionDecision` — the single exported seam for that derivation, so no caller
   * hand-reconstructs a promptId or misses the `forced_move_toward:` namespace.
   *
   * This method exists so the seam can keep its `ReadonlyMap` argument WITHOUT the ledger handing
   * a caller a live reference to the decider map. That would be the encapsulation defeated: the
   * map is not read-only to whoever holds it, only to whoever declares the parameter.
   */
  directionDecision(candidateIds: readonly string[]): { promptId: string; deciderId: string } | undefined {
    return pendingDirectionDecision(this.deciders, candidateIds);
  }

  /**
   * Drop `promptId` from all three caches and hand back what the teardown still needs — the
   * display facts and the card's recorded target. Decider and meta are dropped unconditionally;
   * `target` is `undefined` for a promptId that never got a card (or was already torn down), which
   * is the caller's signal that there is no `game_decision_resolved` to fire and no outcome line
   * to append.
   *
   * Deleting all three in one call is what keeps the "first answer wins" behavior honest: a second
   * controller answering the same prompt finds no recorded decider and falls through to the
   * ordinary ownership gate.
   */
  resolve(promptId: string): { meta: PendingDecisionMeta | undefined; target: DirectiveTarget | undefined; fold: string | undefined } {
    const meta = this.meta.get(promptId);
    const target = this.targets.get(promptId);
    const fold = this.folds.get(promptId);
    this.folds.delete(promptId);
    this.deciders.delete(promptId);
    this.meta.delete(promptId);
    this.targets.delete(promptId);
    this.requests.delete(promptId);
    this.cards.delete(promptId);
    this.turns.delete(promptId);
    return { meta, target, fold };
  }

  /**
   * How many decisions are currently pending. A diagnostic/test read (the no-leak assertion in
   * `promptRoundtrip.integration.test.ts` — a torn-down decision must leave nothing behind), not
   * part of the room's own control flow.
   */
  get pendingCount(): number {
    return this.deciders.size;
  }
}
