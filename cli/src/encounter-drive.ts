/**
 * `lvtt encounter drive` — the held-socket driver behind the long-lived encounter session.
 * Everything the one-shot `lvtt encounter <verb>` family (`encounter-session.ts`'s
 * `runEncounterOnce`) does per **invocation** — join, send one thing, wait for the authority's
 * answer, report, close — this does per **op**, on ONE socket held open for the whole fight.
 * That's the entire reason this file exists: a mid-resolution decision (a cross-actor Brace, an
 * Overwatch move-checkpoint) is stateful **in the client** — the authority rolls the dice it
 * needs, echoes the intent back with `recordedDice` attached, and waits for *that same
 * connection* to re-submit *that same intent* with `choices[promptId]` filled in. A process that
 * exits between the halt and the answer cannot do that; only a held connection can.
 *
 * **`process.stdin`/`process.stdout` never appear here.** `runEncounterDrive` takes an
 * `AsyncIterable<string>` of NDJSON op lines in and an `emit(event)` callback out — the thin
 * `encounter-cli.ts` wrapper is the only place that touches `process.*` (splitting stdin into
 * lines, writing `JSON.stringify(event) + "\n"` per emit). That split is what makes the drive
 * loop testable in-process (a test pushes lines into an async generator and collects emitted
 * events directly) rather than needing a real subprocess — see `encounterDrive.test.ts`.
 *
 * ## The settle discipline
 *
 * `driveWsRoundTrip` (`wsRoundTrip.ts`) can't be reused directly: it closes the socket the
 * instant one op settles, and a drive session needs the SAME socket to survive across the whole
 * fight. So this file reimplements the connect/send/settle skeleton as a small hand-rolled loop —
 * but it reproduces the one-shot family's rule exactly, because the bug that rule closed is just
 * as live here: **never arm the quiet-settle timer on send.** Arming on send starts the quiet
 * window during the very silence that means "the server hasn't answered yet" — on localhost that's
 * invisible (frames land sub-millisecond), but against a real deployment (measured 404ms RTT) the
 * 60ms window fires first and the op is reported against stale state. Instead,
 * each op arms the settle window on the AUTHORITY'S OWN ANSWER — `encounter_change`,
 * `encounter_command_rejected`, or `encounter_prompt` (and, for undo/redo and intents, `undo_state`
 * too: a no-op undo and an intent whose referee plan is empty answer with nothing else). The settle window, once armed, is doing exactly the
 * job it's right for: sweeping up trailing frames (a follow-on burn tick, the `undo_state`
 * chaser) rather than bounding the server's entire response — that bound is the separate per-op
 * hard timeout below.
 *
 * **`undo_state` is not an answer to a command**, and arming on it reported a write
 * that had landed as a no-op (`applied`, `events: []`, pre-apply state) — an agent trusting that
 * would resend and double-apply. Two sources reach a command/intent op before its own answer:
 * the join burst (`commandRoom.ts`'s `join` sends `undo_state` right after the welcome, so it
 * lands just after an op queued before `ready` goes out) and a same-slot co-viewer's no-op undo
 * (`sendUndoState` reaches every socket of the slot, alone). So the first `undo_state` after the
 * welcome is folded without arming, and a later one never opens a command op's window: it arms an
 * undo/redo or intent op, or re-arms a window the op's own answer already opened (the trailing
 * chaser after a change). Intents stay in because the room answers an empty referee plan with a
 * lone `undo_state` (`encounterRoomCore.ts`'s empty-entries guard); excluding them hung every
 * no-op intent to the op timeout. The cost is that a co-viewer's no-op undo mid-intent can still
 * settle that intent early, the same trade the one-shot driver makes. `encounter-session.ts`
 * carries the same rules for the one-shot driver.
 *
 * ## Serialization
 *
 * One op in flight at a time; the rest queue and drain in order. The authority itself is serial
 * (one room, one reducer), and an agent driving this needs deterministic correlation between the
 * op it sent and the event it gets back — interleaving would make that impossible without a
 * correlation scheme the wire doesn't carry (see the watermark gap noted in
 * `encounterSettle.test.ts`). Reading stdin is decoupled from processing (an internal queue) so a
 * caller can write several ops without blocking on each one's round-trip, but they are still
 * applied to the authority strictly in the order they arrived.
 *
 * ## Unsolicited frames
 *
 * A frame can arrive with nothing of ours behind it: another client's broadcast, or a cross-actor
 * prompt this GM-bound socket is copied on (`encounterRoom.ts`'s `sendDecisionPrompt` routes a
 * decision to the decider's slot AND every connected GM slot). An unsolicited `encounter_change`
 * is folded into the held state silently (it's someone else's broadcast, not our answer). An
 * unsolicited `encounter_prompt` is stored in the prompt map AND emitted as a `prompt` event with
 * NO `id` — so a caller can see and eventually answer it without it being mistaken for the
 * current op's own terminal event.
 *
 * "Unsolicited" isn't just "no op in flight," though — {@link promptBelongsTo} also catches
 * a cross-actor prompt that arrives WHILE one of our ops IS in flight (a genuinely concurrent
 * decision raised by someone else's action, not ours). Read that function's doc comment for the
 * full discriminator: what makes a prompt ours, the two premises it rests on, and the residual gap
 * it doesn't close.
 *
 * ## The move-checkpoint halt contract — a parked move is a visible halt, never a silent success
 *
 * `request_move` has its own pre-apply gather (`encounterRoom.ts`'s `applyMoveIntent`, backed by
 * `packages/rules`' `gatherMoveCheckpoint` — Overwatch is the built-in consumer). When a move
 * parks behind an eligible watcher's offer, the room does TWO things, not one: it raises the halt
 * as an ordinary `sendDecisionPrompt` (so, when this socket is one of the prompt's recipients, **the
 * move op's OWN terminal event is `prompt`, never `applied`** — when it is not, it is `halted`, see
 * below — the mover's echoed intent is `resolutionSource`-attributable to the op we sent,
 * so {@link promptBelongsTo} classifies it as ours exactly like any other same-actor decision; no
 * special-casing needed here for that half), AND it separately broadcasts
 * `encounter_move_paused_event` (`encounterRoom.ts`'s `broadcastMovePaused`) to **every** connected
 * socket, table-wide, with no correlation id. That second frame is a distinct signal — WHO is
 * halted, visible to every bystander including a session that issued no op of its own — and it is
 * handled below as an unsolicited push exactly like a foreign prompt: emitted as its own `paused`
 * {@link DriveEvent} with no id. It is never itself an op's terminal event, and it arms nothing
 * EXCEPT in one case: it names the mover of our own in-flight `request_move`. That matters when
 * the reaction is decided by ANOTHER slot (a player's mover past an NPC watcher, a GM connected):
 * `sendDecisionPrompt`'s cross-actor branch sends the prompt only to the decider's slots and the
 * GM, so this socket's move op gets no `prompt` at all, and the pause frame is the room's whole
 * answer. The op then settles as `halted` (mover id + state payload) instead of timing out as
 * `error`; a `prompt` of ours in the same window still takes precedence. The one-shot driver
 * (`encounter-session.ts`'s `paused`) settles the same way.
 * `combatantId: null` clears it once the gather resolves one way or another (declined, taken, or
 * honestly rejected on re-validation).
 *
 * **Ordering, stated honestly because it will surprise a reader:** the room sends the prompt frame
 * THEN the pause frame (`applyMoveIntent`'s `sendDecisionPrompt` call precedes its
 * `broadcastMovePaused` call) — but our own move op's terminal `prompt` event only fires once the
 * settle window (armed on the prompt frame) goes quiet, which is strictly LATER. So on the wire
 * this session emits `paused` BEFORE the terminal `prompt` event for the very same halt, even
 * though the server produced them in the opposite order. That is wire-faithful, not a bug — the
 * `paused` push is emitted the instant it's decoded, while the terminal `prompt` event waits out the quiet window like every other terminal event.
 *
 * A driving agent's takeaway: a parked move never silently succeeds. There is no exit code here to
 * mislead anyone the way there once was for the one-shot CLI (a parked move returned exit 0 and
 * made a proof script vacuously green) — this loop's positive witness is the `prompt` (or `halted`) event
 * itself (never `applied`) plus the `paused` event naming who, and the only way to know the mover actually
 * displaced is reading state after the gather clears.
 *
 * ## The wait-vs-backstop policy — never answer for a human
 *
 * Every `prompt` `DriveEvent` (both emit paths — the in-flight terminal event and the unsolicited
 * push above) carries a `decider` field ({@link classifyDecider}), a **projection of two facts
 * already on the wire**, computed once so a driving agent doesn't have to re-derive it and can't
 * silently miss the case that matters: `PromptRequest.whoSlotIds` (the deciding combatant's
 * controlling slot, computed server-side in `sendDecisionPrompt`) compared against THIS session's
 * own bound slot id (`you.id` off the `encounter_welcome` that produced `ready` —
 * `encounterRoom.ts`'s `welcomeMessage` stamps it from the verified join token).
 *
 *   - `"self"`    — `whoSlotIds` contains our own bound slot: we control the decider (as owner
 *                  of record OR as a co-driver), so answering is
 *                   straightforwardly ours to do.
 *   - `"other"`   — `whoSlotIds` is present and omits us: **a human player controls this
 *                   decision, and we are only the GM backstop.** `isVerifiedAnswer` (`encounterRoom.ts`)
 *                   permits the GM to answer here, but taking that backstop must be a DELIBERATE
 *                   choice by whoever is driving this session — never a default. Prefer waiting.
 *   - `"unowned"` — `whoSlotIds` is absent: the deciding combatant has no controlling slot (a
 *                   GM-owned NPC), so nobody else is waiting on it and the GM is the natural answerer.
 *
 * **This session NEVER answers a prompt on its own, in any of the three cases — `decider` does not
 * change that.** `answer` is always an explicit op the caller
 * sends; grep this file for `answerPrompt`/`autoAnswer`/`decidePrompt` and there is nothing to
 * find, and nothing should ever be added here that would give a match. `decider` only makes the
 * three cases legible on stdout BEFORE a driving agent decides whether to send that `answer` op —
 * it is not new authority, and it must not change what this loop *does*.
 *
 * **The hard limit, so nobody builds an auto-backstop on a fact the wire doesn't carry:** this
 * session cannot tell a genuinely PRESENT player (at their browser, about to answer)
 * from an ABSENT one (never connected) — `/ws/encounter` carries no connected-slot presence at all.
 * `shared/src/index.ts`'s `EncounterServerMessage` union has no join/leave event and no
 * participant list; `encounter_welcome` carries only `you`, the JOINER's OWN identity, never a
 * roster of who else is on the socket. A `whoSlotIds` that classifies as `"other"` looks identical
 * whether that slot's owner is staring at the modal right now or has never once logged in — the
 * integration proof exploits exactly this indistinguishability (`p2` never connects, and the drive
 * session still sees the prompt addressed to it). So any FUTURE auto-backstop-after-a-timeout would
 * need decider presence added to the wire, which does not exist today: that is a protocol change,
 * not a policy call this file can make on its own.
 *
 * ## The state payload — terminal events carry a DELTA by default, not the whole board
 *
 * Measured on a real 10-combatant round driven through the real subprocess: one round emitted
 * **824,933 B**, of which the repeated
 * `EncounterState` snapshot was **98.1%** and the spawn-frozen `Combatant.base` blocks alone were
 * **60.9%** — across 41 snapshots, no `.base` changed even once, and only three fields moved at
 * all (`state.activation`, a combatant's `current`, a combatant's `pos`). 206K tokens for one
 * round is not an ergonomics complaint; it is a hard stop for an agent driving a fight.
 *
 * So `applied`/`resolved` carry a **shallow delta** ({@link EncounterStateDelta}) instead of the
 * full snapshot: the top-level `EncounterState` keys whose JSON changed, and inside `combatants`
 * only the combatants whose own JSON changed. Every event that carries a payload also carries
 * {@link DriveEvent.stateMode} saying which shape it is — a consumer never has to guess.
 *
 * **This is a RENDERING choice, not a second authority** — the server stays the only one. The session already
 * holds the authority's own snapshot in `heldState` (folded from `encounter_change`) and already
 * re-derives every terminal event from it; a delta is a subset of what the server sent. Nothing
 * about the wire, the server, or `encounter_change` changes. What WOULD cross the line is
 * reconstructing state FROM deltas and then treating that reconstruction as truth — this file
 * never does: `heldState` is only ever assigned from a server frame.
 *
 * **`base` is deliberately NOT special-cased.** Dropping `base` outright would win 60.9% for one
 * line of code, and it would be wrong: `edit_combatant_base` can legitimately
 * replace a combatant's base mid-fight when the GM equips a weapon, and a consumer that assumed
 * frozen would silently desync at exactly that moment. The delta handles it for free — the edited
 * combatant simply appears in the delta on the one event where it changed, `base` and all.
 *
 * ### Design question 1 — WHAT THE DELTA IS AGAINST, and what resets it
 *
 * **The baseline is the last state payload this session actually DELIVERED to the consumer**, held
 * in `emittedState`. It advances to the current `heldState` on every emission that carries a
 * payload — a `full` one and a `delta` one alike, because after either the consumer's copy equals
 * `heldState` by construction. It does **not** advance on `"none"`, because nothing was delivered.
 *
 * Three consequences, all of them load-bearing for a consumer that applies deltas:
 *
 *   1. **A `{"op":"state"}` read RESETS the baseline** (as does any `"state":"full"` op). It hands
 *      over a whole coherent snapshot, so the next delta is computed against exactly what the
 *      consumer now holds. A consumer can therefore re-sync at any time by asking for `state`.
 *   2. **`"none"` never loses a change.** Ten `"none"` ops followed by one `"delta"` op yields a
 *      delta covering everything that moved across all eleven — the baseline never advanced past
 *      what was actually sent. Skipping payloads costs nothing but latency to the picture.
 *   3. **The first payload of a session is always full**, because `emittedState` starts at the
 *      `ready` snapshot. There is no delta against nothing, and `stateMode` always reports what
 *      was actually emitted, never merely what was asked for.
 *
 * ### Design question 2 — THE DEFAULT IS `"delta"`
 *
 * An op envelope that says nothing about `state` gets a delta. Delta was chosen over a
 * back-compatible `"full"` default because the default is what a driving agent actually pays: an
 * opt-in shrink is one every recipe and every ad-hoc op line has to remember, and forgetting it
 * costs 19 KB per event. The repo's standing no-backward-compat convention (`CLAUDE.md`) makes the
 * clean shape the right one to ship.
 *
 * Per-op override on the envelope: `{"op":"intent", …, "state":"full"|"delta"|"none"}`. The field
 * is **ignored on `{"op":"state"}`**, which is the dedicated full-snapshot read and always answers
 * with one (that is what makes consequence 1 above a reliable re-sync).
 *
 * ## The board digest — the cheap between-ops readout
 *
 * The delta makes the stream cheap but not *legible*: between ops an agent holds either a delta
 * (which says what MOVED, not what the board LOOKS LIKE) or a ~20 KB full snapshot.
 * `{"op":"board"}` is the third thing — a `board` event carrying {@link renderEncounter}'s
 * rendering of `heldState`, measured at **898 B against a 19,982 B snapshot (4.5%)** on the
 * 10-combatant fixture.
 * It is the same function that is already the body of `lvtt encounter show`, so the drive session
 * and the one-shot verb cannot drift.
 *
 * **The payload is the RENDERED STRING, not a structured digest, and not both.** A hand-rolled
 * structured digest of the identical facts measured 1,002 B, so bytes did not decide it; three
 * things did. (1) The consumer is a language model reading NDJSON, and the rendered block is
 * already the shape a GM reads mid-fight — a structured twin would only have to be re-rendered by
 * the reader. (2) `renderEncounter` is one renderer with one set of rules about what belongs in a
 * glance; a second structured projection of the same facts is a second thing to keep in step, and
 * the two disagreeing is a bug nobody would notice. (3) Shipping BOTH doubles the line for zero new
 * facts, and the machine-precise path already exists and is authoritative — `{"op":"state"}` hands
 * over the real typed `EncounterState`. So: `board` is the glance, `state` is the source. A
 * consumer that needs to parse rather than read should ask for `state`.
 *
 * **`board` deliberately does NOT participate in the delta baseline.** It is tempting to treat it
 * like `{"op":"state"}`, which DOES reset the baseline —
 * but the two are not alike in the way that matters. `state` resets the baseline because it hands
 * the consumer a whole coherent `EncounterState`, so "the consumer's copy now equals `heldState`"
 * is true by construction. A rendered digest is *lossy on purpose*: it carries no terrain, no
 * `resources`, no undo state, no full status payloads, no `base` blocks. Advancing `emittedState`
 * after one would assert a catch-up that never happened, and every change the digest didn't carry
 * would be silently dropped from the NEXT delta — the exact desync "Design question 1" exists to
 * prevent. So `board` behaves like `"none"`: it delivers no state payload and moves nothing. A
 * `board` read is therefore free of consequences, which is what makes it safe to call constantly.
 *
 * ## A dropped socket is loud and terminal
 *
 * Measured: killing the backend under a live session with no op in flight emitted **nothing at
 * all**. `ws.onclose` called `finishInflight`, which
 * returns immediately when `inflight` is `null`, and `rejectReady` is already spent once `ready`
 * has landed — so the drop was invisible. Worse, a following `{"op":"state"}` answered normally
 * from the stale `heldState` (a confidently wrong answer about the board), a following real op sat
 * the full hard timeout and reported a generic "timed out waiting for the authority" (which reads
 * as a slow server, not a dead session), and the process never exited.
 *
 * Three things fix that, and they are deliberately the *honest-failure* half only — **reconnect is
 * explicitly out of scope**: a prompt pending at the drop is gone, so a reconnected session could
 * not resume the decision it was holding anyway.
 *
 *   1. **A distinct `closed` {@link DriveEvent} naming the cause**, emitted the instant the socket
 *      dies, with the ws close code (1006 — abnormal closure — is what a killed backend produces).
 *      It is emitted BEFORE the in-flight op's own `error`, so the reason precedes the consequence.
 *   2. **Every op after the drop REFUSES** — `state` and `board` included, which is the whole
 *      point: those two are the reads that would otherwise answer from the corpse. The refusal is
 *      an ordinary `error` event naming the drop, so the per-op contract (exactly one terminal
 *      event per op) is unchanged.
 *   3. **A non-zero exit**, via {@link DriveOutcome} — this function stays `process.*`-free, so it
 *      *reports* the drop and `encounter-cli.ts`'s `vDrive` wrapper is what turns that into
 *      `EXIT.transport`. Nothing here reads or writes an exit code.
 *
 * **Why the session keeps refusing rather than tearing itself down at the drop:** ending the loop
 * the instant the socket dies would make the refusal unobservable and would silently swallow every
 * op the caller had already written — and silence at exactly the moment the socket died is the
 * failure this exists to end. A session that answers each op
 * with an explicit refusal is strictly louder than one that vanishes mid-stream. The process still
 * terminates promptly in practice, because a driving agent that reads `closed` closes stdin (or
 * sends `{"op":"close"}`, which is honoured even after a drop) — and it terminates NON-ZERO.
 *
 * ## The prompt map
 *
 * A single held-prompt slot is wrong: `remoteEncounterController.ts`'s header comment documents
 * the exact defect (a sibling cross-actor prompt clobbering a held `move_checkpoint:` prompt), and
 * this file is a second, independent implementation of the same "one client, possibly several
 * live prompts" shape — so it gets the same `Map<promptId, PromptRequest>`, not a field. An
 * `answer` op looks the prompt up BY ID and re-submits the stored `PromptRequest.intent` verbatim
 * (with `choices[promptId]` or `reactionToward` merged in) — never a rebuilt intent. That intent
 * is the one the authority echoed back WITH `recordedDice` already on it (`refereeIntent.ts`:
 * `{ ...intent, recordedDice: recordingDice.log() }`) — re-submitting it verbatim is what makes
 * the replayed resolution draw the SAME dice instead of rolling fresh ones (the Lock On
 * consume/Brace defect the whole project exists to fix).
 */
