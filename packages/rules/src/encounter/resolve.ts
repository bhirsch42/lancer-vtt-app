/**
 * The **resolver** — the authority-side combat-rules pass. `resolve(state, intent, inputSource)`
 * runs the Lancer attack rules **once on the authority**, sourcing every input through the
 * injected {@link InputSource} and **recording each draw and outcome into a resolved step list**
 * (draw-and-record). That step list is wrapped in an `apply_resolved` command — the thing that
 * flows through the reducer, the retained log, and the broadcast. Every *other* participant
 * (and replay/redo) folds the steps **rules-free** via `applyResolved`; only `resolve` runs the
 * rules.
 *
 * **Why `rules`, not `domain`:** this is rules — it rolls dice and decides hit vs miss vs crit.
 * `domain` (the reducer + `applyResolved`) must never depend on `rules`, so the producer of steps
 * lives here and the rules-free consumer lives in `domain`. The resolver imports the
 * step/command/state *types* from `@lancer-vtt/domain` to emit them, and the `RequestAttack`
 * intent from `@lancer-vtt/shared`.
 *
 * **The Lancer rules implemented (confirmed against the core rulebook, the attack-roll section):**
 *   - **To-hit:** `d20 + attackBonus ± accuracy`, checked vs the target's **Evasion**
 *     (ranged/melee) or **E-Defense** (tech).
 *   - **Hit:** total **≥** defense (meet-or-beat — "needs to equal or exceed the target's defense").
 *   - **Crit:** total **≥ 20** *and* a hit ("[rules text omitted]"). NB:
 *     the rulebook's general crit rule is **20+ on the total**, not a bare natural 20.
 *   - **Cover (Core p.66):** a **ranged** attack folds the target's terrain cover degree into net
 *     accuracy — soft = -1 Difficulty, hard = -2. Melee, tech attacks, and a Seeking-tagged weapon
 *     ignore it (RAW). See the fold site — `foldAttackCover` in `resolve/attackModifiers.ts`,
 *     which `resolve/attack.ts`'s `resolveSingleTarget` calls at its S2.5 seam (ahead of the
 *     S3 modifier fold, which reads the settled degree as an attack-family `match` fact).
 *
 * **This file is the module's public face, nothing more.** The implementation lives in
 * `resolve/`, split by seam — `resolve/types.ts` (the shared vocabulary), `resolve/targeting.ts`,
 * `resolve/weapons.ts`, `resolve/damage.ts`, `resolve/area.ts`, `resolve/weaponConsume.ts`,
 * `resolve/attack.ts` (the spine), plus the `resolveSingleTarget` stages that spine calls in
 * order — `resolve/attackOverlay.ts` (S1), `resolve/attackFacts.ts` (S2),
 * `resolve/attackModifiers.ts` (S2.5 + S3), `resolve/attackPreRoll.ts` (S4 + S5),
 * `resolve/toHit.ts` (S7), `resolve/weaponConsume.ts` (S8 + S10), `resolve/damageApply.ts`
 * (S9b + S9c) and `resolve/attackTriggerFires.ts` (S11 + S12) — and `resolve/preview.ts`,
 * `resolve/activate.ts`, `resolve/burn.ts`,
 * `resolve/dangerousTerrain.ts`, `resolve/triggers.ts`, `resolve/resets.ts`. Every symbol below is
 * re-exported by name rather than with a blanket `export *`, so a helper that one module exports
 * only for a sibling to import does not silently widen this module's public surface.
 */

export { diceInputSource, damageTypePromptId, isVariableDamagePromptId, VARIABLE_DAMAGE_TYPE_OPTIONS, ResolveError } from "./resolve/types";
export type { InputSource, EffectsConfig, Resolved, DamageReport, DecisionOption, NeedsDecision, ResolveResult, ResolveArgs } from "./resolve/types";

export { FALLBACK_WEAPON, isMeleeActionAttack, namesDestroyedWeapon, namesUnknownWeapon, selectWeapon } from "./resolve/weapons";
export { attackWeaponMode, attackTargetDistance, isRangedWeaponAttack, weaponModeLatchStep } from "./resolve/weaponMode";
export type { AttackWeaponModeArgs } from "./resolve/weaponMode";

export { mitigate, isPhysical } from "./resolve/damage";
export type { MitigateArgs } from "./resolve/damage";

export { resolve, FIRED_TRIGGER_POINTS } from "./resolve/attack";

export { previewAttackDeclaredChoice, previewOptInRiders, previewOptInActionRiders } from "./resolve/preview";
export type { PreviewAttackDeclaredChoiceArgs, PreviewOptInRidersArgs, OptInRiderPreview, PreviewOptInActionRidersArgs } from "./resolve/preview";

export { resolveActivate } from "./resolve/activate";
export type { ResolveActivateArgs } from "./resolve/activate";

export { resolveBurnTick, BURN_SAVE_DC } from "./resolve/burn";
export type { ResolveBurnTickArgs } from "./resolve/burn";

export {
  resolveDangerousTerrainCheck,
  DANGEROUS_TERRAIN_DC,
  DANGEROUS_TERRAIN_DAMAGE,
  DANGEROUS_TERRAIN_RESOURCE_KEY,
} from "./resolve/dangerousTerrain";
export type { ResolveDangerousTerrainArgs } from "./resolve/dangerousTerrain";

export {
  resolveStatusLostHandlers,
  resolveLifecycleTrigger,
  resolveActionTakenTrigger,
  resolveMoveTrigger,
  resolveTrampleTrigger,
  resolveDamageTrigger,
  resolveAuraTrigger,
  resolveAreaTrigger,
  auraEnterCapKey,
} from "./resolve/triggers";
export type {
  LostStatus,
  ResolveStatusLostHandlersArgs,
  LifecycleTriggerPoint,
  ResolveLifecycleTriggerArgs,
  ResolveActionTakenTriggerArgs,
  ResolveMoveTriggerArgs,
  ResolveTrampleTriggerArgs,
  ResolveDamageTriggerArgs,
  ResolveAuraTriggerArgs,
} from "./resolve/triggers";

export {
  resolveAttackOrdinalReset,
  resolveGrantedActionAllowanceReset,
  resolveFreeActionUseReset,
  resolveResourceCapReset,
  resolveTrampleSweepReset,
} from "./resolve/resets";
export type {
  ResolveAttackOrdinalResetArgs,
  ResolveGrantedActionAllowanceResetArgs,
  ResolveFreeActionUseResetArgs,
  ResolveResourceCapResetArgs,
  ResolveTrampleSweepResetArgs,
} from "./resolve/resets";
