/**
 * The encounter domain's authoritative reducer — the **manual** tier.
 *
 * It is a `LeafReducer<EncounterState, EncounterCommand, EncounterEvent>` bound
 * to the generic command bus via `applyWithReducer` (see {@link applyEncounter}),
 * exactly like the roster's `applyRoster`. The bus owns
 * `batch`/inverse-composition/undo; this owns the per-command leaf cases, and
 * each case **builds its own inverse** where the "before" value is in scope —
 * inverse round-trips are a core validation.
 *
 * **Loose validation only (the manual tier).** Validation here is bounds/sanity:
 * `hp` clamps to `[0, maxHp]`, `heat` to `[0, maxHeat]` (rejected outright if the
 * combatant has no heat track), an unknown combatant id is rejected, a duplicate
 * status is rejected, an `order_combatants` that isn't a permutation of current
 * ids is rejected. **There is NO Lancer combat math** — no to-hit, no damage
 * typing/mitigation, no heat/structure tables, no action budget. The GM
 * adjudicates the rules and records the result; the reducer keeps it synced and
 * undoable. A validation that needs rulebook combat math belongs in the
 * resolution tier (`@lancer-vtt/rules`), not here.
 *
 * **No `ctx.compendium` needed.** The frozen `base` is snapshotted by a spawn
 * adapter (`@lancer-vtt/rules`) *before* the command reaches here — `add_combatant`
 * carries the already-built `Combatant`. So this reducer reads no reference data
 * and `ctx` is unused, which is why `@lancer-vtt/domain` need not depend on
 * `@lancer-vtt/rules` (the one-way dependency the roster enforces).
 *
 * **This module is the facade.** The reducer is split across `./handlers/*` and re-exported
 * here, so `./reducer` stays the one import path. The module map:
 * - `handlers/context` — the event/result types, the `EncounterHandler<T>` shape, the helpers.
 * - `handlers/leafReducer` — the dispatch table (the `switch`) and the public bus binding.
 * - `handlers/lifecycle` — combatant spawn / remove / restore.
 * - `handlers/tracked` — the symmetric self-restoring value + projection flips.
 * - `handlers/statuses` — status instances, rulings, whole-array restore.
 * - `handlers/meta` — encounter name, grid mode, extent, environment, sitrep.
 * - `handlers/combatantBase` — the sanctioned frozen-base edit and its inverse.
 * - `handlers/control` — controller / co-driver / allegiance reassignment.
 * - `handlers/doors` — door-group open/shut and its restore.
 * - `handlers/placement` — move / place / teleport / stand-up and their position inverses.
 * - `handlers/terrainEdits` — cell terrain, edge walls, whole-map replace.
 * - `handlers/roomEdits` — the purely-visual room primitive.
 * - `handlers/annotationEdits` — the player-writable annotation primitive.
 * - `handlers/turns` — display order, the Tier-1 activation transitions, the Tier-2 override.
 * - `handlers/budget` — the action economy, its grants, and `restore_budget`.
 * - `handlers/attacks` — the mid-attack lock and held actions.
 * - `handlers/resolved` — the resolution tier's rules-free fold.
 */

export type {
  EncounterApplyResult,
  EncounterChangedEvent,
  EncounterEvent,
} from "./handlers/context";
export { applyEncounter } from "./handlers/leafReducer";
