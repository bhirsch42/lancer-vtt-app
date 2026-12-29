/**
 * **The bulldoze sweep** — the engine-side derivation
 * that turns "a Terraforming rig just travelled this path" into (a) the smoothed-flat terrain the
 * swept footprint leaves behind and (b) the run-over consequences for everything the sweep
 * touched. Pure: it reads state and returns commands/steps, applying nothing itself. The caller
 * (`referee/moveFollowups.ts`'s `bulldozeInto`) is what applies them.
 *
 * **Structural precedent: `./mine.ts`'s `resolveMineDetonation`.** Same shape — an engine-side
 * area effect that rolls once off a `DiceSource`, emits a single roll-record `DamageStep`, then
 * lands a damage packet (`resolve/damagePacket.ts`) per target. Deliberately NOT the authored-effects DSL:
 * this is an engine rule the rig carries, not content anyone authored, so it never builds an
 * `EffectContext` or routes through `interpret.ts`.
 *
 * **The three rulings this encodes** (settled — do not re-derive):
 *  1. **Cleared area is the SWEPT PATH, not the destination footprint** — the union of the rig's
 *     footprint over every anchor on the committed path, `from` and `to` inclusive.
 *  2. **Run-over is 2d6 kinetic + knockback 2, applied UNIFORMLY to anything spawned** the sweep
 *     touches — characters and destructible objects alike, with deliberately **no separate
 *     despawn path for objects** (map assets aside, ruling 5): an object takes the same damage and dies to it through
 *     {@link resolveDamageCascade}'s ordinary `destroyOutright` arm. That is why the target
 *     filter below is kind-agnostic (no `isCharacter`/`isObject` split, unlike `mine.ts`, which
 *     genuinely carries two different authored damage values).
 *  3. **Cell terrain flags AND edge terrain are ERASED**, not damaged — they are map layers, not
 *     spawned entities. Hence one whole-map `apply_terrain_map` rather than any damage step.
 *  4. **Nobody is left under the rig** (`projects/rig-stop-in-occupied.md`, developer-ruled
 *     2026-09-24). The rig's own move may END on an occupant (RAW Core p.62 "unless specified").
 *     That occupant takes the ordinary run-over first. If its footprint still overlaps the rig's
 *     final footprint after the knockback, it moves to the nearest free space outside the rig
 *     ({@link nearestFreeAnchor}): nearest by grid distance; ties go to the footprint farther from
 *     the rig's footprint, then farther from the rig's anchor (the cell the knockback pushes away
 *     from), then to the lower `world.key`. No prompt; allies and objects alike. With no free
 *     space anywhere it stays put with a warning, and the move still stands. The shunt is a second
 *     `forced_move` after the knockback's, so the whole move still undoes in one step. Every landing
 *     (knockback or shunt) is judged against the victims already placed earlier in the sweep, so no
 *     two victims end on the same cell.
 *  5. **A map asset is flattened, not run over** (`projects/terraformer-clears-assets.md`,
 *     developer 2026-09-29: "delete them properly on contact"). Every combatant with an `assetId`
 *     (`decisions/0193`) whose footprint touches the band is removed from the encounter in the
 *     sweep's own batch, Destroyed or not: no damage roll, no knockback, no `remains` tile, no
 *     Destroyed marker. A sectioned fallen trunk loses only the sections the band touches. The rig
 *     may end its move on an asset (`movementContext`), and victims may land where one stood.
 *
 * **Why one `apply_terrain_map` and not N `set_terrain`/`set_edge`.** Its inverse captures the
 * **prior whole map** (terrain + edges + radius), so the entire smoothing undoes in a single
 * step — which is exactly the undo semantics a multi-cell sweep needs. N per-cell commands would
 * cost N undos to walk back.
 *
 * **Which edges get erased: every edge INCIDENT to a swept cell**, not merely the edges strictly
 * interior to the swept band. A wall on the boundary of the flattened lane is precisely the thing
 * the rig's blade hits, and leaving it standing would produce a smoothed corridor still fenced in
 * by the walls that defined it. `world.neighbors` is the enumeration seam, so this is grid-shape
 * agnostic (square or hex) like everything else here.
 */
