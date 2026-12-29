/**
 * The dangerous-terrain ENGINEERING check, capped at one per round per combatant.
 */

import type { ApplyResolvedCommand, EncounterState, ResolvedStep, ResourceSetStep } from "@lancer-vtt/domain";
import { applyResolved, cellDangerous, cellHazard, saveBonusFor, worldFor } from "@lancer-vtt/domain";
import { rollSelfCheck, selfCheckContext } from "../selfCheck";
import { nonAttackImmune, nonAttackImmuneWarning } from "../effects/nonAttackResistance";
import type { LoadedOverlay } from "../effects/loader";
import { dealDamagePacket } from "./damagePacket";
import { requireCombatant } from "./targeting";
import type { InputSource, Resolved } from "./types";
import { saveVerdictText } from "../narrate/verdict";
import { interceptNonAttackDamage, type NonAttackIntercept } from "../nonAttackIntercept";
import { reactionUsesNow } from "../events/gameEvents";

// ── dangerous terrain (`dangerous-terrain`, Core p.62: faithful ENGINEERING check) ─

/**
 * The DC of the dangerous-terrain ENGINEERING check (Core p.62 gives no explicit
 * number; the same base save floor **10** {@link BURN_SAVE_DC}/{@link SAVE_ENDS_DC}
 * use — consistent with the effects engine's `defaultSaveDc` fallback).
 */
export const DANGEROUS_TERRAIN_DC = 10;

/** The flat damage a failed dangerous-terrain check deals, before mitigation (Core p.62). */
export const DANGEROUS_TERRAIN_DAMAGE = 5;

/**
 * The **resource key** the round-scoped once-per-round cap rides (`resource_set`,
 * `@lancer-vtt/domain`'s per-combatant `current.resources`). The stored value is the
 * **round number** the combatant last resolved a dangerous-terrain check on — not a
 * boolean — so the cap self-resets every round with no separate reset step or
 * `endRound` wiring: "already checked this round" is just `stored === state.activation.round`.
 */
export const DANGEROUS_TERRAIN_RESOURCE_KEY = "dangerous_terrain_round";

/**
 * Resolve a combatant's **dangerous-terrain check** (`dangerous-terrain`, Core
 * p.62 — "DANGEROUS TERRAIN"), or `null` when nothing is owed: the combatant isn't
 * placed, its cell isn't dangerous, or it already resolved a check this round (the
 * once-per-round cap). The room calls this from **two** trigger points — after a
 * resolved `move_token` lands the mover on a dangerous cell (first entry), and at
 * the end of a turn spent standing in one — and either can be the one that "wins"
 * the round's single check; whichever fires first marks the round consumed.
 *
 * **Follows {@link resolveBurnTick}'s template**: an ENGINEERING check
 * (`d20 + ENGINEERING` plus the roller's folded save/check accuracy vs {@link DANGEROUS_TERRAIN_DC}, recorded as a `save` step),
 * dice drawn through the injected `input.dice` (the authority draws, everyone else
 * replays the recorded outcome). Unlike burn, the damage is **typed and mitigated**
 * (Core p.62 gives no armor exemption, so it lands as a damage packet,
 * `resolve/damagePacket.ts`, never straight-to-HP): on a **fail**, {@link DANGEROUS_TERRAIN_DAMAGE}
 * of the cell's {@link cellHazard} type is mitigated against the combatant's Armor and
 * Resistance, taken by its Overshield first, and cascaded through the damage cascade (Structure
 * table on a 0-HP drop). On
 * a **pass**, no damage — but the check still consumes the round's one attempt (see
 * below), matching the RAW "you make the check" framing regardless of outcome.
 *
 * **The once-per-round cap** is a `resource_set` step (absolute, not a delta —
 * mirrors {@link BurnSetStep}'s round-trip discipline) writing
 * {@link DANGEROUS_TERRAIN_RESOURCE_KEY} = the current round number, emitted
 * **unconditionally** whenever a check is rolled (pass or fail) so a second trigger
 * later in the same round short-circuits to `null` before any dice are drawn. No
 * `ActivationState`/reducer change was needed for the cap: the value is a round
 * number, not a boolean, so comparing it against `state.activation.round` is
 * self-resetting every round with no explicit reset step.
 *
 * **Path-fidelity note:** only the combatant's **final** `pos` after the move is
 * checked — the engine's `move_token`/post-move hook records no intermediate path
 * cells (the same simplification `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS`' Engagement recompute
 * lives with), so a move that passes *through* a dangerous cell without stopping on
 * one does not trigger. The once-per-round cap bounds the practical impact.
 */
export type ResolveDangerousTerrainArgs = {
  state: EncounterState;
  combatantId: string;
  input: InputSource;
  actorId?: string;
  /**
   * Recorded prompt answers, keyed by prompt id — threaded straight to
   * {@link resolveDamageCascade} so a failed check's structure loss raises the System Trauma "of
   * your choice" pick to the mech's owner (Core p.80) instead of the engine auto-picking. Absent
   * (the `end_turn` trigger point, CLI, replay) the cascade resolves deterministically first-valid.
   */
  choices?: Record<string, string>;
  /** Interactive mode — see {@link choices}. An unrecorded pick throws `NeedsDecisionSignal` out through this function's caller. */
  interactive?: boolean;
  /** The room's overlay, which a failed check's Resistance fold gathers from. Absent means `SEED_OVERLAY`, which carries no pack NPC feature. */
  overlay?: LoadedOverlay;
};

