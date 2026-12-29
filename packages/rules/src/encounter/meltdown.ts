/**
 * **Reactor meltdown**: the per-turn countdown *tick*, the **detonation-due check**, the
 * **meltdown blast**, and the voluntary **Self-Destruct arm** — all riding the turn-boundary
 * rules (`turn_started`/`turn_ended`, `referee/refereeCommand.ts`). The countdown itself is a `meltdown_countdown` resource,
 * set either by an Overheating table row or by a voluntary Self-Destruct.
 *
 * **The two turn boundaries are DIFFERENT, and both are load-bearing**: the rulebook says
 * "update the countdown at the start of your turn," but detonation is checked at the **end** of
 * the turn the countdown reaches 0 on ("the reactor goes critical at the end of your next
 * turn"). Wiring both to turn-start is RAW-wrong by half a turn.
 *
 *   - {@link resolveMeltdownTick} — at the **start of the melting-down mech's turn**
 *     (`applyActivation`'s hand-chain), the countdown decrements by 1. A pure
 *     `resource_delta` resolution (no dice) — recorded, undoable, replayable. A combatant
 *     with no countdown is a no-op (`null`).
 *   - {@link meltdownDue} — a pure, dice-free **predicate**: is `combatantId`'s countdown
 *     PRESENT and exactly **0** (armed/ticked to zero, not merely absent/never-armed) and is
 *     the combatant not already destroyed? The room's `applyEndTurn` hand-chain calls this
 *     for the just-ended combatant, **after** the tick above may have run at this same
 *     activation's start — so a countdown that reaches 0 on activation survives that turn's
 *     rest and detonates only when the turn actually ENDS (RAW-exact "at the end of your
 *     next turn" for a countdown armed at 1).
 *   - {@link resolveMeltdownBlast} — when {@link meltdownDue}, the mech suffers a reactor
 *     meltdown: it is **destroyed** (vaporized; any pilot inside dies), the countdown
 *     clears, and **every other combatant within a BURST 2 area** (footprint-to-footprint
 *     min `@lancer-vtt/space` distance ≤ 2) must pass an **AGILITY save** or take **4d6
 *     explosive** damage — **half on a successful save** (rulebook "OVERHEATING AND STRESS"
 *     / the reactor-meltdown box, values verified against the core book p. 81 and
 *     COMP/CON's CombatController). Each affected target's save + damage is a recorded
 *     `save` + `hp_delta`, cascading through the structure tables via the caller's cascade.
 *   - {@link selfDestructSteps} — the voluntary **Self-Destruct** quick action
 *     (Core p.71-72): a single `resource_set meltdown_countdown = at` (`at` ∈ 1..3, the
 *     RAW "your choice" of next-turn vs. within-two-rounds). Rides the SAME tick/detonate
 *     machinery above — arming is just seeding the countdown a stress-table Overheating
 *     roll would otherwise seed. Re-issuing re-arms (overwrites, doesn't stack).
 *
 * **The blast's save DC** is a rules-interpretation call: the rulebook lists "an agility
 * save" with no explicit DC for an *environmental* reactor blast (there is no attacking
 * mech to read a `saveTarget` from). We use the Lancer base save DC **10** (the floor for a
 * save with no modifying source).
 */

