/**
 * **Saves-as-resolution-command + `save_ends` durations.** The duration bus
 * (`effects/durationBus.ts`) handles every {@link StatusExpiry} *except* `save_ends`,
 * which it explicitly deferred: a `save_ends` status is **re-rolled as a save at the
 * carrier's turn start**, clearing on a pass and persisting on a fail (rulebook: "save
 * ends — re-rolled as a save at the carrier's turn start"). This module is that re-save.
 *
 * Unlike the duration bus (pure, step-emitting, no dice), a `save_ends` re-save **rolls
 * dice** — so it's a draw-and-record resolution like {@link resolve}/{@link
 * resolveBurnTick}, sourcing the d20 through the injected dice and recording a `save`
 * step + (on a pass) a `status_remove` step. The room fires it at the now-current
 * combatant's turn start (the same followup chain the burn/meltdown hooks ride), so a
 * status ending on a save is a real, undoable, replayable, broadcast resolution — never
 * a silent evaporation.
 *
 * **The save DC** (a rules-interpretation call): a `save_ends` status carries no DC of
 * its own on the {@link StatusInstance} (the descriptor is just `expiry`/`source`), and
 * the original forcing attack's DC isn't retained on the instance — so the re-save uses
 * the base save floor **10** ({@link SAVE_ENDS_DC}, consistent with the meltdown/burn DCs
 * and the effects engine's `defaultSaveDc` fallback). Carrying the per-instance DC is a
 * later calibration (it would add a `dc` facet to `StatusInstance`).
 */

