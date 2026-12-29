/**
 * Spawn adapters — the door a new entity type comes in through.
 *
 * A spawn adapter takes a *source* (a roster mech, an NPC class block, …) and
 * produces a fully-frozen {@link Combatant} `base` block, snapshotting the
 * source's stats **once** at deploy time. The encounter reducer
 * (`@lancer-vtt/domain`) thereafter tracks `current` values over that frozen
 * base and never re-derives it — editing the source mech mid-fight does not
 * retroactively change the deployed combatant.
 *
 * Rules code dispatches on **capability presence** (`isActor`, `hasHeatTrack`, …), never by
 * enumerating `kind`, so **a new entity type costs an adapter here and nothing else** — never a
 * predicate sweep across the rules layer. What an adapter freezes IS the capability set: base
 * clusters (heat/structure/stress tracks, `objectProfile`, `pilotBlock`, `destructionOutcome`,
 * `allegiance`, `coreActionIds`) are spawn-frozen; statuses are the runtime-attachable lane.
 * Pick the lane by whether the capability can change mid-fight.
 *
 * These live in `@lancer-vtt/rules` (not `@lancer-vtt/domain`) because the mech
 * adapter needs {@link compute} — and `@lancer-vtt/domain` must never depend on
 * `@lancer-vtt/rules` (the one-way raw→computed dependency the roster enforces).
 * The reducer stays pure and reference-free: a driver calls a spawn adapter to
 * build the `Combatant`, then issues an `add_combatant` command carrying it.
 *
 * The adapters: **mech** (roster mech → `compute` → frozen base), **npc** (NPC-stat
 * normalization; unit-tested against a synthetic block since free/core data ships no NPC
 * content), and **object** (a plain RAW-default stat block, no compendium lookup at all: unlike
 * mech/npc, an object has no source to freeze *from*, so the caller supplies the shape directly).
 *
 * **This file is the module's public face, nothing more.** The implementation lives in `spawn/`,
 * split by seam — the three freeze passes the adapters share (`spawn/loadoutFreeze.ts` for
 * weapons/mounts/systems, `spawn/effectFreeze.ts` for effect-bearing entity ids,
 * `spawn/actionFreeze.ts` for granted actions and their usage caps), the shared `spawn/types.ts`
 * vocabulary, and then one file per adapter: `spawn/mech.ts`, `spawn/pilot.ts`, `spawn/drone.ts`,
 * `spawn/npc.ts`, `spawn/object.ts`, `spawn/mine.ts`. Every symbol below is re-exported by name
 * rather than with a blanket `export *`, so a freeze helper that one module exports only for a
 * sibling to import does not silently widen this module's public surface.
 */

export type { SpawnResult } from "./spawn/types";

export { resolvePilotRangeBonus, freezeSystems } from "./spawn/loadoutFreeze";

export { slugifySnake, frameTraitEffectEntries, frameEffectEntries, freezeFrameTraitEffectIds, freezePilotEffectIds } from "./spawn/effectFreeze";

export { spawnMech, freezeMechWeapons } from "./spawn/mech";
export type { SpawnMechArgs } from "./spawn/mech";

export { spawnPilot, freezePilotGearWeapons } from "./spawn/pilot";
export type { SpawnPilotArgs } from "./spawn/pilot";

export { spawnDrone } from "./spawn/drone";
export type { SpawnDroneArgs } from "./spawn/drone";

export {
  resolveOriginFeatures,
  composeNpcFeatures,
  computeNpcOptionalBudgets,
  resolveNpcStats,
  applyNpcStatBonuses,
  spawnNpc,
} from "./spawn/npc";
export type {
  NpcClassBlock,
  NpcTemplateBlock,
  NpcStatBlock,
  NpcTier,
  NpcComposition,
  ComposeNpcFeaturesArgs,
  NpcOptionalBudget,
  NpcOptionalBudgets,
  ResolvedNpcStats,
  NpcBonusPassResult,
  SpawnNpcArgs,
} from "./spawn/npc";

export { spawnAsset, spawnObject, spawnObjectGroup } from "./spawn/object";
export type { AssetAxis, SpawnAssetArgs, SpawnAssetResult, SpawnObjectArgs, SpawnObjectGroupArgs } from "./spawn/object";

export { spawnMine, gearDeployableMineProfile, spawnMineFromGear } from "./spawn/mine";
export type { SpawnMineArgs, GearMineProfileArgs, SpawnMineFromGearArgs } from "./spawn/mine";
