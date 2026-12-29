/**
 * **The auto-activation DISPOSITION** — the encounter room's single decision point for an intent
 * whose source unit is not the active actor (`projects/pre-activation-affordances.md` D1/D2).
 *
 * Pure data + one pure function over `(state, intent, role, actorId)`, following the shape
 * `./encounterBespokeRouting.ts` and `./encounterGateLadder.ts` settle (`decisions/0159`): the
 * room keeps every `this` field and asks this module *what to do*; the applying — the folded
 * `activate_unit` through `applyHookedCommand`, the reject relay — stays room-side, where the
 * history and the sockets are.
 *
 * ## The problem it exists to close
 *
 * Before this, the RAW two-phase activation model was enforced for MOVEMENT and not for ACTIONS.
 * `checkBudget` (`packages/rules/src/encounter/economy/cost.ts`) opens with
 * `if (turn.phase !== "acting") return ok(undefined)`, and every referee action family computes
 * `const acting = turn.phase === "acting"` and goes inert when false — so with nobody activated,
 * a mech could Skirmish repeatedly, spend nothing, record no activation, and (worse) deal damage
 * **nobody could Brace against**, because `gatherReaction` short-circuits on the same condition.
 * The greyed-out client ability bar was the only wall. The rot-check in the tracker reproduced all
 * of that end-to-end against a real ws server.
 *
 * So the affordance and the fix are ONE mechanism: **a server-folded `activate_unit` is what makes
 * an off-activation action legal, and it is also what makes it cost something.** Once the fold has
 * landed, `turn.phase` is already `"acting"` when `checkBudget` runs and the idle bypass is simply
 * not on the path — which is why `checkBudget` itself is deliberately left exactly as it is (D2).
 *
 * ## The three arms, in D2's order
 *
 * | condition | disposition |
 * |---|---|
 * | the unit is `perUnitState === "ready"` ∧ the caller controls it | **activate**, then resolve |
 * | …or the caller is the GM and the intent carries `startTurn` (any unit, 2026-09-28) | **activate**, then resolve |
 * | the caller is **GM-attributed** | **pass** — wave through, unchanged |
 * | otherwise (player-attributed, unit not ready) | **reject** |
 *
 * The ladder is D2's, read top-down and literally. **The GM arm sits LAST**, as the documented
 * adjudication/setup escape in the `decisions/0042` two-tier idiom: a GM acting through a unit it
 * does not itself control, without `startTurn` (the CLI, the proofs), still waves
 * through unchanged, which is what keeps un-sequenced
 * authoring and mid-fight adjudication working. A GM acting through a unit assigned to its OWN
 * slot is not a special case — it takes the `ready ∧ controls` arm and activates, exactly like a
 * player, because that is a GM playing a unit rather than adjudicating one.
 *
 * **The measured fact that keeps a future reader from "fixing" this order** — and it is
 * counter-intuitive enough that it has already been got wrong once, in this file: the 33 committed
 * proof scripts that resolve attacks with nobody activated (`attack-encounter`, `npc-encounter`,
 * `los-attack`, …) stay green **not** because the GM arm is early, but because
 * {@link controlsCombatant} is *strict identity* — `controllerSlotId === actorId` (or a co-driver
 * entry). A GM does **not** control every unit; it controls the units assigned to its own slot,
 * and those scripts' attackers are not those. Measured 2026-08-28 under exactly this ordering: all
 * 33 scripts **33 pass / 0 fail**, scripts unmodified, and the full suite **9677 pass / 0 fail**.
 * If you are about to reorder these arms because "a GM controls everything", it doesn't.
 *
 * **The un-gated early pass is separate, and it is the arm that carries the safety property.** A
 * room constructed with **no `roleOf`** has `role === undefined` for every caller
 * (`encounterRoom.test.ts:228`), and that case returns `pass` at the very top, *above* the
 * `ready ∧ controls` arm — so every un-gated existing test and the whole `packages/ai` funnel fall
 * through unchanged. D2 describes that property as falling out of "treats every caller as GM", but
 * with the GM arm in its correct last position that would no longer be true: an un-gated caller
 * driving a unit it happens to control would fold an activation. The explicit early pass is what
 * makes the property hold, and it is why it is written as its own arm rather than folded into the
 * GM check.
 *
 * ## What is NEVER a fold trigger
 *
 * - **Reactions.** Every `cost.reaction` intent (Overwatch, a granted reaction attack, an authored
 *   `reaction`-activation system) is out-of-turn *by definition* and must never consume the unit's
 *   own activation. `checkBudget` already branches `cost.reaction` ahead of its actor check; this
 *   arm skips ahead of the whole disposition. **Not negotiable** (D5).
 * - **A held-action RELEASE** (`releasedBy` set). The preparer paid at `prepare`, on its own turn,
 *   and has since ended that turn — so it reads `"activated"`, not `"ready"`, and would meet the
 *   reject arm. A release is the one gameplay path where a player legitimately acts through a unit
 *   that has already taken its turn.
 * - **The unit that is already mid-turn.** Nothing to decide — it has an activation.
 * - **An intent with no source combatant** (`request_gm_damage` — `resolutionSource` honestly
 *   returns `""`). GM-only anyway.
 * - **`request_end_turn`** (`decisions/0164`). Ending a turn can never legitimately start one, so
 *   it is excluded before `intentCost` is ever called on it — `RequestEndTurn` has no `.action`
 *   field, and `intentCost`'s trailing `RequestActivate` cast throws on one (`gatherActions`'
 *   `bareGrantedId` dereferences `entityId` unconditionally). An off-activation `end_turn` intent
 *   instead falls through to `refereeEndTurn`'s own reducer-legality check, which rejects it with
 *   the same `plan.rejection` shape the raw `end_turn` COMMAND gets on the same unit.
 *
 * ## Where the preview comes in (D3/D4)
 *
 * `"activate"` does **not** mean "activate now". The room runs the whole gate ladder + referee
 * pass against {@link "@lancer-vtt/domain" previewActivation}'s hypothetical post-activation state
 * and commits the real `activate_unit` **only where the referee returned a real plan** — so an
 * out-of-range or LoS-blocked attack rejects without burning the unit's turn. See
 * `encounterRoomCore.ts`'s `applyRefereePlanEntries` for the commit point.
 */