import {
  CHOICE_CARRYING_INTENT_TYPES,
  decodeMessage,
  encode,
  err,
  ok,
  parseJson,
  mapForcedIntent,
  resolutionSource,
  unwrapForced,
  type ChoiceCarryingIntent,
  type EncounterClientMessage,
  type EncounterIntent,
  type EncounterServerMessage,
  type Participant,
  type PromptRequest,
  type ReactionTowardIntent,
  type Result,
  type UndoStateMessage,
  type WireCell,
} from "@lancer-vtt/shared";
import type { Combatant, EncounterCommand, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { EncounterSessionError } from "./encounter-session";
import { renderEncounter } from "./encounter-view";
import { defaultSettleMs, defaultTimeoutMs } from "./wsRoundTrip";

/**
 * One line of NDJSON in on stdin — the raw wire shapes, not rebuilt from
 * `encounter-commands.ts`'s helpers. Those builders take args that are already ~1:1 with the
 * wire types they construct; passing the wire type straight through IS the "don't rebuild
 * command construction" discipline, not a violation of it — hand-maintaining a second ~60-name
 * mapping from op name to builder would drift the day a new intent lands. This ruling is settled;
 * don't reopen it.
 *
 * `id` is a caller-supplied correlation id, echoed on that op's terminal event — absent ⇒ omitted
 * from the event, not sent as `undefined`. Ops address combatants by id; fuzzy name resolution
 * (matching the one-shot verbs' `--combatant <ref>` substring matching) is not supported here.
 */
export type DriveOp =
  | ({ op: "intent"; id?: string; intent: EncounterIntent } & StateModeField)
  | ({ op: "command"; id?: string; command: EncounterCommand } & StateModeField)
  | ({ op: "answer"; id?: string; promptId: string; optionId?: string; toward?: WireCell } & StateModeField)
  | ({ op: "undo"; id?: string } & StateModeField)
  | ({ op: "redo"; id?: string } & StateModeField)
  | { op: "state"; id?: string }
  | { op: "board"; id?: string }
  | ({ op: "close"; id?: string } & StateModeField);

/**
 * How much of the authoritative snapshot this op's terminal event should carry — read the file
 * header's "The state payload" section for the measurement that motivates it and for the baseline
 * rule the three modes share.
 *
 *   - `"delta"` — **the default.** Only what changed since the last payload this session actually
 *                 delivered: the top-level `EncounterState` keys whose JSON moved, and inside
 *                 `combatants` only the combatants whose own JSON moved. See
 *                 {@link EncounterStateDelta} for the shape, including how a removal is spelled.
 *   - `"full"`  — the whole `EncounterState`. Also **resets the delta baseline**, so it is the
 *                 re-sync gesture as well as the verbose one.
 *   - `"none"`  — no `state` field at all. Does **not** advance the baseline, so the next delta
 *                 still carries everything skipped in between (nothing is ever lost by asking for
 *                 less; you only defer the picture).
 */
export type StateMode = "full" | "delta" | "none";

/** The per-op `state` knob, mixed into every {@link DriveOp} that emits a state-carrying terminal event. */
type StateModeField = { state?: StateMode };

/** What an op envelope that says nothing gets — see the file header's "Design question 2". */
const DEFAULT_STATE_MODE: StateMode = "delta";

/**
 * A shallow delta over {@link EncounterState}. Every present key is a **replacement**, not a
 * recursive patch: `activation` arrives whole, a changed combatant arrives whole (`base` included
 * — see the file header on why `base` is not special-cased). The only nesting the delta knows
 * about is `combatants`, which is narrowed to just the ids whose own JSON changed; that exact
 * granularity is what buys the measured ~10x shrink.
 *
 * **`null` means "this key is gone"** — the JSON-Merge-Patch (RFC 7386) convention, and the reason
 * this is a distinct type rather than a `Partial<EncounterState>`: a shallow merge otherwise cannot
 * express a *removal*, and removals genuinely happen (a despawned drone or mine leaves
 * `combatants`; a `set_sitrep` clear drops `sitrep`). Only two positions can ever be `null` — an
 * optional top-level key, and a combatant id — because no `EncounterState` field is legitimately
 * nullable today. Applying a delta is therefore: for each key, `null` ⇒ `delete`, else assign;
 * with `combatants` merged id-by-id under the same rule.
 *
 * **Comparison is by `JSON.stringify`, deliberately.** The bytes on stdout are what this whole item
 * is about, so string identity is the honest test. It cannot produce a false *negative* (two
 * different values can never stringify identically), only a false *positive* — a value that is
 * semantically unchanged but re-serialized with a different key order would be re-sent. That
 * direction is safe: a consumer over-informed is still coherent.
 */
export type EncounterStateDelta = {
  [K in keyof EncounterState]?: K extends "combatants" ? Record<string, Combatant | null> : EncounterState[K] | null;
};

/** Deep-equality by serialized form — see {@link EncounterStateDelta} on why this is the right comparison here. */
function jsonEq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Compute the {@link EncounterStateDelta} taking `base` to `next`. Pure, total, and never throws:
 * every top-level key of either side is visited, `combatants` is diffed id-by-id, and a key/id
 * present in `base` but absent from `next` comes back as `null` (the removal spelling).
 *
 * **To witness the red** (do this by hand, then revert; never commit it red): delete the
 * `if (jsonEq(base.combatants[id], c)) continue;` line in the combatants loop below, so every
 * combatant is emitted on every event. `backend/src/encounterDrive.integration.test.ts` then
 * fails with the uninvolved `bystander` combatant — which took no part in the fight — reappearing
 * in a delta that should name only the two combatants the resolution moved. That edit breaks the
 * SHIPPED diff rather than inverting an expected constant, which would only prove the assertion
 * executes.
 */
function diffEncounterState(base: EncounterState, next: EncounterState): EncounterStateDelta {
  const delta: Record<string, unknown> = {};
  const baseRec = base as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(baseRec), ...Object.keys(nextRec)])) {
    if (key === "combatants") continue; // diffed id-by-id below — the whole point of the granularity.
    if (jsonEq(baseRec[key], nextRec[key])) continue;
    delta[key] = nextRec[key] === undefined ? null : nextRec[key];
  }

  const combatants: Record<string, Combatant | null> = {};
  for (const [id, c] of Object.entries(next.combatants)) {
    if (jsonEq(base.combatants[id], c)) continue;
    combatants[id] = c;
  }
  for (const id of Object.keys(base.combatants)) {
    if (!Object.hasOwn(next.combatants, id)) combatants[id] = null; // despawned — a merge can't say this any other way.
  }
  if (Object.keys(combatants).length > 0) delta.combatants = combatants;

  return delta as EncounterStateDelta;
}