import type {
  ApplyResolvedCommand,
  Combatant,
  EncounterState,
  ResolvedStep,
  SaveContribution,
  SaveStep,
  StatusInstance,
  StatusRemoveStep,
} from "@lancer-vtt/domain";
import { saveBonusFor } from "@lancer-vtt/domain";
import { rollD20, type DiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects/seed";
import type { LoadedOverlay } from "./effects/loader";
import { foldSelfSaveCheck, spendConsumedStatuses, spendFoldedCaps } from "./selfCheck";
import { saveVerdictText } from "./narrate/verdict";

/**
 * The DC of a `save_ends` re-save. The base save floor 10 — the instance carries no
 * DC and the forcing attack's DC isn't retained (see the file header). Carrying the
 * per-instance DC is a later calibration.
 */
export const SAVE_ENDS_DC = 10;

/** The result of a `save_ends` turn-start re-save resolution. */
export type SaveEndsResult = {
  /** The `apply_resolved` command (the recorded save + status-remove steps). */
  command: ApplyResolvedCommand;
  /** The recorded steps (also inside `command.steps`; surfaced for convenience). */
  steps: ResolvedStep[];
  /** Advisory play-by-play (each status's re-save result). */
  warnings: string[];
}

/**
 * Resolve the **`save_ends` re-saves** for `combatantId` at the start of its turn.
 * For every active status on the combatant whose `expiry` is `save_ends`, roll a save
 * (`d20 + saveBonusFor(c, inst.expiry.stat)` vs {@link SAVE_ENDS_DC} — a bare, axis-less
 * `save_ends` (no `stat` stamped) lands on the `+0` floor, `decisions/0163` D5; one `save`
 * record step each); on a **pass**
 * the status clears (a `status_remove` step), on a **fail** it persists (no remove —
 * re-rolled again next turn). Returns `null` when the combatant carries no `save_ends`
 * status (nothing to re-roll). Draw-and-record: every save die is recorded.
 *
 * **Except when the carrier auto-fails this instance's axis** (Stunned's HULL/AGILITY
 * auto-fail, RAW p.78; `decisions/0163` D6) — then NO die is drawn for that instance: a
 * recorded skip-roll straight to `result: "fail"` (`SaveStep.autoFailed`), mirroring
 * `interpretForceSaveRoll`'s precedent for the FIRST, forced save. Scoped per instance by
 * its own `inst.expiry.stat` — a SYSTEMS or ENGINEERING `save_ends` on a Stunned carrier
 * still rolls normally, and a bare axis-less `save_ends` (no `stat`) can never auto-fail
 * (it names no axis to match, the same "absent axis is never a wildcard" reading D5 uses
 * for the bonus fallback). See the auto-fail branch below for the Bolster interaction.
 *
 * One `save` step per status keeps the record fine-grained (the play-by-play renders each
 * re-save); the saves draw from the shared dice stream in status order (stable, replayable) —
 * an auto-failed instance draws no die, so it consumes nothing from that stream.
 */
export type ResolveSaveEndsArgs = {
  state: EncounterState;
  combatantId: string;
  dice: DiceSource;
  actorId?: string;
  /** The overlay to fold the carrier's save/check modifiers (Bolster) from; defaults to the seed overlay (what the room uses). */
  overlay?: LoadedOverlay;
  /**
   * The HASE stat to scope an AXIS-LESS re-save's modifiers against (the
   * `ModifierContribution.saveScope.stat` facet). Each re-save scopes against its own instance's
   * `expiry.stat` first (`decisions/0163` D4 put it there), so a production caller never needs
   * this; it exists for a `save_ends` instance that carries no axis. Omitted, such a re-save strips
   * every `saveScope.stat`-scoped facet: an unproven stat never over-grants. No `cause` is
   * threaded, so a `saveScope.cause` facet stays inert here (see `scopeSaveModifiers`).
   */
  stat?: string;
  /**
   * The instances to re-save: the carrier's `save_ends` cleanup listeners that match its turn start
   * (`effects/cleanupListeners.ts`'s `saveEndsCleanups`, which skips a `suspended` one). Omitted,
   * every `save_ends` instance the carrier holds.
   */
  instances?: readonly StatusInstance[];
};

export function resolveSaveEnds(args: ResolveSaveEndsArgs): SaveEndsResult | null {
  const { state, combatantId, dice, actorId = "authority", overlay = SEED_OVERLAY, stat: scopeStat, instances } = args;
  const c = state.combatants[combatantId];
  if (!c) return null;
  const saveEnds = instances ?? c.statuses.filter((s) => s.expiry.kind === "save_ends");
  if (saveEnds.length === 0) return null;

  // Bolster: fold the carrier's OWN status modifiers and read the save/check dimension — a
  // `saveCheckBonus` (Bolster = +2 Accuracy) applies to the carrier's **next** save and is
  // **consumed on use** (RAW Core p. 69). A `save_ends` re-save IS a save the carrier makes,
  // so the boon rides the FIRST re-save in this resolution (the "next save") and is spent
  // regardless of pass/fail; any further `save_ends` saves in the same turn-start roll at +0.
  //
  // Three modifier sources fold in here, all the same carrier-self save/check dimension: the
  // carrier's statuses, its frozen PILOT-effect (talent/core-bonus) modifiers, and its frozen
  // equipped-SYSTEM modifiers (`ms_stable_structure`'s passive save boon — the SAME facet
  // `interpretForceSaveRoll`'s FORCED save folds), plus a CONFERRED gather (see below).
  //
  // Gathered mods are STAT-scoped via `scopeSaveModifiers`, per re-save, against that instance's
  // own `expiry.stat` (see `foldFor` below). Deliberately no `cause` is threaded —
  // that dimension stays a recorded limitation: "what is the cause of a save_ends re-save?" is an
  // undefined design question, and no PILOT-borne (talent/core-bonus) modifier authors a
  // `saveScope.cause` (grepped the pack: zero hits), so a cause-scoped PILOT modifier can never
  // reach this fold. `ms_stable_structure`'s own `saveScope.cause` facet (the ONE cause-scoped
  // modifier in the pack) DOES reach this fold through the shared gather (`selfCheck.ts`) — but with no
  // `cause` threaded through `scopeSaveModifiers`'s `context`, it strips exactly as conservatively
  // as an unproven dimension always does (never over-grants): a `cause`-scoped facet only counts a
  // dimension it's given, and this site gives none.
  // Folded per re-save, scoped to THAT instance's own save stat (`expiry.stat`), so a stat-scoped
  // boon (`t_ace:1`'s Agility +1 while Flying) rides exactly the re-saves on its stat. An
  // axis-less instance falls back to `args.stat` (tests), else strips every stat-scoped facet.
  // A cap an earlier re-save spent is in `spent`, so a 1/round boon rides one re-save (BC-011).
  const spent = new Set<string>();
  const foldFor = (saveStat: string | undefined) => foldSelfSaveCheck({ state, carrierId: c.id, overlay, scope: { stat: saveStat, roll: "save" }, spent });

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  let boonApplied = false;
  for (const inst of saveEnds) {
    const stat = inst.expiry.kind === "save_ends" ? inst.expiry.stat : undefined;
    const carrierMods = foldFor(stat ?? scopeStat);

    // Stunned's HULL/AGI auto-fail (RAW p.78; `decisions/0163` D6) — scoped to THIS
    // instance's own axis, never blanket. A bare, axis-less `save_ends` (`stat`
    // undefined) names no axis and so can match no entry in `autoFailChecks` — the same
    // "absent axis is never a wildcard" reading `saveBonusFor`'s `+0` fallback uses (D5).
    // No die is drawn: a recorded skip-roll straight to `result: "fail"`
    // (`autoFailed: true`), the same shape `interpretForceSaveRoll` uses for the FIRST,
    // forced save.
    //
    // JUDGEMENT CALL, recorded: this branch returns BEFORE the Bolster fold below ever
    // touches `boonApplied`/`carrierMods.saveCheckBonus` — an auto-fail neither receives
    // nor consumes the boon. Bolster grants "+2 accuracy to your NEXT SAVE" (RAW Core
    // p.69) and is spent "on use." An auto-fail is not a use: no die is rolled, no
    // accuracy is added to anything, so there is nothing for the boon to have modified —
    // treating it as the "next save" would burn a real, usable boost on a roll that was
    // never going to happen either way, and would silently deny it to whichever LATER
    // re-save in this same turn-start batch (or a future turn) could actually have used
    // it. If this reasoning is ever revisited, the fix is exactly the inverse: fold
    // `boonApplied`/`carrierMods.saveCheckBonus` into the branch below.
    if (stat !== undefined && carrierMods.autoFailChecks.includes(stat)) {
      const bonus = saveBonusFor(c, stat);
      const save: SaveStep = {
        op: "save",
        actor: c.id,
        against: stat,
        d20: 0,
        accuracy: 0,
        bonus,
        total: bonus,
        dc: SAVE_ENDS_DC,
        result: "fail",
        autoFailed: true,
        ends: inst.name,
      };
      steps.push(save);
      warnings.push(`${c.name}: save vs ${inst.name} auto-fails (${stat}) — ${inst.name} persists.`);
      continue;
    }

    // The Bolster boon (if any) rides only the first re-save — "the next save".
    // Its per-source provenance rides the SAME gate, so
    // the named parts and the total move together — a later re-save in this resolution gets
    // `acc: 0` and no contributions, never a breakdown of a boon it didn't receive.
    const acc = boonApplied ? 0 : carrierMods.saveCheckBonus;
    const save: SaveStep = {
      ...rollSave(dice, c, {
        stat,
        acc,
        contributions: boonApplied ? [] : carrierMods.saveCheckContributions,
      }),
      ends: inst.name,
    };
    steps.push(save, ...spendFoldedCaps(carrierMods, spent));
    if (!boonApplied && carrierMods.saveCheckBonus !== 0) {
      boonApplied = true;
      // Consume the bolster status(es) on use — spent regardless of the save's outcome.
      // Carry the consumed instance's facets (`expiry`/`source`) so the remove's inverse
      // re-adds the EXACT instance on undo (the same round-trip discipline the `save_ends`
      // remove below uses) — an undone consume restores `Bolster (target_next_turn_end)`,
      // not a bare `until_removed`.
      steps.push(...spendConsumedStatuses({ carrier: c, statuses: carrierMods.consumeOnSaveCheck, state }));
      for (const status of carrierMods.consumeOnSaveCheck) {
        warnings.push(`${c.name}: ${status} grants +${carrierMods.saveCheckBonus}◆ to this save, then is consumed.`);
      }
    }
    if (save.result === "pass") {
      // Carry the instance's facets on the remove so its inverse re-adds the EXACT
      // instance (the `save_ends` expiry + source) — undo→redo is byte-identical, and
      // an undone re-save restores the still-`save_ends` status (not a bare
      // `until_removed`) — the round-trip seam `steps.ts`'s `StatusRemoveStep` note describes.
      const remove: StatusRemoveStep = {
        op: "status_remove",
        target: c.id,
        status: inst.name,
        expiry: inst.expiry,
        ...(inst.appliedTurn !== undefined ? { appliedTurn: inst.appliedTurn } : {}),
        ...(inst.source !== undefined ? { source: inst.source } : {}),
      };
      steps.push(remove);
      warnings.push(`${c.name}: save vs ${inst.name} ${saveVerdictText(save)} (pass) — ${inst.name} ends.`);
    } else {
      warnings.push(`${c.name}: save vs ${inst.name} ${saveVerdictText(save)} (fail) — ${inst.name} persists.`);
    }
  }

  const command: ApplyResolvedCommand = { type: "apply_resolved", actorId, steps, kind: "save_ends" };
  return { command, steps, warnings };
}

/**
 * Roll a combatant's `save_ends` re-save: `d20 + saveBonusFor(c, stat) (+ accuracy)` vs
 * {@link SAVE_ENDS_DC}. `opts.stat` is the originating `ForceSaveAtom`'s HASE axis, carried
 * on the status's `expiry.stat` (`decisions/0163` Decision 2) — `interpretForceSaveRoll`
 * stamps it at the point the status is applied. `opts.acc` is the net accuracy/difficulty
 * die count (Bolster grants +2); each point adds an extra d6 (keep highest), and the rolled
 * magnitude is recorded on the `save` step's `accuracy` facet so `total = d20 + bonus +
 * accuracy` holds. `opts.contributions` is that count's per-source provenance, recorded on
 * the step and **omitted entirely when empty** — the two travel together with `acc` because
 * they are one fact: the caller must never hand this function a count without the sources
 * behind it, or vice versa.
 *
 * `opts.stat` is `undefined` for a bare, pre-migration or hand-authored `save_ends` that
 * names no axis (D5): `saveBonusFor` then lands on its `+0` floor (`:1090`) for a mech/NPC,
 * while still honouring the on-foot pilot's GRIT and the drone's `+0` via `base.saveBonus`
 * — and the recorded `against` stays the literal `"save_ends"` rather than inventing an axis.
 */
function rollSave(
  dice: DiceSource,
  c: Combatant,
  opts: { stat: string | undefined; acc: number; contributions: readonly SaveContribution[] },
): SaveStep {
  const { stat, acc, contributions } = opts;
  const d = rollD20(dice, acc);
  const d20 = d.draws[0]!.value;
  const accuracy = d.accuracyMod ?? 0;
  const bonus = saveBonusFor(c, stat ?? "save_ends");
  const total = d20 + bonus + accuracy;
  return {
    op: "save",
    actor: c.id,
    against: stat ?? "save_ends",
    d20,
    accuracy,
    ...(contributions.length > 0 ? { accuracyContributions: [...contributions] } : {}),
    bonus,
    total,
    dc: SAVE_ENDS_DC,
    result: total >= SAVE_ENDS_DC ? "pass" : "fail",
  };
}
