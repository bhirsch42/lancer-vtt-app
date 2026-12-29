/**
 * **The duration predicate** — what a `StatusInstance.expiry` (or `AreaEffect.expiry`) descriptor
 * means at a lifecycle event. The descriptor *is* the state; there is no separate timer queue and no
 * sweep (the file keeps its old name; the bus it named is gone). Each
 * status and area carries a cleanup listener that matches with {@link expiresAt}
 * (`cleanupListeners.ts`, `event-engine-lifecycle` D5); the referee lands the eager-logged
 * `status_remove`/`area_remove` steps, so a status wearing off is a real, undoable, replayable step
 * in the log, never a silent evaporation.
 *
 * **`StatusExpiry` is matcher-shaped, not a flat string enum** (`{ kind: "turn"; edge; who }`,
 * plus `{kind:"save_ends"|"end_of_round"|"until_removed"|"scene"}`). That shape is what fixes
 * the **first-turn punt**: a `turn`-kind expiry applied DURING its own carrier's/source's
 * already-active turn would otherwise expire at that SAME turn's end — one turn early — because
 * nothing recorded *which* turn the instance was applied on, only *whose* turn to key off.
 * `ActivationState.turnOrdinal` (a monotonic per-turn counter) is stamped onto the carrier at
 * creation ({@link import("@lancer-vtt/domain").StatusInstance.appliedTurn}
 * / {@link import("@lancer-vtt/domain").AreaEffect.appliedTurn}) and compared against the
 * firing {@link LifecycleEvent}'s own `turnOrdinal` below — the ONE turn_end/turn_start whose
 * ordinal coincides with the stamp is skipped, every other matching occurrence fires.
 *
 * **The expiry semantics, keyed to lifecycle events:**
 *   - `{kind:"turn", edge:"end", who:"target"}` — removed when the **carrier's** turn ends,
 *     genuinely next (Concussion Missiles' Impaired: applied during the attacker's turn, it
 *     bites the carrier's *next* attack, then wears off at the end of the carrier's next turn).
 *   - `{kind:"turn", edge:"end", who:"source"}` — removed when the **source's** turn ends,
 *     genuinely next (a self-cast buff/cloud wearing off at the caster's own next turn end).
 *   - `{kind:"turn", edge:"start", who:"source"}` — removed when the **source's** turn STARTS,
 *     genuinely next (Type-3 Projected Shield's "until the start of your next turn").
 *   - `{kind:"turn", edge:"start", who:"target"}` — removed at the start of the **carrier's**
 *     next turn, genuinely next.
 *   - `{kind:"end_of_round"}` — removed when the round ends.
 *   - `{kind:"scene"}` — removed only at scene end (encounter complete).
 *   - `{kind:"movement"}` — removed when the **carrier's** movement ends (`movement_end`, matched at
 *     `movement_ended`, which the one move chain raises once a whole movement lands, a resolution's
 *     walk included), or at the end of any turn of the carrier's
 *     if no movement came. Never the applied-turn skip: it is a same-turn duration.
 *   - `{kind:"this_turn"}` — removed when the turn it was applied in ends (`turn_end` with
 *     `turnOrdinal === appliedTurn`, whoever's turn it is), or at round end. Deliberately the
 *     applied turn, not skipped: Chain Axe's "until the end of the current turn".
 *   - `{kind:"until_removed"}` — never auto-removed (the manual-tier default).
 *   - `{kind:"save_ends"}` — the *re-save* rolls a save at the carrier's turn start, removing
 *     the status on a pass. **Not here**: a re-save rolls dice. Its listener is
 *     `cleanupListeners.ts`'s `saveEndsCleanups`, and `../saves.ts`'s `resolveSaveEnds` rolls it.
 *     This predicate deliberately **skips** `save_ends` — such a status never expires on a plain
 *     lifecycle event, only on a passed re-save.
 *
 * **Event expiry is not here.** `StatusInstance.endsOn` (`{ on: "damage" }`, `{ on: "move" }`,
 * D8) ends a status on an event rather than a lifecycle edge, beside its `expiry`: Active
 * Camouflage's "until you take damage, or until the end of your next turn". `cleanupListeners.ts`'s
 * `eventEndSteps` reads it.
 *
 * **Expiry-timer suspend** (`pause_status_expiry` — ms_stay_of_execution's "any active effects
 * on your target are frozen in time"): a
 * `StatusInstance.suspended: true` instance never matches — `expiresAt` returns
 * `false` unconditionally for it, before any of the per-`expiry` matching above even runs,
 * regardless of which lifecycle event fires. The descriptor (`expiry`/`source`/`appliedTurn`)
 * stays the single source of truth for *which* event matters; `suspended` only gates *whether*
 * that event is honored right now. Un-suspending resumes ordinary matching with no elapsed-time
 * bookkeeping — the instance simply expires the next time its normal event fires, as if the
 * freeze had never happened (no missed-event catch-up).
 *
 * **A source-turn expiry dies with its source.** A `{kind:"turn", who:"source"}` instance
 * keyed to a source that is Destroyed or no longer in the encounter would otherwise wait for a
 * turn that never comes and last to scene end (Crush Targeting, Goliath p.300: "+3 difficulty …
 * until the start of the Goliath's next turn"). Ruling: it ends the moment the source is
 * destroyed or removed: the `source_gone` event, which the referee raises after every destroy
 * (`spawnDestructionConsequences`), after `remove_combatant`, and when a GM marks a unit Destroyed
 * by hand (`referee/durationCleanup.ts`'s `sourceGoneInto`). A status its own carrier sourced is
 * left alone (the carrier is the one gone). Only
 * `who:"source"` turn expiries are affected: `who:"target"`, `until_removed`, `save_ends`,
 * `end_of_round` and `scene` never key to the source's turn, so they survive it.
 */