const STATE_MODES: ReadonlySet<string> = new Set<StateMode>(["full", "delta", "none"]);

/**
 * Read the `state` knob off a raw (JSON-parsed, therefore untyped) op envelope. A typo is a loud
 * `err` surfaced as an `error` event rather than a silent fallback to the default — an agent that
 * writes `"state":"fully"` and gets 19 KB back would have no way to tell it was ignored.
 */
function resolveStateMode(raw: unknown): Result<StateMode, string> {
  if (raw === undefined) return ok(DEFAULT_STATE_MODE);
  if (typeof raw === "string" && STATE_MODES.has(raw)) return ok(raw as StateMode);
  return err(`"state" must be one of "full" | "delta" | "none" (got ${JSON.stringify(raw)})`);
}

/**
 * One line of NDJSON out on stdout — exactly one terminal event per op (`applied` | `resolved` |
 * `rejected` | `prompt` | `halted` | `error`), plus the standalone `ready` announcing the session opened.
 * The envelope is deliberately generic: a new prompt *class* (a new `answerKind`, a new
 * incoming-damage shape) rides the existing `prompt` event's opaque `PromptRequest` payload
 * unchanged — it must never need a new event type here.
 *
 * **`paused` is a genuine extra event type, and that does NOT violate the rule above.** The
 * rule is about a new *prompt class* — it must ride the existing `prompt` event, never mint its
 * own type. `paused` isn't a prompt at all: it carries no `PromptRequest`, no correlation id, and
 * is never anyone's terminal event (see the file header's "move-checkpoint halt contract" section)
 * — it's a distinct table-state signal (who, table-wide, is currently halted) with its own `null`
 * clear, structurally closer to the unsolicited-`prompt`-with-no-`id` push than to a terminal
 * event. It needed a new type because there is no existing envelope shaped like "no id, no prompt
 * payload, just a combatant or a clear."
 *
 * **`board` is a terminal event, `closed` is not**, and the difference is worth stating because
 * the two are easy to confuse. `board` answers a `{"op":"board"}` op and carries that
 * op's `id` like any other terminal event; it is the ONE terminal event that carries no
 * {@link StatePayload}, deliberately (see the file header's "board digest" section on why it must
 * not touch the delta baseline). `closed` answers nothing — it is a standalone session-level
 * signal like `ready` at the other end of the session's life, carries no `id`, and is emitted at
 * most once.
 */
