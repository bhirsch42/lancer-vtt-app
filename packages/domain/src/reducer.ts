/**
 * The roster domain's authoritative reducer.
 *
 * This is **where the game rules live**: the reducer is the single
 * authoritative rule-enforcer. It rejects every illegal command with a
 * `CommandError` (a no-op at the caller) — HASE over budget, an oversized weapon
 * into a slot, a double-occupied slot, out-of-range level/skill, an unresolved
 * id. The UI/CLI mirror these rules as affordances, but the reducer is the wall.
 *
 * It is a `LeafReducer<RosterState, RosterCommand, RosterEvent>` bound to the
 * generic command bus via `applyWithReducer` (see {@link applyRoster}): the bus
 * owns `batch`/inverse-composition/undo; this owns the per-command leaf cases.
 * Each case **builds its own inverse** where the "before" value is in scope —
 * inverse round-trips are a core validation.
 *
 * Reference-dependent rules (frame exists, weapon size-fit) read the **read-only
 * compendium** out of `ctx.compendium`. The compendium is injected at the call
 * site like a db handle and never travels the wire. `ctx.compendium`
 * is typed `unknown` by `shared/`; we narrow it to the real `Compendium` at the
 * call boundary ({@link requireCompendium}) and reject as missing-content when a
 * referenced id doesn't resolve. Raw-only rules (HASE sum, slot occupancy) ignore
 * ctx entirely.
 *
 * **This module is the facade.** The reducer is split across `./handlers/*` and re-exported here,
 * so `./reducer` stays the one import path. The module map:
 * - `handlers/context` — the event/result types, the limits, `ctx` narrowing, the update helpers.
 * - `handlers/leafReducer` — the dispatch table (the `switch`) and the public bus binding.
 * - `handlers/pilotLifecycle` — pilot create / delete / restore.
 * - `handlers/pilotFields` — the plain pilot fields and `set_level`'s budget walls.
 * - `handlers/allocation` — HASE, skill triggers, talents, license ranks, core bonuses.
 * - `handlers/gear` — pilot personal gear.
 * - `handlers/mechLifecycle` — mech create / delete / restore, rename, image, notes, active mech.
 * - `handlers/frame` — frame selection and the lossless `restore_loadout`.
 * - `handlers/weapons` — weapon equip / unequip (size-fit + occupancy).
 * - `handlers/systems` — system equip / unequip (SP, Unique, AI invariants).
 * - `handlers/mods` — weapon mod attach / detach.
 * - `handlers/retrofit` — mount retrofitting.
 * - `handlers/composedSlot` — composed-index slot addressing, shared by the three groups above.
 * - `handlers/repair` — printed-mech attrition, repair, reprint, restore.
 */

export type {
  RosterApplyResult,
  RosterChangedEvent,
  RosterLedgerChangedEvent,
  RosterEvent,
} from "./handlers/context";
export { applyRoster } from "./handlers/leafReducer";