import { controlsActivation, perUnitState, type EncounterState } from "@lancer-vtt/domain";
import { intentCost, type LoadedOverlay } from "@lancer-vtt/rules";
import { resolutionSource, type EncounterIntent } from "@lancer-vtt/shared";
import type { ActorRole } from "@lancer-vtt/domain";

/**
 * What the room should do with an off-activation intent.
 *  - `pass` — dispatch it unchanged (the GM carve-out, a reaction, a release, an already-acting
 *    unit, or a room with no roles wired).
 *  - `activate` — run the ladder against the preview and, on a real plan, fold `activate_unit`
 *    in front of the resolution. `combatantId` is the unit to activate.
 *  - `reject` — a player-attributed caller acting through a unit that is not `ready`. A logged
 *    no-op with `reason` relayed to the sender; no dice, no state change.
 */
export type ActivationDisposition =
  | { kind: "pass" }
  | { kind: "activate"; combatantId: string }
  | { kind: "reject"; reason: string };

const PASS: ActivationDisposition = { kind: "pass" };

/** See this module's header. Pure — the room calls it twice per dispatch (once to build the preview state, once at the commit point) and both calls must agree, which they do because nothing has been applied in between. */
export function activationDisposition(args: {
  state: EncounterState;
  intent: EncounterIntent;
  /** The attributed caller's slot role, or `undefined` for an un-gated room (⇒ treated as GM). */
  role: ActorRole;
  /** The attributed caller's slot id — the one the ownership gate already keyed on. */
  actorId: string;
  overlay: LoadedOverlay;
}): ActivationDisposition {
  const { state, intent, role, actorId, overlay } = args;
  // The un-gated early pass, above everything — see the header. A room with no `roleOf` wired is
  // the direct-construction tier (unit tests, `packages/ai`), which has no roles to reason about
  // and must fall through untouched. This is NOT the GM arm; that one is last, where D2 puts it.
  if (role === undefined) return PASS;
  const source = resolutionSource(intent);
  if (source === "") return PASS; // no source combatant (`request_gm_damage`) — GM-only anyway
  const turn = state.activation.turn;
  if (turn.phase === "acting" && turn.actor === source) return PASS; // already mid-turn
  // A held-action release is the preparer resolving what it already paid for, out of turn and on
  // purpose — it must not be re-priced as a fresh activation, and its unit reads `"activated"`.
  if ("releasedBy" in intent && intent.releasedBy !== undefined) return PASS;
  // `request_end_turn` is never a fold trigger either (`decisions/0164`), and it must be excluded
  // HERE — before `intentCost` runs — not merely at the `ready` arm below. Ending a turn can never
  // legitimately START one, so there is no activation to fold; and unlike every other
  // activation-shaped intent, `RequestEndTurn` carries no `.action` to price. `intentCost`'s
  // trailing `RequestActivate` cast would read `act.action` as `undefined` and call
  // `gatherActions({ entityId: undefined, ... })`, whose `bareGrantedId` dereferences it
  // unconditionally (`id.lastIndexOf`) and throws a bare `TypeError` — for ANY off-activation
  // `request_end_turn`, not just one that would go on to fold: a caller's own `ready` unit ending
  // its turn before being activated, or a GM ending a `ready` NPC's turn, hit this identically,
  // since the throw fires before the `ready ∧ controls` check below is ever reached. That throw
  // escapes `handle` uncaught — the same failure class as an unhandled `NeedsDecisionSignal`
  // (`decisions/0164`'s R3): no rejection frame, the sender's `end_turn` silently never lands.
  // Verified before this line existed, pinned after: `backend/src/endTurnIntentParity.integration.test.ts`.
  if (intent.type === "request_end_turn") return PASS;
  // A GM override (`gm_force`, `decisions/0209`) never starts or folds an activation: it acts
  // past the turn order, and its spend policy reads the turn as it stands.
  if (intent.type === "gm_force") return PASS;
  // Reactions are never a fold trigger (D5). `request_move` is never a reaction and is the one
  // intent shape `intentCost`'s trailing `RequestActivate` cast does not describe, so it is
  // short-circuited rather than priced.
  if (intent.type !== "request_move" && intentCost(intent, overlay, state).reaction) return PASS;
  // The `"ready"` arm mirrors `activate_unit`'s own legality exactly (nobody mid-turn ∧ on the
  // active side ∧ able ∧ un-acted ∧ an actor), which is what lets the room decide here without
  // re-deriving the reducer's wall. Two consequences worth knowing: "someone else is mid-turn" is
  // already `on_deck`, so the reject arm covers it with no separate check; and a non-actor
  // (object/deployable/**drone**) has no entry at all, so a player-owned drone pressing the
  // generic inspector's un-gated action buttons meets the reject arm like any other caller.
  const ready = perUnitState(state)[source] === "ready";
  // The GM starts a ready unit's turn only when the intent asks (`startTurn`, `token-command-menu` 2c
  // option B): the browser's GM gestures set it, the CLI never does, so GM adjudication keeps waving
  // through below. With it, any GM action or move starts the turn of any ready unit, a PC's included
  // (developer, 2026-09-28; undo reverts an accidental start).
  if (ready && controlsActivation(state.combatants[source], actorId, role === "gm" && intent.startTurn === true)) {
    return { kind: "activate", combatantId: source };
  }
  // The GM carve-out, LAST, per D2's ladder: a GM acting through a unit it does not itself control
  // is adjudicating or authoring, and waves through unchanged. See the header for why this being
  // last does not cost the 33 proof scripts — `controlsCombatant` is strict identity.
  if (role === "gm") return PASS;
  return {
    kind: "reject",
    reason: `${source} cannot act right now — it is not this side's turn, or it has already taken its turn (activate it first, or wait for its side)`,
  };
}