export function resolveDangerousTerrainCheck(args: ResolveDangerousTerrainArgs): Resolved | null {
  const { state, combatantId, input, actorId = "authority", choices, interactive, overlay } = args;
  const c = requireCombatant(state, combatantId);
  if (!c.pos) return null; // unplaced — no cell to be dangerous.

  const space = worldFor(state);
  if (!cellDangerous(space, state.terrain, c.pos)) return null; // ordinary ground.

  const prevRound = c.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY] ?? 0;
  if (prevRound === state.activation.round) return null; // once-per-round cap already spent.

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];

  // Spend the round's one attempt regardless of outcome — a second trigger later
  // this round (the other entry-vs-end-of-turn point, or another dangerous cell)
  // short-circuits above before any dice are drawn.
  const spendRound: ResourceSetStep = {
    op: "resource_set",
    target: c.id,
    key: DANGEROUS_TERRAIN_RESOURCE_KEY,
    val: state.activation.round,
    prev: prevRound,
  };
  steps.push(spendRound);

  // The ENGINEERING check: `d20 + saveBonusFor(c, "engineering")` vs the DC — the ENGINEERING
  // axis (`decisions/0163`), or the axis-less `saveBonus` override where RAW grants one. This
  // used to read the flat `base.save` (the save TARGET), which made the check unfailable — the
  // reason the dangerous-terrain CLI proof (now `cli/proofs/dangerous-terrain.test.ts`) had to zero the mover's save to reach its own
  // hazard at all. The roller's own save/check modifiers fold in (Power Up, Bonded, Bolster).
  const selfCheck = selfCheckContext(state, overlay, { loop: input.loop });
  const check = rollSelfCheck({ ctx: selfCheck, dice: input.dice, combatant: c, against: "engineering", bonus: saveBonusFor(c, "engineering"), dc: DANGEROUS_TERRAIN_DC, roll: "check" });
  steps.push(...check.steps);
  warnings.push(...check.warnings);
  const passed = check.save.result === "pass";

  let dealt = 0;
  let taker = c;
  let intercept: NonAttackIntercept | undefined;
  const hazard = cellHazard(space, state.terrain, c.pos);
  if (passed) {
    warnings.push(`${c.name}: ENGINEERING ${saveVerdictText(check.save)} (pass) — dangerous terrain avoided.`);
  } else if (nonAttackImmune({ state, targetId: c.id, dtype: hazard, overlay })) {
    // Immunity nullifies the hit (RAW p.68); `dealt` stays 0 and the hit is still reported.
    warnings.push(nonAttackImmuneWarning(c.name, hazard));
    warnings.push(`${c.name}: ENGINEERING ${saveVerdictText(check.save)} (fail) — took 0 ${hazard} damage from dangerous terrain.`);
  } else {
    // Intercede (`nonAttackIntercept.ts`): a protector may take the hazard's damage instead,
    // measured to the dangerous cell itself.
    intercept = interceptNonAttackDamage({ state, target: c, source: { cell: c.pos }, emitter: "terrain", amount: DANGEROUS_TERRAIN_DAMAGE, dtype: hazard, choices, interactive, dice: input.dice, overlay });
    if (intercept) {
      steps.push(...intercept.steps);
      warnings.push(...intercept.warnings);
    }
    taker = intercept ? state.combatants[intercept.protectorId]! : c;
    // Terrain has no source character: the packet folds in no-attacker mode, so an unconditional
    // Resistance applies and an attacker-relative one (Point-Defense Shield) cannot
    // (`effects/nonAttackResistance.ts`).
    const landed = dealDamagePacket({
      packet: { kind: "damage_packet", source: null, target: taker.id, instances: [{ dtype: hazard, amount: DANGEROUS_TERRAIN_DAMAGE }], fromAttack: false, ap: false },
      state: applyResolved(state, steps),
      dice: input.dice,
      overlay,
      choices,
      interactive,
      selfCheck,
      loop: input.loop,
    });
    const witness = landed.instances[0]!.witness;
    steps.push(...landed.steps);
    warnings.push(...landed.warnings);
    if (witness.immune !== true) {
      dealt = witness.final;
      warnings.push(
        `${c.name}: ENGINEERING ${saveVerdictText(check.save)} (fail) — ${taker.name} took ${witness.final} ${hazard} damage from dangerous terrain (${DANGEROUS_TERRAIN_DAMAGE} - ${witness.armor} armor).`,
      );
    }
  }

  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "dangerous_terrain",
  };
  // The fail leg dealt damage even when armor or Overshield absorbed all of it (`Resolved.damaged`).
  return { kind: "resolved", command, steps, warnings, ...(passed ? {} : { damaged: [{ id: taker.id, final: dealt, dtype: hazard }] }), ...(intercept ? { reactionSpentBy: reactionUsesNow([intercept.spend])! } : {}) };
}