import {
  TERRAFORMING_STATUS,
  edgeMapKey,
  hasStatus,
  isMapAsset,
  isRooted,
  applyResolved,
  rootedVetoWarning,
  worldFor,
  type ApplyTerrainMapCommand,
  type Cell,
  type Combatant,
  type CombatantId,
  type DamageStep,
  type EdgeMap,
  type EncounterState,
  type ForcedMoveStep,
  type ResolvedStep,
  type TerrainMap,
} from "@lancer-vtt/domain";
import type { DiceSource } from "../dice";
import { rollDamage } from "../dice";
import type { DamageReport } from "./resolve";
import { dealDamagePacket } from "./resolve/damagePacket";
import { selfCheckContext } from "./selfCheck";
import { nearestFreeAnchor, pushDestination } from "./effects/spatialAnswerer";
import { immuneToInvoluntaryMovement, smallerCharacterImmunity, smallerCharacterImmunityWarning } from "./effects/seed";
import type { LoadedOverlay } from "./effects/loader";
import { interceptNonAttackDamage, liveCombatant, type NonAttackReactionSpend } from "./nonAttackIntercept";
import { reactionUsesNow } from "./events/gameEvents";
import type { EventLoop } from "./events/loop";

/** The run-over damage the rig deals to everything the sweep touches (ruling 2) — `2d6` kinetic. */
const RUN_OVER_DICE = { count: 2, sides: 6 } as const;

/** The run-over knockback distance in spaces (ruling 2), pushed directly away from the rig's committed anchor. */
const RUN_OVER_KNOCKBACK = 2;

/** Named arguments for {@link bulldozeSweep}. */
export type BulldozeSweepArgs = {
  /** Encounter state **as of just after the rig's `move_token` committed** (the rig sits at the path's last anchor). */
  state: EncounterState;
  /** The rig — the Terraforming mover whose travel produced `path`. */
  moverId: CombatantId;
  /**
   * The committed anchor path, `from` first and `to` last — `@lancer-vtt/domain`'s
   * `movePathAnchors` read against the **pre-move** state. Deliberately passed in rather than
   * re-derived here: the caller already holds the one path the reachability validator computed,
   * and a second derivation is precisely the disagreement this phase must not ship.
   */
  path: readonly Cell[];
  dice: DiceSource;
  /**
   * Recorded prompt answers, keyed by prompt id — threaded to every run-over
   * {@link resolveDamageCascade} below, so a run-over that blows a structure point raises the
   * System Trauma "of your choice" pick to that victim's owner (Core p.80) instead of the engine
   * auto-picking. Supplied by the `request_move` intent path; absent for the raw `move_token`
   * COMMAND path, CLI and replay, which keep the deterministic first-valid pick.
   */
  choices?: Record<string, string>;
  /** Interactive mode — see {@link choices}. An unrecorded pick throws `NeedsDecisionSignal` out through this function's caller. */
  interactive?: boolean;
  /**
   * The room's overlay, which each run-over target's Resistance fold gathers from and which carries
   * Heavy Frame's knockback veto on a larger victim. The rig is the source of the damage, so an
   * attacker-relative grant folds against it: Point-Defense Shield (Core p.297) halves the run-over
   * when the rig is the Cataphract's unique closest hostile. Absent means `SEED_OVERLAY`, which
   * carries no pack NPC feature.
   */
  overlay?: LoadedOverlay;
  /** The intent's event loop: each run-over's damage packet and cascade raise into it. Absent, they land with no event. */
  loop?: EventLoop;
};

