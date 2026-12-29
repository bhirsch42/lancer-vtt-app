/**
 * Plain-data, JSON-shaped encounter types — the authoritative *raw* state of an
 * encounter. This module is the facade: the whole model is split across
 * `./model/*` and re-exported here, so `./types` stays the one import path.
 *
 * Discipline (load-bearing invariant, identical to the roster's `types.ts`):
 * **nothing non-JSON may enter these types** — no class instances, functions,
 * `Map`s, `Date`s. Raw state *is* its own serialized form, which is exactly the
 * property that lets the whole `EncounterState` travel the wire (broadcast as a
 * whole-state LWW reconcile target) and persist as a plain blob.
 *
 * A `Combatant` is one source-agnostic struct with a `kind` discriminator, a
 * **frozen `base`** block snapshotted once at spawn, and a tracked `current`
 * block plus active `statuses` layered over that base. The reducer does **no**
 * stat math — it sets `current` values within `[0, max]` bounds and tracks
 * statuses/turn order; the only computation is the snapshot at spawn (the spawn
 * adapters in `@lancer-vtt/rules`). The frozen `base` means editing a source
 * mech mid-encounter does NOT retroactively change the deployed combatant.
 *
 * The module map:
 * - `model/weapons` — frozen weapon profiles, damage, and instance identity.
 * - `model/cell` — the tagged hex/square `Cell` union and its constructors.
 * - `model/combatantBase` — the frozen-at-spawn base block and its sub-profiles.
 * - `model/combatant` — the live `Combatant` struct and its tracked `current`.
 * - `model/capabilities` — the canonical capability predicates (`isActor`, …).
 * - `model/statuses` — status instances, expiry, and the status-name vocabulary.
 * - `model/areaEffects` — standing area effects on the map.
 * - `model/rooms` — authored rooms and their rect geometry.
 * - `model/annotations` — the player-writable map annotation primitive.
 * - `model/sitrep` — the encounter environment + sitrep victory conditions.
 * - `model/ground` — the map ground the terrain art paints under every untiled cell.
 * - `model/side` — the `pc`/`npc` side vocabulary.
 * - `model/turn` — the activation state machine (turn, attack lock, held actions).
 * - `model/actionEconomy` — the per-turn budget and the `current.resources` ledger.
 * - `model/affordance` — the frozen affordance record and its play-time state entry.
 * - `model/state` — `EncounterState` itself and its field accessors.
 */

export * from "./model/actionEconomy";
export * from "./model/affordance";
export * from "./model/annotations";
export * from "./model/areaEffects";
export * from "./model/capabilities";
export * from "./model/cell";
export * from "./model/combatant";
export * from "./model/combatantBase";
export * from "./model/rooms";
export * from "./model/side";
export * from "./model/sitrep";
export * from "./model/ground";
export * from "./model/state";
export * from "./model/statuses";
export * from "./model/turn";
export * from "./model/weapons";
