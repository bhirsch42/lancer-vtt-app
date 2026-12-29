/**
 * Shared pure predicates over a resolution's own recorded {@link ResolvedStep} list. Every one of
 * these is needed on BOTH sides of the room/referee split: the room's own hand-chain hooks
 * (`tickBurn`/`tickDangerousTerrain`/`detonateMeltdown`/`fireStatusLostHandlers`/
 * `fireLifecycleTrigger`/`fireActionTaken`/`chainDestroyAndMoveFollowups`, plus the fog-of-war
 * feed-suppression sweep) AND `referee/refereeIntent.ts`'s generic `resolve()`-family composition
 * (the destruction-consequence gate, the post-move recompute gate, the post-resolve auto-reveal
 * sweep). Rather than duplicate the predicate logic on both sides of the split (a drift hazard —
 * "does this step land a destroy" must answer identically everywhere), they live once here as
 * ordinary rules primitives, imported by both.
 */
import type { CombatantId, ResolvedStep } from "@lancer-vtt/domain";

/**
 * Every combatant id a single {@link ResolvedStep} references — the input to the post-resolve
 * fog-of-war sweep: an AoE can catch an ambusher only knowable after fan-out, so the caller scans
 * the resolution's own recorded steps rather than trying to predict it up front.
 * Exhaustive over the `ResolvedStep` union (no `default`) so a future step variant that carries
 * a NEW combatant-id field forces a deliberate decision here, mirroring `commandLabel.ts`'s own
 * exhaustive-switch discipline. `damage` carries its own optional `target` (`resolution-narration`
 * 1.2, additive over the paired `hp_delta`/`heat_delta` step in the same list, which still
 * carries the target too) — returned when present so a `damage` step naming an invisible target
 * is stripped by the fog-of-war/feed-suppression sweep exactly like its paired `hp_delta` already
 * is, INCLUDING the immune case, where a `damage` step is recorded with NO paired `hp_delta` at
 * all (RAW p.68 no-op) and would otherwise leak past the sweep on its own. `source.carrier` is
 * deliberately NOT included here — mirrors `to_hit`'s own `[attacker, target]` never returning
 * `accuracyContributions[].carrier` either: a modifier/rider's conferring carrier is provenance
 * on the NUMBER, not a combatant this step is "about" for fog-of-war purposes.
 */
function stepCombatantIds(step: ResolvedStep): CombatantId[] {
  switch (step.op) {
    case "to_hit":
      return [step.attacker, step.target];
    case "damage":
      return step.target !== undefined ? [step.target] : [];
    case "hp_delta":
    case "heat_delta":
    case "structure_delta":
    case "stress_delta":
    case "table_check":
    case "destroy":
    case "burn_set":
    case "resource_set":
    case "resource_clear":
    case "resource_delta":
    case "move":
    case "move_budget_delta":
    case "forced_move":
    // `discharge_set` names only its wielder — the combatant whose frozen weapon's discharged
    // flag flips (`key` is a weapon instance key, not a combatant).
    case "discharge_set":
    // `affordance_use_set` names only the carrier whose per-affordance use count moved
    // (`key` is an affordance/charge-pool key, not a combatant).
    case "affordance_use_set":
    // `cost_waived` names the combatant whose cost was waived; `by.carrier` is provenance.
    case "cost_waived":
    // `destroy_item` names only its owner — the combatant whose frozen weapon/system is
    // destroyed (`key` is a weapon instance key or system instanceId, not a combatant).
    case "destroy_item":
    // `mine_armed_set`/`concealed_set` each name only their single `target` — a mine's arm
    // flip, or a reveal/re-conceal. `disclosure_set` is the same single-`target` shape — a
    // successful Scan's reveal. `status_suspend_set` names only its single `target` — the
    // carrier whose named status instance's expiry timer (un)froze.
    case "mine_armed_set":
    case "concealed_set":
    case "disclosure_set":
    case "features_revealed":
    case "status_suspend_set":
      return [step.target];
    case "status_add":
    case "status_remove":
      return [step.target, ...(step.source !== undefined ? [step.source] : []), ...(step.partner !== undefined ? [step.partner] : [])];
    case "save":
      return [step.actor];
    case "contest":
      return [step.challenger, step.defender];
    // `miss_chance` (Invisible's pre-roll coin) names both the attacker and the target it
    // missed, mirroring `to_hit`.
    case "miss_chance":
      return [step.attacker, step.target];
    // `spawn_object`/`despawn_object` name the freshly (de)spawned combatant — a newly-placed
    // object can be exactly what an AoE fan-out or a visibility recompute needs to know about,
    // same reasoning as every other spatial step here.
    case "spawn_object":
    case "despawn_object":
      return [step.combatant.id];
    // `ai_cascade_check` names only the checking combatant.
    case "ai_cascade_check":
    // `intercept` (the structure-loss interception window's witness — Custom Paint Job's d6, or a
    // decline) names only the combatant whose structure loss was offered up. It must be here for
    // the same reason `damage`'s optional `target` is: fog-of-war/feed-suppression has to be able
    // to strip an invisible combatant's interception record alongside the `structure_delta` and
    // `hp_delta` steps it sits between, or the record leaks a hidden unit's id.
    case "intercept":
      return [step.target];
    // `area_add`/`area_remove` create/remove a standing
    // AREA record, not a combatant — there is no spawned/despawned combatant id to report here,
    // the way `spawn_object`/`despawn_object` report one. The one combatant an area references
    // is its `source` (whose turn the expiry keys off), so that's what's returned — consistent
    // with every other step here naming the combatant(s) it's actually about.
    case "area_add":
    case "area_remove":
      return [step.area.source];
    // `link` (`decisions/0210`) names the unit acting in the link, the unit it acts on, and every
    // candidate of the random pick that chose it, so a viewer who cannot see one of them loses the
    // marker rather than learning the hidden unit's id from it.
    case "link":
      return [step.actor, ...(step.target !== undefined ? [step.target] : []), ...(step.pick?.from ?? [])];
  }
}