export type DriveEvent =
  | { event: "ready"; encounterId: string; you: Participant; state: EncounterState }
  | ({ event: "applied"; id?: string; events: unknown[]; undoState: Omit<UndoStateMessage, "type"> } & StatePayload)
  | ({
      event: "resolved";
      id?: string;
      resolutionSteps: ResolvedStep[];
      warnings: string[];
      /**
       * **Every cross-actor reaction prompt this resolution answered** — the broadcast's own
       * `resolution.promptIds` rider, surfaced so a driving session can see that the attack it
       * just committed closed out a whole CHAIN of prompts, not just the last one it answered
       * (`area-attack-reaction-offers` D4: an area attack asks each caught mech in turn, so one
       * committed resolution answers several). Absent when the resolution answered none.
       */
      resolutionPromptIds?: string[];
      events: unknown[];
      undoState: Omit<UndoStateMessage, "type">;
    } & StatePayload)
  | { event: "rejected"; id?: string; reason: string; category: string }
  | { event: "prompt"; id?: string; prompt: PromptRequest; decider: PromptDecider }
  | { event: "error"; id?: string; message: string }
  | { event: "paused"; combatantId: string | null }
  /**
   * A `request_move` op's terminal event when the move halted on a reaction THIS socket is not
   * asked to decide (a player's mover passing an NPC watcher while a GM is connected: the room
   * routes the prompt to the GM only, and this socket gets just the table-wide pause frame). The
   * move is parked, nothing moved; watch for `paused` with `combatantId: null` to know it cleared.
   */
  | ({ event: "halted"; id?: string; combatantId: string } & StatePayload)
  | { event: "board"; id?: string; board: string }
  | { event: "closed"; reason: string; code: number };

/**
 * The state half of a terminal event, as a **discriminated union on `stateMode`** so a
 * consumer narrows to the right shape instead of sniffing for keys: `"full"` ⇒ `state` is a whole
 * {@link EncounterState}, `"delta"` ⇒ `state` is an {@link EncounterStateDelta} to merge onto the
 * copy it already holds, `"none"` ⇒ there is no `state` field at all.
 *
 * `stateMode` always reports what was **actually emitted**, never what the op asked for — the
 * session's first payload is a `"full"` even if the op said `"delta"`, because there is nothing to
 * diff against yet (see the file header's "Design question 1", consequence 3).
 *
 * The standalone `ready` event deliberately does NOT carry this: it is always the full baseline
 * snapshot, by definition, and a `stateMode: "full"` on it would only imply the other two were
 * reachable there.
 */
export type StatePayload =
  | { stateMode: "full"; state: EncounterState }
  | { stateMode: "delta"; state: EncounterStateDelta }
  | { stateMode: "none"; state?: undefined };

/**
 * The wait-vs-backstop classification a `prompt` event carries — see the file header's "The
 * wait-vs-backstop policy" section for what each case means and why `"other"` exists at all.
 */
export type PromptDecider = "self" | "other" | "unowned";

function isChoiceCarryingIntent(intent: EncounterIntent): intent is ChoiceCarryingIntent {
  return Object.hasOwn(CHOICE_CARRYING_INTENT_TYPES, intent.type);
}