/** What a sweep produces — everything the caller needs to apply it as one atomic batch. */
export type BulldozeSweepResult = {
  /** The whole-map terrain/edge replacement erasing everything under the swept band, or `undefined` when the sweep changed no map layer. */
  terrainCommand: Omit<ApplyTerrainMapCommand, "actorId"> | undefined;
  /** The run-over resolution steps (one witness `damage` + per-target cascade + knockback `forced_move`, plus a second `forced_move` for a victim moved clear of the rig, ruling 4), or `[]` when the sweep touched nothing spawned. */
  steps: ResolvedStep[];
  /** Advisory notes — a knockback with no legal destination, or a victim with no free space to move clear of the rig (ruling 4). */
  warnings: string[];
  /** The swept footprint's cell keys (`world.key`), for callers that want to report or assert on the band. */
  sweptKeys: Set<string>;
  /** Every combatant run over, in sweep order — the emitter's report the referee hands to `fireDamageTakenInto` (`decisions/0175`). Absent when the sweep touched nothing spawned. */
  damaged?: DamageReport[];
  /** Every map asset the band touched, in id order (ruling 5): the caller removes each one in the sweep's own batch. */
  flattened: Combatant[];
  /** Reactions an Intercede on this sweep spent (`nonAttackIntercept.ts`), for the caller's `spend_reaction` commands. */
  reactionSpentBy?: NonAttackReactionSpend[];
};

/** `state` with `id` re-anchored at `pos` — the sweep's synthetic landing read, never applied. */
function withPos(state: EncounterState, id: CombatantId, pos: Cell): EncounterState {
  const c = state.combatants[id]!;
  return { ...state, combatants: { ...state.combatants, [id]: { ...c, pos } } };
}

/**
 * Whether `combatantId` is a rig mid-bulldoze — the one gate every caller checks before paying
 * for a sweep. Exported so the followup seam can early-out without constructing anything.
 */
export function isTerraforming(state: EncounterState, combatantId: CombatantId): boolean {
  const c = state.combatants[combatantId];
  return c !== undefined && hasStatus(c.statuses, TERRAFORMING_STATUS);
}

/**
 * Derive the sweep for a Terraforming rig that just travelled `path`. Returns `null` when there is
 * nothing to sweep — the mover is gone, isn't Terraforming, or the path is a single anchor (a
 * placement or a no-op move never bulldozes). Applies nothing; see {@link BulldozeSweepResult}.
 */