/** Every combatant id a `ResolvedStep[]` references, deduped — the post-resolve sweep's input. */
export function stepsCombatantIds(steps: readonly ResolvedStep[]): CombatantId[] {
  return [...new Set(steps.flatMap(stepCombatantIds))];
}

/**
 * Does this recorded step list land a fresh **destroy** (`op: "destroy", destroyed: true`)?
 * The shared gate every destroy-capable apply site checks before chaining a destruction-
 * consequence sweep: the wreck conversion must fire wherever a resolution's cascade can kill a
 * mech/NPC, not only on the intent path. The
 * audited destroy-capable sites (every resolver that reaches `resolveDamageCascade`, directly
 * or via `heatAsEnergyDamage`):
 *   - the referee's generic `resolve()`-family composition — every attack/tech/overcharge/
 *     stabilize/barrage/ram/overwatch resolution (`referee/refereeIntent.ts`);
 *   - `tickBurn` — a failed end-of-turn burn save cascades the marked burn;
 *   - `tickDangerousTerrain` — a failed check cascades the hazard damage (both its call
 *     sites, post-move and turn-end, share the method);
 *   - `detonateMeltdown` — the melting mech's own destroy is `vaporized` (never a wreck),
 *     but the BURST-2 blast cascades through *bystanders'* structure tables, and a
 *     bystander killed by the blast leaves an ordinary wreck (RAW p.81 annihilates only
 *     the melting mech);
 *   - `fireStatusLostHandlers` — `fireTrigger` over authored handlers; the interpreter's
 *     `add_heat` atom routes through `heatAsEnergyDamage` → `resolveDamageCascade` on a
 *     no-heat-track target, so the seam is destroy-capable even though today's only
 *     handler (Stay of Execution → Stunned) isn't.
 *   - `detonateMine` — a mine's ownerless BURST hits
 *     every `isCharacter` in range (friend AND foe — friendly fire is intended) and cascades each
 *     through `resolveDamageCascade`; a killed bystander/deployer/mover leaves an
 *     ordinary wreck like any other kill.
 * Audited NOT-capable (status/resource/contest steps only, no cascade): hide, disengage,
 * shut down, boot up, self-destruct arm, search, grapple break/release, barrage close,
 * status expiry, spatial recompute, turn-end observers, post-attack observers, save-ends,
 * meltdown tick, recharge, conceal/reveal, mine arm sweep. The manual tier (`apply_status
 * "Destroyed"`, or a hand-minted `apply_resolved`) deliberately does NOT auto-convert — the
 * trigger is scoped to *resolutions*; GM fiat destruction is GM bookkeeping.
 */
export function stepsLandDestroy(steps: readonly ResolvedStep[]): boolean {
  return steps.some((s) => s.op === "destroy" && s.destroyed);
}