/**
 * Merge `choices[promptId] = optionId` into the ECHOED intent (never a rebuilt one — the caller
 * passes `prompt.intent` straight from the held prompt map, the `Map<promptId, PromptRequest>`
 * described in the file header's "The prompt map" section). An intent type outside
 * {@link CHOICE_CARRYING_INTENT_TYPES} is a loud `err`, surfaced by the caller as an `error` event —
 * never a silent pass-through that would leave the prompt unanswered. That loudness is why this
 * drive loop does not share `@lancer-vtt/ai`'s `withRecordedChoice`, which returns an unmergeable
 * intent unchanged: an unanswered re-submit makes the server raise the identical prompt again and
 * the loop spin forever with nothing surfaced.
 */
function mergeChoice(wire: EncounterIntent, promptId: string, optionId: string): Result<EncounterIntent, string> {
  // A forced resolution's echo is its `gm_force` wrapper: record the answer inside it.
  const intent = unwrapForced(wire);
  if (!isChoiceCarryingIntent(intent)) {
    return err(`prompt ${promptId}: intent type "${intent.type}" does not carry choices, cannot answer with an option`);
  }
  return ok(mapForcedIntent(wire, () => ({ ...intent, choices: { ...(intent.choices ?? {}), [promptId]: optionId } })));
}

/**
 * Runtime twin of {@link ReactionTowardIntent}, pinned both ways exactly like
 * `CHOICE_CARRYING_INTENT_TYPES`. `packages/rules/src/encounter/referee/refereeIntent.ts`'s
 * `REACTION_TOWARD_CARRIERS` is its total-map sibling and deliberately a different shape: a
 * `satisfies` map over the 6-member `GenericResolutionIntent` with explicit `false` rows, because
 * its consumer needs the negative answer too. They agree by construction (both derive from the
 * same wire type), so do not merge them.
 */
const REACTION_TOWARD_INTENT_TYPES: Record<ReactionTowardIntent["type"], true> = {
  request_attack: true,
  request_barrage: true,
};

function isReactionTowardIntent(intent: EncounterIntent): intent is ReactionTowardIntent {
  return Object.hasOwn(REACTION_TOWARD_INTENT_TYPES, intent.type);
}

/**
 * Merge a direction answer into the echoed intent — the `answerKind: "direction"` counterpart of
 * {@link mergeChoice}. The attack shapes carry it as `reactionToward`; `request_activate` carries
 * it as `toward`, which is what `resolveActivate` threads onto the move (Charge, Impale — the same
 * field the browser's board click fills, `RemoteEncounterController.answerPromptDirection`).
 */
function mergeToward(wire: EncounterIntent, toward: WireCell): Result<EncounterIntent, string> {
  const intent = unwrapForced(wire);
  if (intent.type === "request_activate") return ok(mapForcedIntent(wire, () => ({ ...intent, toward })));
  if (!isReactionTowardIntent(intent)) {
    return err(`intent type "${intent.type}" does not carry reactionToward or toward, cannot answer with a direction`);
  }
  return ok(mapForcedIntent(wire, () => ({ ...intent, reactionToward: toward })));
}

/**
 * Decide whether an `encounter_prompt` frame belongs to the op currently in flight, so a
 * cross-actor prompt raised by ANOTHER client's action never gets folded into OUR op's terminal
 * event. Two premises, both verified against the code, not assumed:
 *
 * **To witness the red:** replace this function's body with `return true;`, which is exactly the
 * pre-fix `if (inflight)` behavior (the call site is `inflight && promptBelongsTo(…)`, so a bare
 * `return true` collapses it back to that). Two `encounterDrive.test.ts` tests then fail: "a
 * cross-actor prompt with a DIFFERENT resolutionSource…" (the `prompt` event carries `id: "atk"`
 * instead of `undefined`) and "…while a COMMAND op is in flight…" (same, id `"cmd1"`) — each
 * reporting the op's own id where `undefined` is expected.
 *
 * **Premise 1 — a prompt can only ever be caused by an `encounter_intent`.**
 * `sendDecisionPrompt` (`backend/src/encounterRoom.ts`) has exactly TWO call sites: inside
 * `applyMoveIntent` (`encounterRoom.ts:1777`) and inside `resolveIntentAfterReveal`
 * (`encounterRoom.ts:2567`, reached via `resolveIntent`/`resolveRelease`). Both are reachable
 * ONLY from `handle`'s `case "encounter_intent"` (`encounterRoom.ts:1538`) — `case
 * "encounter_command"` (`encounterRoom.ts:1442`) routes every command through
 * `applyHookedCommand`/`applyCommand`, which compose `refereeCommand`, never
 * `refereeMove`/`refereeIntent`, and so never reach `sendDecisionPrompt`. So a prompt arriving
 * while a `command`/`undo`/`redo` op is in flight (no intent sent for that op) is
 * UNCONDITIONALLY foreign — `sentIntent === null` short-circuits below without even inspecting
 * the prompt.
 *
 * **Premise 2 — for an `intent` op, ownership is decidable from the echoed intent.**
 * `PromptRequest.intent` is the intent that raised the prompt, echoed verbatim (with
 * `recordedDice` attached). `resolutionSource(intent)` (`shared/src/index.ts:2217`) returns the
 * acting combatant (attacker/mover/actor) and is, in its own doc comment, "the single source of
 * truth for 'who is acting' on both ends" — the authority uses it to route the prompt, this
 * predicate uses it to classify one. A prompt is OURS iff it matches the intent we actually sent
 * on both `type` and `resolutionSource`.
 *
 * **Chained prompts stay ours.** `runWireOp` derives `sentIntent` straight off the wire message
 * it sends, and the `answer` path re-submits `{ type: "encounter_intent", intent: merged }` — so
 * a further prompt raised on the SAME resolution (the round trip is iterate-pure) is compared
 * against the merged echoed intent that was actually sent for this op, not the caller's original,
 * and still matches.
 *
 * **The residual gap, named rather than papered over:** if another client fires an intent of the
 * SAME `type` for the SAME acting combatant while ours is in flight, this still mis-attributes —
 * `type` + `resolutionSource` can't tell the two apart. That is two clients driving one combatant
 * against a serial authority, which is pathological, and strictly narrower than today's "any
 * prompt during any op is ours."
 */
function promptBelongsTo(prompt: PromptRequest, sentIntent: EncounterIntent | null): boolean {
  if (sentIntent === null) return false;
  return prompt.intent.type === sentIntent.type && resolutionSource(prompt.intent) === resolutionSource(sentIntent);
}

/**
 * Classify WHO a prompt's decision belongs to (see the file header's "wait-vs-backstop
 * policy" section) by testing `PromptRequest.whoSlotIds` (every slot controlling the decider,
 * already computed server-side) for membership of `ourSlotId` (this session's own bound slot,
 * off `encounter_welcome.you.id`). A pure projection of two facts already on the wire — it
 * decides nothing about what this loop DOES, only how the `prompt` event describes what it saw.
 *
 * `"self"` when we are ANY of the controllers, not only the owner of record: a co-driver's own
 * unit's decision is genuinely theirs to answer, so describing it as someone else's would make
 * the drive loop wait on a prompt it is entitled to resolve.
 */
function classifyDecider(prompt: PromptRequest, ourSlotId: string | null): PromptDecider {
  if (prompt.whoSlotIds === undefined) return "unowned";
  return ourSlotId !== null && prompt.whoSlotIds.includes(ourSlotId) ? "self" : "other";
}

export type RunEncounterDriveArgs = {
  url: string;
  encounterId: string;
  token: string;
  actorId: string;
  /** NDJSON op lines in. An async iterable so a test can push lines without a subprocess. */
  ops: AsyncIterable<string>;
  /** One structured event out per call; the CLI wrapper stringifies + writes + flushes. */
  emit: (event: DriveEvent) => void;
  settleMs?: number;
  /** Per-op hard timeout — bounds a silent server. Defaults to `driveWsRoundTrip`'s timeout (`defaultTimeoutMs`). */
  opTimeoutMs?: number;
  /**
   * Hard timeout on the join handshake — bounds a server that accepts the ws upgrade but never
   * sends `encounter_welcome` and never closes. Without this, `await readyPromise` below has no
   * bound: a background drive session that never joins hangs forever with ZERO output (no error,
   * no exit) — the worst possible failure mode for something an agent is watching over a pipe.
   * Defaults to `driveWsRoundTrip`'s timeout (`defaultTimeoutMs` in `wsRoundTrip.ts`).
   */
  joinTimeoutMs?: number;
};

