/**
 * The shared encounter room — the *third* state domain's server-authoritative ws room, a
 * **subclass of {@link CommandRoom}**. The base owns the transport machinery — sockets,
 * join/leave, the apply→flush→broadcast loop, per-actor undo-state fan-out, ping/pong, and the
 * ownership-gate wrapper — shared with the roster room.
 *
 * What the base does NOT flatten — kept here as **explicit overrides**, the same
 * "genuine domain behavior is an extension point, never duplication" posture
 * `EncounterHistory` takes with `History.onApplied`:
 *
 *  - **intent-resolution** (`resolveIntent` / `intentAllowed`): the room is the
 *    authority that runs `resolve` over its own dice and applies the recorded
 *    `apply_resolved`. The roster room has no such path.
 *  - **the referee-hooked command dispatch** (`applyHookedCommand`): the turn-boundary
 *    hooks for `activate_unit`/`end_turn`/`end_round` PLUS the movement-family post-move hooks
 *    for `move_token`/`teleport_token`/`place_token`, on the RAW play path. The room composes
 *    ONLY the ownership gate + the `onApplied` feed-line bridge for the primary command; the
 *    fixed-order hook chain itself (turn-start
 *    save_ends/meltdown-tick/Recharge/expiry/trigger/ordinal-reset/granted-action-reset;
 *    turn-end burn/dangerous-terrain/meltdown-detonation/mine-arm/turn-end expiry and Hidden re-check/
 *    status-lost/trigger; round-boundary expiry/trigger×2/resource-cap-reset; move_token's
 *    from-threaded post-move recompute/dangerous-terrain/mine-triggers;
 *    teleport_token's/place_token's no-`from` post-move recompute) is composed by
 *    {@link "@lancer-vtt/rules".refereeCommand} against a scratch history — the room just walks
 *    the returned plan. The roster room has no turn lifecycle.
 *  - **the write-through flush body** (`EncounterPersist`): a snapshot + the
 *    append-only forward-log delta, not a single state blob.
 *
 * The base provides the seams those overrides call (`applyAndBroadcast`, `flushThen`,
 * `broadcastChange`), not the behavior.
 *
 * It is **per-encounter**: each `EncounterRoom` instance IS one encounter, keyed by an
 * `encounterId`; the `EncounterRegistry` below resolves/creates the room for a joining
 * client. Its `history` is an `EncounterHistory` (per-actor undo over `applyEncounter`).
 */
import {
  COMBAT_OVER_REASON,
  EncounterHistory,
  canIssueEncounter,
  canResolveIntent,
  controlsCombatant,
  controllersOf,
  emptyEncounter,
  hasStatus,
  scopeOfEncounterCommand,
  encounterGridMode,
  hasInverseOnlyEncounterCommand,
  isCombatOver,
  perUnitState,
  previewActivation,
  activeActor,
  visibleTo,
  worldFor,
  annotationScope,
  issuerOfEncounterCommand,
  sideOf,
  disclosureOf,
  redactTechOption,
  redactAboutItem,
  redactUndisclosedSteps,
  undisclosedSourceNames,
  isRevealedFeature,
  withFeatureReveals,
  type Cell,
  type Combatant,
  type EncounterState,
  type EncounterUndoState,
  type EncounterCommand,
  type EncounterEvent,
  type EndTurnCommand,
  type ResolvedStep,
  type ResolutionAbout,
  type CombatantId,
} from "@lancer-vtt/domain";
import {
  DiceExhaustedError,
  randomDiceSource,
  recordingDiceSource,
  actionIdForIntent,
  liveBackswingReservations,
  SEED_OVERLAY,
  type LoadedOverlay,
  MOVE_CHECKPOINT_CONSUMERS,
  type MoveCheckpointConsumer,
  isMoveCheckpointPromptId,
  refereeIntent,
  refereeForce,
  isResolutionBroadcastRider,
  refereeSelfAction,
  refereeContestAction,
  refereeDeployAction,
  refereeIdentityAction,
  refereeGmDamage,
  refereeSharedGateAction,
  refereeMove,
  refereeCommand,
  refereeEndTurn,
  type RefereeHookedCommand,
  deployPlantsBondmate,
  stepsCombatantIds,
  type DiceSource,
  type RefereePlan,
  type RefereePlanEntry,
  type ReleaseContext,
  type SelfActionIntent,
  type ContestActionIntent,
  type DeployActionIntent,
  type IdentityActionIntent,
  type GmDamageIntent,
  type SharedGateActionIntent,
  reactionShotGrant,
} from "@lancer-vtt/rules";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  PROTOCOL_VERSION,
  encode,
  unwrap,
  resolutionSource,
  type EncounterSummary,
  type Participant,
  type PackRef,
  type EncounterClientMessage,
  type EncounterServerMessage,
  type GameDecisionMessage,
  type EncounterIntent,
  type RequestAttack,
  type AttackTarget,
  type RequestActivate,
  type EncounterRejectionCategory,
  type RequestMove,
  type RequestEndTurn,
  type DirectiveTarget,
  type PromptRequest,
  type PromptAnswerKind,
  type PromptOption,
  type PromptSection,
  type ChoiceCarryingIntent,
  CHOICE_CARRYING_INTENT_TYPES,
  errorMessage,
  mapForcedIntent,
  unwrapForced,
  type GmForce,
} from "@lancer-vtt/shared";
import { CommandRoom, stampActor, type RoomSocket } from "./commandRoom";
import { commandLabel } from "./commandLabel";
import { UndoCardLedger, undoActionLabel } from "./encounterUndoFeed";
import { encounterPacks, type EncounterFeedBridge, type EncounterPersist, type EncounterRoomArgs } from "./encounterRoomSeams";
import { concealedEither, encounterCommandCombatantIds, eventConcealedFrom, feedOmitted } from "./encounterFeedVisibility";
import { resolutionParticipants } from "./encounterIntentShapes";
import { activationDisposition, type ActivationDisposition } from "./encounterActivationFold";
import {
  broadcastCursor,
  broadcastMovePaused,
  broadcastMovePreview,
  broadcastMeasure,
  broadcastPing,
  broadcastPresenceClear,
  type EphemeralBroadcastContext,
} from "./encounterEphemeralBroadcast";
import { projectWithPreRollChoices, type PreRollProjectionContext } from "./encounterPreRollProjection";
import { checkHeldActionLockout, checkPreDiceGateLadder, type GateLadderContext } from "./encounterGateLadder";
import {
  isContestActionIntent,
  isDeployActionIntent,
  isIdentityActionIntent,
  isGmDamageIntent,
  isSelfActionIntent,
} from "./encounterBespokeRouting";
import { PendingDecisionLedger } from "./pendingDecisionLedger";

/** What a parked intent is, in table words: "attack", "move" or "action". */
function intentNoun(intent: EncounterIntent): string {
  if (intent.type === "gm_force") return intentNoun(intent.intent);
  if (intent.type === "request_attack" || intent.type === "request_barrage") return "attack";
  if (intent.type === "request_move") return "move";
  return "action";
}

/**
 * An engine rejection reason, trimmed for the table: the `<verb>: ` prefix and a trailing
 * parenthetical rule citation go (`skirmish: Starfighter has already used this action this turn
 * (once per turn)` → `Starfighter has already used this action this turn`).
 */
export function plainReason(reason: string): string {
  return reason.replace(/^[a-z_ ]+:\s+/i, "").replace(/\s*\([^()]*\)\s*$/, "");
}

/** The recorded answers `intent` carries; a `gm_force` carries its wrapped intent's. */
function choicesOf(wire: EncounterIntent): Record<string, string> | undefined {
  const intent = unwrapForced(wire);
  return "choices" in intent ? intent.choices : undefined;
}

/** Whether `intent` can record a prompt answer under `choices` ({@link CHOICE_CARRYING_INTENT_TYPES}). */
function carriesChoices(intent: EncounterIntent): intent is ChoiceCarryingIntent {
  return Object.hasOwn(CHOICE_CARRYING_INTENT_TYPES, intent.type);
}

/**
 * The constant `History`-partition key EVERY encounter gameplay command shares — ONE linear
 * undo history for the whole encounter's gameplay, regardless of which slot issued a given
 * command. Passed as the `actorId` argument to `history.applyCommand`/`pushInverse`/
 * `undo`/`redo` in place of the real issuing actor for every command whose
 * `history.scopeOf(...)` is the default gameplay scope (`""`) — a **player's**
 * annotation command (its own per-author `annotation:<slot>` scope) is unaffected
 * and keeps the real actor. A **GM's** annotation command is DIFFERENT:
 * `EncounterHistory.scopeOf` (constructed with this room's `roleOf`, below) already collapses
 * a GM-issued annotation's scope to `""` — so it lands on THIS shared key too, by
 * construction, with no special-case needed here. Reserved: a leading NUL byte can never appear
 * in a real slot id (the same reservation `commandHistory.ts`'s own composite `stackKey`
 * separator relies on), so no `lvtt game define-slot`-chosen or GM-host-key slot id
 * can ever collide with it.
 */
const SHARED_GAMEPLAY_KEY = "\u0000shared-gameplay";

// `resolutionSource` (the source/initiator combatant of a resolution intent) lives in
// `@lancer-vtt/shared` as the single source of truth — the client's own prompt-render gate
// needs the same same-actor/cross-actor split this file's `sendDecisionPrompt` keys on (a
// same-actor prompt reaches only the acting socket and never gets a COMMS card, so the floating
// window must show; a cross-actor prompt gets a card the GM bystander may defer to).
/**
 * One in-memory shared encounter room, identified by `encounterId`. Owns the
 * authoritative `EncounterHistory` (raw state + per-actor undo over `applyEncounter` +
 * injected compendium ctx) via the base, plus the encounter-specific resolution +
 * turn-hook behavior.
 */
/** Run `after` once `applied` (a sync or async apply) has settled. */
function afterApplied(applied: void | Promise<void>, after: () => void): void | Promise<void> {
  return applied instanceof Promise ? applied.then(after) : after();
}

export class EncounterRoom extends CommandRoom<
  EncounterState,
  EncounterCommand,
  EncounterEvent,
  EncounterHistory,
  Extract<EncounterServerMessage, { type: "encounter_welcome" }>,
  Extract<EncounterServerMessage, { type: "encounter_change" }>,
  Extract<EncounterServerMessage, { type: "undo_state" }>