export function bulldozeSweep(args: BulldozeSweepArgs): BulldozeSweepResult | null {
  const { state, moverId, path, dice, choices, interactive, overlay, loop } = args;
  const mover = state.combatants[moverId];
  if (mover === undefined || !hasStatus(mover.statuses, TERRAFORMING_STATUS)) return null;
  if (path.length < 2 || mover.pos == null) return null;
  // The rig's FINAL anchor: `move_token` has already applied when the followup chain runs.
  const rigAt = mover.pos;

  const world = worldFor(state);

  // ── the swept band (ruling 1) ────────────────────────────────────────────────────────────
  // The footprint union over every anchor on the path — the same union `movePathCells` builds
  // for the drag preview, so what the table SAW highlighted is what gets flattened.
  const sweptKeys = new Set<string>();
  const sweptCells: Cell[] = [];
  for (const anchor of path) {
    for (const cell of world.footprint(anchor, mover.base.size).cells()) {
      const key = world.key(cell);
      if (sweptKeys.has(key)) continue;
      sweptKeys.add(key);
      sweptCells.push(cell);
    }
  }

  // ── ruling 3: erase the map layers under the band ────────────────────────────────────────
  const terrain: TerrainMap = { ...state.terrain };
  let mapChanged = false;
  for (const key of sweptKeys) {
    if (terrain[key] === undefined) continue;
    delete terrain[key];
    mapChanged = true;
  }
  const edges: EdgeMap = { ...state.edges };
  for (const cell of sweptCells) {
    for (const neighbor of world.neighbors(cell)) {
      const key = edgeMapKey(world, cell, neighbor);
      if (edges[key] === undefined) continue;
      delete edges[key];
      mapChanged = true;
    }
  }
  const terrainCommand = mapChanged
    ? ({ type: "apply_terrain_map", terrain, edges, mapRadius: state.mapRadius } as const)
    : undefined;

  // ── ruling 2: run over everything spawned in the band ────────────────────────────────────
  // Kind-agnostic BY DESIGN — a destructible object is run over on exactly the same terms as a
  // mech, and dies to the damage rather than through any despawn path of its own. Deterministic
  // id order, mirroring `resolveMineDetonation`'s own sorted sweep, so a replay reproduces the
  // per-target dice draws in the same sequence.
  const touched = Object.keys(state.combatants)
    .sort()
    .map((id) => state.combatants[id]!)
    .filter((c) => c.id !== moverId && c.pos != null)
    .filter((c) => world.footprint(c.pos!, c.base.size).cells().some((cell) => sweptKeys.has(world.key(cell))));
  // Ruling 5: a map asset is flattened, Destroyed or not, and never run over.
  const flattened = touched.filter(isMapAsset);
  const targets = touched.filter((c) => !isMapAsset(c) && !hasStatus(c.statuses, "Destroyed"));

  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  const damaged: DamageReport[] = [];
  const spent: NonAttackReactionSpend[] = [];
  if (targets.length > 0) {
    // Rolled ONCE for the whole sweep and dealt to every target — ruling 2's "applied uniformly."
    // Same posture as a mine's burst, and it keeps a bulldoze to a fixed 2-die budget however many
    // things were standing in the lane (which matters for scripted proofs, `LVTT_DICE`).
    const rolled = rollDamage({ source: dice, count: RUN_OVER_DICE.count, sides: RUN_OVER_DICE.sides, crit: false });
    const kept = rolled.draws.filter((_, i) => rolled.kept[i]).map((d) => d.value);
    const preMitigation = kept.reduce((a, b) => a + b, 0);
    const witness: DamageStep = {
      op: "damage",
      dtype: "kinetic",
      dice: kept,
      sides: RUN_OVER_DICE.sides,
      bonus: 0,
      preMitigation,
      ap: false,
      armor: 0,
      resisted: false,
      final: preMitigation,
      crit: false,
    };
    steps.push(witness);

    // Landings are computed against the ALREADY-SMOOTHED map, not the pre-sweep one: the blade
    // clears the ground ahead of the shove, so a unit must not be refused a landing cell by a wall
    // the same sweep just erased. It is a synthetic read that also tracks each victim's landing as
    // the loop goes, so a later victim never lands where an earlier one ended. Nothing is applied.
    // The flattened assets are gone too, so a victim may land where one stood.
    let landState: EncounterState = mapChanged ? { ...state, terrain, edges } : state;
    if (flattened.length > 0) {
      const combatants = { ...landState.combatants };
      for (const asset of flattened) delete combatants[asset.id];
      landState = { ...landState, combatants };
    }
    const rigCells = world.footprint(rigAt, mover.base.size).cells();
    const rigKeys = new Set(rigCells.map((cell) => world.key(cell)));

    for (const entry of targets) {
      // A protector who took an earlier victim's share takes its own from its current HP.
      const target = spent.length > 0 ? liveCombatant(state, steps, entry.id) : entry;
      // Intercede (`nonAttackIntercept.ts`): a protector may take the run-over damage instead,
      // measured from the rig. The victim is still knocked back.
      const intercept = interceptNonAttackDamage({ state, target, source: { combatant: moverId }, emitter: "bulldoze", amount: preMitigation, dtype: "kinetic", choices, interactive, dice, overlay, spentReactions: new Set(spent.map((s) => s.combatantId)) });
      let takerId = target.id;
      if (intercept) {
        spent.push(intercept.spend);
        steps.push(...intercept.steps);
        warnings.push(...intercept.warnings);
        takerId = intercept.protectorId;
      }
      // The damage packet (`resolve/damagePacket.ts`) lands on the state the sweep's earlier steps
      // left. A damage-Immune victim (RAW p.68) takes nothing but is still reported and still knocked back.
      const hit = dealDamagePacket({
        packet: { kind: "damage_packet", source: moverId, target: takerId, instances: [{ dtype: "kinetic", amount: preMitigation }], fromAttack: false, ap: false },
        state: steps.length > 0 ? applyResolved(state, steps) : state,
        dice,
        overlay,
        choices,
        interactive,
        selfCheck: selfCheckContext(state, overlay, { loop }),
        loop,
      });
      steps.push(...hit.steps);
      warnings.push(...hit.warnings);
      damaged.push(hit.report);

      // A rooted object that is not a map asset (hand-authored data; the catalogue is the only
      // source of `rooted`) takes the damage and stays where it is.
      if (isRooted(target)) {
        warnings.push(rootedVetoWarning(target, "knocked back"));
        continue;
      }

      // Heavy Frame: a victim larger than the rig and immune to being moved by smaller
      // characters takes the damage but is not knocked back. Ruling 4 below still applies: if the
      // rig parked on it, it is moved clear, since the veto covers the push, not an overlap the
      // map cannot hold.
      const vetoedBy = smallerCharacterImmunity({ state, targetId: target.id, actorId: moverId, blocks: "forced_move", ...(overlay !== undefined ? { overlay } : {}) });
      let landed: Cell;
      if (vetoedBy !== undefined) {
        warnings.push(smallerCharacterImmunityWarning({ state, targetId: target.id, actorId: moverId, source: vetoedBy, what: "knocked back" }));
        landed = target.pos!;
      } else if (immuneToInvoluntaryMovement({ state, targetId: target.id, ...(overlay !== undefined ? { overlay } : {}) })) {
        warnings.push(`${target.name}: IMMUNE — can't be moved involuntarily; not knocked back.`);
        landed = target.pos!;
      } else {
        // Knockback 2, straight away from the rig's committed anchor. `pushDestination` owns the
        // walk-and-back-off legality (map edge, blockers, footprint fit) and answers `null` when
        // there is nowhere to go — recorded as an honest no-op `forced_move`, the same convention
        // `interpretForcedMove` uses for the authored Knockback tag rather than faking a cell.
        const to = pushDestination({
          state: landState,
          targetId: target.id,
          dist: RUN_OVER_KNOCKBACK,
          awayFromId: moverId,
        });
        if (to === null) {
          warnings.push(
            `bulldoze: could not place ${target.id}'s ${RUN_OVER_KNOCKBACK}-space knockback (no map answer — recorded as a no-op)`,
          );
        }
        const push: ForcedMoveStep = {
          op: "forced_move",
          target: target.id,
          from: target.pos ?? null,
          to,
          distance: RUN_OVER_KNOCKBACK,
        };
        steps.push(push);
        landed = to ?? target.pos!;
        landState = withPos(landState, target.id, landed);
      }

      // Ruling 4: still under the rig's final footprint after the knockback, so move it to the
      // nearest free space outside it. A second `forced_move` rather than a rewritten knockback, so
      // the record keeps "knocked back 2" honest and the inverse walks both hops back in order.
      if (!world.footprint(landed, target.base.size).cells().some((cell) => rigKeys.has(world.key(cell)))) continue;
      const clear = nearestFreeAnchor({ state: landState, targetId: target.id, avoidKeys: rigKeys, awayFrom: [rigCells, [rigAt]] });
      if (clear === null) {
        warnings.push(`bulldoze: no free space to move ${target.id} clear of the rig's footprint — left in place`);
        continue;
      }
      steps.push({ op: "forced_move", target: target.id, from: landed, to: clear, distance: world.distance(landed, clear) });
      landState = withPos(landState, target.id, clear);
    }
  }

  return { terrainCommand, steps, warnings, sweptKeys, flattened, ...(damaged.length > 0 ? { damaged } : {}), ...(spent.length > 0 ? { reactionSpentBy: reactionUsesNow(spent)! } : {}) };
}
