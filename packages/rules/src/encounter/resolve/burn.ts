/**
 * The end-of-turn burn tick: an ENGINEERING check that clears the mark on a pass, or deals
 * the marked burn and persists the mark on a fail.
 */

import type { ApplyResolvedCommand, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { saveBonusFor } from "@lancer-vtt/domain";
import { rollSelfCheck, selfCheckContext } from "../selfCheck";
import { landDamageInstance } from "./damagePacket";
import { nonAttackImmune, nonAttackImmuneWarning, nonAttackResistant } from "../effects/nonAttackResistance";
import type { LoadedOverlay } from "../effects/loader";
import { requireCombatant } from "./targeting";
import type { InputSource, Resolved } from "./types";
import { saveVerdictText } from "../narrate/verdict";

// ── burn tick (A2.3 → A6: faithful end-of-turn ENGINEERING save) ─────────────────

/**
 * The DC of the burn ENGINEERING check (A6). The rulebook gates the burn clear behind
 * an **ENGINEERING check** but gives no explicit DC for the *self-inflicted* check;
 * we use the base save floor **10**, consistent with {@link MELTDOWN_SAVE_DC} and the
 * effects engine's `defaultSaveDc` fallback. Flagged in the project tracker.
 */
export const BURN_SAVE_DC = 10;

/**
 * Resolve a combatant's **end-of-turn burn tick** (Phase 3.5, A2.3 → A6 — rulebook
 * "BURN") into an `apply_resolved` command, or `null` if the combatant carries no
 * marked burn (nothing to tick).
 *
 * **A6 — the faithful version** (the A2 simplification, deferred since A2, is now
 * lifted by the saves-as-resolution-command increment): at the **end of the affected
 * combatant's turn**, a combatant with `B` marked burn rolls an **ENGINEERING check**
 * (`d20 + ENGINEERING` plus the roller's folded save/check accuracy vs {@link BURN_SAVE_DC}, recorded as a `save` step):
 *   - **pass** → it clears all marked burn (a `burn_set 0`), taking **no** damage.
 *   - **fail** → it takes `B` burn damage (a grounded `hp_delta`, cascading into the
 *     Structure table if it drops to 0 HP — burn ignores armor, so the marked burn is
 *     dealt straight) and the **mark persists** (no `burn_set` — the burn stays for
 *     next turn, where fresh burn adds to it). The combatant is reported in
 *     {@link Resolved.damaged}, so the referee fires its `on:"damage"` clauses.
 *
 * (A2's behavior was: tick at turn *start*, always clear, no check. A6 ticks at turn
 * *end* via the duration-bus hook on the *ending* combatant, gates the clear behind the
 * ENGINEERING save, and persists the mark on a fail — the rulebook reading.)
 *
 * Returned as a resolution so it flows through the same `apply_resolved` → retained-log
 * → undo path as an attack: a tick (save + its consequence) is an auditable, undoable
 * log entry. The save draws a d20 through `input.dice` (the save-as-resolution seam).
 */
export type ResolveBurnTickArgs = {
  state: EncounterState;
  combatantId: string;
  input: InputSource;
  actorId?: string;
  /** Threaded to the fail leg's `resolveDamageCascade` — see {@link "../tables".ResolveDamageCascadeArgs}. */
  choices?: Record<string, string>;
  /** Threaded to the fail leg's `resolveDamageCascade` — see {@link "../tables".ResolveDamageCascadeArgs}. */
  interactive?: boolean;
  /** The room's overlay, which the fail leg's Resistance fold gathers from. Absent means `SEED_OVERLAY`. */
  overlay?: LoadedOverlay;
};

export function resolveBurnTick(args: ResolveBurnTickArgs): Resolved | null {
  const { state, combatantId, input, actorId = "authority", choices, interactive, overlay } = args;
  const c = requireCombatant(state, combatantId);
  const burn = c.current.burn ?? 0;
  if (burn <= 0) return null;

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];

  // The ENGINEERING check: `d20 + saveBonusFor(c, "engineering")` vs the burn DC — the
  // combatant's ENGINEERING axis (`decisions/0163`), or its axis-less `saveBonus` override
  // where RAW grants one (the on-foot pilot's GRIT, the drone's `+0`). This used to read the
  // flat `base.save`, which held the save TARGET: the check that named ENGINEERING did not
  // read ENGINEERING, and totalled ~`d20 + 11` against DC 10, so burn never stuck.
  // The roller's own save/check modifiers fold in (Power Up, Bonded, Bolster, Impaired); the same
  // context rides the fail leg's cascade, so a Bolster spent here isn't spent again on its HULL check.
  const selfCheck = selfCheckContext(state, overlay, { loop: input.loop });
  const check = rollSelfCheck({ ctx: selfCheck, dice: input.dice, combatant: c, against: "engineering", bonus: saveBonusFor(c, "engineering"), dc: BURN_SAVE_DC, roll: "check" });
  steps.push(...check.steps);
  warnings.push(...check.warnings);
  const passed = check.save.result === "pass";

  let dealt = 0;
  if (passed) {
    // Success → clear all marked burn, no damage.
    steps.push({ op: "burn_set", target: c.id, burn: 0, prev: burn });
    warnings.push(`${c.name}: ENGINEERING ${saveVerdictText(check.save)} (pass) — cleared ${burn} burn.`);
  } else {
    // Failure → take the marked burn as damage (cascading into the Structure table on a 0-HP
    // drop); the mark persists. The tick is one damage packet of one burn instance
    // (`resolve/damagePacket.ts`), landed through its per-instance core: burn ignores Armor
    // (Core p.66), Resistance halves it rounded up (burn is a damage type, "RESISTANCE ... reduce
    // all incoming damage of that type by half"), Overshield takes it first (Core p.105), and the landing does not mark it again. The tick has
    // no source character, so Resistance folds in no-attacker mode (`effects/nonAttackResistance.ts`).
    // A damage-Immune combatant (RAW p.68) takes nothing and `dealt` stays 0, so the tick still
    // reports the hit (Personal Shield disperses on it).
    const immune = nonAttackImmune({ state, targetId: c.id, dtype: "burn", overlay });
    const resisted = nonAttackResistant({ state, targetId: c.id, attackerId: null, dtype: "burn", overlay });
    const tick = landDamageInstance({
      state,
      target: c,
      instance: { dtype: "burn", amount: burn, dice: [], bonus: burn },
      ap: false,
      armor: 0,
      resistant: resisted,
      reduce: 0,
      immune,
      route: { dice: input.dice, ...(choices !== undefined ? { choices } : {}), ...(interactive !== undefined ? { interactive } : {}), selfCheck, from: "gm", mark: false },
    });
    steps.push(tick.witness, ...tick.landing);
    if (immune) {
      warnings.push(nonAttackImmuneWarning(c.name, "burn"));
      warnings.push(`${c.name}: ENGINEERING ${saveVerdictText(check.save)} (fail) — took 0 burn; mark persists.`);
    } else {
      dealt = tick.witness.final;
      warnings.push(...tick.warnings);
      warnings.push(`${c.name}: ENGINEERING ${saveVerdictText(check.save)} (fail) — took ${dealt} burn${resisted ? ` (${burn} halved by Resistance)` : ""}; mark persists.`);
    }
  }

  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "burn_tick",
  };
  // The fail leg dealt damage even when Overshield absorbed all of it (`damaged`'s own doc).
  return { kind: "resolved", command, steps, warnings, ...(passed ? {} : { damaged: [{ id: c.id, final: dealt, dtype: "burn" }] }) };
}