> {
  readonly encounterId: string;
  private readonly packs: PackRef[];
  /**
   * The authority's dice source — the seam through which `resolve` draws every die
   * (draw-and-record). Live play uses `randomDiceSource()`; a test injects
   * a `scriptedDiceSource([...])` so an attack's outcome is deterministic. The CLIENT
   * never sees or supplies dice — it sends an *intent*; the authority owns the roll.
   */
  private readonly dice: DiceSource;
  /** Write-through hook; undefined ⇒ memory-only. */
  private readonly persist?: EncounterPersist;
  /**
   * The count of forward-log entries already flushed to the store, so a flush appends
   * only the **new** entries (the log is append-only). Initialized to the rehydrated
   * log's length so a booted room doesn't re-append what it loaded.
   */
  private loggedToStore: number;
  /**
   * The tail of this room's store writes. {@link flushThen} chains each flush's writes after the
   * previous flush's, so writes land in apply order and each flush's broadcast goes out in apply
   * order too. See that method for why.
   */
  private writeTail: Promise<void> = Promise.resolve();
  /** The server-side encounter → game feed bridge; undefined ⇒ feed-silent. */
  private readonly feed?: EncounterFeedBridge;
  /** Which COMMS cards each undo unit bridged — see {@link UndoCardLedger} and {@link bridgeUndo}. */
  private readonly undoCards = new UndoCardLedger();
  /**
   * The three per-`promptId` caches a raised cross-actor decision writes and its answer tears
   * down — target, decider and display meta — behind one collaborator
   * ({@link PendingDecisionLedger}, `./pendingDecisionLedger`). Written by
   * {@link sendDecisionPrompt}, read by {@link resolutionAttribution}/{@link isVerifiedAnswer}/
   * {@link teardownAnsweredDecisions}, dropped by {@link teardownDecision}.
   *
   * This is the ONE object `decisions/0159` sanctions owning state rather than being a pure
   * function over seams: the three maps share a single lifecycle, so they are a genuinely cohesive
   * object where nothing else in this class is. Its module header carries each cache's own
   * contract, including the **"cache, not state" posture they all keep** — never read by the
   * reducer, never persisted, never folded into `EncounterState`, never on the wire, no effect on
   * replay or undo.
   */
  private readonly pendingDecisions = new PendingDecisionLedger();
  /** The loaded action overlay — see {@link EncounterRoomArgs.overlay}. */
  private readonly overlay: LoadedOverlay;
  /** The movement checkpoint-consumer list — see {@link EncounterRoomArgs.moveCheckpointConsumers}. */
  private readonly moveCheckpointConsumers: readonly MoveCheckpointConsumer[];
  /**
   * Dedupe key set for {@link warnProbeFailure} — `projectWithPreRollChoices` runs its three
   * probes on EVERY broadcast for EVERY
   * visible combatant's every weapon/action (that function's own doc: ~48 probes/broadcast on
   * a 6-NPC/2-weapon fight across 4 sockets), so an undeduped `console.warn` on a repeating
   * content bug would flood the log until the failure is unreadable. Keyed on
   * `${probe}:${combatantId}:${key}` so the SAME probe failing for the SAME combatant/weapon-
   * or-action logs once per room lifetime, while a genuinely different failure (a different
   * probe, combatant, or weapon) still gets its own line. **Log hygiene only — never
   * persisted, never folded into `EncounterState`, never put on the wire** (mirrors
   * the {@link PendingDecisionLedger}'s own "cache, not state" posture).
   */
  private readonly probeFailuresLogged = new Set<string>();
  /**
   * Every dispatch {@link handle} has started and not yet finished (its whole async
   * apply → flush → broadcast chain, plan tails included), each wrapped so it never rejects.
   * A `ping` pongs only once every entry present on its arrival has settled, which makes
   * `pong` a barrier: "everything I received before your ping is applied, persisted and
   * broadcast". The one-shot CLI settles on it (`cli/src/encounter-session.ts`), because a
   * quiet window alone cannot tell a previous dispatch's trailing frame from the answer to its
   * own message. Transport bookkeeping only: never persisted, never on the wire.
   */
  private readonly inflight = new Set<Promise<void>>();
  /**
   * Every hook-chain walk ({@link applyHookedPlanTail}, {@link applyPlanEntriesNow}) whose tail and
   * composite undo push are still pending behind an async `flushThen`, each wrapped so it never
   * rejects. While any is open, {@link handle} holds later messages in {@link heldBehindWalk}: a
   * walk applies its primary at once but pushes its ONE undo unit only after its writes land, so a
   * plain command dispatched in that window would push its inverse BELOW the walk's and the next
   * Undo would reverse the older walk first. Transport bookkeeping only, like {@link inflight}.
   */
  private readonly openWalks = new Set<Promise<void>>();
  /**
   * The tail of the messages {@link handle} is holding until {@link openWalks} drains, in arrival
   * order; `undefined` when nothing is held. Each held message re-checks for open walks just
   * before it dispatches, so one that opens a walk of its own holds the messages queued after it.
   */
  private heldBehindWalk: Promise<void> | undefined;
  /**
   * The latest rejection relayed ({@link onRejected}), stamped with a running `seq`, so
   * {@link retireUnconsumedAnswers} can say why an answer failed and whether its sender already
   * heard. Transport bookkeeping only.
   */
  private lastRejection: { seq: number; actorId: string; reason: string; category: EncounterRejectionCategory } | undefined;
  /**
   * The transport seams the ephemeral broadcast frames run over
   * (`./encounterEphemeralBroadcast` — pings, cursors, move previews, the move-paused notice, the
   * on-disconnect clears). Built once, here, because `CommandRoom`'s `sendAll`/`sendAllExcept`/
   * `logPrefix` are `protected` and so can never structurally satisfy a public context type — the
   * adapter is what carries them across the module boundary. Allocated as a field rather than
   * per call because the cursor/preview streams are high-frequency.
   *
   * This is the **context-passing shape** `decisions/0159` settles on and the later pipeline
   * extractions copy: one small context per concern, carrying seams only, never mutable state.
   */
  private readonly ephemeral: EphemeralBroadcastContext = {
    sendAll: (raw) => this.sendAll(raw),
    sendAllExcept: (by, raw) => this.sendAllExcept(by, raw),
    logPrefix: () => this.logPrefix(),
  };
  /**
   * The seams the pre-roll projection runs over (`./encounterPreRollProjection` — the
   * `preRollChoices`/`optInRiders`/`optInActionRiders` discovery sidecars every broadcast carries).
   * The same context-passing shape as {@link ephemeral}, with one difference worth naming: this
   * one holds `overlay` **by value**, so it is built in the constructor body rather than as a field
   * initializer (initializers run before the body assigns `this.overlay`).
   *
   * `reportProbeFailure` is a CALLBACK into {@link warnProbeFailure} rather than a shared set,
   * because {@link probeFailuresLogged} — the once-per-`(probe, combatantId, key)` dedupe — is
   * genuinely mutable room state, and a context carries seams, never state (`decisions/0159`).
   */
  private readonly preRollProjection: PreRollProjectionContext;
  /**
   * The seams the pre-dice gate ladder runs over (`./encounterGateLadder` — the eleven-arm
   * rejection ladder every resolution intent passes before a die is drawn). Holds `overlay` by
   * value, so like {@link preRollProjection} it is built in the constructor body rather than as a
   * field initializer. Built once rather than per call because it is allocated on the hot
   * resolution path; the authoritative state is NOT in here — it is what the gates read, so it
   * travels as its own argument on every call (`decisions/0159`).
   */
  private readonly gates: GateLadderContext;

  constructor(args: EncounterRoomArgs) {
    const {
      encounterId,
      compendium = loadCoreCompendium(),
      initial = emptyEncounter(args.encounterId, args.encounterId),
      dice = randomDiceSource(),
      persist,
      initialLog = [],
      roleOf,
      feed,
      overlay = SEED_OVERLAY,
      moveCheckpointConsumers = MOVE_CHECKPOINT_CONSUMERS,
    } = args;
    // `roleOf` is threaded into `EncounterHistory` (not just `super()`'s own second
    // arg) so its `scopeOf` can collapse a GM's annotation scope to the shared
    // gameplay scope. Absent for an un-gated room (no `roleOf` passed to THIS
    // constructor either), which keeps every un-gated/test room's per-actor
    // annotation scoping unchanged.
    super(new EncounterHistory({ state: initial, compendium, history: {}, forwardLog: initialLog, roleOf }), roleOf);
    this.encounterId = encounterId;
    this.packs = encounterPacks(compendium);
    this.dice = dice;
    this.persist = persist;
    this.loggedToStore = initialLog.length;
    this.feed = feed;
    this.overlay = overlay;
    this.moveCheckpointConsumers = moveCheckpointConsumers;
    this.preRollProjection = { overlay, reportProbeFailure: (args) => this.warnProbeFailure(args) };
    this.gates = { overlay };
  }

  /** Resolve a combatant id to its display name off the live state (the feed bridge's name map). */
  private combatantName(id: string): string {
    return this.history.state.combatants[id]?.name ?? id;
  }

  /**
   * The combatant-id → name map for a resolution's recorded steps. COMMS.app on
   * `/ws/game` has no encounter state, so the steps' ids are resolved **here**, server-side, at
   * resolution time and shipped with the feed entry. Maps every live combatant (encounters are
   * small) so any id a step references resolves.
   */
  private combatantNames(): Record<string, string> {
    const names: Record<string, string> = {};
    for (const c of Object.values(this.history.state.combatants)) names[c.id] = c.name;
    return names;
  }

  /**
   * Bridge a successfully-applied authoring/lifecycle command into the shared game feed as a
   * `system` activity line. Overrides the base no-op hook;
   * fired for manual commands (via the base `applyCommand`) and the Tier-1 referee-hooked
   * commands (via {@link applyHookedCommand}). Resolution outcomes (`apply_resolved`) bypass this path — they bridge
   * as rich `ResultCard`s through {@link broadcastResolution} — so they are not
   * double-reported here. Names resolve off the live state *before* the broadcast (a later remove
   * can't blank them). Fire-and-forget: the bridge owns its own append error.
   *
   * **Feed-suppression:** a command naming a combatant
   * concealed in either `before` or `after` (see {@link concealedEither}) never reaches the
   * durable feed — a GM `set_hp`/`apply_status`/`move_token` on a still-concealed ambusher, or
   * the `set_concealed(true)` command itself, would otherwise leak its existence to a durable,
   * replay-on-reload record. A `set_concealed(false)` (a reveal) is NOT suppressed — announcing
   * a reveal is the point. Suppression is permanent — no retroactive un-suppression on a later
   * reveal (there is no feed rewrite).
   *
   * **The fight's end lands here.** An applied `end_combat` (from the END COMBAT panel or `lvtt
   * encounter end`) arrives with `before` (the last live state) and `this.history.state` (the
   * ended one), and {@link retainedLog} holds the fight's forward log: the hook for generating a
   * combat report (`projects/combat-reports.md`). It also tells the Game room, which switches the
   * table to Narrative; a `reopen_combat` puts the fight back on the table. Undo/redo do not pass
   * through here.
   */
  protected override onApplied(command: EncounterCommand, actorId: string, before: EncounterState): void {
    if (command.type === "end_combat" || command.type === "reopen_combat") {
      this.feed?.combatOver?.({ actorId, encounterId: this.encounterId, over: command.type === "end_combat" });
    }
    const after = this.history.state;
    if (encounterCommandCombatantIds(command).some((id) => concealedEither(id, before, after))) return;
    const { label, detail } = commandLabel(command, (id) => this.combatantName(id));
    this.feed?.command({ actorId, label, detail });
  }

  /**
   * Relay a rejection to the originating socket. Overrides the base no-op so a rejected
   * `encounter_command` doesn't vanish silently — the client
   * that issued it learns *why* (the same reason the server logs), instead of seeing an
   * unchanged state and inferring the command applied. The base raises this for the
   * gate-deny (`permission`) and reducer-reject (`illegal`) paths; the pre-dice intent
   * gate raises the finer categories through {@link rejectIntent}, which routes here too.
   */
  protected override onRejected(
    actorId: string,
    detail: { reason: string; category: EncounterRejectionCategory; socket?: RoomSocket },
  ): void {
    const { reason, category, socket } = detail;
    this.lastRejection = { seq: (this.lastRejection?.seq ?? 0) + 1, actorId, reason, category };
    this.sendRejection(actorId, socket, (watermark) => ({
      type: "encounter_command_rejected",
      reason,
      category,
      watermark,
    }));
  }

  /**
   * Reject a resolution **intent** before any dice are drawn: log it AND
   * relay the precise reason to the originating socket. The pre-dice gates
   * (action-economy, overwatch reach, weapon range, an unresolvable intent) all funnel
   * through here so the CLI/UI sees the real cause rather than guessing from "no steps
   * came back". A logged no-op otherwise — no apply, no broadcast.
   */
  private rejectIntent(actorId: string, reason: string, category: EncounterRejectionCategory): void {
    console.warn(`${this.logPrefix()}: rejected intent from ${actorId} — ${reason}`);
    this.onRejected(actorId, { reason, category });
  }

  /**
   * Log a `projectWithPreRollChoices` probe's failure — loudly, once per
   * `(probe, combatantId, key)`. The
   * three call sites this backs (`previewOptInActionRiders`/`previewAttackDeclaredChoice`/
   * `previewOptInRiders`) are legitimate boundary catches — a discovery bug in one carrier's
   * authored content must never break the whole broadcast — but a SILENT catch is
   * indistinguishable from correct behavior from every observation point the server has, so
   * the boundary stays but the silence doesn't. `probe` names which of the three failed;
   * `key` is the weapon instance key for the two per-weapon probes, or a fixed sentinel for
   * `previewOptInActionRiders` (which projects per-combatant, not per-weapon — see its own
   * call site's comment). See {@link probeFailuresLogged}'s doc for why the dedupe is
   * mandatory rather than a nicety.
   */
  private warnProbeFailure(args: { probe: string; combatantId: CombatantId; key: string; error: unknown }): void {
    const { probe, combatantId, key, error } = args;
    const dedupeKey = `${probe}:${combatantId}:${key}`;
    if (this.probeFailuresLogged.has(dedupeKey)) return;
    this.probeFailuresLogged.add(dedupeKey);
    const reason = errorMessage(error);
    console.warn(`${this.logPrefix()}: pre-roll-choices probe "${probe}" failed for combatant ${combatantId} (${key}) — ${reason}`);
  }

  protected logPrefix(): string {
    return `encounter ${this.encounterId}`;
  }

  /**
   * The retained forward log — every command, tier-tagged (`resolution`
   * carries recorded steps, `manual` is an audit breadcrumb). A diagnostic/test read.
   */
  retainedLog() {
    return this.history.resolvedLog();
  }

  /**
   * Overwrite specific combatants' control assignments, persist, and broadcast — the
   * **slot-removal orphan sweep** and its inverse, driven from the Game room's injected
   * control-assignment I/O. Both directions are the
   * same operation ("these combatants' control fields now hold these values"), which is
   * what keeps the undo honest: a sweep writes {@link sweptControlAssignments}, its undo
   * writes the captured originals, and neither needs a second code path.
   *
   * Each write goes through the ordinary `set_controller` reducer case, so the co-list
   * normalization invariants (dedupe, drop the owner of record) keep their single
   * home rather than being re-implemented here. It is applied **detached**
   * (`applyDetached`): the state and the forward log both
   * move (so `replay()` reproduces the sweep), but no inverse is pushed onto THIS room's
   * undo stack. That is deliberate and load-bearing — the undo of a removal is the Game
   * domain's `restore_slot`, and an encounter-side undo entry would let a GM
   * `encounter undo` a sweep back into exactly the orphaned state the sweep exists to
   * prevent. Mirrors `RosterRoom.replaceForReset`, which bypasses the roster's own undo
   * for the same reason.
   *
   * A no-op (no apply, no flush, no broadcast) for an empty list. `actorId` is the GM slot
   * that issued the removal, carried onto each `set_controller` so the forward log's
   * byline is honest.
   */
  applyControlAssignments(
    actorId: string,
    assignments: readonly {
      combatantId: string;
      controllerSlotId: string | null;
      coControllerSlotIds: string[];
      visibilityGrantSlotIds: string[];
    }[],
  ): void | Promise<void> {
    if (assignments.length === 0) return;
    const events: EncounterEvent[] = [];
    for (const a of assignments) {
      const command: EncounterCommand = {
        type: "set_controller",
        actorId,
        combatantId: a.combatantId,
        controllerSlotId: a.controllerSlotId,
        coControllerSlotIds: a.coControllerSlotIds,
        // The view grants sweep with the control grants (`decisions/0179`): a removed slot
        // must not keep SEEING a unit any more than it keeps driving one, and the restore
        // brings both halves back together.
        visibilityGrantSlotIds: a.visibilityGrantSlotIds,
      };
      // A combatant that vanished between capture and write (deleted mid-removal) is a
      // `requireCombatant` rejection — skip it rather than `unwrap`ing a throw, since
      // there is genuinely nothing left to sweep or restore for that id.
      const r = this.history.applyDetached(command, actorId);
      if (!r.ok) {
        console.warn(`encounter ${this.encounterId}: control-assignment write skipped: ${r.error.message}`);
        continue;
      }
      events.push(...r.value.events);
    }
    if (events.length === 0) return;
    return this.flushThen(() => this.broadcastChange(events));
  }

  /** A lightweight descriptor of this encounter for the library list (id, name, grid mode, end stamp). */
  summary(): EncounterSummary {
    const s = this.history.state;
    return { id: s.id, name: s.name, gridMode: encounterGridMode(s), ...(s.combatEndedAt !== undefined ? { combatEndedAt: s.combatEndedAt } : {}) };
  }

  /**
   * Replay the retained log onto `from`, rules-free (`applyResolved` over every
   * `resolution` entry, in order). Reproduces the fight's resolved outcomes from the
   * record without re-running the rules (version-stable).
   */
  replay(from: EncounterState): EncounterState {
    return this.history.replay(from);
  }

  protected welcomeMessage(id: string): Extract<EncounterServerMessage, { type: "encounter_welcome" }> {
    // `id` is the verified slot id this socket bound to — `you.id` carries it back so the
    // optimistic client attributes its local applies to the verified identity (and the prompt
    // round-trip reaches it).
    const you: Participant = { id, name: id };
    return {
      type: "encounter_welcome",
      protocol: PROTOCOL_VERSION,
      you,
      encounterId: this.encounterId,
      // The per-slot projected view: a concealed combatant never appears in a fresh join's
      // seed state. Un-gated rooms (no `roleOf` wired — the memory-only path + unit tests)
      // get the raw state untouched; `projectEncounterFor` is itself an identity
      // no-op whenever nothing is concealed, so a gated room with no concealment also
      // sees byte-identical behavior.
      state:
        this.roleOf === undefined
          ? this.history.state
          : projectWithPreRollChoices(this.preRollProjection, this.history.state, { slot: id, role: this.roleOf(id) }),
      // The pack set the room's authority loaded; non-empty here.
      packs: this.packs,
    };
  }

  protected changeMessage(
    events: EncounterEvent[],
    watermark: number,
  ): Extract<EncounterServerMessage, { type: "encounter_change" }> {
    return { type: "encounter_change", state: this.history.state, events, watermark };
  }

  /**
   * The per-socket projected `*_change` — the `EncounterRoom` override of the base's identity
   * default. Un-gated (`roleOf === undefined`) falls back to the
   * base's shared blob, untouched (unit tests + the memory-only path).
   * Gated: projects `state` for `slotId`'s role (`projectEncounterFor`, identity when nothing is
   * concealed) and drops any `encounter_changed` event whose `combatantId` names a combatant
   * concealed FROM THIS VIEWER in either `before` or `after` ({@link eventConcealedFrom}) — a
   * `remove_combatant`'s combatant is gone from the post-apply state a pure projection works
   * over, and `before` is what lets this room-level seam classify it. GM/owner see every event,
   * exactly as `visibleTo` already grants them full state visibility.
   */
  protected override changeMessageFor(
    slotId: string,
    events: EncounterEvent[],
    ctx: { before?: EncounterState; watermark?: number } = {},
  ): Extract<EncounterServerMessage, { type: "encounter_change" }> {
    const { before = this.history.state, watermark = 0 } = ctx;
    if (this.roleOf === undefined) return this.changeMessage(events, watermark);
    const role = this.roleOf(slotId);
    const after = this.history.state;
    const filtered = events.filter(
      (e) => e.combatantId === null || !eventConcealedFrom({ id: e.combatantId, viewerSlot: slotId, role, before, after }),
    );
    return {
      type: "encounter_change",
      state: projectWithPreRollChoices(this.preRollProjection, after, { slot: slotId, role }),
      events: filtered,
      watermark,
    };
  }

  /**
   * `callerId`'s undo-availability message reflects whichever partition {@link
   * undoPartitionFor} resolves it to — the SAME role-based routing {@link undo}/
   * {@link redo} use, so a client's `undo_state` always previews exactly what its own
   * next `encounter_undo`/`encounter_redo` would do. The base's `scope` parameter is
   * ignored here — the encounter room derives its own partition from the
   * caller's role and from which of the two directions is being
   * previewed, not from whichever OTHER command's scope just broadcast.
   *
   * **Undo and redo can resolve to DIFFERENT partitions for the same player**:
   * a player's shared-top eligibility ({@link playerOwnsSharedTop}) is checked
   * separately per direction, since the shared stack's undo top and redo top can have
   * different issuers (e.g. the player's own action sits on the undo top while a GM's
   * earlier undo left something else on the redo top). So `canUndo`/`undoLabel` and
   * `canRedo`/`redoLabel` are read from their own resolved partition, not one shared
   * read — a GM (or the un-gated path) always resolves both to the same shared
   * partition, so this costs a second `undoState` lookup only for a gated player.
   */
  protected undoStateMessage(callerId: string): Extract<EncounterServerMessage, { type: "undo_state" }> {
    const forUndo = this.undoPartitionFor(callerId, "undo");
    const forRedo = this.undoPartitionFor(callerId, "redo");
    const u: EncounterUndoState = this.history.undoState(forUndo.key, forUndo.scope);
    const r: EncounterUndoState =
      forRedo.key === forUndo.key && forRedo.scope === forUndo.scope
        ? u
        : this.history.undoState(forRedo.key, forRedo.scope);
    return { type: "undo_state", canUndo: u.canUndo, undoLabel: u.undoLabel, canRedo: r.canRedo, redoLabel: r.redoLabel };
  }

  /**
   * The ownership gate: defers to `canIssueEncounter` over the actor's
   * slot role + the live encounter state (combatant control). Called by the base only
   * when a `roleOf` resolver is wired.
   */
  protected permits(command: EncounterCommand, actorId: string): boolean {
    return canIssueEncounter({ command, actorId, role: this.roleOf!(actorId), state: this.history.state });
  }

  /**
   * The `History`-partition-key seam (`CommandRoom.historyActorId`, base default:
   * identity) for the ENCOUNTER domain: a gameplay
   * command (`history.scopeOf(command) === ""`, the base's default scope) collapses
   * onto the {@link SHARED_GAMEPLAY_KEY} constant regardless of which slot issued
   * it — that's the "one shared history" the GM rewinds. A **player's** annotation
   * command sub-partitions by its OWN `annotation:<slot>` scope, so it keeps
   * the real actor as its History key — no substitution needed, the scope alone
   * isolates it. A **GM's** annotation command ALSO collapses onto
   * `SHARED_GAMEPLAY_KEY`, for the same reason a gameplay command does: this
   * room's `EncounterHistory` was constructed with `roleOf`, so `history.scopeOf`
   * already resolves a GM-issued annotation's scope to `""` — this method never
   * special-cases it, it only ever asks `scopeOf`. `command.actorId`
   * (stamped by `stampActor` before this is ever reached) is untouched either
   * way — this seam affects ONLY the undo-stack partition, never the reducer/
   * gate/feed/forward-log identity (see `EncounterHistory.onApplied`'s doc for the
   * other half of this decoupling).
   */
  protected override historyActorId(command: EncounterCommand, actorId: string): string {
    return this.history.scopeOf(command) === "" ? SHARED_GAMEPLAY_KEY : actorId;
  }

  /**
   * Resolve which `(key, scope)` `undo`/`redo`/`undoStateMessage` should target for
   * `callerId`'s request in the given `direction`: the **GM** always rewinds the ONE
   * shared gameplay stack
   * ({@link SHARED_GAMEPLAY_KEY}, scope `""`) — which is also the correct target for a
   * GM's own annotation undo, because the push side
   * (`historyActorId` + `EncounterHistory.scopeOf`) files a GM's annotation onto this
   * SAME `(key, scope)` — the two sides agree by construction (both ultimately ask
   * `EncounterHistory.scopeOf`), not because this method special-cases annotations
   * (it doesn't). A **player** reaches the SAME shared stack too, but
   * ONLY when {@link playerOwnsSharedTop} says the stack's TOP entry for `direction`
   * is both theirs and inside their currently-open activation — otherwise
   * they fall through to their OWN annotation scope (gameplay undo refused; only their
   * own doodles undo). `EncounterHistory.scopeOf` only collapses
   * a GM-issued annotation's scope, never a player's. **Un-gated rooms** (`roleOf ===
   * undefined` — the test path with no roles to check) are treated as
   * full/GM access, so an un-gated unit test (which drives every command
   * AND undo/redo through one single actor id throughout) undoes/redoes the
   * shared gameplay stack — sharing is unobservable when
   * there is only ever one actor. (An un-gated room also passes no `roleOf` to its
   * `EncounterHistory`, so its annotation commands keep a per-actor scope —
   * this branch and that one agree for the same underlying reason.)
   */
  private undoPartitionFor(callerId: string, direction: "undo" | "redo"): { key: string; scope: string } {
    if (this.roleOf === undefined || this.roleOf(callerId) === "gm") {
      return { key: SHARED_GAMEPLAY_KEY, scope: "" };
    }
    if (this.playerOwnsSharedTop(callerId, direction)) {
      return { key: SHARED_GAMEPLAY_KEY, scope: "" };
    }
    return { key: callerId, scope: annotationScope(callerId) };
  }

  /**
   * **The player exception**: may `callerId` reach the shared gameplay stack's very
   * TOP entry for `direction`? Both conditions are required:
   *
   *   1. **The top entry is theirs** — its issuing actor ({@link
   *      issuerOfEncounterCommand}, read off the stamped `actorId` an inverse/redo
   *      command carries straight through from the command it reverses/restores)
   *      equals `callerId`.
   *   2. **It is within their CURRENT activation** — {@link callerHasOpenActivation}.
   *
   * **LIFO-pure by construction**: this only ever *peeks* the shared stack's top
   * (`History.peekUndo`/`peekRedo`, never popped here) — there is no search, no
   * "find MY entry somewhere in the stack." A player who doesn't own the top is
   * refused outright and falls through to their annotation scope (a no-op there),
   * never given a path to a mid-stack entry — that is what keeps cross-actor
   * staleness from being reachable at all.
   */
  private playerOwnsSharedTop(callerId: string, direction: "undo" | "redo"): boolean {
    const entry =
      direction === "undo"
        ? this.history.peekUndo(SHARED_GAMEPLAY_KEY, "")
        : this.history.peekRedo(SHARED_GAMEPLAY_KEY, "");
    if (entry === undefined) return false;
    if (issuerOfEncounterCommand(entry) !== callerId) return false;
    return this.callerHasOpenActivation(callerId);
  }

  /**
   * Is `callerId` the controller of the combatant CURRENTLY mid-turn (within their
   * current turn / mech activation)? Derived straight off the real activation model: {@link activeActor}
   * reads `activation.turn` (only non-`null` while `phase === "acting"`), and the
   * acting combatant's CURRENT `controllerSlotId` (the same field `canIssueEncounter`'s
   * ownership gate reads) must name `callerId`. This goes `false` the moment their
   * unit's turn ends (`activation.turn` returns to idle) or a DIFFERENT combatant
   * activates — the player's temporary undo window closes with their activation, not
   * with the specific command they're trying to undo.
   *
   * **`controllerSlotId` is reassignable at runtime** (`set_controller`) — it is NOT
   * frozen at spawn. Because this reads the field LIVE off `state`
   * rather than a value captured when the activation opened, a GM's mid-activation
   * `set_controller` moves the undo window WITH the reassignment: the combatant's new
   * controller gains it, the old one loses it, without needing `activation.turn` itself
   * to change. Pinned in `encounterSharedUndo.integration.test.ts`'s "invariant #2"
   * describe block. This is a benign consequence, not a security hole: `set_controller`
   * is GM-only and always lands on the shared gameplay stack ({@link
   * undoPartitionFor}), so a player can never pop a GM's reassignment off the stack
   * regardless of whose activation is open — {@link playerOwnsSharedTop}'s issuer check
   * (`issuerOfEncounterCommand(top) === callerId`) already blocks that on its own.
   */
  private callerHasOpenActivation(callerId: string): boolean {
    const actor = activeActor(this.history.state.activation);
    if (actor === null) return false;
    return controlsCombatant(this.history.state.combatants[actor], callerId);
  }

  /**
   * Undo `callerId`'s request, routed to its role-resolved partition ({@link
   * undoPartitionFor}, `"undo"` direction) rather than the base's own-actor default —
   * a GM undoes the shared gameplay stack; a player reaches it too iff {@link
   * playerOwnsSharedTop} allows, else only their own annotation scope.
   * Reimplements (rather than delegates to) `CommandRoom.undo`'s small body
   * because the no-op reply must go back to the REAL caller's socket
   * (`sendUndoState(callerId, …)`), not to whatever partition key was walked (which
   * for a shared-stack undo is the constant {@link SHARED_GAMEPLAY_KEY} — no socket is
   * ever bound to it).
   */
  protected override undo(callerId: string): void | Promise<void> {
    const { key, scope } = this.undoPartitionFor(callerId, "undo");
    const before = this.history.state;
    const walked = this.history.peekUndo(key, scope);
    const result = this.history.undo(key, scope);
    const events = result.ok ? result.value : [];
    if (events.length > 0) {
      const forward = this.history.peekRedo(key, scope)!;
      this.withdrawRewoundDecisions(forward, "undo");
      this.undoCards.carry(walked!, forward);
      this.bridgeUndo({ callerId, direction: "undo", forward, before });
      return this.flushThen(() => this.broadcastChange(events, scope, before));
    }
    this.sendUndoState(callerId, scope);
  }

  /** Redo `callerId`'s request, routed the SAME way as {@link undo} (`"redo"` direction). Mirror of it. */
  protected override redo(callerId: string): void | Promise<void> {
    const { key, scope } = this.undoPartitionFor(callerId, "redo");
    const before = this.history.state;
    const forward = this.history.peekRedo(key, scope);
    const result = this.history.redo(key, scope);
    const events = result.ok ? result.value : [];
    if (events.length > 0) {
      this.withdrawRewoundDecisions(forward!, "redo");
      this.undoCards.carry(forward!, this.history.peekUndo(key, scope));
      this.bridgeUndo({ callerId, direction: "redo", forward: forward!, before });
      return this.flushThen(() => this.broadcastChange(events, scope, before));
    }
    this.sendUndoState(callerId, scope);
  }

  /**
   * Post the durable **"X undid <action>"** feed line for an applied undo/redo
   * (`comms-undo-entry`, `decisions/0040`: the feed is append-only, so an undone card is struck by
   * the client off this line's resolution ids, never edited). `forward` is the command the undo
   * unit applies going forward — the redo-stack top after an undo, the walked command on a redo.
   * `<action>` names the unit's first bridged card when it had one, else the forward command's
   * own feed label. Same fog rule as {@link onApplied}: a unit touching a combatant concealed or
   * still-Hidden on either side of the walk posts nothing.
   */
  private bridgeUndo(u: { callerId: string; direction: "undo" | "redo"; forward: EncounterCommand; before: EncounterState }): void {
    const after = this.history.state;
    const hidden = (id: CombatantId): boolean => concealedEither(id, u.before, after) || feedOmitted(u.before, id) || feedOmitted(after, id);
    if (encounterCommandCombatantIds(u.forward).some(hidden)) return;
    const cards = this.undoCards.cardsOf(u.forward);
    this.feed?.undo?.({
      actorId: u.callerId,
      direction: u.direction,
      label: cards?.label ?? undoActionLabel(u.forward, (id) => this.combatantName(id)),
      resolutionIds: cards?.ids ?? [],
    });
  }

  /**
   * The candidate combatant ids a `request_attack`'s (forced or not) `reactionToward` answer
   * could be FOR — the attacker (a declared-phase
   * self-lunge, e.g. `t_siege_specialist:2`/`t_hunter:1`) and, when the intent's `target` is a
   * unit, that target (an on-miss reposition, e.g. `t_ace:1`). These are the ONLY two
   * combatants a `move_toward:*`/`forced_move_toward:*` halt raised during this resolution's
   * declared/on-hit/on-crit/on-miss fire points can ever be keyed to (`interpret.ts`'s
   * `interpretMoveSelfTowardTarget`/`interpretForcedMove`) — see {@link PendingDecisionLedger.directionDecision}
   * for why the three call sites below check exactly these two rather than scanning every
   * pending decision.
   */
  private directionCandidateIds(intent: { attacker: string; target: AttackTarget }): string[] {
    return [intent.attacker, ...(intent.target.kind === "unit" ? [intent.target.id] : [])];
  }

  /**
   * The keyless direction answer `intent` carries, paired with the pending decision it answers.
   * Keyed on the field, not a list of intent types: every shape with a `reactionToward` slot
   * (`request_attack`, `request_barrage`, and either inside a `gm_force`) can carry one. A type list here missed
   * `request_barrage`, so a direction answer on a Barrage was never recognized: the player's own
   * answer was denied and the GM's left the decision pending (game night 2026-09-23, "Waiting for
   * Starfighter to react…").
   */
  private towardAnswer(wire: EncounterIntent): { cell: NonNullable<RequestAttack["reactionToward"]>; decision: NonNullable<ReturnType<PendingDecisionLedger["directionDecision"]>> } | undefined {
    const intent = unwrapForced(wire);
    if (!("reactionToward" in intent) || intent.reactionToward === undefined) return undefined;
    const decision = this.pendingDecisions.directionDecision(this.directionCandidateIds(intent));
    return decision === undefined ? undefined : { cell: intent.reactionToward, decision };
  }

  /**
   * The slot a resolution intent is attributed to — stateless cross-actor attribution. Defaults
   * to the **socket-bound slot**
   * `senderSlot` (the same-actor path). The one exception is a genuinely VERIFIED
   * cross-actor answer — Brace, a move-checkpoint offer, a `choose_target` prompt, or a spatial
   * direction (`reactionToward`) answer — sent by the decider or the GM rather than the
   * attacker's socket. We attribute *that* to the **named source** (the attacker/mover) so the
   * resolution lands on its batch + undo stack. When no `roleOf` is wired (bare/test rooms)
   * attribution is always the socket slot — no roles, no cross-actor case.
   *
   * **Every `defenders` entry must be CORROBORATED by the {@link PendingDecisionLedger}, never
   * derived from the wire alone.** Pattern-matching the `choices` KEY STRING
   * (`brace:<id>`, `move_checkpoint:<consumer>:<watcher>`) or trusting a bare `reactionToward`
   * field's `intent.target.id` verifies nothing about whether the server ever actually raised
   * that prompt, and is a privilege escalation: a sender can forge a `choices`
   * key shaped like `brace:<mech-it-owns>` — or simply attach `reactionToward` to a FRESH attack
   * naming any mech it owns as `target` — on a `request_attack` naming ANOTHER player's mech as
   * `attacker`. The forged key/field alone makes `entitled` true; `source` then resolves to the
   * named attacker; and the ownership gate right after this function (`handle`'s
   * `encounter_intent` case) VALIDATES the spoofed attribution instead of catching it — it asks
   * "does the redirected actor control the attacker," which is tautologically true whenever the
   * redirect target IS the attacker's own controller. Both shapes, plus the wider REACH
   * case pre-declining the victim's own Brace in the same message, are guarded by
   * `resolutionAttributionOwnership.integration.test.ts`.
   *
   * So: every `defenders` entry is looked up in the {@link PendingDecisionLedger} —
   * populated exclusively by {@link sendDecisionPrompt} at the moment the SERVER raised a
   * cross-actor prompt, torn down by {@link teardownAnsweredDecisions} once answered. A `choices`
   * key (Brace, move-checkpoint, or a bare `choose_target` promptId — all three ride the
   * identical `choices[promptId] = optionId` transport) is looked up directly:
   * `choiceKeys.map(k => this.pendingDecisions.deciderFor(k))`. That also makes the pattern-matched
   * `isReactionPromptId`/`reactionDefenderId`/`isMoveCheckpointPromptId`/`moveCheckpointWatcherId`
   * legs redundant here — a corroborated lookup already yields the identical decider id whenever
   * the key was genuinely sent, since {@link sendDecisionPrompt} stamps `decision.who` as both the
   * map's value and the self-describing key's own parsed id — so this function doesn't call
   * them (they stay exported from `packages/rules` for other consumers).
   *
   * The `reactionToward` shape carries no key of its own (a bare cell, not a `choices` entry), but
   * its promptId is DETERMINISTIC — `move_toward:<moverId>` or
   * `forced_move_toward:<chooserId>` (`packages/rules/src/encounter/effects/
   * interpret.ts`'s own doc on `interpretMoveSelfTowardTarget`/`interpretForcedMove`).
   *
   * **The mover is NOT always the intent's target**, so the direction lookup checks two
   * candidates: an on-miss reaction (Ace's Acrobatics reposition) moves the TARGET, but a
   * declared-phase self-lunge (`t_siege_specialist:2`'s Impact, `t_hunter:1`'s Lunge) moves the
   * ATTACKER. Hand-reconstructing `move_toward:${intent.target.id}` never matches an
   * attacker-mover halt. {@link PendingDecisionLedger.directionDecision} (over `@lancer-vtt/rules`'
   * `pendingDirectionDecision`)
   * (`packages/rules`) is the single exported seam: it checks BOTH candidates (attacker, and
   * target when the target is a unit — {@link directionCandidateIds}) against BOTH promptId
   * namespaces, returning the first live, corroborated match — a forged/never-raised promptId for
   * either candidate simply misses the map, exactly like an unknown `choices` key.
   *
   * `resolutionSource`'s own `request_move` branch already resolves to the MOVER
   * (`intent.combatantId`), so a checkpoint watcher's corroborated answer attributes to the
   * mover's controlling slot exactly the way a defender's Brace answer attributes to the
   * attacker's — no separate branch needed for it.
   *
   * A same-actor `choose`/self-move never populates the {@link PendingDecisionLedger} at all
   * (`sendDecisionPrompt`'s same-actor branch returns before the cache-set line) — so an ordinary
   * attacker-side choice (Custom Paint Job, Lock-On consume, an on-hit self-move) is unaffected:
   * its key/field simply misses the map and contributes nothing to `defenders`, needing no
   * redirect because attribution already defaults to the sender for a same-actor answer.
   */
  private resolutionAttribution(intent: EncounterIntent, senderSlot: string): string {
    if (this.roleOf === undefined) return senderSlot;
    const state = this.history.state;
    const choices = choicesOf(intent);
    const choiceKeys = Object.keys(choices ?? {});
    const towardDefender = this.towardAnswer(intent)?.decision.deciderId;
    const defenders = [
      ...choiceKeys.map((k) => this.pendingDecisions.deciderFor(k)),
      towardDefender,
    ].filter((d): d is string => d !== undefined);
    if (defenders.length === 0) return senderSlot; // not a verified reaction/checkpoint answer — the normal path
    const isGm = this.roleOf(senderSlot) === "gm";
    const entitled = isGm || defenders.some((d) => controlsCombatant(state.combatants[d], senderSlot));
    if (!entitled) return senderSlot; // sender can't answer this reaction/checkpoint — let the gate deny it
    // Attribute to the attacker/mover (the named source); fall back to the sender when the source
    // has no controlling slot at all (a GM-owned/NPC source with no control grant — keep the
    // original GM-driven attribution).
    //
    // **THE ACTING SENDER ATTRIBUTES**: when the sender is itself one of the source's
    // controllers, attribution goes to the SENDER rather than the owner of record. This is a
    // strict extension of owner-attribution — a sole controller sending IS the owner of record,
    // so the two agree; a GM sending against a player's unit isn't a controller, so it falls to
    // the owner; a GM-owned source falls to `null ?? senderSlot`. The branch can only
    // fire under co-control.
    //
    // It is a live undo defect rather than a cosmetic misattribution if you skip it: attribution
    // feeds `issuerOfEncounterCommand`, which {@link playerOwnsSharedTop} compares against
    // `callerId`. Owner-attributes would mean a co-driver acts and only the OWNER can undo it.
    //
    // **The fallback enumerates `controllersOf`, NOT the scalar** (`unit-control-assignment`
    // G.2.3, `decisions/0179`). A GM-owned unit carrying a live CONTROL GRANT has
    // `controllerSlotId: null` and a non-empty co-list: reading the scalar here fell through to
    // `?? senderSlot` and attributed the granted driver's own attack to whoever answered the
    // defender's Brace — i.e. to the player being shot at. `controllersOf` puts the owner of
    // record first and is empty for a genuinely ownerless, ungranted unit, so this is byte-
    // identical everywhere except the grant case it exists to fix: a sole/owned source still
    // attributes to its owner, and a GM-driven NPC with no grants still falls back to the sender
    // (the original GM-driven attribution this comment's first paragraph describes).
    const source = resolutionSource(intent);
    const sourceCombatant = state.combatants[source];
    if (controlsCombatant(sourceCombatant, senderSlot)) return senderSlot;
    return controllersOf(sourceCombatant)[0] ?? senderSlot;
  }

  /**
   * **The narrow "is this a genuinely verified reaction/checkpoint answer" predicate, used to
   * skip the attacker-ownership gate entirely.**
   * {@link resolutionAttribution}'s own `defenders`/`entitled` locals are corroborated against
   * the {@link PendingDecisionLedger} the same way (see that method's doc for the escalation
   * corroboration closes). This predicate stays a SEPARATE, narrower function rather than folding
   * into that one: it exists for a different job — bypassing the ownership gate outright (below),
   * not just choosing who a resolution is attributed to.
   *
   * **It recognizes two answer shapes, both corroborated the same way**: the `choices`-keyed
   * shapes (Brace, move-checkpoint, `choose_target`), and the keyless `reactionToward`
   * direction answer, via the SAME {@link PendingDecisionLedger.directionDecision} corroborated lookup
   * `resolutionAttribution`'s `towardDefender` leg uses. Leaving the direction shape to the
   * ordinary ownership gate against `resolutionAttribution`'s redirect is sound
   * for a player-owned attacker (the redirect resolves to its real controller) but reproduces the
   * exact slotless-attacker category error this predicate exists to close: a GM-driven NPC
   * attacker has no `controllerSlotId`, the redirect's `?? senderSlot` fallback hands attribution
   * back to the answering player, and the player's own reposition answer is denied — only the GM
   * could complete the player's choice. Guarded (positive AND forged-negative) in
   * `resolutionAttributionOwnership.integration.test.ts`'s slotless-attacker describe.
   *
   * This predicate consults ONLY the {@link PendingDecisionLedger} — populated exclusively by
   * {@link sendDecisionPrompt} at the moment the SERVER itself raised a cross-actor prompt, and
   * torn down by {@link teardownAnsweredDecisions} once answered — so a forged/never-issued
   * promptId simply misses the map and this returns `false`. True only when some `choices` key is
   * a real, currently-pending promptId AND the sender is the GM or controls the decider combatant
   * the server recorded for it.
   *
   * Why this exists: the attacker-ownership question ("does the sender control the ATTACKER") is
   * a category error for a genuinely verified answer — the sender isn't initiating the attack,
   * it's answering ITS OWN reaction/checkpoint. That category error is exactly what denied a
   * player's Brace against a slotless GM/NPC attacker (`resolutionAttribution`'s
   * `?? senderSlot` fallback hands the redirect back to the answering player, who then fails the
   * "controls the attacker" check for an attacker nobody but the GM can be said to control). The
   * fix is not to synthesize a GM attribution for the attacker (that would hand a player-sent
   * intent GM privileges, safe only by the coincidence of a check two lines away) — it's to stop
   * asking the attacker-control question at all once entitlement to ANSWER is independently
   * verified this way. See the `encounter_intent` call site below.
   */
  private isVerifiedAnswer(intent: EncounterIntent, senderSlot: string): boolean {
    const isGm = this.roleOf?.(senderSlot) === "gm";
    const state = this.history.state;
    const choices = choicesOf(intent);
    if (choices !== undefined) {
      const keyed = Object.keys(choices).some((k) => {
        const decider = this.pendingDecisions.deciderFor(k);
        if (decider === undefined) return false; // not a promptId the server actually raised
        return isGm || controlsCombatant(state.combatants[decider], senderSlot);
      });
      if (keyed) return true;
    }
    // The keyless direction answer — the SAME corroborated {@link PendingDecisionLedger.directionDecision}
    // lookup `resolutionAttribution`'s `towardDefender` leg uses (see this method's doc for why
    // the ordinary-gate path can't survive a slotless attacker).
    const toward = this.towardAnswer(intent);
    if (toward !== undefined) return isGm || controlsCombatant(state.combatants[toward.decision.deciderId], senderSlot);
    return false;
  }

  /**
   * **Auto-reveal guard** — clear `concealed` on every
   * id in `ids` that is currently concealed, as its own eager-logged `set_concealed` resolution
   * (one `apply_resolved`-shaped command per call, batched if more than one id needs it), applied
   * and broadcast **synchronously ahead of** whatever triggered it. Never hard-rejects — a
   * concealed combatant is always revealed, fail-safe, mirroring the shipped `reveal_hidden`
   * observer pattern (RAW Hidden's reveal-on-attack), except this fires on GM concealment rather
   * than a rules status. A no-op (no apply, no broadcast) when nothing in `ids` is concealed.
   * Every id revealed is added to `revealed` (the caller's running set — the feed-suppression
   * check reads it: a resolution that had to reveal something along the way never reaches the
   * durable feed).
   */
  private revealConcealed(
    actorId: string,
    ids: readonly (string | undefined)[],
    revealed: Set<CombatantId>,
  ): void | Promise<void> {
    const state = this.history.state;
    const toReveal = [...new Set(ids.filter((id): id is string => id !== undefined))].filter(
      (id) => state.combatants[id]?.concealed === true,
    );
    if (toReveal.length === 0) return;
    for (const id of toReveal) revealed.add(id);
    const reveals: EncounterCommand[] = toReveal.map((id) => ({ type: "set_concealed", actorId, combatantId: id, concealed: false }));
    const command: EncounterCommand = reveals.length === 1 ? reveals[0]! : { type: "batch", commands: reveals };
    // `set_concealed` is always gameplay — route its undo bookkeeping to the shared
    // stack like every other direct `history.applyCommand` call site (`historyActorId`);
    // `command.actorId` (the real actor, unchanged) is what the forward log/feed still reads.
    const events = unwrap(this.history.applyCommand(command, this.historyActorId(command, actorId)));
    return this.flushThen(() => this.broadcastChange(events));
  }

  /**
   * Handle one decoded client message from connection `id`. Manual command/undo/redo
   * routes through the base's gated loop; an `encounter_intent` routes through the
   * encounter-specific resolution path; a ping pongs once every earlier dispatch has settled
   * (see {@link inflight}). An `encounter_join` received here
   * (after the initial join) is ignored — the handshake happens once, in `index.ts`.
   *
   * `socket` is the ORIGINATING connection —
   * threaded into {@link CommandRoom.touchWatermark} at intake for `encounter_command`
   * (advancing this socket's watermark before the gate/reducer/hook-chain runs, so it
   * advances on apply OR reject uniformly regardless of which apply path — the plain
   * gated loop or {@link applyHookedCommand}'s referee-hooked ladder — ends up
   * processing it) and into both apply paths so a reject relay stamps THIS socket's own
   * watermark. `encounter_intent` deliberately carries no `seq` (non-optimistic, stays
   * off the queue), so its resolution paths don't need `socket`.
   * Optional only so the many unit tests calling `handle` directly (no real transport)
   * keep compiling — the live ws wiring (`index.ts`) always supplies one.
   *
   * Always `await` it in tests: for a write-through-persisted room (a WorldRooms-backed one), a
   * hooked command's non-primary plan entries apply inside the async `flushThen`, so reading
   * `room.state` after an un-awaited call sees only the primary entry. An in-memory room resolves
   * synchronously, which hides the trap.
   */
  handle(id: string, msg: EncounterClientMessage, socket?: RoomSocket): void | Promise<void> {
    if (msg.type === "ping") return this.pongAfterInflight(id, msg.t);
    if (this.openWalks.size === 0 && this.heldBehindWalk === undefined) return this.handleNow(id, msg, socket);
    // A hook walk is still pending (see `openWalks`): queue behind it, in arrival order.
    const run = (this.heldBehindWalk ?? Promise.resolve())
      .then(() => this.walksSettled())
      .then(() => this.handleNow(id, msg, socket));
    const held = run.then(
      () => undefined,
      () => undefined,
    );
    this.heldBehindWalk = held;
    void held.then(() => {
      if (this.heldBehindWalk === held) this.heldBehindWalk = undefined;
    });
    this.trackInflight(held);
    return run;
  }

  /** Resolves once {@link openWalks} is empty, re-checking after each wait for a walk opened meanwhile. */
  private walksSettled(): void | Promise<void> {
    if (this.openWalks.size === 0) return;
    return Promise.all([...this.openWalks]).then(() => this.walksSettled());
  }

  /** Hold later messages until this walk's `flushThen` chain (tail + composite undo push) settles. See {@link openWalks}. */
  private holdWalk(walk: void | Promise<void>): void | Promise<void> {
    if (!(walk instanceof Promise)) return walk;
    const settled = walk.then(
      () => undefined,
      () => undefined,
    );
    this.openWalks.add(settled);
    void settled.then(() => this.openWalks.delete(settled));
    return walk;
  }

  /** {@link handle} for a message that need not wait on an open hook walk. */
  private handleNow(id: string, msg: EncounterClientMessage, socket?: RoomSocket): void | Promise<void> {
    const parked = this.pendingDecisions.outstanding();
    const before = this.history.state;
    let out: void | Promise<void>;
    try {
      out = this.dispatch(id, msg, socket);
    } catch (err) {
      return this.rejectIfDiceExhausted(id, err);
    }
    if (out instanceof Promise) {
      out = out.catch((err: unknown) => this.rejectIfDiceExhausted(id, err)).then(() => this.withdrawOrphanedDecisions(parked, before));
      this.trackInflight(out);
      return out;
    }
    this.withdrawOrphanedDecisions(parked, before);
    return out;
  }

  /**
   * **Withdraw every decision whose decider or source this message destroyed or removed**
   * (`session-stable` 1.1 and 1.4). A halted resolution re-runs against the board as it is when the
   * answer arrives. Once the unit being asked is gone, the re-run no longer reaches its question:
   * the answer would be written up as taken and the resolution would commit without it (prod feed
   * line 813). Once the unit whose resolution is held is gone, there is nothing to resume: an
   * Overwatch shot that destroys the mover left the "take" to resume the move from no cell, which
   * placed the wreck's unit at the destination. Only decisions already pending before this message
   * count (`parked`), and only a unit that was standing in `before`, so a prompt this message raised
   * itself is never touched.
   */
  private withdrawOrphanedDecisions(parked: readonly PromptRequest[], before: EncounterState): void {
    const after = this.history.state;
    if (after === before) return;
    for (const request of parked) {
      if (this.pendingDecisions.requestFor(request.promptId) !== request) continue;
      for (const id of new Set([request.who, resolutionSource(request.intent)])) {
        const was = before.combatants[id];
        if (was === undefined || hasStatus(was.statuses, "Destroyed")) continue;
        const now = after.combatants[id];
        const why = now === undefined ? `${was.name} is gone` : hasStatus(now.statuses, "Destroyed") ? `${was.name} is destroyed` : undefined;
        if (why === undefined) continue;
        this.withdrawDecision(request, why);
        break;
      }
    }
  }

  /**
   * **Withdraw every pending decision a gameplay undo or redo walks the board under**
   * (`session-stable` 1.1). The halted pass was computed on the board before the walk, and its
   * answer would replay its recorded dice on the board after it, which may never reach the question
   * asked: the GM undid the hit that left a unit at 3 HP, the replayed swing now takes no structure,
   * and the System Trauma pick commits as answered with nothing behind it. The unit re-acts
   * instead, on fresh dice. Only a decision whose decider or resolution participants the walked
   * command touches: an unrelated undo (a grid resize) leaves a held prompt answerable
   * (`overwatch-brace-chain.e2e.ts` pin #10).
   */
  private withdrawRewoundDecisions(walked: EncounterCommand, direction: "undo" | "redo"): void {
    if (scopeOfEncounterCommand(walked) !== "") return;
    const touched = new Set(encounterCommandCombatantIds(walked));
    for (const request of this.pendingDecisions.outstanding()) {
      if (![request.who, ...resolutionParticipants(request.intent)].some((id) => touched.has(id))) continue;
      this.withdrawDecision(request, `the table was ${direction === "undo" ? "undone" : "redone"} under it`);
    }
  }

  /**
   * An under-scripted `LVTT_DICE` stream (`index.ts`'s `makeDiceFactory`) throws
   * {@link DiceExhaustedError} from inside the resolver. A resolution plans on a scratch history
   * before the room applies it, so the throw lands before that resolution changes anything.
   * Relay it as a named rejection: otherwise the websocket layer only logs it, the sender hears
   * nothing, and the CLI prints `NO RESOLUTION (resolved to no steps)`, which reads like a gameplay
   * gate. Any other error rethrows unchanged.
   */
  private rejectIfDiceExhausted(actorId: string, err: unknown): void {
    if (!(err instanceof DiceExhaustedError)) throw err;
    this.rejectIntent(actorId, `scripted dice ran out (LVTT_DICE): ${err.message}`, "unresolvable");
  }

  /** Record `work` in {@link inflight} until it settles, fulfilled or not. */
  private trackInflight(work: Promise<void>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.inflight.add(settled);
    void settled.then(() => this.inflight.delete(settled));
  }

  /** Pong once every dispatch in flight when the ping arrived has settled — see {@link inflight}. */
  private pongAfterInflight(id: string, t: number): void | Promise<void> {
    if (this.inflight.size === 0) return this.pong(id, t);
    return Promise.all([...this.inflight]).then(() => this.pong(id, t));
  }

  /** {@link handle}'s body: route one decoded message (never a `ping`, which `handle` answers). */
  private dispatch(id: string, msg: EncounterClientMessage, socket?: RoomSocket): void | Promise<void> {
    switch (msg.type) {
      case "encounter_command": {
        // Identity is server-authoritative: attribute to the socket's
        // bound slot id (`id`) and **stamp `command.actorId` = the bound id** before
        // applying so the gate, reducer, and inverse single-source off the verified
        // identity. The wire envelope carries no client-asserted actorId.
        if (socket !== undefined) this.touchWatermark(socket, msg.seq);
        const command = stampActor(msg.command as EncounterCommand, id);
        // A client-led fold's activation is merged only with the very next command (see
        // `mergeFoldLead`), so any command takes the pending lead off the room.
        const lead = this.foldLead;
        this.foldLead = undefined;
        // Before the referee-dispatch ladder, so no hooked type can slip past it.
        if (hasInverseOnlyEncounterCommand(command)) return this.refuseInverseOnly(command, id, socket);
        // Referee-hooked command dispatch (the encounter override): ELEVEN command types route
        // through {@link refereeCommand} rather than the plain apply below, and they hook for
        // two DIFFERENT reasons — the arms below are ordered by that split, and the canonical
        // membership is `HOOKED_COMMAND_TYPE_RECORD`
        // (`packages/rules/src/encounter/referee/dispatchClassification.ts`).
        //
        //  - **Nine chain-carriers**, each carrying its own boundary/post-apply hook chain: the
        //    three turn-lifecycle commands (start-of-turn on `activate_unit`, end-of-turn on
        //    `end_turn`, end-of-round on `end_round`), the movement family
        //    (`move_token`/`teleport_token`/`place_token`'s post-move hooks), and the misc
        //    single-hook commands (`boost`/`prepare`/`set_door_state`). These are the "nine
        //    chains" `refereeCommand.ts`'s own header enumerates.
        //  - **Two gate-only members**, `grant_ruling` and `grant_action_allowance`, which have NO
        //    followup chain at all. They hook so their PRE-apply gates sit on the one function the
        //    room and `packages/ai`'s `directRefereeHandle` funnel share; a room-side gate would
        //    leave the AI path open.
        //
        // The plan is walked by {@link applyHookedCommand} either way. Done here (not in the base)
        // because it is encounter-only behavior. Every other command (including the
        // `set_activation` override) takes the plain apply path.
        if (command.type === "activate_unit") {
          // Auto-reveal guard: `turn.actor` can never hold a
          // concealed id — two-phase alternation is public bookkeeping every player counts, so
          // activating a concealed combatant reveals it FIRST (its own broadcast completes, or is
          // at least underway, before `activate_unit`'s own broadcast can ever show this unit
          // acting). The GM's tool for moving an ambusher secretly stays GM-fiat `place_token`.
          const revealed = this.revealConcealed(id, [command.combatantId], new Set());
          const applied = revealed instanceof Promise
            ? revealed.then(() => this.applyHookedCommand(command, id, socket))
            : this.applyHookedCommand(command, id, socket);
          return command.foldLead === true ? afterApplied(applied, () => this.noteFoldLead(id, command.combatantId)) : applied;
        }
        if (command.type === "end_turn") {
          return this.applyHookedCommand(command, id, socket);
        }
        if (command.type === "end_round") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Post-move lifecycle hook: a `move_token` resolves
        // through the same gated apply path, then chains the deterministic post-move
        // spatial-relation recomputers (Engagement adjacency, &c.), the dangerous-terrain entry
        // check, and the mine trigger sweep — each its own eager-logged resolution, composed by
        // {@link refereeCommand} exactly like the turn-lifecycle hooks above.
        if (command.type === "move_token") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Teleport arrival hook: a `teleport_token` also resolves through the same gated
        // apply path, then chains the SAME no-`from` `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` chain the
        // `move_token` hook uses (engagement-on-arrival + the post-move spatial reveal, in one
        // stroke, without retrofitting later).
        if (command.type === "teleport_token") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Placement arrival hook: a `place_token` (EDIT-mode authoring placement/
        // relocation) also resolves through the same gated apply path, then chains the SAME
        // no-`from` `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` chain `move_token`/`teleport_token` use (this closes
        // the "carries no Engaged until something moves" gap a placed-but-unmoved unit would
        // otherwise carry).
        if (command.type === "place_token") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Post-Boost reveal hook (RAW: "Hidden is lost if you… Boost"): Boost
        // resolves through the same gated apply path, then chains a reveal + `on_action_taken` —
        // composed by {@link refereeCommand} exactly like the other referee-hooked commands.
        if (command.type === "boost") {
          return afterApplied(this.applyHookedCommand(command, id, socket), () => this.mergeFoldLead(lead, id, command.combatantId));
        }
        // Prepare: resolves
        // through the same gated apply path, but ONLY after a PRE-apply gate for the RULES-layer
        // checks `@lancer-vtt/domain` can't reach (Ordnance window, Loading, status legality for
        // the readied verb) — {@link refereeCommand} composes the gate ahead of the apply, then
        // `on_action_taken` for the readied action's own id after.
        if (command.type === "prepare") {
          return afterApplied(this.applyHookedCommand(command, id, socket), () => this.mergeFoldLead(lead, id, command.combatantId));
        }
        // Stand up: resolves through the same gated apply path, then `on_action_taken` for
        // `"stand_up"` (Sea Legs' free move when a mech clears Prone).
        if (command.type === "stand_up") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Status removal: resolves through the same gated apply path so the status-tie sweep
        // (`observeTrackChanges`) ends what was tied to it — a cleared Lock On takes Markerlit.
        if (command.type === "remove_status") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Door open→hide-sweep hook: a door resolves through the same gated apply path,
        // then — for an OPEN only — chains the hide-cover sweep, composed by
        // {@link refereeCommand}.
        if (command.type === "set_door_state") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Ad-hoc GM ruling: hooked for its PRE-apply gates, not for a
        // followup chain — {@link refereeCommand} rejects a reserved status name (one the engine
        // reads outside the overlay) and any ruling facet the compiler cannot turn into a clause
        // that actually fires. Reaching the plain apply below would skip both gates silently.
        if (command.type === "grant_ruling") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Extra Quick action — hooked for its PRE-apply acting-unit
        // gate. The room's OWN Initiative fold never reaches here (it rides a referee plan
        // sibling applied via `applyDetached`), so this arm gates only a GM's direct send.
        if (command.type === "grant_action_allowance") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Removal hook: a removed combatant never takes its next turn, so `source_gone` ends every
        // `who:"source"` turn-keyed status and area it planted now (`effects/cleanupListeners.ts`).
        if (command.type === "remove_combatant") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Destroyed-by-hand hook: a GM marking a unit Destroyed raises `source_gone`, so the
        // statuses and areas keyed to its turns end now. Every other status stays on the plain apply.
        if (command.type === "apply_status" && command.status === "Destroyed") {
          return this.applyHookedCommand(command, id, socket);
        }
        // Deploy hook: a deploy that completes a roster Bondmate pair plants Bonded's `Bondmate`
        // status. Only those take the hooked walk; every other deploy stays on the plain apply,
        // which (unlike a held hook walk) doesn't queue the messages behind it.
        if (command.type === "add_combatant" && deployPlantsBondmate(this.history.state, command.combatant)) {
          return this.applyHookedCommand(command, id, socket);
        }
        return this.applyCommand(command, id, { denyLabel: "not controller", socket });
      }
      case "encounter_intent": {
        // A finished fight (`end_combat`) resolves nothing: every attack, tech, Move and reaction
        // answer is refused here, before attribution or dice. The reducer refuses the turn
        // commands on its own (`COMBAT_PLAY_COMMANDS`); intents never reach it as such.
        if (isCombatOver(this.history.state)) {
          this.onRejected(id, { reason: COMBAT_OVER_REASON, category: "illegal", socket });
          break;
        }
        // A late answer to a decision the room already withdrew: the sender's client was told why
        // (`encounter_prompt_withdrawn`), and its answer crossed that frame on the wire (the
        // browser's automatic Overwatch "take", `CombatApp.tsx`). Dropped without a second toast.
        const late = this.pendingDecisions.takeWithdrawnAnswer(msg.intent, Object.keys(choicesOf(msg.intent) ?? {}));
        if (late !== undefined) {
          console.warn(`${this.logPrefix()}: dropped a late answer from ${id} to withdrawn "${late.promptId}"`);
          break;
        }
        // Stateless cross-actor attribution:
        // a resolution intent is normally attributed to the socket's bound slot (`id`). But a
        // **defender's reaction ANSWER** — a re-submit carrying a recorded `brace:<defender>`
        // choice — is sent by the DEFENDER or the GM, not the attacker's socket; attribute it
        // to the **named source** (the attacker) so the resolution lands on the attacker's
        // batch/undo stack (undoing the attack refunds the Brace). Minimal + spoof-safe: the
        // redirect only fires when the sender is the GM or controls the reacting defender, so a
        // fresh attack with no reaction answer still keys on the socket-bound slot (the
        // ownership wall is unchanged for the same-actor path).
        const attribution = this.resolutionAttribution(msg.intent, id);
        // Ownership gate on the resolution path, keyed on the attribution
        // actor: a player may fire a resolution only with a source/initiator (attacker/actor)
        // that actor controls — NOT the targets it writes HP to. Un-gated when no `roleOf` is
        // wired; GM ⇒ always. Denied = a no-op before any dice are drawn, logged AND relayed to
        // the sender as a `permission` rejection (the same frame a denied command gets), so the
        // CLI/UI reports the denial rather than reading the unchanged state as a success.
        //
        // A genuinely VERIFIED reaction/checkpoint
        // answer ({@link isVerifiedAnswer} — non-forgeable, keyed on the {@link PendingDecisionLedger})
        // skips this attacker-control re-check entirely. Re-asking "does the sender control the
        // attacker" for an answer to the sender's OWN reaction is a category error, and it's the
        // exact check that denied a player's Brace against a slotless GM/NPC attacker. Do NOT
        // widen this to the looser `resolutionAttribution`-internal `entitled` — that leg is
        // partly forgeable (a pattern-matched `choices` key needs no real prompt behind it) and is
        // safe today only because THIS gate still ran after it.
        const verifiedAnswer = this.isVerifiedAnswer(msg.intent, id);
        // **The GM override's wall on the answer path** (`decisions/0209`). A verified answer skips
        // the ownership gate below, so the forced bit is never taken from the wire: it comes from
        // the parked request the answer re-submits. A non-GM's `gm_force` is honored only as the
        // answer to a parked FORCED resolution with the same payload; wrapping an answer to a
        // gameplay prompt, or altering a forced one, is denied. A forced resolution's answer that
        // arrives unwrapped is re-wrapped, so a forced attack stays forced through its round trip.
        const parked = verifiedAnswer ? this.pendingDecisions.parkedFor(msg.intent) : undefined;
        const parkedForced = parked?.intent.type === "gm_force";
        const isGmSender = this.roleOf === undefined || this.roleOf(id) === "gm";
        if (msg.intent.type === "gm_force" && !isGmSender && !parkedForced) {
          console.warn(`${this.logPrefix()}: denied gm_force from ${id} (GM only)`);
          this.onRejected(id, { reason: "gm_force denied (GM only)", category: "permission", socket });
          break;
        }
        const intent: EncounterIntent = parkedForced && msg.intent.type !== "gm_force" ? { type: "gm_force", intent: msg.intent } : msg.intent;
        if (this.roleOf !== undefined && !verifiedAnswer &&
          !canResolveIntent({ intent, actorId: attribution, role: this.roleOf(attribution), state: this.history.state })) {
          console.warn(
            `${this.logPrefix()}: denied intent from ${id} (not attacker's controller)`,
          );
          this.onRejected(id, { reason: `${msg.intent.type} denied (not controller)`, category: "permission", socket });
          break;
        }
        return this.routeAnswerable({ sender: id, attribution, intent, verifiedAnswer });
      }
      case "encounter_undo":
        return this.undo(id);
      case "encounter_redo":
        return this.redo(id);
      case "encounter_ping":
        // A map ping is **ephemeral, not a command** (no reducer, no log, no undo, no
        // gate): any connected socket may direct attention at a board spot, so we just
        // re-broadcast it to everyone, attributed to the socket's bound slot (`id`). The
        // encounter analogue of the Game room's fire-and-forget `game_fx` channel.
        broadcastPing(this.ephemeral, msg.at, id);
        break;
      case "encounter_sequence_release": {
        // Roll it (`chained-resolution-sequence` 3.2): ephemeral like a ping, gated to the GM or the
        // controller of the unit making the held roll (`decisions/0210` item 5). The dice were drawn
        // at commit; this only opens every client's latch.
        if (!this.isGmSlot(id) && !controlsCombatant(this.history.state.combatants[msg.roller], id)) {
          console.warn(`${this.logPrefix()}: dropped a hold release from ${id} (neither the GM nor ${msg.roller}'s controller)`);
          break;
        }
        this.ephemeral.sendAll(encode({ type: "encounter_sequence_release_event", key: msg.key, by: id } satisfies EncounterServerMessage));
        break;
      }
      case "encounter_sequence_hold_next":
        // The GM's "hold next" (3.1, 4.4): GM-only; kept here and stamped on the next resolution.
        if (!this.isGmSlot(id)) break;
        this.sequence = { ...this.sequence, holdNext: msg.armed };
        this.broadcastSequenceState();
        break;
      case "encounter_sequence_auto_hold":
        // The encounter's auto-hold (4.4): GM-only; kept here while the room runs.
        if (!this.isGmSlot(id)) break;
        this.sequence = { ...this.sequence, autoHold: msg.on };
        this.broadcastSequenceState();
        break;
      case "encounter_cursor":
        // A live cursor is **ephemeral, not a command** (no reducer, no log, no undo, no
        // gate), exactly like a ping — but a continuous stream rather than a one-shot pulse.
        // Re-broadcast it to every OTHER socket, attributed to the bound slot (`id`); the
        // sender is excluded (it already sees its own real pointer).
        broadcastCursor(this.ephemeral, msg.at, id);
        break;
      case "encounter_move_preview":
        // A live move-path preview is **ephemeral, not a command** (no reducer, no log, no undo,
        // no gate), exactly like a cursor — the ghost trail of an in-progress token drag. Re-broadcast
        // it to every OTHER socket, attributed to the bound slot (`id`); the sender is excluded (it
        // already sees its own local trail).
        broadcastMovePreview(this.ephemeral, msg.preview, id);
        break;
      case "encounter_measure":
        // A Measure ruler is **ephemeral, not a command**, like the move preview: re-broadcast it to
        // every OTHER socket, attributed to the bound slot (`id`).
        broadcastMeasure(this.ephemeral, msg.measure, id);
        break;
      case "encounter_list_decisions":
        return this.listDecisions(id);
      case "encounter_force_decision":
        return this.forceDecision(id, msg, socket);
      // `ping` never reaches here: `handle` answers it after the in-flight barrier.
      // `encounter_join` is handled at the ws layer (index.ts) before the room is
      // resolved; a stray one here is a no-op.
    }
  }

  /**
   * Route an `encounter_intent` that passed the ownership gate, and — when it is a verified answer
   * to a pending decision — retire every answered decision it did not consume
   * ({@link retireUnconsumedAnswers}). Split out of `dispatch` so the retire check runs once the
   * route settles, whichever of its branches (or rejections) the intent took.
   */
  private routeAnswerable(args: { sender: string; attribution: string; intent: EncounterIntent; verifiedAnswer: boolean }): void | Promise<void> {
    const { sender, attribution, intent, verifiedAnswer } = args;
    const answered = verifiedAnswer ? this.answeredRequests(intent) : [];
    if (answered.length === 0) return this.routeIntent(attribution, intent, verifiedAnswer);
    // An answer to a decision raised on an earlier turn resumes nothing: that turn is over. Routing
    // it would fold a fresh activation for the attacker and land the old attack in a new turn.
    const turn = this.turnKey();
    const expired = answered.filter((r) => this.pendingDecisions.turnFor(r.promptId) !== turn);
    if (expired.length > 0) {
      for (const request of expired) {
        this.onRejected(sender, { reason: this.withdrawDecision(request, "its turn is over"), category: "economy" });
      }
      return;
    }
    const since = this.lastRejection?.seq ?? 0;
    const out = this.routeIntent(attribution, intent, verifiedAnswer);
    const retire = () => this.retireUnconsumedAnswers({ sender, answered, since });
    return out instanceof Promise ? out.then(retire) : retire();
  }

  /** The body of `dispatch`'s `encounter_intent` case past the ownership gate: disposition, then the three routes. */
  private routeIntent(attribution: string, intent: EncounterIntent, verifiedAnswer: boolean): void | Promise<void> {
    // **The auto-activation disposition** (`./encounterActivationFold`, D2) — rung HERE, right
    // after the ownership gate and BEFORE all three dispatches below (`request_move`, the
    // release route, the generic ladder), so ONE place decides *activate / reject / wave
    // through* for every intent shape rather than three places disagreeing. It is deliberately
    // BELOW the ownership gate: "does this caller control the source" is a different question
    // from "may that source act off-activation", and the second is only meaningful once the
    // first has passed.
    //
    // Only the REJECT arm resolves here. The `"activate"` arm commits nothing yet — it is read
    // back by {@link resolutionState} (which builds the preview the whole gate ladder runs
    // against) and again at {@link applyRefereePlanEntries}, the one place the folded
    // `activate_unit` actually lands, and only when the referee returned a real plan. That
    // split IS D3: a rejected or no-op action must not burn the unit's turn.
    //
    // A genuinely VERIFIED answer ({@link isVerifiedAnswer}) skips the REJECT arm, for the same
    // reason it skips the ownership gate just above: the resolution it answers was already
    // adjudicated when the prompt was raised, and the answer is not a fresh attempt to act. The
    // case that forces it: a GM-driven SLOTLESS attacker's on-miss direction prompt, answered by
    // the DEFENDER's player — `resolutionAttribution`'s slotless fallback attributes the
    // re-submit to that player, whose own side is not the attacker's, so re-deciding here would
    // deny a player answering their OWN prompt. The `activate` arm is deliberately NOT skipped:
    // it keys on `controls(source)`, which that case fails anyway, and a decision round-trip on
    // a ready unit's OWN action must still fold its activation when the answer comes back —
    // otherwise every prompt-carrying resolution would slip through the hole this closes.
    const disposition = this.disposition(intent, attribution);
    if (!verifiedAnswer && disposition.kind === "reject") {
      this.rejectIntent(attribution, disposition.reason, "economy");
      return;
    }
    // Move: the PLAY-mode voluntary-movement
    // checkpoint seam. Routed off here — BEFORE the generic `resolveIntent`/`resolveIntentAfterReveal`
    // ladder (dice-resolution machinery Move never needs) — to a dedicated pre-apply pass
    // ({@link applyMoveIntent}, delegating to `refereeMove`) that converts to a `move_token`
    // command and applies it through the SAME post-move hook chain the raw `move_token`
    // command path composes ({@link refereeCommand}). The checkpoint gather may halt this
    // for a reaction round-trip before the emission.
    if (intent.type === "request_move") {
      return this.applyMoveIntent(attribution, intent);
    }
    // End turn: the PLAY-mode counterpart to the raw `end_turn` command, riding the
    // IDENTICAL pre-ladder relocation `request_move` got just above and for the same reason
    // (`decisions/0164` Decision 2) — burn and reactor meltdown are reachable ONLY from
    // `end_turn`'s own hook chain, and once either can raise the System Trauma pick, that
    // chain needs an answer channel a bare `EncounterCommand` cannot carry. Routed to a
    // dedicated referee ({@link applyEndTurnIntent}, delegating to `refereeEndTurn`) that
    // synthesizes the unchanged `end_turn` command and drives the SAME `driveEndTurn` chain
    // `refereeCommand`'s raw command tier drives, interactively.
    if (intent.type === "request_end_turn") {
      return this.applyEndTurnIntent(attribution, intent);
    }
    // Release: a `request_attack`/`request_activate` naming `releasedBy` is
    // resolving THAT combatant's armed hold out of turn, at this concrete target — routed
    // through `resolveRelease`'s extra validation (a hold must be armed, matching what was
    // readied) ahead of the ordinary ladder, which then runs with every paid-at-prepare gate
    // skipped (`resolveIntent`'s `releaseCtx`). Reusing the SAME `encounter_intent` envelope
    // (rather than a bespoke message type) means the prompt round-trip (a cross-actor Brace
    // offer) composes for free — the echoed intent the client re-submits
    // carries `releasedBy` right along with it, so the answered re-resolve routes here again.
    // Every other intent (including an ordinary attack/activate with no `releasedBy`) takes
    // the unchanged path below.
    if (
      (intent.type === "request_attack" || intent.type === "request_activate") &&
      intent.releasedBy !== undefined
    ) {
      return this.resolveRelease(attribution, intent.releasedBy, intent);
    }
    return this.resolveIntent(attribution, intent);
  }

  /**
   * Which turn it is, as a decision's lifetime sees it: the turn ordinal plus the phase, so ending a
   * turn (which leaves the ordinal alone until the next activation) already changes it.
   */
  private turnKey(): string {
    const a = this.history.state.activation;
    return `${a.turnOrdinal}:${a.turn.phase}`;
  }

  /** The ledger entries `intent` answers, by `choices` key or by the keyless direction answer. */
  private answeredRequests(intent: EncounterIntent): PromptRequest[] {
    const ids = Object.keys(choicesOf(intent) ?? {});
    const toward = this.towardAnswer(intent);
    if (toward !== undefined) ids.push(toward.decision.promptId);
    return ids.map((id) => this.pendingDecisions.requestFor(id)).filter((r): r is PromptRequest => r !== undefined);
  }

  /**
   * **Withdraw a decision whose answer could not resume its resolution** (`stuck-brace`). A verified
   * answer that settles with its ledger entry untouched — neither torn down by a commit nor replaced
   * by a re-halt — was rejected or dropped: the resolution it would resume no longer applies (the
   * attacker's action was spent by another resolution, the turn moved on). Every answer to it would
   * fail the same way, since the answer only adds an option id to an intent the gates already
   * refuse, so leaving it pending strands a COMMS card and a prompt window that nobody can clear.
   *
   * So tear it down like an answer (card cleared, a `withdrawn` outcome line), tell every prompt
   * holder to drop its copy (`encounter_prompt_withdrawn`, routed like the card), lift a move-pause
   * banner it raised, and make sure the SENDER hears why: a rejection is relayed to the
   * resolution's attributed slot, which for a defender's or the GM's answer is the attacker's
   * player, not whoever clicked.
   */
  private retireUnconsumedAnswers(args: { sender: string; answered: PromptRequest[]; since: number }): void {
    const { sender, answered, since } = args;
    const stale = answered.filter((r) => this.pendingDecisions.requestFor(r.promptId) === r);
    if (stale.length === 0) return;
    const rejection = this.lastRejection !== undefined && this.lastRejection.seq > since ? this.lastRejection : undefined;
    const why = rejection !== undefined ? plainReason(rejection.reason) : undefined;
    for (const request of stale) {
      const line = this.withdrawDecision(request, why);
      // The friendly line lands after any raw rejection the sender got, so it is the toast they see.
      this.onRejected(sender, { reason: line, category: rejection?.category ?? "unresolvable" });
    }
  }

  /**
   * Withdraw one pending decision: tear it down like an answer (card cleared, a `withdrawn` outcome
   * line), tell every prompt holder to drop its copy, and lift a move-pause banner it raised.
   * Returns the table-language line for the toast, e.g. `Brace withdrawn: Starfighter's attack can
   * no longer go through (Starfighter has already used this action this turn)`.
   */
  private withdrawDecision(request: PromptRequest, why: string | undefined): string {
    const source = resolutionSource(request.intent);
    const headline = `${this.combatantName(source)}'s ${intentNoun(request.intent)} can no longer go through`;
    const line = `${request.title ?? "Decision"} withdrawn: ${headline}${why !== undefined ? ` (${why})` : ""}`;
    const target = this.pendingDecisions.targetFor(request.promptId);
    this.teardownDecision(request.promptId, `withdrawn — ${headline}`);
    this.pendingDecisions.noteWithdrawn(request);
    const raw = encode({ type: "encounter_prompt_withdrawn", promptIds: [request.promptId], reason: line } satisfies EncounterServerMessage);
    if (target === "all" || target === undefined) this.sendAll(raw);
    else for (const slot of target.slotIds) this.sendActor(slot, raw);
    if (isMoveCheckpointPromptId(request.promptId)) broadcastMovePaused(this.ephemeral, null);
    console.warn(`${this.logPrefix()}: ${line} [${request.promptId}]`);
    return line;
  }

  /**
   * **A fresh intent from a unit whose own resolution is parked on someone's decision**
   * (`stuck-brace`). An exact repeat from the GM or the decider re-offers the parked prompt:
   * resolving it again would roll new dice and could spend the action, leaving the parked decision
   * answerable by nobody. Anything else the unit tries, and a repeat from anyone else, is refused,
   * naming the decision it waits on, because the parked resolution
   * comes first (a Brace resolves before the attack goes on). A decision parked on an earlier turn
   * is withdrawn instead: its turn is over, so it no longer holds the unit up.
   *
   * Returns true when the intent was handled here (re-offered or refused).
   */
  private holdForParkedDecision(actorId: string, intent: EncounterIntent): boolean {
    if (this.answeredRequests(intent).length > 0) return false;
    const source = resolutionSource(intent);
    const turn = this.turnKey();
    for (const request of this.pendingDecisions.outstanding()) {
      if (resolutionSource(request.intent) !== source) continue;
      if (this.pendingDecisions.turnFor(request.promptId) !== turn) {
        this.withdrawDecision(request, "its turn is over");
        continue;
      }
      const waiting = `${this.combatantName(source)}'s ${intentNoun(request.intent)} is waiting on ${this.combatantName(request.who)}'s ${request.title ?? "decision"} — answer or dismiss that card first`;
      // A repeat from someone who may answer (the GM, or the decider's controller) gets the prompt
      // again. Anyone else only hears why: the prompt would hand them an answer they may not give.
      const mayAnswer = this.isGmSlot(actorId) || controlsCombatant(this.history.state.combatants[request.who], actorId);
      if (mayAnswer && this.pendingDecisions.parkedFor(intent) === request) {
        console.warn(`${this.logPrefix()}: ${intent.type} from ${actorId} is already waiting on "${request.promptId}" — re-offered, not re-resolved`);
        this.sendActor(actorId, encode({ type: "encounter_prompt", prompt: request } satisfies EncounterServerMessage));
        return true;
      }
      this.rejectIntent(actorId, waiting, "economy");
      return true;
    }
    return false;
  }

  /**
   * Apply one of the ELEVEN referee-hooked raw commands, then walk whatever plan
   * {@link refereeCommand} (`packages/rules`) composes for it against a scratch history. The
   * eleven split into two groups, and the split is what the count is easy to get wrong about
   * (`HOOKED_COMMAND_TYPE_RECORD`, `packages/rules/src/encounter/referee/dispatchClassification.ts`,
   * is the canonical membership):
   *
   *  - **The NINE chain-carriers**, each with its own ordered followup chain — the three
   *    turn-lifecycle commands (`activate_unit` start a turn, `end_turn` end a turn, `end_round`
   *    open the next round), the movement family (`move_token`/`teleport_token`/`place_token`'s
   *    post-move hooks), and the misc single-hook commands (`boost`/`prepare`/`set_door_state`).
   *    Their chains are the turn-boundary hooks, the duration-bus expiries, the generalized
   *    lifecycle triggers + ordinal/granted-action/resource-cap resets, the turn-end expiries,
   *    `on_status_lost` handlers, the dangerous-terrain checks, the mine ARM/TRIGGER sweeps, the
   *    `from`-threaded/no-`from` `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` chains, `boost`'s reveal +
   *    `on_action_taken` fire, `prepare`'s PRE-apply gate + `on_action_taken` fire, and
   *    `set_door_state`'s open-only cover-destroyed sweep — see `refereeCommand.ts`'s header for
   *    the full **nine-chain**, RAW-sequenced order. That "nine" is the chain count, and it is
   *    correct there; it is NOT the count of hooked commands.
   *  - **The TWO gate-only members**, `grant_ruling` and `grant_action_allowance`, which carry no
   *    followup chain whatsoever. They are hooked so their PRE-apply gates (`grant_ruling`'s
   *    reserved-status-name + ruling-reachability checks, `grant_action_allowance`'s acting-unit
   *    check) sit on the one function this room and `packages/ai`'s `directRefereeHandle` share.
   *
   * **What stays here, in front of the referee call** (the gate-on-source doctrine): the
   * ownership gate ({@link allowed}) and the `onApplied` feed-line bridge for the
   * PRIMARY command only (`commandLabel` — the chained followup hooks apply via the room's real
   * history directly inside {@link applyRefereePlanEntriesTail}, and are never reported as their
   * own command lines). A rejected primary command is
   * a logged no-op — `refereeCommand` never returns a mixed `entries`+`rejection` plan for any of
   * these ELEVEN, unlike {@link applyMoveIntent}'s `refereeMove`. Two mechanisms give that, and
   * between them they cover the gate-only pair too: the scratch pass attempts the primary command
   * FIRST, before any hook runs, so a reducer reject has recorded nothing; and the three PRE-apply
   * gates (`prepare`'s, `grant_ruling`'s, `grant_action_allowance`'s) reject even earlier, before
   * the scratch executor is created at all. Every rejection path in `refereeCommand` returns
   * through `refereeIntent.ts`'s `rejected` helper, which is hardcoded `entries: []`.
   *
   * `socket` is the ORIGINATING connection —
   * threaded straight through to both {@link onRejected} calls below so a reject relay
   * stamps THIS socket's own watermark, never approximated across its whole slot.
   * Optional only because {@link handle} itself accepts an optional socket (the many
   * unit tests calling `handle` directly with no real transport).
   */
  private applyHookedCommand(command: RefereeHookedCommand, actorId: string, socket?: RoomSocket): void | Promise<void> {
    if (!this.allowed(command, actorId)) {
      console.warn(`${this.logPrefix()}: denied command ${command.type} from ${actorId} (not controller)`);
      this.onRejected(actorId, { reason: `${command.type} denied (not controller)`, category: "permission", socket });
      return;
    }
    return this.applyHookedPlan(command, actorId, socket);
  }

  /**
   * {@link applyHookedCommand}'s body, past its ownership gate — the entry point for a
   * **server-issued** hooked command whose authorization was established somewhere other than the
   * command-tier gate. Today that is exactly one caller, {@link foldActivation}: the auto-activation
   * the room folds in front of a player's off-activation action.
   *
   * **Why the fold must not re-run `allowed`.** The intent that triggered it already passed
   * `canResolveIntent` (the resolution-tier ownership gate) AND the disposition's own
   * `controls(source) ∧ perUnitState === "ready"` — so "may this caller act through this unit" is
   * settled twice over before we get here. Re-asking the *command*-tier question is not a belt-and-
   * braces re-check, it is a DIFFERENT question with a different answer, and the case that proves
   * it is Cascading: `canIssueEncounter`'s per-combatant guard denies a non-GM every command
   * against a Cascading unit, while `canResolveIntent` deliberately still allows that unit's
   * `request_shutdown` (RAW: "the only action a pilot in a cascading mech can take"). Gating the
   * fold would have silently swallowed the one action RAW guarantees, and it would have failed
   * *quietly* — the shutdown simply never landing.
   */
  private applyHookedPlan(command: RefereeHookedCommand, actorId: string, socket?: RoomSocket): void | Promise<void> {
    const before = this.history.state;
    // ONE recording dice source for the whole hooked-command chain (`decisions/0164` Decision 1).
    // `refereeCommand`'s nine followup chains — `driveEndTurn`'s burn → dangerous terrain →
    // meltdown → mine-arm → observers → `on_status_lost` → lifecycle fires, and the move family's
    // post-move chain — all draw through this one instance, so every die a chain draws before a
    // halt point is in one replayable log. That matters the moment any of those hazards can raise
    // a prompt: a halt only reproduces if its whole prefix was recorded, and getting it wrong
    // diverges SILENTLY rather than erroring.
    //
    // Built over `[]` here because the command tier has no answer channel to replay FROM — an
    // `EncounterCommand` carries no `recordedDice` (that is why `decisions/0164` Decision 2 moves a
    // halt-capable chain onto an intent). Over `[]` the wrapper is a measured pass-through: the
    // replay branch is false on every call, so each `roll` delegates to `this.dice` in the same
    // order and returns the same value, and `RecordingDiceSource` is a structural subtype of the
    // `DiceSource` `RefereeCommandCtx.dice` already declares, so nothing downstream changes shape.
    //
    // Neither `choices` nor `interactive` is threaded — the command tier has no answer channel,
    // so `refereeCommand` cannot throw a `NeedsDecisionSignal` it has no catch for here (only
    // `refereeEndTurn`, below, wraps a `refereeCommand` call in a try). That is what keeps this
    // path on `../tables.ts`'s deterministic first-valid leg by construction.
    const dice = recordingDiceSource([], this.dice);
    const plan = refereeCommand(before, command, { actorId, dice, overlay: this.overlay });
    if (plan.rejection !== undefined) {
      console.warn(`${this.logPrefix()}: rejected command from ${actorId}: ${plan.rejection.message}`);
      this.onRejected(actorId, { reason: plan.rejection.message, category: plan.rejection.category, socket });
      return;
    }
    return this.applyHookedPlanTail({ primaryCommand: command, actorId, plan, before });
  }

  /**
   * {@link applyHookedPlan}'s tail, past `refereeCommand`'s own rejection check — factored out so
   * {@link applyEndTurnIntent} (the `request_end_turn` INTENT path, `silent-equipment-autopick`
   * Phase 4) can share it rather than re-deriving the undo/feed/broadcast shape.
   *
   * **Why sharing this (not `applyRefereePlanEntries`) is what "room parity" means for
   * `request_end_turn`.** `applyRefereePlanEntries` is the generic INTENT tail — its primary
   * entry bridges through `broadcastResolution`/plain `broadcastChange`, never `onApplied`, because
   * an intent's primary is a *resolution* (an attack, an activation) that gets its own COMMS
   * `ResultCard` machinery. A raw `end_turn` command is not a resolution — its feed line ("X ended
   * their turn") comes from `onApplied`'s `commandLabel` bridge, which only `applyHookedPlan`'s own
   * tail calls. Routing `request_end_turn` through `applyRefereePlanEntries` instead would apply
   * and undo identically but silently drop that feed line the moment step 14 wires the frontend to
   * this intent — so this tail, not that one, is what both entry points share. `commitCompositeUndo`
   * (ONE undo unit for the whole hook-chain walk) and the plain `broadcastChange`/
   * `applyRefereePlanEntriesTail` walk are otherwise identical either way.
   *
   * `primaryCommand` is what `onApplied`/`commandLabel` read to build the feed line — the
   * SYNTHESIZED `end_turn` command on the intent path, the original hooked command on the raw
   * command path. Both are `RefereeHookedCommand`, so `commandLabel` needs no new case.
   */
  private applyHookedPlanTail(args: {
    primaryCommand: RefereeHookedCommand;
    actorId: string;
    plan: RefereePlan;
    before: EncounterState;
  }): void | Promise<void> {
    const { primaryCommand, actorId, plan, before } = args;
    const primary = plan.entries[0]!;
    // Outcome batching: this whole hook-chain walk is
    // ONE undo unit. Collect every detached apply's inverse in this call's OWN
    // local array (never a class-level "open group" flag — the walk-local scope is
    // what dodges the re-entrancy hazard across the async `flushThen` chain below)
    // and push the single composite inverse only once the whole walk finishes.
    const inverses: EncounterCommand[] = [];
    const primaryResult = unwrap(this.history.applyDetached(primary.command, actorId));
    inverses.push(primaryResult.inverse);
    this.onApplied(primaryCommand, actorId, before);
    const rest = plan.entries.slice(1);
    return this.holdWalk(this.flushThen(() => {
      this.broadcastChange(primaryResult.events, "", before);
      const tail = this.applyRefereePlanEntriesTail(actorId, rest, inverses);
      return tail instanceof Promise
        ? tail.then(() => this.commitCompositeUndo(inverses))
        : this.commitCompositeUndo(inverses);
    }));
  }

  /**
   * The `request_end_turn` **INTENT** path — the PLAY-mode counterpart to the raw `end_turn`
   * command, riding the identical pre-ladder relocation `request_move`/{@link applyMoveIntent} got
   * (`decisions/0164` Decision 2, `silent-equipment-autopick` Phase 4). Delegates the WHOLE
   * synthesized-command + `driveEndTurn` hook-chain walk to {@link refereeEndTurn}
   * (`packages/rules`) — a pure function wrapping `refereeCommand` in a catch — then routes the
   * returned plan exactly like {@link applyMoveIntent}'s own three-outcome tail:
   *
   *   - **`needsDecision`** (a hazard's System Trauma / structure-interception pick halted the
   *     chain): route through {@link sendDecisionPrompt}, mirroring every other decision
   *     round-trip. Nothing applied — activation, HP, everything about this turn is unchanged
   *     until the prompt is answered (mode 2, `decisions/0094`).
   *   - **`rejection`**: `refereeEndTurn` never returns a mixed `entries`+`rejection` plan (unlike
   *     `refereeMove` — `end_turn`'s own hook chain has no `on_move`-shaped "fires, then the
   *     primary re-validates and rejects" case), so this is always the plain shape: nothing has
   *     applied.
   *   - **A real plan**: apply through {@link applyHookedPlanTail} — the SAME undo/feed/broadcast
   *     tail the raw `end_turn` command uses, so ending a turn via the intent is observably
   *     identical to ending it via the command except for the interactive prompt (see that
   *     method's own doc for why `applyRefereePlanEntries` would NOT give the same parity).
   *
   * **Ownership** is the SAME gate every intent goes through in `handle`'s dispatch
   * (`canResolveIntent`, keyed on `resolutionSource(intent)` — `request_end_turn` resolves to
   * `intent.combatantId`, mirroring `request_move`) — no separate gate needed here, unlike
   * `applyHookedCommand`'s own `this.allowed` for the raw command tier.
   */
  private applyEndTurnIntent(actorId: string, intent: RequestEndTurn): void | Promise<void> {
    const before = this.history.state;
    const plan = refereeEndTurn(this.resolutionState(intent, actorId), intent, {
      actorId,
      dice: this.dice,
      overlay: this.overlay,
    });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    if (plan.needsDecision !== undefined) {
      // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
      this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, plan.needsDecision);
      return;
    }
    this.teardownAnsweredDecisions(intent);
    const command: EndTurnCommand = { type: "end_turn", actorId, combatantId: intent.combatantId };
    return this.applyHookedPlanTail({ primaryCommand: command, actorId, plan, before });
  }

  /**
   * Push this walk's collected detached inverses as ONE composite `batch` inverse —
   * the composite-push half of outcome batching (`commandHistory.ts`'s
   * `pushInverse`). Reverses the collection order so undo walks the LAST applied
   * entry first, matching `batch`'s own inverse-composition convention (`shared/src/
   * index.ts`'s `applyWithReducer`). A no-op when nothing was applied (an empty
   * walk pushes nothing — there is no phantom undo entry for a plan that applied
   * zero entries). `onApplied` already fired once per leaf during the detached
   * applies, so the retained forward log is unaffected by this collapsing to one
   * undo entry.
   *
   * **Always pushes to {@link SHARED_GAMEPLAY_KEY}** — every caller of this method is a
   * referee-plan/resolution walk, which is
   * ALWAYS gameplay (never an annotation command), so there is no scope to resolve
   * here; no `actorId` parameter is needed (the real actor already rode each detached
   * apply for the forward log, via `EncounterHistory.onApplied`'s own stamped-actorId
   * read).
   */
  private commitCompositeUndo(inverses: readonly EncounterCommand[]): void {
    if (inverses.length === 0) return;
    const inverse: EncounterCommand = { type: "batch", commands: [...inverses].reverse() };
    this.history.pushInverse(inverse, SHARED_GAMEPLAY_KEY);
    this.undoCards.commitWalk(inverses, inverse);
    // The walk's broadcasts (`broadcastChange` / `broadcastResolution`) already sent every client
    // its `undo_state`, but from BEFORE this push, so it described a stack without the walk. Resend
    // it now, or a player's Undo stays disabled after the very attack it should take back
    // (`intentUndoState.integration.test.ts`).
    this.broadcastUndoState();
  }

  /**
   * The `request_move` **checkpoint pre-apply pass** — the PLAY-mode
   * voluntary-movement entry point `handle`'s `encounter_intent` case routes to, ahead of the
   * generic `resolveIntent` ladder. Delegates the WHOLE pre-apply gather + `on_move` fire +
   * `move_token` + post-move hook chain to {@link refereeMove} (`packages/rules`) — a pure
   * function composing against a scratch history — then just routes the returned plan, mirroring
   * every other referee entry point's room-side tail (`resolveSelfActionIntent` &c.).
   *
   * **Three outcomes** (see `refereeMove`'s own header for the full shape doc):
   *   - **`needsDecision`** (the checkpoint halted): route through
   *     {@link sendDecisionPrompt} exactly like every other decision round-trip, then the
   *     table-wide "X's move awaits a reaction" ephemeral notice ({@link broadcastMovePaused} —
   *     reaches every bystander, not just the decider(s)
   *     `sendDecisionPrompt` itself routes to). Nothing applied except any
   *     `record_move_reaction_decline` entries the re-submit's recorded declines owe — or, for a
   *     Covering Fire split, the move's first half, which commits before the shooter's prompt.
   *   - **Cleared, plan entries present** (`plan.entries` walked through
   *     {@link applyRefereePlanEntries} — the SAME real-history walker every other referee entry
   *     point uses): clear the table-wide paused notice FIRST (the gather is DONE for
   *     this move, before the move's own apply/reject broadcast), then apply — but ONLY on a
   *     checkpoint move (a room-side `isCheckpointMove` mirror of `refereeMove`'s own
   *     `skipCheckpoint` predicate): a deploy (`from` undefined) or same-cell move never gathers,
   *     so it never could have paused, so it gets no clear frame either.
   *   - **`rejection`**: `refereeMove`'s one genuinely mixed mode — an authored `on_move` clause
   *     can commit for real (its own scratch-recorded entries) before the subsequent `move_token`
   *     re-validation (fresh against whatever the reaction left)
   *     reducer-rejects. `plan.entries` (possibly non-empty — the fired `on_move` consequence)
   *     MUST still apply for real before the reject surfaces, or that consequence would silently
   *     vanish (see `refereeMove`'s header, mode 3). The common case (no authored `on_move`, a
   *     plain turn/budget/footprint/status reject) is the same code path with empty entries —
   *     indistinguishable from every other referee entry point's plain `rejection` routing.
   */
  private applyMoveIntent(actorId: string, intent: RequestMove): void | Promise<void> {
    const plan = refereeMove(this.resolutionState(intent, actorId), intent, {
      actorId,
      dice: this.dice,
      overlay: this.overlay,
      checkpointConsumers: this.moveCheckpointConsumers,
    });
    return this.routeMovePlan({ actorId, intent, move: intent, plan });
  }

  /**
   * Route a move referee's plan (`refereeMove`, or the GM override's forced move through
   * `refereeForce`): a halt's prompt and the table-wide pause notice, a committed split half or
   * reaction move before the next prompt, the declines a halt owes, and mode 3's
   * entries-then-rejection. `intent` is the wire intent (the `gm_force` wrapper for a forced move);
   * `move` the move it carries.
   */
  private routeMovePlan(args: { actorId: string; intent: EncounterIntent; move: RequestMove; plan: RefereePlan }): void | Promise<void> {
    const { actorId, intent, move, plan } = args;
    const from = this.history.state.combatants[move.combatantId]?.pos ?? undefined;
    // Transport-side mirror of `refereeMove`'s own `skipCheckpoint` predicate (deliberately NOT
    // factored into a shared helper — this room owns the pause notice, `refereeMove` owns the
    // gather): a deploy/same-cell move never gathers, so it never could have paused, so gating
    // the clear on this predicate is what keeps an extra `encounter_move_paused_event` frame off
    // every deploy/same-cell move.
    const isCheckpointMove = from !== undefined && !worldFor(this.history.state).equals(from, move.to as Cell);
    if (plan.needsDecision !== undefined) {
      const needsDecision = plan.needsDecision;
      // The move the prompt holds: the echoed intent's mover (a reaction move's prompt echoes the
      // reactor's own `request_move`, not this one).
      const echoedMove = unwrapForced(needsDecision.intent);
      const pausedId = echoedMove.type === "request_move" ? echoedMove.combatantId : move.combatantId;
      const prompt = (): void => {
        // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
        const answeredFold = this.teardownAnsweredDecisions(needsDecision.intent);
        this.sendDecisionPrompt(actorId, needsDecision.intent, { ...needsDecision, answeredFold });
        broadcastMovePaused(this.ephemeral, pausedId);
      };
      // Two halts commit a move: a Covering Fire split (`refereeMove`'s `driveSplitPrefix`), whose
      // first half is real, and a move a watcher's reaction move follows (`askPendingReactionMove`),
      // which is whole. Either goes through the ordinary commit point (auto-activation fold
      // included), its offer answers' cards tear down, and the next prompt follows.
      if (plan.entries.some((e) => e.command.type !== "record_move_reaction_decline")) {
        const answeredFold = this.teardownAnsweredDecisions(intent);
        const applied = this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed: new Set<CombatantId>(), answeredFold });
        if (applied instanceof Promise) return applied.then(prompt);
        prompt();
        return;
      }
      // A halted move's only entries are the `record_move_reaction_decline`s its recorded
      // "decline" answers owe (`refereeMove`'s `haltedMovePlan`): they commit now, so the watcher
      // who declined is not asked again when the mover re-drags. Applied straight through
      // `applyPlanEntriesNow`, NOT `applyRefereePlanEntries` — a halt must never commit an
      // auto-activation fold (that method's D3 commit-point contract).
      const declined = plan.entries.length > 0 ? this.applyPlanEntriesNow(actorId, plan.entries, new Set<CombatantId>()) : undefined;
      if (declined instanceof Promise) return declined.then(prompt);
      prompt();
      return;
    }
    if (isCheckpointMove) broadcastMovePaused(this.ephemeral, null);
    // The gather cleared for real — if `intent` carries a just-recorded checkpoint-offer
    // answer (Overwatch take/decline), tear its card down. Fires even on mode 3's
    // fire-then-reject: the checkpoint's own consequence already committed regardless of
    // whether the subsequent `move_token` re-validation rejects below.
    const answeredFold = this.teardownAnsweredDecisions(intent);
    const applied = this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed: new Set<CombatantId>(), answeredFold });
    const rejection = plan.rejection;
    if (rejection === undefined) return applied;
    const reject = (): void => this.rejectIntent(actorId, rejection.message, rejection.category);
    if (applied instanceof Promise) {
      return applied.then(reject);
    }
    reject();
    return;
  }

  /**
   * Ship a mid-resolution decision prompt to its decider(s) — the shared tail of `resolveIntent`
   * AfterReveal's `needs_decision` handling and {@link applyMoveIntent}'s checkpoint-gather halt,
   * so BOTH round-trips ride the exact same echo/cross-actor/GM-backstop machinery. NOT a
   * broadcast — only the decider(s) see it.
   *
   * **Cross-actor routing + GM backstop.** A
   * SAME-ACTOR prompt (`decision.who` is the acting source itself — variable damage, Lock On)
   * goes to the one acting socket. A prompt whose decider is a DIFFERENT combatant
   * (a defender's Brace, or a watcher's checkpoint offer) routes to BOTH that
   * decider's controlling slot AND the GM, so either can answer (the GM passes the resolution
   * gate unconditionally) and an AFK decider is backstopped; the resolution broadcast then
   * auto-dismisses whichever modal didn't answer. The accepted sub-second double-answer race
   * (both answer) is undo-recoverable, not locked.
   *
   * **The `game_decision` card bridge** rides the
   * SAME cross-actor branch: a same-actor prompt never gets a card (nothing table-relevant to
   * show), and a cross-actor one gets BOTH the `encounter_prompt` window (above, decider+GM
   * only) AND a `game_decision` broadcast on `/ws/game` — table-wide unless the triggering
   * resolution touched a concealed/still-Hidden combatant (`revealed`/{@link
   * resolutionParticipants}+{@link feedOmitted}, mirroring `broadcastResolution`'s own fog
   * gate exactly), in which case the card is narrowed to the SAME decider+GM recipient set the
   * window used. The chosen `target` is cached by `promptId` (the {@link PendingDecisionLedger})
   * so the eventual `game_decision_resolved` teardown reaches exactly who saw the card.
   */
  private sendDecisionPrompt(
    actorId: string,
    echoedIntent: EncounterIntent,
    decision: {
      who: string;
      promptId: string;
      prompt: string;
      options: PromptOption[];
      answerKind?: PromptAnswerKind;
      /** See `PromptRequest.title`/`summary`'s own docs — both ride the window AND the card. */
      title?: string;
      summary?: string;
      incomingDamage?: Extract<EncounterServerMessage, { type: "encounter_prompt" }>["prompt"]["incomingDamage"];
      /** See `PromptRequest.reachableCells`'s own doc. */
      reachableCells?: Extract<EncounterServerMessage, { type: "encounter_prompt" }>["prompt"]["reachableCells"];
      /** See `PromptRequest.section`'s own doc. */
      section?: PromptSection;
      /**
       * The pre-dice auto-reveal guard's running set for THIS
       * resolution, if one ran — folded into `decision` rather than a 4th positional param
       * (`max-params` gate). Feeds the `game_decision` fog-suppression check alongside
       * {@link resolutionParticipants}+{@link feedOmitted}; omitted (⇒ empty) at the
       * `applyMoveIntent` call site, which runs no pre-dice reveal of its own.
       */
      revealed?: ReadonlySet<CombatantId>;
      /**
       * At a RE-HALT: the auto-activation the just-torn-down answered prompts recorded (the return
       * of {@link teardownAnsweredDecisions}), so a chain of prompts keeps carrying it. See
       * {@link foldTarget}.
       */
      answeredFold?: CombatantId;
    },
  ): void {
    const revealed = decision.revealed ?? new Set<CombatantId>();
    // `deciderSlots` is computed BEFORE the wire payload so `whoSlotIds` can ride the
    // `encounter_prompt` itself — the client-side
    // `RemoteEncounterController` needs it to gate the floating `PromptModal`'s render (vs. the
    // card's own `answerPrompt`, which needs `prompt_` populated regardless of render — see below).
    // EVERY slot that controls the decider, not just the owner of record: under shared control a
    // pending decision must reach all of them, or a co-driver's own unit's Brace prompt never
    // arrives. The owner-of-record is first in this list, which is what keeps the
    // single-controller case byte-identical.
    const deciderSlots = controllersOf(this.history.state.combatants[decision.who]);
    const request: PromptRequest = {
        who: decision.who,
        promptId: decision.promptId,
        prompt: decision.prompt,
        ...(decision.title !== undefined ? { title: decision.title } : {}),
        ...(decision.summary !== undefined ? { summary: decision.summary } : {}),
        options: decision.options,
        ...(decision.answerKind !== undefined ? { answerKind: decision.answerKind } : {}),
        ...(decision.incomingDamage ? { incomingDamage: decision.incomingDamage } : {}),
        ...(decision.reachableCells ? { reachableCells: decision.reachableCells } : {}),
        ...(decision.section ? { section: decision.section } : {}),
        ...(deciderSlots.length > 0 ? { whoSlotIds: deciderSlots } : {}),
        intent: echoedIntent,
    };
    const raw = encode({ type: "encounter_prompt", prompt: request } satisfies Extract<EncounterServerMessage, { type: "encounter_prompt" }>);
    // Same-actor only when the acting socket can answer it: a reaction move's landing pick names
    // the reactor as both decider and source, but the move that raised it was a hostile's, so it
    // routes like any cross-actor prompt (the reactor's controller and the GM).
    const actingAnswers = this.roleOf === undefined || this.roleOf(actorId) === "gm" || controlsCombatant(this.history.state.combatants[decision.who], actorId);
    if (decision.who === resolutionSource(echoedIntent) && actingAnswers) {
      this.sendActor(actorId, raw);
      return;
    }
    const recipients = new Set<string>();
    for (const slot of deciderSlots) recipients.add(slot);
    if (this.roleOf !== undefined) {
      for (const slot of this.sockets.keys()) if (this.roleOf(slot) === "gm") recipients.add(slot);
    }
    // No decider slot and no GM (a bare/test room with no roles): fall back to the acting
    // socket so the prompt is still delivered somewhere.
    if (recipients.size === 0) recipients.add(actorId);

    // The WINDOW's WIRE recipients are decider slot + every GM slot. Narrowing this set starves
    // the GM's OWN `RemoteEncounterController.prompt_` and makes its card click a silent no-op.
    // The GM's floating `PromptModal` still does NOT render for
    // a GM who is merely a bystander (deciding for someone else's reaction) — that's a
    // CLIENT-SIDE render gate (`CombatApp.tsx`, keyed on `whoSlotIds` membership of the viewer's own actorId
    // + role, direction-type prompts carved out as a backstop since the card can't yet host a
    // click-a-cell affordance), not a wire-recipient narrowing. This set is IDENTICAL to
    // `recipients` below (decider+GM, or the bare/test-room `actorId` fallback) — never `"all"`,
    // never a non-GM spectator slot, so fog can't leak here even though the window itself isn't
    // fog-gated (only the card is, via `suppressed` below).
    for (const slot of recipients) this.sendActor(slot, raw);

    // Bridge the ephemeral COMMS.app decision card — fog-gated identically to
    // `broadcastResolution`'s own suppression check, just evaluated pre-resolve (no
    // `resolution.steps` exist yet at prompt time — `resolutionParticipants(echoedIntent)` is
    // the same participant set the pre-dice auto-reveal guard already checks). The decider is
    // checked too: `request_gm_damage` names its decider only as a `target` that is deliberately
    // not a participant, so a concealed unit's System Trauma card would otherwise reach the table.
    const suppressed =
      revealed.size > 0 ||
      feedOmitted(this.history.state, decision.who) ||
      resolutionParticipants(echoedIntent).some((id) => feedOmitted(this.history.state, id));
    const target: DirectiveTarget = suppressed ? { slotIds: [...recipients] } : "all";
    // All three caches are written together — the decider combatant id is cached alongside the
    // card's target so `resolutionAttribution` can recognize a re-submitted answer to THIS promptId
    // as bound to `decision.who`; see the {@link PendingDecisionLedger}'s `decider` doc for why a bare
    // `choose` promptId can't self-describe this the way `brace:<id>` can.
    const fold = this.foldTarget(echoedIntent, actorId, decision.answeredFold);
    const card: Omit<GameDecisionMessage, "type"> = {
      promptId: decision.promptId,
      who: decision.who,
      ...(deciderSlots.length > 0 ? { whoSlotIds: deciderSlots } : {}),
      kind: decision.prompt,
      ...(decision.title !== undefined ? { title: decision.title } : {}),
      ...(decision.summary !== undefined ? { summary: decision.summary } : {}),
      options: decision.options,
      ...(decision.answerKind !== undefined ? { answerKind: decision.answerKind } : {}),
      ...(decision.incomingDamage ? { incomingDamage: decision.incomingDamage } : {}),
      names: this.combatantNames(),
      source: resolutionSource(echoedIntent),
    };
    this.pendingDecisions.record(decision.promptId, {
      target,
      turn: this.turnKey(),
      decider: decision.who,
      ...(fold !== null ? { fold } : {}),
      meta: {
        prompt: decision.prompt,
        ...(decision.title !== undefined ? { title: decision.title } : {}),
        deciderName: this.history.state.combatants[decision.who]?.name ?? decision.who,
        options: decision.options,
        ...(deciderSlots.length > 0 ? { deciderSlots } : {}),
      },
      request,
      card,
    });
    this.feed?.decision(card, target);
  }

    /**
   * The chain holds' room state (`chained-resolution-sequence` 4.4): the encounter's auto-hold (on
   * unless the server's `LVTT_AUTO_HOLD` is `off`), the GM's armed "hold next", and whether any GM
   * has this encounter's board open. Ephemeral: a restart returns to the defaults.
   */
  private sequence = { autoHold: process.env.LVTT_AUTO_HOLD !== "off", holdNext: false, gmOnBoard: false };

  private sequenceStateMessage(): Extract<EncounterServerMessage, { type: "encounter_sequence_state" }> {
    return { type: "encounter_sequence_state", ...this.sequence };
  }

  private broadcastSequenceState(): void {
    this.ephemeral.sendAll(encode(this.sequenceStateMessage()));
  }

  /** Recompute whether a GM is on the board; broadcast and return `true` when it changed. */
  private noteGmOnBoard(): boolean {
    const gmOnBoard = [...this.sockets.keys()].some((slot) => this.isGmSlot(slot));
    if (gmOnBoard === this.sequence.gmOnBoard) return false;
    this.sequence = { ...this.sequence, gmOnBoard };
    this.broadcastSequenceState();
    return true;
  }