/**
 * How the session ended — the ONLY channel by which a dropped socket becomes a non-zero exit,
 * and the reason it is a return value rather than a `throw`.
 *
 * A `throw` would be wrong twice over: the session may have processed dozens of perfectly good ops
 * before the drop (so this is not "the call failed"), and a rejected promise carries no place to
 * put the ws close code. It is also NOT a `process.exit` here — {@link runEncounterDrive} is
 * `process.*`-free by construction so a test can drive it in-process (see the file header), so it
 * *reports* and `encounter-cli.ts`'s `vDrive` maps `dropped !== null` to `EXIT.transport`.
 *
 * `dropped === null` means the session ended the way it was asked to: the ops iterable ended (stdin
 * EOF) or a `{"op":"close"}` op was processed, with the socket healthy throughout.
 */
export type DriveOutcome = {
  /** `null` for a clean end; otherwise the drop that killed the session, with the ws close code. */
  dropped: { reason: string; code: number } | null;
};

/** `{ id }` if `id` is present, else `{}` — so a spread omits the key entirely rather than sending `id: undefined`. */
function idField(id: string | undefined): { id: string } | Record<string, never> {
  return id === undefined ? {} : { id };
}

/**
 * A tiny async queue: `push`/`end` from a producer, `next()` from a consumer, decoupled — the
 * mechanism behind "read stdin continuously, process strictly in order" (see the file header's
 * "Serialization" section). A plain `for await (const line of ops) { await process(line); }`
 * would work too, but it would only pull the NEXT line once the CURRENT op's round-trip settles —
 * fine for a script that waits for each ack anyway, but it means the reader stops draining the
 * underlying stream (stdin, in production) while an op is in flight, which is exactly the
 * coupling this queue exists to avoid.
 */
class AsyncQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<() => void> = [];
  private ended = false;

  push(item: T): void {
    this.items.push(item);
    this.waiters.shift()?.();
  }

  end(): void {
    this.ended = true;
    this.waiters.shift()?.();
  }

  async next(): Promise<{ value: T; done: false } | { value: undefined; done: true }> {
    while (this.items.length === 0 && !this.ended) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    const item = this.items.shift();
    if (item !== undefined) return { value: item, done: false };
    return { value: undefined, done: true };
  }
}

/** The bookkeeping for the one op currently in flight (see the file header's settle discipline). */
type InFlight = {
  id: string | undefined;
  changeEvents: unknown[];
  resolutionSteps: ResolvedStep[];
  warnings: string[];
  /** The broadcast's `resolution.promptIds` rider, accumulated across this op's change frames. */
  resolutionPromptIds: string[];
  rejection?: { reason: string; category: string };
  prompt?: PromptRequest;
  /** Set when the table-wide pause frame names THIS op's own `request_move` mover — see the `encounter_move_paused_event` case. */
  halted?: string;
  settleTimer: ReturnType<typeof setTimeout> | null;
  hardTimer: ReturnType<typeof setTimeout>;
  resolveDone: () => void;
  /**
   * The intent actually sent on the wire for this op — `null` for a `command`/`undo`/`redo` op,
   * which never carries one (see {@link promptBelongsTo}'s premise 1). Derived from the sent
   * `EncounterClientMessage` in {@link runWireOp}, not from the caller's original op: on the
   * `answer` path this is the MERGED echoed intent, so a chained prompt on the same resolution
   * still compares correctly (see {@link promptBelongsTo}'s "chained prompts stay ours").
   */
  sentIntent: EncounterIntent | null;
  /** How much snapshot this op's terminal event carries — off the op envelope's `state` field. */
  stateMode: StateMode;
  /** True for `undo`/`redo`: a lone `undo_state` answers these (and an empty-plan intent; see the settle discipline). */
  undoLane: boolean;
};

/**
 * Hold one `/ws/encounter` socket open for a whole encounter, reading ops from `args.ops` and
 * emitting one terminal `DriveEvent` per op via `args.emit`. Resolves once the ops iterable ends
 * or a `close` op is processed, with a {@link DriveOutcome} saying whether the socket survived;
 * rejects (an {@link EncounterSessionError}) only on a transport failure **before the join
 * completes** — never on an op-level rejection or timeout, both of which are reported as ordinary
 * events so ONE bad op never ends the session, and never on a mid-session drop, which is reported
 * as a `closed` event plus a non-null `dropped` outcome (see the file header).
 */
