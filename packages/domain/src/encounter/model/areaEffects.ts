import type { Cell } from "./cell";
import type { CombatantId } from "./combatant";
import type { StatusExpiry } from "./statuses";

/** uuid identifying an {@link AreaEffect} within an encounter. */
export type AreaEffectId = string;

/**
 * What a standing area grants, read live like cover:
 * - `soft_cover`: everyone inside has soft cover, and the area softens any line drawn through it
 *   (a Smoke Grenade's cloud; `areaContributions.ts`).
 * - `outside_attack_difficulty`: a ranged or melee attack on a character inside, made from
 *   outside, takes +1 Difficulty (the ENCLAVE-Pattern Support Shield's dome;
 *   `outsideAttackDifficultyAreas`). It grants no cover.
 * - `blind_out`: a character other than the area's `source`, at least partly inside, can't draw
 *   line of sight to a target with no space inside it (the Flash Grenade's zone of blinding light;
 *   `sightCut` in `@lancer-vtt/rules`). It grants no cover.
 * - `no_reactions`: characters inside, other than its source, can't take reactions (Wandering
 *   Nightmare's distorted timeflow; `noReactionsAreaHolding`).
 * - `none`: nothing; the area exists for its entry's `on:"aura"` clauses (Accelerate's marked spaces).
 */
export type AreaGrant = "soft_cover" | "outside_attack_difficulty" | "blind_out" | "no_reactions" | "none";

/**
 * A **standing area effect on the map** — the record a thrown Smoke Grenade creates. One
 * record per cloud, storing the **template** (`origin` + `shape` + `size`), never
 * per-cell membership: `areaContributions.ts` materializes it to cells on demand via
 * `world.disk` — the same grid-agnostic geometry `enumerateArea` (`@lancer-vtt/rules`'
 * `spatialQuery.ts`) uses, so hex and square work identically for free. Per-cloud
 * identity (not per-cell) is required anyway: dispersing one of two overlapping clouds
 * needs to know which cells were whose.
 *
 * **Deliberately neither terrain nor a `Combatant`.** Terrain carries no `source`/`expiry`
 * and gets clobbered by scene presets, the GM eraser's replace semantics, and
 * overlapping-cloud restore; a `Combatant`'s footprint is a Size-N dilated block, not a
 * disk, so a Blast isn't expressible as one.
 *
 * **`shape` and `grants` are deliberately narrow** — `shape` is `"disk"` only, and `grants` is
 * {@link AreaGrant}'s values. Each field is present (not a hardcoded assumption elsewhere) so
 * a later area can widen its union without a shape change. **Do not speculatively widen either
 * vocabulary.**
 *
 * **Cover is a live positional query, never a stamped status**: nothing ever writes a
 * status onto a combatant standing in the cloud. `areaContributions.ts` folds every live
 * `AreaEffect` into the SAME `softCell` closure `terrainVisibility` builds from terrain +
 * object contributions, so walking in/out of the cloud costs **zero** area-specific code
 * — the very next cover query already reflects wherever the unit now stands.
 */
export type AreaEffect = {
  id: AreaEffectId;
  /** The template center — the `site` the throw resolved at (draw-and-record). */
  origin: Cell;
  /** Disk only. `line`/`cone` are held-open port slots, same vocabulary as the effects DSL's `AreaSelector` — do not widen speculatively. */
  shape: "disk";
  /** Radius — Blast 2 / Burst 3. */
  size: number;
  /** What the area grants ({@link AreaGrant}). */
  grants: AreaGrant;
  /**
   * The overlay entry that made the area (`create_area`'s activation entry). Its `on:"aura"`
   * clauses act on the characters inside, `self` = {@link source}, at the moments the referee
   * wires for areas (turn start). Absent for an area no entry made, which then only grants.
   */
  entry?: string;
  /**
   * The other space of a two-space mark (Accelerate: "pushed ... towards the other space"), which
   * its clauses read as `forced_move { toward: "pair" }`. Absent for a single area.
   */
  pair?: Cell;
  /** The combatant whose turn the expiry keys off (e.g. the thrower, for a `source`-keyed `turn` expiry). */
  source: CombatantId;
  /** Reuses the status duration vocabulary verbatim — `{ kind: "turn", edge: "end", who: "source" }` is RAW's "until the end of your next turn". */
  expiry: StatusExpiry;
  /**
   * The application turn — {@link ActivationState.turnOrdinal}'s live value at creation,
   * stamped unconditionally. Unlike {@link StatusInstance.appliedTurn} this is required,
   * not optional: `AreaEffect` has a small, closed set of creation sites and every one of
   * them has a live `ActivationState` in hand. See {@link StatusInstance.appliedTurn} for
   * the first-turn-punt rationale — identical here.
   */
  appliedTurn: number;
}