import type { StatusExpiry } from "@lancer-vtt/domain";

/**
 * The lifecycle moment a cleanup listener matches against. `turn_end`/`turn_start` carry the
 * firing turn's own {@link import("@lancer-vtt/domain").ActivationState.turnOrdinal} — the SAME
 * value that was live when that turn began (nothing bumps `turnOrdinal` mid-turn), so
 * `expiresAt` can tell "this is the exact
 * turn the instance was applied on" apart from "a later turn of the same combatant" with a
 * single scalar comparison against the carrier's stamped `appliedTurn`.
 */
export type LifecycleEvent =
  | { kind: "turn_end"; combatant: string; turnOrdinal: number }
  | { kind: "turn_start"; combatant: string; turnOrdinal: number }
  | { kind: "movement_end"; combatant: string }
  | { kind: "round_end" }
  | { kind: "scene_end" }
  /** `combatant` was destroyed or left the encounter: its source-turn expiries can never come (`event-engine-lifecycle` 3.4). */
  | { kind: "source_gone"; combatant: string };

/**
 * Whether a `turn`/`end_of_round`/etc descriptor expires at this lifecycle event — the one
 * predicate every cleanup listener matches with (`cleanupListeners.ts`: statuses, keyed by
 * `carrierId`; areas, which have no carrier — always `undefined`).
 */
type ExpiresAtArgs = {
  /**
   * The id a `who:"target"` `turn` expiry matches against — a status's carrying combatant.
   * `undefined` for callers with no carrier concept (areas), which makes `who:"target"` inert
   * for them rather than needing its own branch.
   */
  carrierId: string | undefined;
  expiry: StatusExpiry;
  source: string | undefined;
  /** The id a `who:"partner"` `turn` expiry matches against; `undefined` for an area. */
  partner: string | undefined;
  /**
   * The carrier's stamped application turn ({@link
   * import("@lancer-vtt/domain").StatusInstance.appliedTurn} /
   * {@link import("@lancer-vtt/domain").AreaEffect.appliedTurn}). Only read when
   * `expiry.kind === "turn"`: the ONE `turn_end`/`turn_start` event whose own `turnOrdinal`
   * equals this value is the exact turn the instance was applied on and is skipped (the
   * first-turn punt fix) — every other matching occurrence fires normally. `undefined` (a
   * `turn`-kind instance that was never stamped) never equals a real event `turnOrdinal`, so it
   * behaves as "not yet applied this turn" and matches on the very first occurrence — a safe
   * default for unstamped data.
   */
  appliedTurn: number | undefined;
  /**
   * The instance's {@link import("@lancer-vtt/domain").StatusInstance.suspended} flag
   * (`pause_status_expiry`). A suspended instance NEVER
   * expires, regardless of which lifecycle event fires or what its `expiry` descriptor
   * says — the freeze takes priority over every other case below. Un-suspending later
   * resumes ordinary matching: the instance expires the next time its normal event
   * fires, exactly as if the freeze had never happened (no missed-event catch-up, no
   * elapsed-time bookkeeping — the descriptor stays the single source of truth for
   * *which* event matters, this flag only gates *whether* that event is honored right now).
   * Areas have no such flag today — callers with no concept of it pass `undefined`, which
   * this predicate treats as "not suspended."
   */
  suspended: boolean | undefined;
  event: LifecycleEvent;
};

export function expiresAt(args: ExpiresAtArgs): boolean {
  const { carrierId, expiry, source, partner, appliedTurn, suspended, event } = args;
  if (suspended) return false; // frozen in time — never expires while paused.
  switch (expiry.kind) {
    case "save_ends":
    case "until_removed":
    case "while_status": // ended by the referee's status-tie sweep, never by a lifecycle event
      return false; // never a plain-lifecycle-event expiry (save_ends re-saves on ../saves.ts's own rail).
    case "end_of_round":
      return event.kind === "round_end" || event.kind === "scene_end";
    case "scene":
      return event.kind === "scene_end";
    case "this_turn":
      // The turn in progress at application carries the stamped ordinal; its end is the one
      // `turn_end` that matches. Round end is the backstop for a turn that never closes.
      return event.kind === "scene_end" || event.kind === "round_end" || (event.kind === "turn_end" && event.turnOrdinal === appliedTurn);
    case "movement":
      if (event.kind === "scene_end") return true;
      return (event.kind === "movement_end" || event.kind === "turn_end") && carrierId !== undefined && event.combatant === carrierId;
    case "turn": {
      // Scene end is a catch-all cleanup for every turn-keyed expiry, regardless of whose
      // turn it is or when it was applied.
      if (event.kind === "scene_end") return true;
      // A source that is gone never takes that turn: the expiry ends with it. A status its own
      // carrier sourced is left alone (the carrier is the one gone).
      if (event.kind === "source_gone") return expiry.who === "source" && source === event.combatant && source !== carrierId;
      const partyId = expiry.who === "target" ? carrierId : expiry.who === "partner" ? partner : source;
      if (partyId === undefined) return false;
      if (event.kind === "turn_end" && expiry.edge === "end") {
        // The first-turn punt fix: skip the exact turn this was applied on.
        return event.combatant === partyId && event.turnOrdinal !== appliedTurn;
      }
      if (event.kind === "turn_start" && expiry.edge === "start") {
        return event.combatant === partyId && event.turnOrdinal !== appliedTurn;
      }
      return false;
    }
  }
}