/**
 * The shared gate every position-changing apply site checks before chaining a post-move
 * spatial recompute: every combatant id a resolution's OWN recorded steps actually repositioned —
 * a `forced_move` (Knockback, or `move_self_toward_target`'s voluntary reposition — both atoms
 * emit this SAME step shape, `effects/interpret.ts`) or a bare `move` (the co-location
 * drag-along/mount assignment) that landed a real cell (`to !== null` — a `to: null`
 * no-map-answer no-op moved nothing).
 * Deduped: a Blast-Knockback can displace several targets in one resolution, and the caller
 * runs the shared no-`from` recompute chain once per returned id — mirrors {@link
 * stepsLandDestroy}'s shape (a predicate scanning a resolution's own steps for a load-bearing
 * op) but returns the mover id **set** rather than a bare boolean, since `jockeyRecomputer`/
 * `dragRecomputer` key off the exact mover id, not just "did something move."
 *
 * **The site-audit** (mirrors `stepsLandDestroy`'s own enumerated audit — walked every one of
 * that predicate's apply sites to ask "can THIS one land a `forced_move`?"):
 *   - **CAPABLE (wired here)** — every site whose resolution can route through `fireTrigger`/
 *     `interpretEffect` (the atom interpreter `forced_move`/`move_self_toward_target` live in):
 *     the referee's generic `resolve()`-family composition (the primary/most common site, and
 *     Knockback's real-content home); `fireStatusLostHandlers` (`fireTrigger("status", …)` over
 *     authored handlers); `fireLifecycleTrigger` (`fireTrigger(event.family, …)` for
 *     `start_turn`/`end_turn`/`start_round`/`end_round`); `fireActionTaken` (`fireTrigger(
 *     "action", …)`). No AUTHORED content uses `forced_move`/
 *     `move_self_toward_target` at these three trigger-bus sites today — same "capable even
 *     though today's only handler isn't" posture `stepsLandDestroy`'s own doc takes for
 *     `fireStatusLostHandlers`'s heat-cascade case, not a live gap.
 *   - **CAPABLE, and hand-built rather than trigger-driven** — the ONE site that breaks the tidy
 *     "capable ⇔ routes through `interpretEffect`" split below: `bulldozeInto`
 *     (`referee/moveFollowups.ts`) applying `bulldozeSweep`'s steps
 *     (`packages/rules/src/encounter/bulldoze.ts`). It is a
 *     hand-built damage loop in exactly `mine.ts`'s shape and imports neither `interpretEffect`
 *     nor `fireTrigger` — but the run-over is "2d6 kinetic + knockback 2," so it calls
 *     `pushDestination` directly and emits a real `ForcedMoveStep` per run-over target. Its call
 *     site chains `chainDestroyAndMoveFollowups` (destroy AND move halves), not
 *     `spawnDestructionConsequences` alone. **If you add another hand-built step producer that
 *     emits `forced_move`, it belongs on THIS list, not the one below** — the discriminator is
 *     what the steps contain, never which machinery built them.
 *   - **NOT capable (audited, not wired)** — every site whose steps are hand-built damage/save
 *     arithmetic with no `interpretEffect` call anywhere in its call chain, so it structurally
 *     cannot emit a `forced_move`: `resolveJockeyMenu` (distract/shred/damage — `distractSteps`/
 *     `resolveHeatCascade`/`resolveDamageCascade` direct); `tickBurn`/`tickDangerousTerrain`
 *     (`resolveBurnTick`/`resolveDangerousTerrainCheck` — a save + straight `mitigate`/cascade,
 *     `packages/rules/src/encounter/resolve.ts`); `detonateMine`/`resolveDisarmMine`/
 *     `resolveDetonateMine` (all reduce to `resolveMineDetonation`, `packages/rules/src/
 *     encounter/mine.ts` — a hand-built BURST save/cascade loop); `detonateMeltdown`
 *     (`resolveMeltdownBlast`, `packages/rules/src/encounter/meltdown.ts` — same hand-built
 *     shape). None of these five files import `interpretEffect`/`fireTrigger` — but note that is
 *     a description of how they happen to be built, not the reason they're here: `bulldoze.ts`
 *     shares that property and IS capable. What actually puts these five on this list is that
 *     none of them emits a `move`/`forced_move` step at all.
 */
export function stepsMovePosition(steps: readonly ResolvedStep[]): CombatantId[] {
  const landedAMove = (s: ResolvedStep): s is Extract<ResolvedStep, { op: "move" | "forced_move" }> =>
    (s.op === "move" || s.op === "forced_move") && s.to !== null;
  return [...new Set(steps.filter(landedAMove).map((s) => s.target))];
}