export async function runEncounterDrive(args: RunEncounterDriveArgs): Promise<DriveOutcome> {
  const settleMs = args.settleMs ?? defaultSettleMs();
  const opTimeoutMs = args.opTimeoutMs ?? defaultTimeoutMs();
  const joinTimeoutMs = args.joinTimeoutMs ?? defaultTimeoutMs();

  let ws: WebSocket;
  try {
    ws = new WebSocket(args.url);
  } catch (err_) {
    throw new EncounterSessionError(`could not open ${args.url}: ${String(err_)}`);
  }

  let heldState: EncounterState | null = null;
  let heldUndoState: Omit<UndoStateMessage, "type"> = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };
  // Every prompt this session currently holds unanswered, keyed by id — NOT a single slot.
  // See the file header's "prompt map" section for why a slot is the wrong shape here.
  const prompts = new Map<string, PromptRequest>();
  let inflight: InFlight | null = null;
  let seq = 0;
  let intentionalClose = false;
  /** Whether the join's own initial `undo_state` has landed — see the `undo_state` case. */
  let joinBurstSeen = false;
  // This session's own bound slot id, off `encounter_welcome.you.id` (set once, on join) —
  // the "am I the decider" half of {@link classifyDecider}. `null` until the welcome lands, which
  // is fine: no `prompt` event can be emitted before then (nothing is sent to the authority until
  // `readyPromise` resolves below).
  let ourSlotId: string | null = null;
  /**
   * The delta baseline — the state the consumer's own copy would hold if it applied every
   * payload we have emitted so far. Advanced to `heldState` by {@link statePayload} on every
   * emission that carries a payload (`full` and `delta` alike, since after either the consumer is
   * caught up to `heldState`), and deliberately NOT advanced on `"none"`. Seeded from the `ready`
   * snapshot. See the file header's "Design question 1" for the full rule and its three
   * consequences — this one `let` is the entire mechanism.
   */
  let emittedState: EncounterState | null = null;
  /**
   * Set once, the instant the socket dies on us after a successful join. Non-null means the
   * session is a corpse — every subsequent op refuses rather than answering from `heldState`, and
   * the {@link DriveOutcome} this function resolves with carries it so `vDrive` can exit non-zero.
   * Never set for the *intentional* close at the end of a healthy session (`intentionalClose`).
   */
  let dropped: { reason: string; code: number } | null = null;

  const send = (msg: EncounterClientMessage): void => ws.send(encode(msg));

  /**
   * Build the {@link StatePayload} for one terminal event in `mode`, and advance the delta
   * baseline. The `emittedState === null` guard is why the first payload of a session is always a
   * `"full"`: there is nothing to diff against, and reporting `stateMode: "delta"` for a payload
   * that is really a whole snapshot would be a lie a consumer could not detect.
   */
  function statePayload(mode: StateMode): StatePayload {
    if (mode === "none") return { stateMode: "none" };
    const current = heldState as EncounterState;
    if (mode === "full" || emittedState === null) {
      emittedState = current;
      return { stateMode: "full", state: current };
    }
    const delta = diffEncounterState(emittedState, current);
    emittedState = current;
    return { stateMode: "delta", state: delta };
  }

  let resolveReady: () => void = () => {};
  let rejectReady: (e: Error) => void = () => {};
  const readyPromise = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  // Bounds the join handshake — see `joinTimeoutMs`'s doc above. Cleared the moment
  // `encounter_welcome`/`encounter_reject` lands, or the socket errors/closes first (all three
  // settle `readyPromise` themselves; a late fire of this timer after that is a harmless no-op,
  // `rejectReady`/`resolveReady` already spent — but it's cleared everywhere anyway so nothing
  // keeps the event loop alive past a session that already finished joining).
  let joinTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    joinTimer = null;
    rejectReady(new EncounterSessionError(`no encounter_welcome from ${args.url} within ${joinTimeoutMs}ms (joined but the server never answered)`));
  }, joinTimeoutMs);
  function clearJoinTimer(): void {
    if (joinTimer) {
      clearTimeout(joinTimer);
      joinTimer = null;
    }
  }

  /** Settle the current in-flight op: clear its timers, emit its terminal event, resolve the awaiter. */
  function finishInflight(overrideEvent?: DriveEvent): void {
    const cur = inflight;
    if (!cur) return;
    inflight = null;
    clearTimeout(cur.hardTimer);
    if (cur.settleTimer) clearTimeout(cur.settleTimer);
    if (overrideEvent) {
      args.emit(overrideEvent);
    } else if (cur.rejection) {
      args.emit({ event: "rejected", ...idField(cur.id), reason: cur.rejection.reason, category: cur.rejection.category });
    } else if (cur.prompt) {
      args.emit({ event: "prompt", ...idField(cur.id), prompt: cur.prompt, decider: classifyDecider(cur.prompt, ourSlotId) });
    } else if (cur.halted !== undefined) {
      args.emit({ event: "halted", ...idField(cur.id), combatantId: cur.halted, ...statePayload(cur.stateMode) });
    } else if (cur.resolutionSteps.length > 0) {
      args.emit({
        event: "resolved",
        ...idField(cur.id),
        ...statePayload(cur.stateMode),
        resolutionSteps: cur.resolutionSteps,
        warnings: cur.warnings,
        ...(cur.resolutionPromptIds.length > 0 ? { resolutionPromptIds: cur.resolutionPromptIds } : {}),
        events: cur.changeEvents,
        undoState: heldUndoState,
      });
    } else {
      args.emit({ event: "applied", ...idField(cur.id), ...statePayload(cur.stateMode), events: cur.changeEvents, undoState: heldUndoState });
    }
    cur.resolveDone();
  }

  /** Re-arm the quiet-settle timer for the current in-flight op — see the file header, never on send. */
  function armInflight(): void {
    const cur = inflight;
    if (!cur) return;
    if (cur.settleTimer) clearTimeout(cur.settleTimer);
    cur.settleTimer = setTimeout(() => finishInflight(), settleMs);
  }

  /** Send one wire message and await its terminal event (settle, rejection, prompt, or hard-timeout). */
  function runWireOp(id: string | undefined, msg: EncounterClientMessage, stateMode: StateMode): Promise<void> {
    return new Promise<void>((resolveDone) => {
      const hardTimer = setTimeout(() => {
        // A silent server bounds the wait here rather than hanging the whole session — the next
        // queued op still gets sent right after. A late answer for THIS abandoned op, if it ever
        // arrives, will be (mis)attributed to whichever op is in flight next: the same
        // non-correlated-frame limitation `encounterSettle.test.ts` already documents for the
        // one-shot driver (blocked on the watermark/harness gap noted there), not a new one.
        finishInflight({ event: "error", ...idField(id), message: `op timed out after ${opTimeoutMs}ms waiting for the authority` });
      }, opTimeoutMs);
      const sentIntent = msg.type === "encounter_intent" ? msg.intent : null;
      const undoLane = msg.type === "encounter_undo" || msg.type === "encounter_redo";
      inflight = { id, changeEvents: [], resolutionSteps: [], warnings: [], resolutionPromptIds: [], settleTimer: null, hardTimer, resolveDone, sentIntent, stateMode, undoLane };
      send(msg);
    });
  }

  ws.onopen = () => {
    send({ type: "encounter_join", encounterId: args.encounterId, token: args.token });
  };

  ws.onerror = () => {
    clearJoinTimer();
    rejectReady(new EncounterSessionError(`websocket error connecting to ${args.url} (is the backend running?)`));
  };

  ws.onclose = (evt: CloseEvent) => {
    if (intentionalClose) return;
    clearJoinTimer();
    // Name the CAUSE, not just the fact. A killed backend closes abnormally (code 1006, no
    // reason string); a server that shut the room down cleanly supplies its own. Those read very
    // differently to whoever is looking at the log.
    const code = typeof evt?.code === "number" ? evt.code : 0;
    const why = evt?.reason ? `: ${evt.reason}` : code === 1006 ? " (abnormal closure — the server process died or the network dropped)" : "";
    const reason = `connection to ${args.url} closed unexpectedly (code ${code})${why}`;
    const e = new EncounterSessionError(reason);
    rejectReady(e); // no-op if the session already got past `ready`
    // Only a drop AFTER the join is a `closed` event: before it, `rejectReady` above is the live
    // channel and this function throws instead, so emitting here would double-report the same
    // failure on two channels at once.
    if (dropped === null && heldState !== null) {
      dropped = { reason, code };
      // The reason precedes the consequence: `closed` first, THEN the in-flight op's own `error`.
      args.emit({ event: "closed", reason, code });
    }
    finishInflight({ event: "error", ...idField(inflight?.id), message: reason });
  };

  ws.onmessage = (evt: MessageEvent) => {
    const decoded = decodeMessage<EncounterServerMessage>(String(evt.data));
    if (!decoded.ok) return; // decode-or-drop
    const msg = decoded.value;
    switch (msg.type) {
      case "encounter_welcome": {
        clearJoinTimer();
        heldState = msg.state as EncounterState;
        ourSlotId = msg.you.id; // the server-verified bound slot — see `classifyDecider`.
        // `ready` always carries the FULL snapshot, and that snapshot is the session's first
        // delta baseline — so the very first `applied`/`resolved` is already a real delta rather
        // than a redundant second copy of the board.
        emittedState = heldState;
        args.emit({ event: "ready", encounterId: msg.encounterId, you: msg.you, state: heldState });
        resolveReady();
        break;
      }
      case "encounter_reject": {
        // The join was refused (bad/absent token, malformed encounterId — `shared/src/index.ts`'s
        // `EncounterRejectMessage`) — the server names the reason before closing. Surface THAT
        // reason on `readyPromise`'s rejection; without this case the socket's own `onclose` fires
        // moments later and reports the generic "closed unexpectedly", discarding the real one.
        clearJoinTimer();
        rejectReady(new EncounterSessionError(`join to ${args.url} rejected by the server: ${msg.reason}`));
        break;
      }
      case "encounter_change": {
        heldState = msg.state as EncounterState;
        if (inflight) {
          if (Array.isArray(msg.events) && msg.events.length > 0) inflight.changeEvents.push(...msg.events);
          if (msg.resolution) {
            if (Array.isArray(msg.resolution.steps)) inflight.resolutionSteps.push(...(msg.resolution.steps as ResolvedStep[]));
            if (Array.isArray(msg.resolution.warnings)) inflight.warnings.push(...msg.resolution.warnings);
            if (Array.isArray(msg.resolution.promptIds)) inflight.resolutionPromptIds.push(...msg.resolution.promptIds);
          }
          armInflight();
        }
        // No op in flight: an unsolicited broadcast from another client — already folded into
        // `heldState` above; nothing else to do — see the file header on unsolicited frames.
        break;
      }
      case "encounter_prompt": {
        prompts.set(msg.prompt.promptId, msg.prompt);
        // A join-time re-offer (`EncounterPromptMessage.reoffer`) is never the op's own prompt.
        if (msg.reoffer !== true && inflight && promptBelongsTo(msg.prompt, inflight.sentIntent)) {
          inflight.prompt = msg.prompt;
          armInflight();
        } else {
          // Foreign: either no op is in flight at all, or one is but this prompt doesn't belong
          // to it (see {@link promptBelongsTo}) — either way it can't be anyone's terminal event.
          // Surface it with no `id` and leave it in the map for a later `answer` op. Crucially,
          // do NOT touch `inflight` here: an op that's still waiting on its OWN prompt must keep
          // waiting, not get swept up by someone else's.
          args.emit({ event: "prompt", prompt: msg.prompt, decider: classifyDecider(msg.prompt, ourSlotId) });
        }
        break;
      }
      case "encounter_command_rejected": {
        if (inflight) {
          inflight.rejection = { reason: msg.reason, category: msg.category };
          armInflight();
        }
        break;
      }
      case "undo_state": {
        const { type: _t, ...rest } = msg;
        heldUndoState = rest;
        if (!joinBurstSeen) {
          joinBurstSeen = true;
          break;
        }
        // Arms an undo/redo op (a no-op undo answers with nothing else), an intent op (the room
        // answers an empty referee plan with a lone `undo_state` — `encounterRoomCore.ts`'s
        // empty-entries guard), or re-arms a window the op's own answer already opened. Never
        // opens a `command` op's window: that lane has a real answer coming.
        if (inflight && (inflight.undoLane || inflight.sentIntent !== null || inflight.settleTimer !== null)) armInflight();
        break;
      }
      case "encounter_move_paused_event": {
        // Table-wide, no correlation id — always emitted as the bare `paused` push. See the file
        // header's "move-checkpoint halt contract" section for the ordering caveat.
        args.emit({ event: "paused", combatantId: msg.combatantId });
        // The one case it IS our answer: it names the mover of our own in-flight `request_move`.
        // When another slot decides the reaction, the room sends this socket no prompt at all, so
        // this frame is the room's whole answer and must settle the op (as `halted`) — otherwise
        // it hangs to the hard timeout. A prompt of ours landing in the same window still wins.
        // Any other pause frame (a bystander's move, the null clear) leaves `inflight` alone.
        const sent = inflight?.sentIntent;
        if (msg.reoffer !== true && inflight && sent?.type === "request_move" && msg.combatantId !== null && msg.combatantId === sent.combatantId) {
          inflight.halted = msg.combatantId;
          armInflight();
        }
        break;
      }
      default:
        break;
    }
  };

  // Start draining `args.ops` right away — decoupled from the join handshake below, so a slow
  // `encounter_welcome` never backpressures the caller's writer (stdin, in production). Nothing
  // is SENT to the authority until `readyPromise` resolves (below); lines just accumulate in the
  // queue until then.
  const queue = new AsyncQueue<string>();
  void (async () => {
    for await (const line of args.ops) queue.push(line);
    queue.end();
  })();

  // Wait for the join to be acknowledged before touching the op queue — every op needs the bound
  // actor/state the welcome establishes. Rejects (never resolves) if the socket dies first.
  await readyPromise;

  /** Validate + merge an `answer` op's option/direction into its held prompt, then re-submit. */
  async function processAnswer(op: Extract<DriveOp, { op: "answer" }>, stateMode: StateMode): Promise<void> {
    const hasOption = op.optionId !== undefined;
    const hasToward = op.toward !== undefined;
    if (hasOption === hasToward) {
      args.emit({
        event: "error",
        ...idField(op.id),
        message: `answer ${op.promptId}: must carry exactly one of optionId or toward`,
      });
      return;
    }
    const prompt = prompts.get(op.promptId);
    if (!prompt) {
      args.emit({ event: "error", ...idField(op.id), message: `answer: unknown promptId "${op.promptId}"` });
      return;
    }
    const merged = hasOption ? mergeChoice(prompt.intent, op.promptId, op.optionId as string) : mergeToward(prompt.intent, op.toward as WireCell);
    if (!merged.ok) {
      args.emit({ event: "error", ...idField(op.id), message: merged.error });
      return;
    }
    // Only remove the held prompt once we're actually re-submitting it — a rejected/unknown
    // answer leaves it in place so a corrected retry can still find it.
    prompts.delete(op.promptId);
    await runWireOp(op.id, { type: "encounter_intent", intent: merged.value }, stateMode);
  }

  /** Apply one parsed op. Returns `true` for `close` (the caller ends the loop). */
  async function processOp(op: DriveOp): Promise<boolean> {
    // A corpse answers nothing. This guard is FIRST, before the envelope is even validated,
    // because it applies to every op shape — and the two it matters most for are the two that
    // would otherwise succeed: `state` and `board` are served purely out of `heldState` and would
    // hand back a confidently-wrong picture of a board this session stopped tracking the moment
    // the socket died. A wire op would at least fail eventually (on the hard timeout), but as a
    // generic "the authority is slow", which is a lie about what happened.
    //
    // **To witness the red** (do this by hand, then revert; never commit it red): delete this whole
    // `if (dropped !== null) { … }` block. Both `backend/src/encounterDrive.integration.test.ts`
    // and `cli/src/encounterDrive.test.ts` then fail with `Received: undefined` — no refusal event
    // exists at all, because the `state` op came back as an ordinary `applied` carrying the stale
    // snapshot. Note the `closed` event still fires under that mutation: emitting the drop and
    // REFUSING after it are two independent halves, and only the refusal keeps a corpse from being
    // read.
    if (dropped !== null) {
      args.emit({
        event: "error",
        ...idField(op.id),
        message: `session closed — refusing "${op.op}" (${dropped.reason}). Reads would answer from a stale snapshot; restart \`lvtt encounter drive\` to reconnect.`,
      });
      // `close` is still honoured: a driving agent that reads `closed` and politely shuts the
      // session down should not have to also close stdin to get the process to end.
      return op.op === "close";
    }
    // Read the per-op `state` knob once, up front, so a typo is caught before anything is
    // sent to the authority rather than after (an op that reached the room and THEN reported a
    // malformed envelope would be the worst of both).
    const mode = resolveStateMode((op as { state?: unknown }).state);
    if (!mode.ok) {
      args.emit({ event: "error", ...idField(op.id), message: mode.error });
      return false;
    }
    switch (op.op) {
      case "state":
        // The dedicated full-snapshot read: ALWAYS full, and therefore always a baseline reset —
        // that is what makes it a reliable re-sync for a consumer applying deltas (file header,
        // "Design question 1", consequence 1). The envelope's own `state` field is ignored here.
        args.emit({ event: "applied", ...idField(op.id), ...statePayload("full"), events: [], undoState: heldUndoState });
        return false;
      case "board":
        // The cheap glance. Deliberately does NOT go through `statePayload` and therefore does
        // NOT advance the delta baseline — a rendered digest is lossy, so claiming the consumer is
        // caught up to `heldState` after one would silently drop everything it didn't carry from
        // the next delta. See the file header's "board digest" section for the full argument.
        args.emit({ event: "board", ...idField(op.id), board: renderEncounter(heldState as EncounterState) });
        return false;
      case "close":
        args.emit({ event: "applied", ...idField(op.id), ...statePayload(mode.value), events: [], undoState: heldUndoState });
        return true;
      case "undo":
        await runWireOp(op.id, { type: "encounter_undo" }, mode.value);
        return false;
      case "redo":
        await runWireOp(op.id, { type: "encounter_redo" }, mode.value);
        return false;
      case "command":
        await runWireOp(op.id, { type: "encounter_command", command: op.command, seq: ++seq }, mode.value);
        return false;
      case "intent":
        await runWireOp(op.id, { type: "encounter_intent", intent: op.intent }, mode.value);
        return false;
      case "answer":
        await processAnswer(op, mode.value);
        return false;
      default: {
        const neverOp: never = op;
        throw new Error(`unhandled drive op: ${JSON.stringify(neverOp)}`);
      }
    }
  }

  let done = false;
  while (!done) {
    const next = await queue.next();
    if (next.done) break;
    if (next.value.trim() === "") continue; // blank/whitespace-only line — silently skip, not a malformed op.
    const parsed = parseJson<DriveOp>(next.value);
    if (!parsed.ok) {
      args.emit({ event: "error", message: `malformed op line (not JSON): ${parsed.error}` });
      continue;
    }
    done = await processOp(parsed.value);
  }

  intentionalClose = true;
  try {
    ws.close();
  } catch {
    // ignore close errors — we're tearing down anyway
  }
  // The one channel that turns a mid-session drop into a non-zero exit. `null` here is the
  // clean end; anything else is the drop that already emitted a `closed` event above.
  return { dropped };
}