import type { Combatant, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { applyResolved, saveBonusFor } from "@lancer-vtt/domain";
import { MELTDOWN_RESOURCE } from "./tables";
import type { DiceSource } from "../dice";
import { rollSelfCheck, selfCheckContext } from "./selfCheck";
import { combatantRange } from "./effects/spatialAnswerer";
import type { DamageReport } from "./resolve/types";
import type { LoadedOverlay } from "./effects/loader";
import { dealDamagePacket } from "./resolve/damagePacket";
import { saveVerdictText } from "./narrate/verdict";
import { interceptNonAttackDamage, liveCombatant, type NonAttackReactionSpend } from "./nonAttackIntercept";
import { reactionUsesNow } from "./events/gameEvents";
import type { EventLoop } from "./events/loop";

/** The meltdown blast's area (BURST 2 — footprint distance ≤ this triggers the save). */
export const MELTDOWN_BLAST_RANGE = 2;

/** The meltdown blast's damage dice (4d6 explosive). */
export const MELTDOWN_BLAST_DICE = 4;

/** The meltdown blast's AGILITY save DC (rules-interpretation: Lancer base save floor — see file header). */
export const MELTDOWN_SAVE_DC = 10;

/** The result of a meltdown turn-start resolution. */
export type MeltdownResult = {
  /** The grounded + witness steps to apply (an `apply_resolved`). */
  steps: ResolvedStep[];
  /** Advisory notes (countdown ticked to N; blast destroyed the mech / hit M targets). */
  warnings: string[];
  /** True iff this resolution destroyed the melting-down mech (the blast fired). */
  detonated: boolean;
  /**
   * Every blast target that took the 4d6 (a passed save still takes half), in sweep order — the
   * emitter's report the referee hands to `fireDamageTakenInto` (`decisions/0175`). Never the
   * melting-down mech itself: it is vaporized, not damaged. Absent when nothing was hit. Meltdown
   * damage takes no armor or Resistance here, so `final` is the (save-halved) blast.
   */
  damaged?: DamageReport[];
  /** Reactions an Intercede on this blast spent (`nonAttackIntercept.ts`), for the caller's `spend_reaction` commands. */
  reactionSpentBy?: NonAttackReactionSpend[];
}

/**
 * Resolve the **meltdown countdown tick** for `combatantId` at the start of its turn.
 * If the combatant carries a `meltdown_countdown > 0`, decrement it by 1
 * (a recorded `resource_delta -1`). Returns `null` when there is no countdown (nothing to
 * tick). Does **not** fire the blast — the room checks {@link meltdownDue} at the END of
 * THIS SAME turn and only then resolves
 * {@link resolveMeltdownBlast}, kept a separate recorded resolution so the tick and the
 * detonation are distinct, each undoable on its own.
 */
export function resolveMeltdownTick(state: EncounterState, combatantId: string): MeltdownResult | null {
  const c = state.combatants[combatantId];
  if (!c) return null;
  const countdown = c.current.resources?.[MELTDOWN_RESOURCE] ?? 0;
  if (countdown <= 0) return null;
  const next = countdown - 1;
  const steps: ResolvedStep[] = [
    { op: "resource_delta", target: combatantId, key: MELTDOWN_RESOURCE, delta: -1 },
  ];
  const warnings = [
    next === 0
      ? `${c.name}: reactor meltdown countdown reached 0 — the reactor goes critical at the end of this turn.`
      : `${c.name}: reactor meltdown countdown ticked to ${next} turn${next === 1 ? "" : "s"}.`,
  ];
  return { steps, warnings, detonated: false };
}

/**
 * Is `combatantId`'s reactor meltdown **due to detonate** — the END-of-turn check, never the
 * start-of-turn one? True iff the countdown resource is **present** and reads exactly
 * **0**, AND the combatant is not already destroyed.
 *
 * The presence check is load-bearing, not cosmetic: reading an absent resource as `0` (the
 * way {@link resolveMeltdownTick} and every other resource read in this file do) would
 * misfire a detonation on the end-of-turn of EVERY combatant that has never carried a
 * countdown at all — `resources?.[key] ?? 0` collapses "never armed" and "ticked to zero"
 * into the same value, and only the latter should detonate. The already-destroyed guard
 * stops a second, spurious detonation: {@link resolveMeltdownBlast} itself sets the
 * countdown to a literal `0` when it fires (clearing it), so a destroyed mech's countdown
 * reads exactly 0 forever after — without the guard, its NEXT end-of-turn (if one somehow
 * still fires for a destroyed combatant) would satisfy the bare "present and 0" test again.
 */
export function meltdownDue(state: EncounterState, combatantId: string): boolean {
  const c = state.combatants[combatantId];
  if (!c) return false;
  if (c.statuses.some((s) => s.name === "Destroyed")) return false;
  const countdown = c.current.resources?.[MELTDOWN_RESOURCE];
  return countdown === 0;
}

/**
 * Compute the recorded {@link ResolvedStep} for a **Self-Destruct** arm/re-arm
 * (Core Book pp.71-72) — a single
 * `resource_set meltdown_countdown = at`. `at` is the RAW "your choice" of detonation
 * timing (1..3 turns — validated by the caller's legality gate, `checkSelfDestructLegality`
 * in `./economy`; this builder trusts it). Always returns one step (re-issuing on an
 * already-armed mech overwrites the countdown — re-arming, never stacking); `prev` captures
 * the countdown before the arm (0 if never armed) so undo restores it exactly. An unknown
 * actor is a no-op (empty array), mirroring {@link "./shutdown".bootUpSteps}'s shape.
 */
export function selfDestructSteps(state: EncounterState, actor: string, at: number): ResolvedStep[] {
  const c = state.combatants[actor];
  if (!c) return [];
  const prev = c.current.resources?.[MELTDOWN_RESOURCE] ?? 0;
  return [{ op: "resource_set", target: c.id, key: MELTDOWN_RESOURCE, val: at, prev }];
}

/**
 * {@link resolveMeltdownBlast}'s args — an object rather than positional (`max-params-3`,
 * `.oxlintrc.json`) once `choices`/`interactive` joined `state`/`combatantId`/`dice` in
 * `silent-equipment-autopick` Phase 4, matching the shape every other hazard cascade caller
 * (`resolveDangerousTerrainCheck`/`resolveMineDetonation`/`bulldozeSweep`) already uses.
 */
export type ResolveMeltdownBlastArgs = {
  state: EncounterState;
  combatantId: string;
  dice: DiceSource;
  /** Threaded to every target's `resolveDamageCascade` — see {@link "./tables".ResolveDamageCascadeArgs}. */
  choices?: Record<string, string>;
  /** Threaded to every target's `resolveDamageCascade` — see {@link "./tables".ResolveDamageCascadeArgs}. */
  interactive?: boolean;
  /** The overlay each target's Immunity, Resistance and Shredded are folded from (`effects/nonAttackResistance.ts`). Omitted → `SEED_OVERLAY`. */
  overlay?: LoadedOverlay;
  /** The intent's event loop: each target's save, damage packet and cascade raise into it. Absent, they land with no event. */
  loop?: EventLoop;
};

/**
 * Resolve the **reactor meltdown blast** for `combatantId` — fired when
 * {@link meltdownDue} (at the melting-down mech's turn **end**, not its turn
 * start). The melting-down mech is **destroyed** and its countdown
 * cleared; **every other combatant** within {@link MELTDOWN_BLAST_RANGE} (BURST 2,
 * footprint-to-footprint) rolls an **AGILITY save** (DC {@link MELTDOWN_SAVE_DC}) and
 * takes **4d6 explosive** on a fail / **half** (rounded up) on a pass. Each target's
 * damage cascades through the structure tables (a hit that drops a target to 0 HP rolls on
 * the Structure table) via {@link resolveDamageCascade}. Draw-and-record: every die +
 * outcome is a recorded step.
 *
 * Returns `detonated: true`. A mech with no map position (`pos == null`) can't measure an
 * area, so the blast destroys only the melting-down mech and warns that no targets could be
 * computed (the GM adjudicates an off-map blast).
 */
export function resolveMeltdownBlast(args: ResolveMeltdownBlastArgs): MeltdownResult {
  const { state, combatantId, dice, choices, interactive, overlay, loop } = args;
  const mech = state.combatants[combatantId];
  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];

  // Clear the countdown and destroy the melting-down mech (vaporized — pilot dies).
  const countdown = mech?.current.resources?.[MELTDOWN_RESOURCE] ?? 0;
  steps.push({ op: "resource_set", target: combatantId, key: MELTDOWN_RESOURCE, val: 0, prev: countdown });
  // `vaporized: true` is RAW-distinct from
  // an ordinary destroy (Core p.81 "the wreck is annihilated") — the destroy handler stamps a
  // second `"Vaporized"` status beside `"Destroyed"`, and the wreck-spawn post-resolution
  // observer skips a vaporized destroy (no wreck for an annihilated mech).
  steps.push({ op: "destroy", target: combatantId, destroyed: true, vaporized: true });
  warnings.push(`${mech?.name ?? combatantId}: REACTOR MELTDOWN — the mech is vaporized (any pilot inside dies).`);

  if (!mech || !mech.pos) {
    warnings.push(`Meltdown blast: ${combatantId} is not placed on the map — no BURST 2 targets computed (GM adjudicates).`);
    return { steps, warnings, detonated: true };
  }

  // Every OTHER combatant within BURST 2 must make an AGILITY save or take 4d6 explosive
  // (half on a save). Already-destroyed combatants are skipped (a wreck takes no save).
  // Deterministic id order, mirroring `resolveMineDetonation`'s and `bulldozeSweep`'s own sorted
  // sweeps, so a replay reproduces the per-target dice draws in the same sequence. Every target
  // draws a save + 4d6 + a structure cascade off the ONE shared source, so the iteration order
  // decides who gets which draws — and `Object.keys` insertion order is not a semantic property
  // of the state (a state rebuilt from a different command history carries the same combatants in
  // a different order). Sorting is what makes the sweep a function of the game state alone.
  const damaged: DamageReport[] = [];
  const spent: NonAttackReactionSpend[] = [];
  const selfCheck = selfCheckContext(state, overlay, { loop });
  const blastStart = steps.length;
  for (const id of Object.keys(state.combatants).sort()) {
    if (id === combatantId) continue;
    // A protector who took an earlier target's share takes its own from its current HP.
    const target = spent.length > 0 ? liveCombatant(state, steps, id) : state.combatants[id]!;
    if (target.statuses.some((s) => s.name === "Destroyed")) continue;
    const range = combatantRange(state, combatantId, id);
    if (range === null || range > MELTDOWN_BLAST_RANGE) continue;
    // The target's AGILITY save, folding its own save/check modifiers (Power Up, Bonded, Ace
    // while Flying; Stunned auto-fails it).
    const check = rollSelfCheck({ ctx: selfCheck, dice, combatant: target, against: "agility", bonus: saveBonusFor(target, "agility"), dc: MELTDOWN_SAVE_DC, roll: "save" });
    steps.push(...check.steps);
    warnings.push(...check.warnings);
    const save = check.save;

    let total = 0;
    const faces: number[] = [];
    for (let i = 0; i < MELTDOWN_BLAST_DICE; i++) {
      const f = dice.roll(6);
      faces.push(f);
      total += f;
    }
    // Half on a successful save (rounded up — Lancer golden rule II), full on a fail; then the
    // target's Armor and Resistance mitigate what is left, as at every other non-attack site
    // (`effects/nonAttackResistance.ts`). The melting-down mech is the blast's source, so an
    // attacker-relative grant (Point-Defense Shield) folds against it; the blast is not an
    // attack, so an attack-gated one (Siege Armor) does not. A damage-Immune target (RAW p.68)
    // takes nothing and is still reported.
    const preMitigation = save.result === "pass" ? Math.ceil(total / 2) : total;
    // Intercede (`nonAttackIntercept.ts`): a protector may take this target's share instead,
    // measured from the exploding mech.
    const intercept = interceptNonAttackDamage({ state, target, source: { combatant: combatantId }, emitter: `meltdown.${combatantId}`, amount: preMitigation, dtype: "explosive", choices, interactive, dice, overlay, spentReactions: new Set(spent.map((s) => s.combatantId)) });
    let takerId = target.id;
    if (intercept) {
      spent.push(intercept.spend);
      steps.push(...intercept.steps);
      warnings.push(...intercept.warnings);
      takerId = intercept.protectorId;
    }
    // The damage packet (`resolve/damagePacket.ts`) lands on the state the blast's earlier targets
    // left. The melting-down mech's own destroy is not folded in: it is still the blast's source.
    const landed = dealDamagePacket({
      packet: { kind: "damage_packet", source: combatantId, target: takerId, instances: [{ dtype: "explosive", amount: preMitigation, dice: faces, sides: 6, bonus: 0 }], fromAttack: false, ap: false },
      state: steps.length > blastStart ? applyResolved(state, steps.slice(blastStart)) : state,
      dice,
      overlay,
      choices,
      interactive,
      selfCheck,
      loop,
    });
    const witness = landed.instances[0]!.witness;
    const immune = witness.immune === true;
    const dealt = landed.report.final;
    damaged.push(landed.report);
    steps.push(...landed.steps);
    warnings.push(...landed.warnings);
    warnings.push(
      `Meltdown blast → ${target.name}: AGILITY save ${saveVerdictText(save)} (${save.result}); ` +
        `4d6 explosive [${faces.join(",")}]=${total}${save.result === "pass" ? ` halved → ${preMitigation}` : ""}` +
        `${immune ? "" : `${witness.armor > 0 ? ` − ${witness.armor} armor` : ""}${witness.resisted ? " (resisted, halved)" : ""} → ${dealt}`}.`,
    );
  }
  if (damaged.length === 0) {
    warnings.push(`Meltdown blast: no combatants within BURST ${MELTDOWN_BLAST_RANGE} of ${mech.name}.`);
  }

  return { steps, warnings, detonated: true, ...(damaged.length > 0 ? { damaged } : {}), ...(spent.length > 0 ? { reactionSpentBy: reactionUsesNow(spent)! } : {}) };
}