/**
   * A (re)joining socket gets every outstanding cross-actor prompt it is a recipient of, right
   * after its welcome (`connection-grace` 2.4). A prompt is sent only to the sockets connected when
   * it was raised, and a reconnect builds a fresh client controller with no prompts, so without
   * this a decider whose link blinked mid-Brace could never answer, and the resolution stayed
   * parked until a GM force-answered it from the CLI. The recipient set is the raise's own: the
   * decider's controlling slots plus every GM slot. Sent to the joining socket only; the slot's
   * other live sockets still hold their copy. A held declared move's table-wide paused notice is
   * re-sent to every joiner too, so a rejoined mover or bystander sees why the board is waiting.
   */
  override join(socket: RoomSocket, slotId: string): string {
    const id = super.join(socket, slotId);
    const isGm = this.roleOf !== undefined && this.roleOf(id) === "gm";
    // The hold settings, and whether a GM is on the board: a GM joining changes the latter for all.
    if (!this.noteGmOnBoard()) socket.send(encode(this.sequenceStateMessage()));
    for (const request of this.pendingDecisions.outstanding()) {
      // The table-wide "X's move awaits a reaction" notice goes to every joiner, like its broadcast.
      // Only a declared move's halt names its mover on the intent; an attack-mid-walk halt does not,
      // and a rejoiner sees that one's prompt (if a recipient) but not the notice.
      if (isMoveCheckpointPromptId(request.promptId) && request.intent.type === "request_move") {
        socket.send(encode({ type: "encounter_move_paused_event", combatantId: request.intent.combatantId, reoffer: true } satisfies Extract<EncounterServerMessage, { type: "encounter_move_paused_event" }>));
      }
      if (!isGm && !(request.whoSlotIds ?? []).includes(id)) continue;
      socket.send(encode({ type: "encounter_prompt", prompt: request, reoffer: true } satisfies Extract<EncounterServerMessage, { type: "encounter_prompt" }>));
    }
    return id;
  }

  /**
   * The outstanding `game_decision` cards `slotId` was sent — what its reconnected `/ws/game`
   * socket must be re-sent (`GameRoom`'s decision re-offer, wired in `world/rooms.ts`). Respects
   * each card's original fog target.
   */
  outstandingCardsFor(slotId: string): Omit<GameDecisionMessage, "type">[] {
    return this.pendingDecisions.cardsFor(slotId);
  }

  /** GM-only gate for the decision-recovery pair; un-gated in a bare room with no `roleOf`, like every other gate. */
  private isGmSlot(slot: string): boolean {
    return this.roleOf === undefined || this.roleOf(slot) === "gm";
  }

  /**
   * `encounter_list_decisions`: send the requesting GM every outstanding cross-actor decision
   * ({@link PendingDecisionLedger.outstanding}). The recovery view for a resolution parked on a
   * decider whose client is gone — the original `encounter_prompt` went only to sockets connected at
   * raise time, so a reconnected GM (or a CLI) otherwise has no way to see it.
   */
  private listDecisions(slot: string): void {
    if (!this.isGmSlot(slot)) {
      this.rejectIntent(slot, "only the GM can list outstanding decisions", "permission");
      return;
    }
    this.sendActor(slot, encode({ type: "encounter_decisions", prompts: this.pendingDecisions.outstanding() }));
  }

  /**
   * `encounter_force_decision`: the GM answers an outstanding decision on its absent decider's
   * behalf. The echoed intent comes from the {@link PendingDecisionLedger}, never the wire, so the
   * GM can only answer a prompt the server really raised; the answer defaults to the prompt's
   * `"decline"` option (every reaction registry's), the conservative "the absent player did not
   * react" reading. The re-submit then takes the ordinary `encounter_intent` path as the GM, exactly
   * like the GM answering the COMMS card: verified-answer gates, attribution to the resolution's
   * source, teardown, and one undoable command.
   */
  private forceDecision(
    slot: string,
    msg: Extract<EncounterClientMessage, { type: "encounter_force_decision" }>,
    socket?: RoomSocket,
  ): void | Promise<void> {
    if (!this.isGmSlot(slot)) {
      this.rejectIntent(slot, "only the GM can force-answer a decision", "permission");
      return;
    }
    const request = this.pendingDecisions.requestFor(msg.promptId);
    if (request === undefined) {
      // Nothing to answer: already resolved, withdrawn, or lost with a server restart. The GM's
      // client is still showing it, or they would not be asking, so clear that card and window
      // rather than leave them un-dismissable (`stuck-brace`).
      const reason = `no outstanding decision "${msg.promptId}" — it is no longer open`;
      this.feed?.decisionResolved(msg.promptId, { slotIds: [slot] });
      this.sendActor(slot, encode({ type: "encounter_prompt_withdrawn", promptIds: [msg.promptId], reason } satisfies EncounterServerMessage));
      this.rejectIntent(slot, reason, "unresolvable");
      return;
    }
    if (request.answerKind === "direction") {
      this.rejectIntent(slot, `"${msg.promptId}" asks for a direction, not an option — answer it on the map`, "unresolvable");
      return;
    }
    const optionIds = request.options.map((o) => o.id);
    const optionId = msg.optionId ?? (optionIds.includes("decline") ? "decline" : undefined);
    if (optionId === undefined || !optionIds.includes(optionId)) {
      const why = msg.optionId === undefined ? "has no decline option; name one" : `has no option "${msg.optionId}"`;
      this.rejectIntent(slot, `"${msg.promptId}" ${why} (options: ${optionIds.join(", ")})`, "unresolvable");
      return;
    }
    const base = unwrapForced(request.intent);
    if (!carriesChoices(base)) {
      this.rejectIntent(slot, `"${msg.promptId}"'s ${base.type} cannot record an answer`, "unresolvable");
      return;
    }
    const intent = mapForcedIntent(request.intent, () => ({ ...base, choices: { ...(base.choices ?? {}), [msg.promptId]: optionId } }));
    return this.dispatch(slot, { type: "encounter_intent", intent }, socket);
  }

  /**
   * Bridge the `game_decision` **teardown** for every recorded choice `intent` carries that
   * this room actually sent a card for. Generic over
   * BOTH cross-actor answer shapes: a reaction-registry/System-Trauma `choose` answer keys
   * `intent.choices` directly (`brace:<id>`, `<offerId>:<id>`, …), and a move-checkpoint
   * (Overwatch) answer keys it the SAME way (`move_checkpoint:<consumerId>:<watcherId>`) — both
   * ride the identical `choices[promptId] = optionId` transport, so one generic scan against
   * the {@link PendingDecisionLedger} (populated only for prompts that actually got a card —
   * same-actor prompts never do) covers every decision kind without special-casing which
   * registry raised it. A key with no recorded target (never carded, or already torn down)
   * is silently skipped.
   *
   * Call this once a decision's answer has genuinely taken effect (the reaction fired/declined
   * for real, or — mode 3's fire-then-reject — at least the checkpoint's own consequence
   * committed), independent of whether a LATER, unrelated step in the same round-trip rejects.
   *
   * **Called at the RE-HALT too, not only at commit** (`area-attack-reaction-offers` D3): every
   * `needsDecision` arm calls this on the ECHOED intent before {@link sendDecisionPrompt}. An area
   * attack now raises one prompt per caught mech in sequence, so the gap between "bracer 1
   * answered" and "the attack commits" spans a whole further round trip — and without this, bracer
   * 1's COMMS card stays pinned at the table with its answer already taken. Torn-down keys do not
   * break the chain: {@link isVerifiedAnswer} scans the re-submitted `choices` with `.some()`, and
   * the key being answered NOW is still live. **The accepted cost** is that the durable
   * `event: "decision"` outcome line is written before the resolution commits, so an abandoned
   * chain leaves a decision line with no resolution after it — the same contract the mode-3
   * paragraph above already accepts, extended to a re-halt. Do not "fix" it by deferring the line
   * to commit; that reintroduces the pinned stale card.
   */
  private teardownAnsweredDecisions(intent: EncounterIntent): CombatantId | undefined {
    let fold: CombatantId | undefined;
    const choices = choicesOf(intent) ?? {};
    for (const [promptId, optionId] of Object.entries(choices)) {
      const meta = this.pendingDecisions.metaFor(promptId);
      const label = meta?.options.find((o) => o.id === optionId)?.label ?? optionId;
      fold ??= this.teardownDecision(promptId, label);
    }
    // The keyless direction answer (`reactionToward`) resolves its decision too — recognized by
    // the SAME {@link PendingDecisionLedger.directionDecision} corroborated lookup {@link resolutionAttribution}'s
    // corroboration uses (both candidates, both promptId namespaces — see that leg's own doc).
    // Without this arm a direction-type decision's card and outcome line would never resolve,
    // since its answer rides no `choices` key — and a promptId this arm fails to recognize never
    // reaches `teardownDecision`, so its ledger entry and its pending card
    // leak forever.
    const toward = this.towardAnswer(intent);
    if (toward !== undefined) {
      const c = toward.cell;
      const cellLabel = c.grid === "square" ? `(${c.x}, ${c.y})` : `(${c.q}, ${c.r}, ${c.s})`;
      fold ??= this.teardownDecision(toward.decision.promptId, `toward ${cellLabel}`);
    }
    return fold;
  }

  /**
   * Tear down ONE resolved decision across all three sibling caches (decider + target + meta are
   * written together in `sendDecisionPrompt` and are all
   * done being useful once the answer has taken effect), fire the ephemeral card teardown, and
   * append the **durable `event: "decision"` outcome line** — the persistent record of what was
   * asked and what was chosen, emitted here because this choke point is the one place EVERY
   * answer path funnels through (decider's window, COMMS card, GM backstop, and the ✕/Cancel
   * dismiss-as-decline, which is otherwise invisible at the table).
   * Fog parity: the outcome line is appended only when the pending card was
   * table-visible (`target === "all"`); a fog-suppressed decision's outcome stays out of the
   * shared feed, mirroring `broadcastResolution`'s own suppression of fog-touched resolutions.
   */
  private teardownDecision(promptId: string, answerLabel: string): CombatantId | undefined {
    const { meta, target, fold } = this.pendingDecisions.resolve(promptId);
    if (target === undefined) return fold;
    this.feed?.decisionResolved(promptId, target);
    if (meta !== undefined && target === "all") {
      this.feed?.decisionOutcome({
        // `<unit> · <title>: <option label>` (`comms-attack-reaction-cards` settled item 7) —
        // never the prompt sentence again, which is the rules paragraph one entry later. A
        // decision with no authored title (System Trauma, a plain `choose`) names itself by its
        // prompt sentence, as before.
        text: `${meta.deciderName} · ${meta.title ?? meta.prompt}: ${answerLabel}`,
        // The outcome line is attributed to ONE slot, so it takes the owner of record —
        // `controllersOf` puts it first. A co-driver answering does not re-home the line.
        ...(meta.deciderSlots?.[0] !== undefined ? { slotId: meta.deciderSlots[0] } : {}),
      });
    }
    return fold;
  }

  /**
   * The write-through flush body (the encounter override): append every forward-log
   * entry not yet flushed (the log only grows), then the snapshot, then run `after`.
   * Memory-only (no `persist`) ⇒ `after` runs synchronously (base default contract).
   * With a store wired it is ack-after-write.
   *
   * **Serialized per room.** `handle` is not serialized (`index.ts` fires each message as its own
   * floating promise), so two commands a client sends back to back each open a flush while the
   * other's writes are in flight. Unchained, a slow write for the first let the second's broadcast
   * go out first, and the first's `encounter_change` then landed after later messages: after an
   * intent's `encounter_command_rejected`, whose transient `rejection` any change clears. Both
   * stores' appends are also read-modify-write, so overlapping appends could lose or reorder log
   * lines. Chaining on {@link writeTail} keeps writes, and so broadcasts, in apply order. Only the
   * writes are chained, never `after`: an `after` that flushes again (a hook-chain tail) must not
   * wait on itself. A failed write still rejects this flush's promise, but the tail recovers so it
   * cannot wedge every later flush. Chaining writes does not order undo entries: a hook walk
   * pushes its composite undo inside `after`, so {@link handle} holds later messages until the
   * walk settles (see {@link openWalks}).
   */
  protected override flushThen(after: () => void | Promise<void>): void | Promise<void> {
    if (this.persist === undefined) return after();
    const persist = this.persist;
    const log = this.history.resolvedLog();
    const pending = log.slice(this.loggedToStore);
    this.loggedToStore = log.length;
    let chain = this.writeTail;
    for (const entry of pending) chain = chain.then(() => persist.appendLog(entry));
    const written = chain.then(() => persist.snapshot(this.history.state));
    this.writeTail = written.catch(() => {});
    return written.then(after);
  }

  /**
   * **Resolve a combat intent** (the anti-cheat seam). The client
   * sent only an *intent*; the authority runs `resolve` over its own `dice`, recording
   * each draw into an `apply_resolved` command, then applies that command through the
   * **same** `applyCommand` path a manual command uses — so the resolution lands in the
   * retained log, is undoable, and broadcasts. A client can never mint a resolved
   * outcome. A `ResolveError` (unknown combatant) is a logged no-op.
   *
   * **The prompt round-trip**: the resolver runs
   * **interactive** (`{ interactive: true }`), so a `choose` with no recorded answer
   * returns `needs_decision` instead of steps. We then ship an `encounter_prompt` to
   * the **originating socket only** (the actor is the socket id) carrying the prompt +
   * the original intent; the client answers by re-sending the intent with the choice
   * recorded → the re-resolve finds it and completes. Iterate-pure: no held server
   * state between round-trips.
   *
   * **Pre-dice auto-reveal guard**: before ANY of the
   * routing/gating below runs, reveal the intent's source and named unit target(s) if either is
   * concealed ({@link resolutionParticipants}, {@link revealConcealed}) — fail-safe, never a
   * hard reject. This is a single chokepoint ahead of every intent shape (attack, Hide, Search,
   * Grapple, …), so a concealed unit taking ANY combat action reveals itself, matching the
   * fiction ("a concealed unit stops being secret the moment it visibly acts"). `revealed`
   * threads through to {@link broadcastResolution}'s feed-suppression check.
   *
   * **`releaseCtx`** ({@link resolveRelease}) marks this call as resolving a preparer's held
   * action OUT OF TURN, while
   * its hold is still armed: it carries the `preparer` combatant, and threads down into {@link
   * resolveIntentAfterReveal} to (a) exempt exactly this resolution from the held-action lockout
   * it would otherwise trip (the source IS holding — that's the whole point), (b) skip every
   * paid-at-prepare gate (action-economy budget, the once-per-turn ledger, Ordnance/Ordnance-
   * engagement, actor status legality for the readied verb — all already checked at `prepare`),
   * and (c) fold a `drop_prepare` sibling into the resolution's own atomic batch so
   * clearing the hold undoes/redoes with the attack as one unit. `undefined` for every ordinary
   * (non-release) intent — the default, unchanged path.
   */
  private resolveIntent(actorId: string, rawIntent: EncounterIntent, releaseCtx?: ReleaseContext): void | Promise<void> {
    const intent = this.stampBackswingFollowup(this.stampReactionDamageScale(rawIntent));
    if (this.holdForParkedDecision(actorId, intent)) return;
    const revealed = new Set<CombatantId>();
    const preReveal = this.revealConcealed(actorId, resolutionParticipants(intent), revealed);
    return preReveal instanceof Promise
      ? preReveal.then(() => this.resolveIntentAfterReveal({ actorId, intent, revealed, releaseCtx }))
      : this.resolveIntentAfterReveal({ actorId, intent, revealed, releaseCtx });
  }

  /**
   * **The shared ×0.5 op's room gate** (two-command-tier discipline).
   * `RequestAttack.damageScale` is server-stamped, never client-trusted: the attack is halved
   * exactly when it is a granted reaction shot that halves ({@link reactionShotGrant},
   * `@lancer-vtt/rules`: Covering Fire's, a reaction attack with a Heavy ranged weapon at a target
   * carrying this attacker's `Covering Fire Mark`), the same answer the referee's gates and
   * `intentCost` read. Every OTHER
   * `request_attack` — an ordinary shot, an Overwatch, a non-Heavy reaction at a marked target —
   * has any client-supplied `damageScale` dropped, so a forging client can never gain by asserting
   * `"half"`. Non-`request_attack` intents pass through unchanged.
   */
  private stampReactionDamageScale(intent: EncounterIntent): EncounterIntent {
    if (intent.type !== "request_attack") return intent;
    const scale = reactionShotGrant(this.history.state, intent)?.damageScale;
    return { ...intent, damageScale: scale };
  }

  /**
   * **The Backswing Cut follow-up gate** (two-command-tier discipline). Runs AFTER {@link stampReactionDamageScale}
   * (the additive-stamp-branch gotcha: that method drops `damageScale` on every non-CF attack, so
   * an earlier Backswing setter would be clobbered — a Backswing follow-up is NOT a CF reaction, so
   * it arrives here with `damageScale` already dropped to `undefined`, and this sets it to
   * `"half"`). A `request_attack` is Executioner's granted follow-up exactly when the attacker
   * currently carries a **weapon-pinned reservation status** (`StatusInstance.weapon` set — only
   * `reserve_followup` plants one) whose weapon instance equals this attack's weapon, whose excluded
   * `partner` is NOT this attack's target, sourced from the attacker, on the attacker's own acting
   * turn. On a match it server-stamps BOTH `damageScale:"half"` and `consumeReservation:<the
   * reservation's name>` — the single downstream signal that authorizes the free action (cost-zero +
   * no once-per-turn use) and folds the consume into the resolution batch. This is derived off live
   * state, never trusted off the wire (a forging client can't mint a free/halved attack: no genuine
   * reservation ⇒ no stamp). Every non-`request_attack` intent passes through untouched. Every
   * OTHER `request_attack` — a plain attack, a mismatched weapon/target, off-turn — has any
   * client-supplied `consumeReservation` unconditionally **dropped**, mirroring {@link
   * stampReactionDamageScale}'s own non-match passthrough shape: a forging client can never
   * survive a match by asserting the field directly, since every non-match path force-clears it.
   */
  private stampBackswingFollowup(intent: EncounterIntent): EncounterIntent {
    if (intent.type !== "request_attack") return intent;
    if (intent.target.kind !== "unit") return { ...intent, consumeReservation: undefined }; // single-target melee follow-up only
    const attacker = this.history.state.combatants[intent.attacker];
    if (attacker === undefined) return { ...intent, consumeReservation: undefined };
    const targetId = intent.target.id;
    // The intent-free half (acting-turn ∧ self-sourced ∧ weapon-pinned) lives in
    // `liveBackswingReservations` (`@lancer-vtt/rules`) — shared with the frontend
    // affordance. This intent-specific equality (same weapon INSTANCE, target ≠ the
    // reservation's excluded partner) stays here: it's the wall, not the derivation.
    const reservation = liveBackswingReservations(attacker, this.history.state.activation.turn).find(
      (s) => s.weapon === intent.weapon && s.partner !== targetId,
    );
    if (reservation === undefined) return { ...intent, consumeReservation: undefined };
    return { ...intent, damageScale: "half" as const, consumeReservation: reservation.name };
  }

  /** The body of {@link resolveIntent}, after its pre-dice auto-reveal guard has run. */
  private resolveIntentAfterReveal(args: {
    actorId: string;
    intent: EncounterIntent;
    revealed: Set<CombatantId>;
    releaseCtx?: ReleaseContext;
  }): void | Promise<void> {
    const { actorId, intent, revealed, releaseCtx } = args;
    // `request_move` never reaches here at runtime — `handle`'s
    // `encounter_intent` case routes it to `applyMoveIntent` BEFORE `resolveIntent` is ever
    // called (Move needs none of this function's dice-resolution machinery). This unreachable
    // guard exists purely so `intent` narrows away from `RequestMove` for every branch below,
    // mirroring how `resolutionSource`'s own `default` branch needed its explicit case.
    if (intent.type === "request_move") return;
    // `request_end_turn` never reaches here at runtime either — the identical relocation, to
    // `applyEndTurnIntent`, for the identical reason (`decisions/0164` Decision 2). Same
    // unreachable-narrowing purpose as the guard just above.
    if (intent.type === "request_end_turn") return;
    // **The GM override** (`decisions/0209`) — routed off ahead of EVERY gate, the held-action
    // lockout included: a `gm_force` skips the whole legality wall (this room's ladder and the
    // referee's legality half). Only the GM can send one (`canResolveIntent`'s gm-only row); its
    // own referee door runs the structural check.
    if (intent.type === "gm_force") return this.resolveForcedIntent(actorId, intent, revealed);
    // **Arm 1 of the pre-dice gate ladder — the held-action lockout** (RAW Core pp. 71-72,
    // "cannot move, act, or take reactions" while holding). It is rung HERE, ahead of EVERY
    // routing branch below (Hide/Disengage/Search/Grapple/… included, not just the generic
    // attack/activate flow) — unlike arms 2-10, which run AFTER that routing ladder. That split
    // is why it is a separate exported function rather than the first arm of
    // `checkPreDiceGateLadder`: folding it in would silently stop the lockout applying to every
    // bespoke verb. `encounterGateLadder.ts`'s header records the rule;
    // `encounterGatePrecedence.pin.test.ts` pins the resulting order. The arm's own contract —
    // the `force_*` two-tier exemption, the redundant-but-armed Overwatch case, the preparer's-
    // own-release carve-out — travels with the function.
    const lockoutVerdict = checkHeldActionLockout(this.resolutionState(intent, actorId), intent, releaseCtx);
    if (!lockoutVerdict.ok) {
      this.rejectIntent(actorId, lockoutVerdict.error.reason, lockoutVerdict.error.category);
      return;
    }
    // **The bespoke-intent routing ladder** (`./encounterBespokeRouting`) — the ~22 verbs
    // (Hide/Disengage/Shut Down/Boot Up/Engage COMP/CON/Mount/Self-Destruct, the grapple trio,
    // Search, the five deploy verbs, the five identity verbs, `end_attack`) that never reach the
    // shared gate ladder at all, because each rings the same walls itself, referee-side, in its
    // own gate. Rung HERE and only here — BELOW arm 1 (the held-action lockout, just above) and
    // ABOVE arms 2-10 (`checkPreDiceGateLadder`, just below). That sandwich is observable
    // behavior, pinned in `encounterGatePrecedence.pin.test.ts`; a table rung above arm 1 or
    // below the shared ladder compiles and silently changes what the table sees mid-fight.
    //
    // The table itself — every verb's row, which of the four self-gating referee entry points it
    // routes to, and what each of those composes — lives in that module, exhaustive by
    // construction against the rules-side intent unions (a missing or mis-routed verb is a tsc
    // error there, not a silent fall-through to the generic path). The four predicates below are
    // its whole room-side face: each narrows `intent` so the matching `resolve*ActionIntent`
    // needs no cast, and together they leave `intent` narrowed to exactly the shape
    // `checkPreDiceGateLadder` takes. Each of the four routes the referee's outcome exactly like
    // the generic path (`resolveIntentAfterReveal`'s own `refereeIntent` tail, below) — a
    // rejection through `rejectIntent`, a real plan through `applyRefereePlanEntries`; none of
    // the ~22 can return a `needsDecision`.
    if (isSelfActionIntent(intent)) return this.resolveSelfActionIntent(actorId, intent, revealed);
    if (isContestActionIntent(intent)) return this.resolveContestActionIntent(actorId, intent, revealed);
    if (isDeployActionIntent(intent)) return this.resolveDeployActionIntent(actorId, intent, revealed);
    if (isIdentityActionIntent(intent)) return this.resolveIdentityActionIntent(actorId, intent, revealed);
    // GM-adjudicated damage — routed off here with the other bespoke verbs, and for the same
    // reason (it rings its own walls), but it is the one family in this ladder with NO actor, so
    // there is no budget/turn/status gate below that could meaningfully apply to it. It is also
    // the ONLY bespoke verb that can come back needing a decision, which is why its method's tail
    // differs from its four siblings' — see `resolveGmDamageIntent`.
    if (isGmDamageIntent(intent)) return this.resolveGmDamageIntent(actorId, intent, revealed);
    // **Arms 2-10 — the shared pre-dice gate ladder** (`./encounterGateLadder`), rung HERE and
    // only here. Its two boundaries are both observable behavior, both pinned in
    // `encounterGatePrecedence.pin.test.ts`, and both destroyed by an innocuous-looking move:
    //
    //  - **After** the bespoke-intent routing ladder above. Those ~22 verbs (Hide/Disengage/Shut
    //    Down/Boot Up/Engage COMP/CON/Mount/Self-Destruct, the grapple trio, Search, the five
    //    deploy verbs, the five identity verbs, `end_attack`) never reach these arms at all — they
    //    ring the same walls themselves, referee-side, in their own gates.
    //  - **Before** the Dismount/Eject/Reload dispatch just below, which is deliberately the one
    //    bespoke family that DOES take this ladder (see its own comment for the RAW p.78 reason).
    //
    // The arms, in order: `checkBudget` (2) → `checkActionUseLegality` (3) → the
    // `request_activate` sub-ladder (4-8, nested inside its own guard, not peers) →
    // `checkActorStatusLegality` (9) → the mid-attack lock (10). Arm 11 is `refereeIntent`'s own
    // plan rejection and stays below, in this method. The attack-lock/continuation/cost/ledger-id
    // derivations the arms run on moved into the module with them: nothing after this point in
    // this method reads `turn`, `lock`, `midAttack`, `followupReservation`, `cost` or `actionId`.
    const gateVerdict = checkPreDiceGateLadder(this.gates, this.resolutionState(intent, actorId), { intent, releaseCtx });
    if (!gateVerdict.ok) {
      this.rejectIntent(actorId, gateVerdict.error.reason, gateVerdict.error.category);
      return;
    }
    // Dismount / Eject / Reload (RAW p.70/p.75) — UNLIKE Hide/Disengage/
    // Shut Down/Boot Up/Mount/the other identity verbs above, these three are NOT routed off
    // before the generic seam — they reach the budget + once-per-turn-ledger + status-legality
    // gates just run (`checkActorStatusLegality`'s `STUNNED_ACTION_EXCEPTIONS` pins
    // `act_dismount`/`act_eject` by id) SPECIFICALLY so a Stunned/Shut-Down mech may still
    // dispatch Dismount/Eject (RAW p.78); Reload reaches this same seam too (bare id `"reload"`,
    // no `STUNNED_ACTION_EXCEPTIONS` carve-out needed — it's dispatched by the on-foot pilot,
    // never a Stunned mech actor). Delegated to `refereeSharedGateAction` — the ONE bespoke
    // referee entry point that is NOT self-gating: it composes ONLY each verb's own
    // bridge-specific legality (adjacency/occupancy/lockout — `checkDismountLegality`/
    // `checkEjectLegality`/`checkReloadLegality`), trusting that the shared ladder just above
    // already ran. See that file's header for the full seam rationale.
    if (intent.type === "request_dismount") {
      return this.resolveSharedGateActionIntent(actorId, intent, revealed);
    }
    if (intent.type === "request_eject") {
      return this.resolveSharedGateActionIntent(actorId, intent, revealed);
    }
    if (intent.type === "request_reload") {
      return this.resolveSharedGateActionIntent(actorId, intent, revealed);
    }
    // ═══ The generic resolve()/resolveActivate() intent flow — delegated to the referee ═══
    // Every intent reaching this
    // point has already passed the shared budget/once-per-turn-ledger/granted-activate/status/
    // mid-attack-lock gate ladder above (and isn't one of the three bespoke verbs — Dismount/
    // Eject/Reload — dispatched off that ladder just above; every other bespoke intent was
    // routed off even earlier). TS narrows `intent`'s type down to EXACTLY
    // `GenericResolutionIntent` (`RequestAttack | RequestBarrage |
    // RequestActivate | RequestStabilize | RequestOvercharge | RequestFullTech`) by this point
    // — the union of every `EncounterIntent` member NOT excluded by an earlier `if (intent.type
    // === "…") return …` above, so no cast is needed. `refereeIntent` owns everything past here:
    // the Overwatch-reaction/range/Hidden/tech-immunity/self-target/Ram gates, the Barrage/
    // Stabilize/Overcharge/Full-Tech/Bolster/Scan/Lock-On legality, the `resolve()`-family
    // invocation over the room's authoritative dice, the economy sibling batch fold, and the
    // eager post-apply followup chain (post-attack observers, destruction consequences,
    // post-move recompute, `on_action_taken`) — composed as an ordered plan against a SCRATCH
    // history, never touching `this.history`. This method just routes the outcome: a rejection
    // relays through the existing `rejectIntent`, a `needsDecision` (the whole-resolution
    // re-run mode — no entries) through the existing
    // `sendDecisionPrompt`, and a real plan is walked entry-by-entry through the room's REAL
    // `history.applyCommand` (`applyRefereePlanEntry` below) — flush + broadcast per entry,
    // exactly as the room's own hand-chain hooks always have.
    const plan = refereeIntent(this.resolutionState(intent, actorId), intent, {
      actorId,
      dice: this.dice,
      overlay: this.overlay,
      checkpointConsumers: this.moveCheckpointConsumers,
      releaseCtx,
    });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    // An activation's own walk that provokes reactions (Impale) halts on the move checkpoint: the
    // table sees the same "move awaits a reaction" notice a `request_move` raises, cleared when the
    // re-submitted activation commits.
    const walkMoverId = intent.type === "request_activate" ? intent.actor : undefined;
    // A resolution whose walk a watcher's reaction move followed (Rapid Response on a Charge,
    // `askPendingReactionMove`) commits, then asks the reactor's landing: the commit point first,
    // as `applyMoveIntent` does for a committed move.
    if (plan.needsDecision !== undefined && plan.entries.length > 0) {
      const ask = plan.needsDecision;
      const answeredFold = this.teardownAnsweredDecisions(intent);
      const prompt = (): void => {
        this.sendDecisionPrompt(actorId, ask.intent, { ...ask, revealed, answeredFold: this.teardownAnsweredDecisions(ask.intent) });
        if (ask.intent.type === "request_move") broadcastMovePaused(this.ephemeral, ask.intent.combatantId);
      };
      const applied = this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
      if (applied instanceof Promise) return applied.then(prompt);
      prompt();
      return;
    }
    if (plan.needsDecision !== undefined) {
      // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
      const answeredFold = this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, { ...plan.needsDecision, revealed, answeredFold });
      if (walkMoverId !== undefined && isMoveCheckpointPromptId(plan.needsDecision.promptId)) broadcastMovePaused(this.ephemeral, walkMoverId);
      return;
    }
    if (walkMoverId !== undefined && Object.keys(choicesOf(intent) ?? {}).some(isMoveCheckpointPromptId)) {
      broadcastMovePaused(this.ephemeral, null);
    }
    // The plan is committing for real (no rejection, no further decision needed) — if `intent`
    // carries a just-recorded answer to a decision this room carded, tear the card down.
    // A no-op for every intent that never answered a carded decision.
    const answeredFold = this.teardownAnsweredDecisions(intent);
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
  }

  /**
   * A `gm_force` through {@link refereeForce}: the plan routes exactly like the generic tail's
   * ({@link resolveIntentAfterReveal}): a rejection through `rejectIntent`, a halt through
   * `sendDecisionPrompt` (its echoed intent is the wrapper, so the answer re-submits forced), and a
   * real plan through {@link applyRefereePlanEntries}.
   */
  private resolveForcedIntent(actorId: string, intent: GmForce, revealed: Set<CombatantId>): void | Promise<void> {
    // Against the live state: a forced action never starts or folds the unit's activation
    // (`activationDisposition` passes every `gm_force`), so off its turn it stays off its turn.
    const plan = refereeForce(this.history.state, intent, {
      actorId,
      dice: this.dice,
      overlay: this.overlay,
      checkpointConsumers: this.moveCheckpointConsumers,
      compendium: this.history.compendium,
    });
    // A forced move routes exactly as a gameplay one: the move referee's plan shapes.
    const inner = intent.intent;
    if (inner.type === "request_move") return this.routeMovePlan({ actorId, intent, move: inner, plan });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    // A forced activation's own walk that provokes reactions (Impale) halts on the move checkpoint
    // exactly as the gameplay one does.
    const walkMoverId = inner.type === "request_activate" ? inner.actor : undefined;
    if (plan.needsDecision !== undefined) {
      const answeredFold = this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, { ...plan.needsDecision, revealed, answeredFold });
      if (walkMoverId !== undefined && isMoveCheckpointPromptId(plan.needsDecision.promptId)) broadcastMovePaused(this.ephemeral, walkMoverId);
      return;
    }
    if (walkMoverId !== undefined && Object.keys(choicesOf(intent) ?? {}).some(isMoveCheckpointPromptId)) broadcastMovePaused(this.ephemeral, null);
    const answeredFold = this.teardownAnsweredDecisions(intent);
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
  }

  /**
   * Walk a {@link refereeIntent} plan's entries, applying + broadcasting each through the
   * room's REAL history in order — byte-identical to the referee's own
   * scratch pass by construction: the SAME commands through the SAME reducer in the SAME
   * order. **APPLY order always matches `entries` — the retained log/golden depend on it.**
   * BROADCAST order carries one deliberate wrinkle (the "AoE-reveal ordering" proof lives in
   * `fogOfWarWire.integration.test.ts`):
   * when the primary resolution entry's own post-resolve auto-reveal sweep names a
   * newly-revealed id (`entries[1]` is then, by `refereeIntent`'s own construction, ALWAYS
   * that reveal command), the reveal is applied AND broadcast **before** the primary's own
   * `broadcastResolution` — `broadcastResolution`'s per-viewer projection (`resolutionFor`)
   * reads LIVE `this.history.state`, so a still-concealed combatant this resolution's own
   * steps name would otherwise get filtered out of a player's wire bytes for one frame, even
   * though the reveal is about to land. Every entry after that pair applies+broadcasts in
   * plain sequence, one `flushThen` each, mirroring every other followup-chain reduce here.
   */
  private applyRefereePlanEntries(args: {
    actorId: string;
    intent: EncounterIntent;
    entries: readonly RefereePlanEntry[];
    revealed: Set<CombatantId>;
    /** What {@link teardownAnsweredDecisions} handed back just before this call — see {@link foldTarget}. */
    answeredFold?: CombatantId;
  }): void | Promise<void> {
    const { actorId, intent, entries, revealed, answeredFold } = args;
    // **THE D3 COMMIT POINT — the one place an auto-activation becomes real.**
    //
    // Every intent path in this room ends here (the generic `refereeIntent` tail, all six
    // bespoke families, and `applyMoveIntent`), and every one of them routes a rejection through
    // `rejectIntent` and a halt through `sendDecisionPrompt` WITHOUT reaching this call. So
    // putting the fold here, behind the empty-entries guard, is what makes "a rejected or no-op
    // action must not commit the activation" true by construction rather than by a check repeated
    // eight times:
    //
    //   - **rejected** (out of range, LoS-blocked, no such weapon, a reducer wall) → the caller
    //     returned at its own `plan.rejection` arm. Never gets here. The unit keeps its turn.
    //   - **zero steps** (an activation whose action gated out — `refereeIntent.ts`'s
    //     `if (result.command.steps.length === 0) return { entries: [], finalState: state }`)
    //     → `entries.length === 0`. Never gets past the guard below.
    //   - **needs a decision** (a Brace offer, a variable-damage choice) → the caller returned at
    //     its `plan.needsDecision` arm. Nothing is committed, and when the answer comes back as a
    //     re-submitted intent the disposition is recomputed and the fold lands then. When someone
    //     other than the raiser answers (a player's Brace against a GM-started NPC), the fold comes
    //     from the prompt's own record instead — see {@link foldTarget}.
    //   - **a real plan** → fold, then apply.
    //
    // The plan was computed against {@link resolutionState}'s preview, and it is applied against
    // the state the REAL `activate_unit` leaves. Those agree on the activation block by
    // construction (`previewActivation` is pinned deep-equal to the reducer's own output); they
    // can differ by whatever `activate_unit`'s start-of-turn hook chain does on top, which is
    // exactly why the fold goes through {@link applyHookedCommand} and not into the resolution's
    // own batch — see {@link foldActivation}.
    // A no-op still answers the sender: with no change, rejection or prompt it would hear nothing,
    // and a one-shot client (the CLI) waits for the room's answer before it settles.
    if (entries.length === 0) return this.sendUndoState(actorId);
    const fold = this.foldTarget(intent, actorId, answeredFold);
    if (fold === null) return this.applyPlanEntriesNow(actorId, entries, revealed);
    const activated = this.foldActivation(fold, actorId);
    const then = (): void | Promise<void> => {
      // The fold can still be refused (the ownership gate on `activate_unit`, or the reducer
      // itself if the board moved under us). `applyHookedCommand` reports that only by NOT having
      // applied, so read the outcome off the authoritative state rather than assuming it landed:
      // resolving an action for a unit whose activation was just refused is precisely the hole
      // this whole mechanism exists to close.
      const turn = this.history.state.activation.turn;
      if (turn.phase !== "acting" || turn.actor !== fold) return;
      const foldUndo = this.history.peekUndo(SHARED_GAMEPLAY_KEY);
      const applied = this.applyPlanEntriesNow(actorId, entries, revealed);
      const merge = (): void => this.mergeFoldUndo(foldUndo);
      return applied instanceof Promise ? applied.then(merge) : merge();
    };
    return activated instanceof Promise ? activated.then(then) : then();
  }

  /**
   * Make the folded `activate_unit` and the action it rode on **one undo step** (developer,
   * 2026-09-28: an accidental turn start is fixed with one undo). Each walk pushed its own
   * composite onto the shared stack, the fold's (`foldUndo`, read the moment its walk settled)
   * and then the action's; this merges those two into one `batch`, action first, so undo reverts
   * both and leaves the unit `ready`, and redo re-applies both. It merges only when those two are
   * exactly the stack's top two ({@link History.mergeTopUndo}), so an entry that landed in between
   * leaves them as two steps. The forward log is untouched: it records each detached apply as it
   * happens (`EncounterHistory.onApplied`), never the undo stacks. An explicit `activate_unit`
   * (START TURN, or the client's leading one before a Boost) never comes through here and stays
   * its own step. The merged unit keeps the action's COMMS cards, so an undo still strikes them.
   */
  /**
   * The client-led fold's pending activation: `withLeadingActivation`'s `activate_unit{foldLead}`
   * landed, and the next command (its Boost or Prepare) should merge with it. Set by
   * {@link noteFoldLead}, taken by every `encounter_command` (a lead only ever pairs with the very
   * next one), consumed by {@link mergeFoldLead}.
   */
  private foldLead: { actorId: string; combatantId: CombatantId; undo: EncounterCommand } | undefined;

  /** Record a landed `activate_unit{foldLead}`'s undo entry, when it really opened the unit's turn. */
  private noteFoldLead(actorId: string, combatantId: CombatantId): void {
    const turn = this.history.state.activation.turn;
    const undo = this.history.peekUndo(SHARED_GAMEPLAY_KEY);
    if (turn.phase !== "acting" || turn.actor !== combatantId || undo === undefined) return;
    this.foldLead = { actorId, combatantId, undo };
  }

  /**
   * The command-channel twin of {@link mergeFoldUndo}: a Boost or Prepare that followed its
   * client-sent leading activation from the same slot, on the same unit, joins that activation in
   * one undo step. The two commands still walk their own hook chains (the "do NOT tidy into a
   * batch" gotcha on `withLeadingActivation`); only their undo entries merge.
   */
  private mergeFoldLead(lead: typeof this.foldLead, actorId: string, combatantId: CombatantId): void {
    if (lead === undefined || lead.actorId !== actorId || lead.combatantId !== combatantId) return;
    this.mergeFoldUndo(lead.undo);
  }

  private mergeFoldUndo(foldUndo: EncounterCommand | undefined): void {
    const actionUndo = this.history.peekUndo(SHARED_GAMEPLAY_KEY);
    if (foldUndo === undefined || actionUndo === undefined || actionUndo === foldUndo) return;
    const merged: EncounterCommand = { type: "batch", commands: [actionUndo, foldUndo] };
    if (!this.history.mergeTopUndo({ actorId: SHARED_GAMEPLAY_KEY, lower: foldUndo, upper: actionUndo, merged })) return;
    this.undoCards.carry(actionUndo, merged);
    this.broadcastUndoState();
  }

  /**
   * Fold a real `activate_unit` for `combatantId` — the committing half of the auto-activation
   * (`projects/pre-activation-affordances.md` D1). Mirrors `handle`'s own `activate_unit` arm
   * exactly: the pre-dice auto-reveal guard first (`turn.actor` can never hold a concealed id),
   * then {@link applyHookedCommand}.
   *
   * **It must go through `applyHookedCommand`, and it must NOT be collapsed into the intent's own
   * resolution batch** (D6's Gotcha). `activate_unit` is a member of `HOOKED_COMMAND_TYPE_RECORD`,
   * so `refereeCommand` composes its start-of-turn chain around it; `batch` is NOT a member, so a
   * "tidied" `{type: "batch", commands: [activate_unit, …]}` falls through to a plain
   * `applyCommand` and **silently skips that chain**. It compiles, it ships green, and it
   * misbehaves at the table. The next person to see an `activate_unit` applied separately from
   * the resolution it precedes will want to merge them; this paragraph is for them.
   *
   * The two commands are therefore applied as two walks, and {@link mergeFoldUndo} then joins
   * their two undo entries into one: undoing a misclicked first action un-activates the unit too
   * (developer, 2026-09-28, reversing the earlier "undo leaves you mid-turn" shape).
   */
  private foldActivation(combatantId: CombatantId, actorId: string): void | Promise<void> {
    const command: EncounterCommand = { type: "activate_unit", actorId, combatantId };
    const revealed = this.revealConcealed(actorId, [combatantId], new Set<CombatantId>());
    return revealed instanceof Promise
      ? revealed.then(() => this.applyHookedPlan(command, actorId))
      : this.applyHookedPlan(command, actorId);
  }

  /**
   * The room's auto-activation disposition for `intent` (`./encounterActivationFold` — the three
   * arms and their ordering live there). Recomputed from LIVE state on every call rather than
   * cached on `this`: `handle` is invoked per message and is not serialized (`index.ts` fires each
   * one as its own floating promise), so an instance field would be a cross-dispatch leak waiting
   * for the first `await`. It is pure and nothing is applied between this room's two calls per
   * dispatch, so both agree.
   */
  private disposition(intent: EncounterIntent, actorId: string): ActivationDisposition {
    return activationDisposition({
      state: this.history.state,
      intent,
      role: this.roleOf === undefined ? undefined : this.roleOf(actorId),
      actorId,
      overlay: this.overlay,
    });
  }

  /**
   * The combatant this intent would auto-activate, or `null`: {@link disposition}'s `"activate"`
   * arm, or else the activation a cross-actor prompt's RAISING resolution recorded, when this
   * intent is the answer to it.
   *
   * **Why the answer needs the recorded fold.** The re-submit is attributed by
   * {@link resolutionAttribution}, and for a GM-owned slotless source that falls back to the
   * ANSWERING slot. When a player answers (a Brace, an Overwatch offer, an on-miss direction) the
   * GM's `startTurn` strike or move is re-run as that player, whose disposition never folds a unit
   * they do not control. Without this the resolution committed against the idle state with no
   * `activate_unit` in front of it: unpriced, and the unit still `ready` to act again. The GM
   * answering was unaffected, which is why it took the table's normal case to show it.
   *
   * The record is written by {@link sendDecisionPrompt} from THIS function's own answer at raise
   * time, and read here live off the {@link PendingDecisionLedger} (`answered` undefined), or, after
   * {@link teardownAnsweredDecisions} has already dropped the entry, from the value it handed back.
   * It is honored only for the same source, still `ready`: it grants the original resolution's
   * activation, and nothing else. The reducer re-validates the `activate_unit` either way.
   */
  private foldTarget(intent: EncounterIntent, actorId: string, answered?: CombatantId): CombatantId | null {
    const d = this.disposition(intent, actorId);
    if (d.kind === "activate") return d.combatantId;
    const recorded = answered ?? this.answeredFold(intent);
    if (recorded === undefined || recorded !== resolutionSource(intent)) return null;
    return perUnitState(this.history.state)[recorded] === "ready" ? recorded : null;
  }

  /** The auto-activation a still-pending prompt this intent answers recorded (see {@link foldTarget}). */
  private answeredFold(intent: EncounterIntent): CombatantId | undefined {
    const choices = choicesOf(intent);
    for (const k of Object.keys(choices ?? {})) {
      const fold = this.pendingDecisions.foldFor(k);
      if (fold !== undefined) return fold;
    }
    const toward = this.towardAnswer(intent);
    return toward === undefined ? undefined : this.pendingDecisions.foldFor(toward.decision.promptId);
  }

  /**
   * **The state every intent-path referee call and gate ladder runs against** — the room's real
   * state, or {@link "@lancer-vtt/domain" previewActivation}'s hypothetical post-activation state
   * when this intent is going to fold an `activate_unit` in front of itself (D3/D4).
   *
   * Without this the fold would be dead code in the other direction: the ladder would still see
   * the idle `turn` the unit currently carries, `checkBudget` would still take its
   * `phase !== "acting"` bypass, and `refereeIntent`'s own `const acting = turn.phase === "acting"`
   * would still be false — so the resolution would be priced and ledgered as if nobody had
   * activated, which is the exact defect the fold exists to close.
   *
   * **Running the ladder against a hypothetical is a proof, not a shortcut**: a fresh activation
   * always mints the FULL per-turn budget (actions to the allotment, move to Speed, empty use
   * ledgers), so nothing can pass here that a real activation would then have failed. The preview
   * is the most permissive state the fold can produce, and the fold produces exactly it.
   *
   * The invariant that keeps it honest: **this state is for READING only.** It is never committed,
   * never dispatched, never handed to `history.applyCommand`/`applyDetached`. The only state a
   * command is ever applied against is `this.history.state`.
   */
  private resolutionState(intent: EncounterIntent, actorId: string): EncounterState {
    const fold = this.foldTarget(intent, actorId);
    return fold === null ? this.history.state : previewActivation(this.history.state, fold);
  }

  /** {@link applyRefereePlanEntries}'s walk, after the D3 fold decision has been made and committed. */
  private applyPlanEntriesNow(actorId: string, entries: readonly RefereePlanEntry[], revealed: Set<CombatantId>): void | Promise<void> {
    if (entries.length === 0) return;
    // Outcome batching: the WHOLE plan walked by this
    // call (primary + optional reveal + every tail entry) is ONE undo unit. Collect
    // each detached apply's inverse into this call's OWN local array — never a
    // class-level "open group" flag, which would be a re-entrancy hazard across the
    // async `flushThen`/tail chain below — and push the single composite inverse
    // only once the whole walk (including the tail) has finished.
    const inverses: EncounterCommand[] = [];
    const primary = entries[0]!;
    const rider = isResolutionBroadcastRider(primary.broadcastRider) ? primary.broadcastRider : undefined;
    const namesBefore = this.combatantNames();
    const primaryResult = unwrap(this.history.applyDetached(this.withUsedFeatures(actorId, primary.command, rider), actorId));
    inverses.push(primaryResult.inverse);
    const hasRevealEntry = rider !== undefined && rider.revealedIds.length > 0;
    const revealEntry = hasRevealEntry ? entries[1] : undefined;
    const revealResult = revealEntry !== undefined ? unwrap(this.history.applyDetached(revealEntry.command, actorId)) : undefined;
    if (revealResult !== undefined) inverses.push(revealResult.inverse);
    if (rider !== undefined) for (const id of rider.revealedIds) revealed.add(id);
    const rest = revealEntry !== undefined ? entries.slice(2) : entries.slice(1);
    return this.holdWalk(this.flushThen(() => {
      if (revealEntry !== undefined && revealResult !== undefined) this.broadcastChange(revealResult.events);
      if (rider !== undefined) {
        const card = this.broadcastResolution({ events: primaryResult.events, resolution: rider.resolution, revealed, namesBefore });
        if (card !== undefined) this.undoCards.noteWalkCard(inverses, card);
      } else {
        this.broadcastChange(primaryResult.events);
      }
      const tail = this.applyRefereePlanEntriesTail(actorId, rest, inverses);
      return tail instanceof Promise
        ? tail.then(() => this.commitCompositeUndo(inverses))
        : this.commitCompositeUndo(inverses);
    }));
  }

  /** The plain per-entry walk for every referee plan entry after the primary(+reveal) pair — see {@link applyRefereePlanEntries}. `inverses` is the walk's shared local collection (see there); this never pushes to history itself. */
  private applyRefereePlanEntriesTail(actorId: string, entries: readonly RefereePlanEntry[], inverses: EncounterCommand[]): void | Promise<void> {
    return entries.reduce<void | Promise<void>>(
      (prev, entry) =>
        prev instanceof Promise
          ? prev.then(() => this.applyRefereePlanEntry(actorId, entry, inverses))
          : this.applyRefereePlanEntry(actorId, entry, inverses),
      undefined,
    );
  }

  /**
   * Apply + broadcast one non-primary referee plan entry (a post-attack observer, a destruction
   * consequence, a post-move recompute, `on_action_taken`, the bulldoze sweep, a mine detonation).
   * A plain `broadcastChange` unless the entry carries a resolution rider, which goes out through
   * {@link broadcastResolution} so its `warnings` reach the CLI and a COMMS card. Two tail entries
   * set one, both in `packages/rules/src/encounter/referee/moveFollowups.ts`: the bulldoze sweep
   * (`bulldozeInto`), only when it has warnings; and a proximity mine detonation
   * (`triggerMinesInto`), always, so the client sees `kind: "mine_detonation"` and floats the
   * burst's damage on the board. A tail rider's `revealedIds` are not
   * read: reveals are the primary entry's business. Detached: its inverse is collected into the
   * walk's `inverses`, not pushed to any stack here.
   */
  private applyRefereePlanEntry(actorId: string, entry: RefereePlanEntry, inverses: EncounterCommand[]): void | Promise<void> {
    const namesBefore = this.combatantNames();
    const rider = isResolutionBroadcastRider(entry.broadcastRider) ? entry.broadcastRider : undefined;
    const result = unwrap(this.history.applyDetached(this.withUsedFeatures(actorId, entry.command, rider), actorId));
    inverses.push(result.inverse);
    return this.flushThen(() => {
      if (rider === undefined) return this.broadcastChange(result.events);
      const card = this.broadcastResolution({ events: result.events, resolution: rider.resolution, namesBefore });
      if (card !== undefined) this.undoCards.noteWalkCard(inverses, card);
    });
  }

  /**
   * **Reveal on use** (`decisions/0207`): `command` with the `features_revealed` steps its
   * resolution earns folded in (`withFeatureReveals`), for every class-tier NPC whose
   * not-yet-revealed feature the record names, reaction spends included (they ride the primary's
   * batch, not the rider). Called by both resolution-broadcasting walks, {@link applyPlanEntriesNow}
   * and {@link applyRefereePlanEntry}, on the command they are about to apply: the reveal is then
   * part of the same apply, undo unit and log entry, and it lands before {@link broadcastResolution}
   * reads state, so the revealing card already names the feature. `command` unchanged for an entry
   * with no resolution rider.
   */
  private withUsedFeatures(actorId: string, command: EncounterCommand, rider: { resolution: { steps: ResolvedStep[]; about?: ResolutionAbout } } | undefined): EncounterCommand {
    return rider === undefined ? command : withFeatureReveals({ command, resolution: rider.resolution, state: this.history.state, actorId });
  }

  /**
   * The referee entry point for the seven self-gating, no-interactive-dice bespoke intents
   * (Hide/force-Hide, Disengage, Shut Down, Boot Up, Engage COMP/CON, Self-Destruct, End
   * Attack). Mirrors the
   * generic path's own tail in {@link resolveIntentAfterReveal} exactly: `refereeSelfAction`
   * composes each verb's own gate + step-build + economy fold as a `RefereePlan` against a
   * scratch history; this method just routes the outcome — a rejection through
   * `rejectIntent`, a real plan (possibly empty, a legitimate no-op) through
   * `applyRefereePlanEntries`. None of the seven ever returns a `needsDecision`.
   */
  private resolveSelfActionIntent(actorId: string, intent: SelfActionIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeSelfAction(this.resolutionState(intent, actorId), intent, { actorId });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed });
  }

  /**
   * The referee entry point for the four contest-drawing, no-interactive-dice bespoke intents
   * (Search, Grapple break/contest/release+force-release). Mirrors `resolveSelfActionIntent`'s
   * own tail exactly:
   * `refereeContestAction` composes each verb's own gate + contest draw + step-build + economy
   * fold as a `RefereePlan` against a scratch history (drawing dice from `this.dice` — the ONE
   * difference from `resolveSelfActionIntent`'s ctx, keeping the apply itself roll-free); this
   * method just routes the outcome — a rejection through `rejectIntent`, a real plan (possibly
   * empty, a legitimate no-op — e.g. Grapple-release on a non-Grappled actor) through
   * `applyRefereePlanEntries`. None of the four ever returns a `needsDecision`.
   */
  /**
   * The referee entry point for **GM-adjudicated damage** (`request_gm_damage`) — the GM applying
   * N damage of a chosen type through the real damage path (`refereeGmDamage`, `packages/rules`).
   *
   * **Its tail is the one that differs from its three "None of the N ever returns a
   * `needsDecision`" siblings (self/contest/deploy)**, and the difference is the whole point of
   * the feature: it threads `interactive: true` into the damage cascade so a Structure check's
   * System Trauma row round-trips a real prompt to the target's owner instead of silently
   * auto-picking which of their systems explodes. **It is not the only bespoke verb that can any
   * more** — `resolveIdentityActionIntent`'s Jockey Menu Damage option gained the identical
   * ability in Phase 3 (see that method's own doc) — but it was the FIRST, and its own doc
   * predates that one. So this method routes all three plan outcomes —
   * rejection, decision, entries — through the SAME `rejectIntent` / `sendDecisionPrompt` /
   * `applyRefereePlanEntries` trio the GENERIC path uses, rather than the two-outcome tail
   * `resolveSelfActionIntent` and friends can get away with.
   *
   * `teardownAnsweredDecisions` runs on the committing path for the same reason the generic tail
   * runs it: when this intent arrives carrying the recorded answer to a prompt this room carded,
   * the card has to come down.
   *
   * **What stays room-side, in front of this call:** the GM-only wall (`canResolveIntent`, already
   * run by `resolveIntent`'s ownership gate — the referee itself holds no permission check), and
   * the pre-dice auto-reveal. Nothing else; there is no actor whose budget or status could gate it.
   */
  private resolveGmDamageIntent(actorId: string, intent: GmDamageIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeGmDamage(this.resolutionState(intent, actorId), intent, { actorId, dice: this.dice, overlay: this.overlay });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    if (plan.needsDecision !== undefined) {
      // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
      const answeredFold = this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, { ...plan.needsDecision, revealed, answeredFold });
      return;
    }
    const answeredFold = this.teardownAnsweredDecisions(intent);
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
  }

  private resolveContestActionIntent(actorId: string, intent: ContestActionIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeContestAction(this.resolutionState(intent, actorId), intent, { actorId, dice: this.dice });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed });
  }

  /**
   * The referee entry point for the five drone/mine bespoke intents (Deploy Drone/Mine,
   * Detect/Disarm/Detonate Mine). Mirrors `resolveContestActionIntent`'s own tail exactly: `refereeDeployAction` composes
   * each verb's own gate + step-build (+ combatant mint / destruction-consequence chain) + economy
   * fold as a `RefereePlan` against a scratch history (dice from `this.dice`, plus the optional
   * `this.history.compendium` Deploy Mine's `gearId` branch reads — the one ctx field neither
   * `resolveSelfActionIntent` nor `resolveContestActionIntent` needed); this method just routes
   * the outcome through the THREE-outcome tail `resolveIdentityActionIntent` uses: a rejection
   * through `rejectIntent`, a decision through `sendDecisionPrompt`, a real plan through
   * `applyRefereePlanEntries`. **Disarm Mine is the one that can return a `needsDecision`**
   * (`projects/mine-detect-disarm.md` 2.2): a failed check's burst runs interactive, so a caught
   * mech's System Trauma pick (Core p.80) goes to that mech's owner, who need not be the disarmer.
   * The other four never halt.
   */
  private resolveDeployActionIntent(actorId: string, intent: DeployActionIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeDeployAction(this.resolutionState(intent, actorId), intent, { actorId, dice: this.dice, overlay: this.overlay, compendium: this.history.compendium });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    if (plan.needsDecision !== undefined) {
      // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
      const answeredFold = this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, { ...plan.needsDecision, revealed, answeredFold });
      return;
    }
    const answeredFold = this.teardownAnsweredDecisions(intent);
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
  }

  /**
   * The referee entry point for the six PRE-LADDER pilot↔mech identity intents (Mount, Jockey,
   * Jockey Menu, Shake Off, Ride, Ride-Dismount). `refereeIdentityAction` composes each verb's own
   * gate + contest/cascade draw (over `this.dice`) + step-build (+ destruction-consequence chain
   * for Jockey Menu) + economy fold as a `RefereePlan` against a scratch history; this method
   * routes the outcome.
   *
   * **Its tail is the THREE-outcome one, not the two-outcome one its bespoke siblings use, and the
   * reason is a single verb: Jockey Menu's Damage option.** That option runs 4 kinetic into the
   * carrier through `resolveDamageCascade`, and a carrier that reaches 0 HP takes a structure
   * point whose System Trauma row assigns the "which mount or system is destroyed" pick to the
   * carrier's OWNER (Core p.80). So this method routes rejection / decision / entries through the
   * same `rejectIntent` / `sendDecisionPrompt` / `applyRefereePlanEntries` trio the generic path
   * and `resolveGmDamageIntent` use. `teardownAnsweredDecisions` runs on the committing path for
   * the identical reason the generic tail runs it: an intent arriving with the recorded answer to
   * a prompt this room carded has to take that card down.
   *
   * **The `who` on that prompt is the CARRIER, not the jockeying rider whose intent this is** —
   * `sendDecisionPrompt` fans a cross-actor prompt out to the decider's controlling slots plus
   * every GM slot, so the rider's own client never sees it and the carrier's owner answers. That
   * routing is the thing most likely to be got wrong here and is pinned at this boundary by
   * `backend/src/jockeySystemTraumaRoundtrip.integration.test.ts`.
   *
   * The doc that stood here until `projects/silent-equipment-autopick.md` Phase 3 said *"None of
   * the six ever returns a `needsDecision`"*. It was true when written — the cascade ran with no
   * `interactive` and the engine auto-picked which of the carrier's systems exploded, silently.
   * `decisions/0164`'s Consequences names this comment as one the work falsifies. The other five
   * verbs, and Jockey Menu's Distract and Shred options, still cannot halt; Shred's is a conduit
   * gap in `resolveHeatCascade` with its own tracker step, not a ruling that it owes no prompt.
   *
   * See {@link resolveSharedGateActionIntent} for the OTHER three identity verbs
   * (Dismount/Eject/Reload), which are NOT self-gating and so are NOT routed through this method.
   */
  private resolveIdentityActionIntent(actorId: string, intent: IdentityActionIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeIdentityAction(this.resolutionState(intent, actorId), intent, { actorId, dice: this.dice, overlay: this.overlay });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    if (plan.needsDecision !== undefined) {
      // D3 — tear down at the RE-HALT, not only at commit. See `teardownAnsweredDecisions`'s doc.
      const answeredFold = this.teardownAnsweredDecisions(plan.needsDecision.intent);
      this.sendDecisionPrompt(actorId, plan.needsDecision.intent, { ...plan.needsDecision, revealed, answeredFold });
      return;
    }
    const answeredFold = this.teardownAnsweredDecisions(intent);
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed, answeredFold });
  }

  /**
   * The referee entry point for the three POST-LADDER pilot↔mech identity intents (Dismount,
   * Eject, Reload) — the ONE
   * bespoke referee entry point that is NOT self-gating: the room's shared budget/once-per-turn-
   * ledger/granted-activate/actor-status/mid-attack-lock gate ladder has ALREADY run (once, in
   * `resolveIntentAfterReveal`, before this dispatch) by the time any of these three reach here,
   * SPECIFICALLY so a Stunned/Shut-Down mech may still Dismount/Eject (RAW p.78,
   * `STUNNED_ACTION_EXCEPTIONS`). `refereeSharedGateAction` composes ONLY each verb's own
   * bridge-specific legality (none of the three draws a die or reads the overlay in its OWN
   * resolution — `dice`/`overlay` are threaded solely for Dismount's `on_action_taken` fire,
   * whose authored clauses may do both); this
   * method just routes the outcome — a rejection through `rejectIntent`, a real plan through
   * `applyRefereePlanEntries`. None of the three ever returns a `needsDecision`. See that file's
   * header for why the shared ladder must never be re-run here.
   */
  private resolveSharedGateActionIntent(actorId: string, intent: SharedGateActionIntent, revealed: Set<CombatantId>): void | Promise<void> {
    const plan = refereeSharedGateAction(this.resolutionState(intent, actorId), intent, { actorId, dice: this.dice, overlay: this.overlay });
    if (plan.rejection !== undefined) {
      this.rejectIntent(actorId, plan.rejection.message, plan.rejection.category);
      return;
    }
    return this.applyRefereePlanEntries({ actorId, intent, entries: plan.entries, revealed });
  }

  /**
   * **Release a held action** — RAW's "as a reaction, you may
   * … take the readied action" (Core pp. 71-72): resolve `preparer`'s armed hold out of turn, at
   * the concrete target `intent` names, through the SAME `resolve()` ladder a live attack takes
   * — but skipping every gate `prepare` already charged (no action-point charge,
   * no once-per-turn re-stamp, no Ordnance re-check, no `reactionSlot`/`reactionUses` spend) —
   * via {@link resolveIntent}'s `releaseCtx` thread. Reached from `handle`'s `encounter_intent`
   * case when a `request_attack` names `releasedBy` (see that case's doc for why it rides the
   * ordinary intent envelope rather than a bespoke message type).
   *
   * **Scope: attack-shaped releases, plus granted-action releases.** `RequestAttack` —
   * Skirmish/Ram/Grapple/Improvised Attack, plus the Invade flavor of Quick Tech, i.e. exactly
   * {@link isAttackShapedHeld}'s set (`prepare` already gates Ordnance/Loading
   * on the same verbs); OR `RequestActivate` naming a composite id with a frozen round/scene
   * usage cap (Limited/1-scene — {@link isGrantedActionHeld}). `prepare`'s gate
   * (`refereeCommand`'s `preparePreApplyGate`) enforces the identical union, so **every
   * armable hold is releasable through this seam** — no gap, no dead end. A held Boost/Hide/
   * Search/Scan-Lock On-Bolster, or a granted action with no cap or a `"turn"` cap, has no shape
   * this seam resolves, which is exactly why that gate doesn't let one be readied at all — those
   * stay a named deferral, not a silent gap; nothing can arm one.
   *
   * Checks specific to release, all before the ordinary ladder runs (`handle`'s caller has
   * already run the ownership gate — {@link canResolveIntent}, keyed on `intent.attacker`/
   * `intent.actor`, so GM passes free and a player must control the source):
   *   1. **`intent.attacker`/`intent.actor` must equal `preparer`** — structural (a release
   *      always fires the preparer's own shot, and this is what makes the ownership gate above
   *      key correctly — there is no "release on someone else's behalf").
   *   2. **A hold must be armed** on `preparer` — else a clean `illegal` reject (nothing to release).
   *   3. **The intent must match what was readied.** For a `RequestAttack`,
   *      `actionIdForIntent(intent)` (the SAME derivation `prepare`'s once-per-turn stamp used)
   *      must equal `held.readiedActionId`, and when `held.weapon` was named, `intent.weapon`
   *      must match it. For a `RequestActivate`, `intent.action` — the composite id itself —
   *      must equal `held.readiedActionId` directly (`actionIdForIntent` deliberately returns
   *      `null` for a round/scene-grain granted action, so it can't be used for this match; the
   *      activation intent's `action` field already IS the id, no derivation needed). A
   *      mismatched release (the wrong verb/weapon/action) rejects — you can only release what
   *      you readied.
   *
   * An **illegal** release (out-of-range/unloaded/Hidden target, …) is a rejected no-op — the
   * hold **stays armed** for a retry within the window; nothing here clears it
   * except a resolution that actually applies. A successful granted-action release consumes the
   * round/scene charge as part of that same atomic resolution (`resolveIntentAfterReveal`'s
   * `spend_action_use` sibling fold, gated on `releaseCtx !== undefined`) — the same shape as
   * Loading: gated at prepare, consumed here, an untriggered lapse spends nothing.
   */
  private resolveRelease(actorId: string, preparer: CombatantId, intent: RequestAttack | RequestActivate): void | Promise<void> {
    const source = intent.type === "request_attack" ? intent.attacker : intent.actor;
    if (source !== preparer) {
      this.rejectIntent(
        actorId,
        `release: intent's source (${source}) must be the releasedBy preparer (${preparer})`,
        "illegal",
      );
      return;
    }
    const held = this.history.state.activation.heldActions[preparer];
    if (held === undefined) {
      this.rejectIntent(actorId, `release: ${preparer} is not holding a prepared action`, "illegal");
      return;
    }
    if (intent.type === "request_activate") {
      if (intent.action !== held.readiedActionId) {
        this.rejectIntent(
          actorId,
          `release: this intent resolves to "${intent.action}" but ${preparer} readied "${held.readiedActionId}"`,
          "illegal",
        );
        return;
      }
      return this.resolveIntent(actorId, intent, { preparer });
    }
    const readied = actionIdForIntent(intent);
    if (readied !== held.readiedActionId) {
      this.rejectIntent(
        actorId,
        `release: this intent resolves to "${readied ?? intent.type}" but ${preparer} readied "${held.readiedActionId}"`,
        "illegal",
      );
      return;
    }
    if (held.weapon !== undefined && intent.weapon !== held.weapon) {
      this.rejectIntent(
        actorId,
        `release: intent's weapon "${intent.weapon ?? "(default)"}" doesn't match the readied weapon "${held.weapon}"`,
        "illegal",
      );
      return;
    }
    return this.resolveIntent(actorId, intent, { preparer });
  }

  /**
   * The per-socket projected `resolution` witness — strips any step naming a combatant
   * currently omitted from `slotId`'s viewer
   * ({@link visibleTo}, current `this.history.state`), keeping every other step (the shared
   * `damage` roll, which carries no combatant id, and every visible target's own steps) intact.
   * See {@link broadcastResolution}'s doc: a **concealed** unit a resolution touches is
   * auto-revealed by broadcast time, so this filter is defensive — it keeps the rider from ever
   * naming a unit the viewer's `state` omits, whatever omission trigger `visibleTo` grows next.
   * RAW Hidden never omits (`decisions/0188`), so a Blast that catches a Hidden unit names it
   * for everyone. Un-gated rooms (`roleOf === undefined`) get `resolution` back
   * byte-identical, exactly like `changeMessageFor`'s own un-gated fallback.
   *
   * **`about` is dropped WHOLE, not filtered field-by-field**, when `about.actor` is itself not
   * `visibleTo` this viewer (the same omission the steps filter above guards) —
   * otherwise `about` would leak an attacker's identity (and weapon, and declared targets)
   * through a field the steps filter never looks at, for a resolution the steps filter had
   * already scrubbed clean of that actor. `about.weapon`'s SEPARATE disclosure redaction (a
   * hostile NPC's undisclosed weapon) already happened upstream in `broadcastResolution`, once,
   * viewer-agnostically — this method only ever removes the whole block, never a sub-field.
   */
  private resolutionFor<R extends { steps: ResolvedStep[]; about?: ResolutionAbout }>(slotId: string, resolution: R): R {
    if (this.roleOf === undefined) return resolution;
    const role = this.roleOf(slotId);
    const state = this.history.state;
    const omittedFor = (id: CombatantId): boolean => {
      const c = state.combatants[id];
      return c !== undefined && !visibleTo({ combatant: c, viewerSlot: slotId, role, state });
    };
    const steps = resolution.steps.filter((s) => !stepsCombatantIds([s]).some(omittedFor));
    const about = resolution.about !== undefined && omittedFor(resolution.about.actor) ? undefined : resolution.about;
    return { ...resolution, steps, about };
  }

  /**
   * **The disclosure rule for `about.weapon`** (`resolution-narration` 1.1, the developer's
   * ruling, do not re-derive): omit `weapon` entirely (both `name` and `id`) when the acting
   * combatant is a hostile whose weapons a player viewer would not see — `sideOf(actor) ===
   * "npc" && disclosureOf(actor) === "class"` (the default for any never-disclosed NPC).
   * `"loadout"`/`"full"` both already carry `base.weapons` at the projection seam
   * (`projectCombatantFor`), so they keep it; a non-NPC actor is never stripped. `undefined`
   * in ⇒ `undefined` out; an actor id no longer in `state.combatants` (defensive) keeps `about`
   * unchanged rather than guessing. See {@link broadcastResolution}'s call site for why this
   * runs once, viewer-agnostically, at the record rather than per-viewer at render time.
   *
   * **Per feature, not per actor** (`decisions/0207`): a field naming a feature the actor has
   * revealed by using it (`revealedFeatureIds`, checked by `isRevealedFeature`) is kept whole, so
   * the shot that reveals the rifle names it while the actor's unrevealed system stays a sentinel.
   * The steps' half gets the same subtraction through `undisclosedSourceNames`.
   *
   * **`about.techOption` rides the same predicate** (`comms-attack-reaction-cards` 1.3), with
   * the steps' sentinel instead of a drop: `redactTechOption` keeps the field and reads
   * `undisclosed feature`, so a card still says a tech option fired. `about.auxRider.weapon` is
   * dropped the same way `weapon` is, keeping the bare `auxRider: {}` pairing. `about.item` rides
   * it too (`narration-ledger-retirement` 2.2): `redactAboutItem` swaps in the sentinel and drops an
   * `action` that spells the item's id.
   */
  private redactHiddenWeapon(about: ResolutionAbout | undefined): ResolutionAbout | undefined {
    if (about === undefined || (about.weapon === undefined && about.techOption === undefined && about.auxRider?.weapon === undefined && about.item === undefined)) return about;
    const actor = this.history.state.combatants[about.actor];
    if (actor === undefined || !this.classTierMasked(actor)) return about;
    const shown = (f: { name: string; id?: string } | undefined): boolean => f !== undefined && isRevealedFeature(actor, f.id, f.name);
    const { weapon, techOption, auxRider, ...rest } = about;
    let masked: ResolutionAbout = weapon !== undefined && shown(weapon) ? { ...rest, weapon } : rest;
    if (auxRider !== undefined) masked = { ...masked, auxRider: shown(auxRider.weapon) ? auxRider : {} };
    if (!shown(about.item)) masked = redactAboutItem(masked);
    return techOption === undefined ? masked : { ...masked, techOption: shown(techOption) ? techOption : redactTechOption(techOption) };
  }

  /**
   * **The one disclosure predicate both record redactions read** — `sideOf(c) === "npc" &&
   * disclosureOf(c) === "class"`, i.e. "would a player's dossier hide some of this combatant's
   * loadout?" `"loadout"`/`"full"` both already carry `base.weapons` at the projection seam
   * (`projectCombatantFor`), so they keep their names; a non-NPC actor is never masked. It gates
   * the redaction, it does not decide it: a class-tier NPC's revealed features (`decisions/0207`)
   * pass through both halves by name.
   *
   * Extracted so {@link redactHiddenWeapon} (the `about.weapon` strip) and
   * {@link broadcastResolution}'s `redactUndisclosedSteps` gate cannot drift apart — they are two
   * halves of ONE rule, and a version of this project where the breadcrumb is hidden and the
   * receipt is not is exactly the bug that was shipped. An id the room no longer has state for
   * (defensive) answers `false`: keep the record unchanged rather than guess.
   */
  private classTierMasked(combatant: Combatant | undefined): boolean {
    return combatant !== undefined && sideOf(combatant) === "npc" && disclosureOf(combatant) === "class";
  }

  /**
   * Broadcast a resolution-driven change: the same per-socket projected broadcast as
   * {@link broadcastChange}, plus the `resolution` witness (the recorded steps, filtered
   * per-socket by {@link resolutionFor}) so a client can render the transient result card.
   * A manual command / undo / redo uses the plain
   * `broadcastChange` (no resolution).
   *
   * `revealed` (default empty for the un-gated/no-concealment path) is
   * the running set of ids this resolution had to auto-reveal along the way (pre-dice source/
   * target, or the post-resolve step sweep) — by the time this runs, every id it names is
   * already un-concealed in `this.history.state` (see {@link resolutionFor}'s doc for the
   * defensive per-socket filter on top). `revealed` gates the **durable feed** bridge: a resolution that had
   * to reveal something never reaches the feed — see the suppression comment below.
   */
  private broadcastResolution(args: {
    events: EncounterEvent[];
    resolution: { steps: ResolvedStep[]; kind?: string; actorId: string; promptIds?: string[]; areaOrigin?: Cell; warnings?: string[]; about?: ResolutionAbout };
    revealed?: ReadonlySet<CombatantId>;
    /**
     * Every combatant's name BEFORE this entry applied. A resolution can remove a unit it names
     * (Mount removes the pilot who acted; a detonated or disarmed mine is removed with it), so the
     * feed's `names` is the union, post-apply names winning (`narration-ledger-retirement` 2.1).
     */
    namesBefore?: Record<string, string>;
  }): { id: string; label: string } | undefined {
    const { events, revealed = new Set(), namesBefore = {} } = args;
    let { resolution } = args;
    // The disclosure rule for `about.weapon` (`resolution-narration` 1.1, the developer's
    // ruling) — applied ONCE, here, before `about` reaches either broadcast sink. Recording the
    // true weapon is `refereeIntent`'s job; deciding a viewer shouldn't see it is this room's,
    // because it's the room that knows disclosure levels. Doing it once, viewer-agnostically,
    // beats doing it per-viewer at render time: the durable feed has no per-viewer projection
    // seam at all (`SystemFeedEntry` is one record for every reader), and the card renders off
    // that feed with no encounter state loaded — so "strip per viewer" isn't even available
    // downstream. `resolutionFor`'s own per-viewer pass (below) still applies on top of this for
    // the DIFFERENT omission concern (dropping `about` whole for a viewer who can't see the
    // actor at all).
    resolution = { ...resolution, about: this.redactHiddenWeapon(resolution.about) };
    // …and the OTHER half of the same rule (`accuracy-contribution-weapon-redaction`): the
    // recorded STEPS named the class-tier loadout independently of the breadcrumb above —
    // `ToHitStep.accuracyContributions[].name` carries the firing weapon's raw id when an NPC
    // weapon has innate Accuracy/Difficulty, `DamageStep.source` carries `{ name, id }` on every
    // hit, and a rider's source carries the carrying feature's id. So the receipt printed the
    // weapon the line above had just hidden. Same predicate, same place, same once-before-either-
    // sink reasoning; `redactUndisclosedSteps` is a pure walk in `@lancer-vtt/domain` that returns
    // new step objects (this room's `history` holds the same arrays, so it must never mutate).
    //
    // The gate is per CARRIER, not per actor — a class-tier NPC conferring accuracy onto a PC's
    // attack is covered by the same walk, and `about?.actor` is only the LAST fallback, for a
    // carrier-less damage source in a segment whose `to_hit` has not been seen yet.
    resolution = {
      ...resolution,
      steps: redactUndisclosedSteps(
        resolution.steps,
        (id) => {
          const c = this.history.state.combatants[id];
          return this.classTierMasked(c) ? undisclosedSourceNames(c!) : undefined;
        },
        resolution.about?.actor,
      ),
    };
    // ONE id for this resolution, stamped identically onto every socket's `encounter_change` and
    // onto the bridged feed entry below. It is the client's only
    // way to tell that a COMMS result card and a 3D dice throw belong to the same roll: the two
    // arrive on different sockets, and the client-local `seq` is minted per-socket. Minted here
    // rather than per-recipient — a per-socket id would correlate nothing.
    const resolutionId = crypto.randomUUID();
    // Where every board holds this resolution (`chained-resolution-sequence` 4.4): stamped here so
    // a client that joined late cuts the same holds; "hold next" is consumed by this resolution.
    const holds = this.sequence.autoHold || this.sequence.holdNext ? { holds: { checks: this.sequence.autoHold, start: this.sequence.holdNext } } : {};
    if (this.sequence.holdNext) {
      this.sequence = { ...this.sequence, holdNext: false };
      this.broadcastSequenceState();
    }
    for (const [slotId, set] of this.sockets) {
      // Per-socket, not per-slot: `watermark` must be
      // stamped fresh per recipient socket, exactly like `broadcastChange` — a resolution
      // comes from a non-seq `encounter_intent`, so this simply carries whichever value
      // {@link CommandRoom.watermarkFor} already has on file for that socket, unchanged.
      for (const ws of set) {
        const msg: Extract<EncounterServerMessage, { type: "encounter_change" }> = {
          ...this.changeMessageFor(slotId, events, { before: this.history.state, watermark: this.watermarkFor(ws) }),
          // The per-socket fog projection strips steps; the id is the same for every recipient.
          resolution: { ...this.resolutionFor(slotId, resolution), id: resolutionId, ...holds },
        };
        ws.send(encode(msg));
      }
    }
    this.broadcastUndoState();
    // Feed-suppression (via `feedOmitted`/`concealedEither`): a
    // resolution that involved an omitted (concealed) combatant at ANY point while it was
    // being resolved never reaches the durable feed —
    // `revealed` non-empty means the auto-reveal guards had to clear concealment along the way, so
    // this resolution touched a combatant that was, until a moment ago, secret. Also defensively
    // re-checks the recorded steps against the current state (should never fire given the
    // guards, but a suppression bug is worse silent than loud). Suppression is PERMANENT — no
    // retroactive un-suppression once the reveal lands on the live wire above (there is no feed
    // rewrite).
    const stillOmitted = stepsCombatantIds(resolution.steps).some((id) => feedOmitted(this.history.state, id));
    if (revealed.size > 0 || stillOmitted) return undefined;
    // Bridge the resolution into the durable shared game feed — a `ResultCard`
    // system entry for every client + persistence. Server-side (encounter room → game feed),
    // stamped with the resolution's server-bound slot id. Fire-and-forget: the bridge swallows
    // its own append error; it never disturbs the resolution broadcast above.
    // An Overwatch shot is `kind: "attack"`; name the reaction instead so the line says what happened.
    // A granted shot's reaction is a feature id; its name rides `about.item`.
    const reaction = resolution.about?.reaction;
    const feedLabel = reaction === undefined ? resolution.kind : reaction === "overwatch" || reaction === "covering_fire" ? reaction : (resolution.about?.item?.name ?? "reaction");
    this.feed?.resolution({
      actorId: resolution.actorId,
      resolutionId,
      steps: resolution.steps,
      kind: resolution.kind,
      names: { ...namesBefore, ...this.combatantNames() },
      text: `${resolution.about?.forced === true ? "GM OVERRIDE · " : ""}combat resolution${feedLabel ? ` — ${feedLabel}` : ""}`,
      ...(resolution.warnings && resolution.warnings.length > 0 ? { warnings: resolution.warnings } : {}),
      ...(resolution.about !== undefined ? { about: resolution.about } : {}),
    });
    // The bridged card, for the walk's undo unit (`UndoCardLedger`): an undo names and strikes it.
    const about = resolution.about;
    const what = about?.weapon?.name ?? about?.techOption?.name ?? feedLabel ?? "resolution";
    // A forced action's undo line says so too ("GM undid GM OVERRIDE · Sniper's Anti-Materiel Rifle").
    const label = about !== undefined ? `${this.combatantName(about.actor)}'s ${what}` : what;
    return { id: resolutionId, label: about?.forced === true ? `GM OVERRIDE · ${label}` : label };
  }

  /**
   * On disconnect, clear the departed participant's live cursor, any in-progress move-path
   * preview and any Measure ruler everywhere (a frozen ghost would otherwise linger). The base drops
   * the socket; {@link broadcastPresenceClear} then fans the `null` cursor, preview and measure frames for
   * `id` to the remaining sockets.
   *
   * Guarded here, not in the frame builder, on the slot being **fully gone**: a slot can hold
   * several sockets (a GM on the CLI *and* in a browser), and one of them closing must not wipe the
   * cursor of the co-viewer still bound to the same slot. Only the last socket's departure clears
   * it. The guard reads `this.sockets` — room state, which never travels in a context.
   */
  override leave(id: string, socket?: RoomSocket): void {
    super.leave(id, socket);
    this.noteGmOnBoard();
    if (this.sockets.has(id)) return; // a co-viewer on this slot remains — keep its cursor
    broadcastPresenceClear(this.ephemeral, id);
  }
}
