import type { Affordance } from "./affordance";
import type { CombatantId } from "./combatant";
import type { Side } from "./side";
import type { DamageType, FrozenNpcFeature, WeaponProfile, WeaponRange } from "./weapons";
import type { TileTypeId } from "../tiles";

/**
 * The **frozen base** of a combatant — everything snapshotted once, at spawn, by a spawn
 * adapter, plus the sub-profiles that hang off it.
 *
 * The freeze is the invariant this whole module exists to hold: after spawn, `base` is
 * immutable for the life of the deployed combatant. The encounter tracks `current` values
 * over it and never re-derives it from the source, so editing a source mech mid-encounter
 * does NOT retroactively change the deployed combatant. The one sanctioned exception is the
 * GM's logged `edit_combatant_base`, which replaces the base wholesale and records the new
 * one on the forward log so replay reproduces it.
 *
 * Two conventions run through every field:
 *
 * - **Capability presence, not kind.** Track membership is expressed by a field being
 *   present or absent (`maxHeat`, `maxStructure`, `maxStress`, `objectProfile`), and it is
 *   read through the predicates in `./capabilities`, never by a direct
 *   `=== undefined` check at a new call site.
 * - **Additive and optional.** A frozen base written before a field existed simply omits
 *   it, and every reader degrades honestly rather than crashing. Read optional fields
 *   defensively.
 */

/**
 * An `object`/`deployable` combatant's **spatial contribution profile** — deliberately
 * mirroring `TerrainProperties`'s flag vocabulary (`blocksMovement`/`blocksSight`/`cover`) so the
 * object-contributions seam folds a placed object's footprint into the SAME
 * `terrainVisibility`/`movementContext` closures terrain already feeds. One seam, not a
 * parallel geometry. A wall sets all three; a smoke deployable sets only `cover: "soft"`
 * (it doesn't block movement or sight, just grants concealment). Every field is optional —
 * an object with no profile contributes nothing (a purely cosmetic prop).
 *
 * **Only meaningful for `object`/`deployable` kinds.** A **Destroyed** object's
 * contributions are gated off entirely regardless of this profile — a wall stops blocking
 * and covering the instant it is destroyed.
 */
export type ObjectProfile = {
  /**
   * Solid to movement — mirrors `TerrainProperties.blocksMovement`. A live object/deployable whose
   * profile omits this or sets it `false` does not block occupancy at all: it exits the
   * `blocked`/`noStop` classification entirely and contributes only its {@link moveCost}.
   * Only `true` makes it unconditionally solid (the Wall/Boulder presets author it).
   */
  blocksMovement?: boolean;
  /**
   * **Full-height** — solid even to a Flying mover, mirroring `TerrainProperties.blocksFlight`.
   * Absent means flyable: RAW p.63 has a flyer "ignore obstructions as long as it is physically
   * possible", so a Wall/Boulder object is passed over by default; a floor-to-ceiling wall is the
   * exception, since a flyer can't get over it. Read by `movement.ts`'s `classifyOccupant`, which
   * keeps such an occupant `"blocked"` in its Flying tier instead of clearing it. A Terraforming
   * rig still drives through it (that is a ground-level demolition, not flight).
   *
   * **Only meaningful alongside `blocksMovement: true`** (same coupling as the terrain flag,
   * `flight-relevant-terrain` D1). `spawnObject` drops it otherwise, and a hand-built profile that
   * sets it without `blocksMovement` is inert anyway, because `movementContext` filters out a
   * non-blocking object before `classifyOccupant` runs.
   */
  blocksFlight?: boolean;
  /** Blocks a sightline passing through the object's footprint — mirrors `TerrainProperties.blocksSight`. */
  blocksSight?: boolean;
  /** Cover the object's footprint grants — mirrors `TerrainProperties.cover`. */
  cover?: "none" | "soft" | "hard";
  /**
   * Difficult-terrain move cost to enter the object's footprint — mirrors
   * `TerrainProperties.moveCost`. Folded into the movement closure as
   * `max(terrainCost, objectCost)` per cell, so an object's cost only ever adds difficulty
   * on top of terrain and never lowers it. Absent or `<= 1` means no extra cost. Meaningful
   * independently of {@link blocksMovement}: a passable object (a wreck) can still be
   * difficult terrain to cross.
   */
  moveCost?: number;
  /**
   * **This object is a toggleable door** — authored-frozen like every other field here: it
   * marks the combatant as a door once and for all at spawn, and never flips. The profile
   * above it (`blocksMovement`/`blocksSight`/`cover`) is authored as the door's SHUT state.
   *
   * The door's live, mutable open/shut state is NOT a second profile field — it is the
   * presence or absence of the `"Open"` status (toggled via `set_door_state`), read through
   * {@link isOpenDoor}. Every seam that treats an open door as fully passable or
   * see-through MUST check that predicate, not the bare "Open" status name, so a free-text
   * "Open" on a plain wall can never make it passable. Absent for every non-door object.
   */
  door?: true;
  /**
   * **Rooted in the ground** (`decisions/0193` point 5): no rules-driven forced move shifts it —
   * knockback, push, pull, and the rig's knockback and shunt all leave it in place with a warning
   * ({@link isRooted}). A GM `place_token`/`teleport_token` still moves it. A Terraforming rig may
   * drive through and end its move on a map asset, rooted or not, because its sweep removes the
   * asset (`projects/terraformer-clears-assets.md`); a rooted object with no `assetId` it may drive
   * through but not park on (`movementContext`'s `bulldozeFollows` path). Set by the map-asset catalogue (`MAP_ASSETS`); absent everywhere else.
   */
  rooted?: boolean;
  /**
   * The tile the object leaves over its footprint when destroyed (`decisions/0193` point 5): a
   * felled scale tree leaves `deadfall`. Painted by the destroy-consequence asset sweep, which
   * unplaces the object in the same batch. A Terraforming rig's sweep removes an asset without
   * painting it. Absent means the destroyed object leaves the terrain under it as it was.
   */
  remains?: TileTypeId;
}

/**
 * A mine's **arm state and detonation payload** — a `deployable`-kind combatant's
 * mine-specific facts. A sibling of {@link ObjectProfile} in *shape* only: unlike
 * `objectProfile`, which lives frozen inside {@link CombatantBase}, `mineProfile` is a
 * **top-level `Combatant` field**, because one of its sub-fields — {@link armed} — is NOT
 * frozen: it flips `false → true` at the deployer's turn-end via a dedicated
 * `mine_armed_set` grounded step, never a manual edit. Every other sub-field (the
 * detonation payload) IS frozen at deploy and never rewritten.
 *
 * **`deployable`-only in practice**: nothing stops another kind from carrying it, but only
 * `spawnMine` sets it.
 */
export type MineProfile = {
  /**
   * Whether this mine is live. `false` at deploy for a mine with a {@link deployedBy} (it
   * arms later, at that combatant's own turn-end); `true` at deploy when {@link deployedBy}
   * is omitted — a GM-setup mine placed with no turn in progress "arms immediately"
   * (Core p.106), there being no future turn-end to wait for. Mutated ONLY by the turn-end
   * arm sweep; the post-move trigger sweep reads this to decide which placed mines are live.
   */
  armed: boolean;
  /**
   * The **BURST radius** the detonation covers (footprint-to-footprint, measured from the
   * mine's own cell). RAW gives no default; a mine-tagged system authors its own (Core
   * p.106: "a mine creates a BURST attack starting from the space in which it was placed").
   * Distinct from the fixed Range-1 TRIGGER adjacency ("any character enters an adjacent
   * space") — a mine's blast can be wider than the single adjacent cell that sets it off.
   */
  burstRadius: number;
  /**
   * Pre-mitigation damage dealt to each {@link isCharacter} caught in the burst. Either a
   * flat number (Thermite Charge's `3`) or a **rolled** dice spec `{ count, sides }` for a
   * mine whose RAW damage is dice (HEX Charges' Explosive Mine: `2d6`).
   * `resolveMineDetonation` rolls a dice spec **once** for the whole burst — every target in
   * range shares the SAME pre-mitigation roll, individually mitigated and saved after,
   * mirroring a weapon's damage roll and never re-rolled per target — and records the draws
   * in an emitted `DamageStep` so replay reads them back rather than re-rolling. A flat
   * number takes neither the roll nor the extra step.
   *
   * **Absent means a genuinely DAMAGELESS mine — not a zero-damage one.** The Smoke Mine
   * (Core p.106) deals no damage at all; it only fills its Burst with soft cover.
   * `resolveMineDetonation` skips the character-damage arm ENTIRELY when this is absent — no
   * roll, no `save` step, no mitigate/cascade, no `DamageStep`, no `hp_delta` — rather than
   * rolling and dealing `0`, which would still emit a save and a zero `hp_delta`.
   * {@link objectDamage} and {@link areaGrants} are fully independent and untouched by this:
   * a mine may omit `damage` and still carry `objectDamage` (it hits objects but not
   * characters) and/or `areaGrants`, or omit all three (`spawnMine` has its own "at least one
   * payload" guard).
   */
  damage?: number | { count: number; sides: number };
  /**
   * The damage type — mitigated through the normal Armor path (Core p.106 gives a mine no
   * armor exemption). **Restricted to the three physical types** (`kinetic`/`energy`/
   * `explosive`): `spawnMine` rejects `burn`/`heat`/`variable`, since the ownerless burst
   * reuses the SAME simple mitigate-then-cascade shape the meltdown blast and
   * dangerous-terrain checks do, not the full weapon damage-type router — those two types
   * would silently mis-route through this simpler path.
   *
   * **Required EXACTLY when {@link damage} or {@link objectDamage} is set, omittable
   * otherwise.** An area-only mine (the Smoke Mine: Burst 3, soft cover, ally-triggered, no
   * damage of any kind) has no damage payload to type, and authoring a `damageType` on it
   * would be a value nothing reads — actively misleading the next reader into thinking the
   * mine deals damage. `spawnMine` enforces the pairing at construction time (a payload with
   * no `damageType` is a rejection, not a coercion); every read of it sits behind an arm that
   * only runs when a damage payload exists.
   */
  damageType?: DamageType;
  /**
   * The forced-save axis — **read**, not decoration: `resolveMineDetonation` resolves the
   * defender's bonus through `saveBonusFor(target, axis)`, so a SYSTEMS mine really does roll
   * `base.systems` (`decisions/0163`; before that fix every forced save rolled the same flat
   * `base.save`, which was the save TARGET, and could not fail). Absent = **auto-hit** (Core
   * p.106's default: "no save is allowed" when a mine's system doesn't say otherwise), so the
   * target takes full damage with no roll. When set, a hit rolls `d20 + saveBonusFor(target,
   * axis)` vs {@link saveDc}; a pass halves the damage (rounded up), a fail takes it in full.
   */
  saveAxis?: string;
  /** The save DC — required (and only meaningful) when {@link saveAxis} is set. */
  saveDc?: number;
  /**
   * Whether the character-hit {@link damage} is **AP** (Armor-Piercing): bypasses the
   * target's Armor entirely, mirroring a weapon's `tg_ap` tag through the same mitigation.
   * Absent/`false` is the ordinary Armor-mitigated path.
   */
  ap?: boolean;
  /**
   * A SEPARATE pre-mitigation damage value dealt to every {@link isObject} combatant caught
   * in the burst, auto-hit — **no save**, unlike the character path's optional
   * {@link saveAxis}, RAW giving objects no save to avoid damage at all. Reuses
   * {@link damageType} (the two hit-classes share one damage type on every mine checked to
   * date) and {@link ap} (the same AP-ness applies to both hits on a mine like Thermite
   * Charge — it isn't a per-hit-class flag). Absent means this mine does NOT hit objects.
   */
  objectDamage?: number;
  /**
   * This mine creates a standing {@link AreaEffect} on detonation, INSTEAD OF (or beside)
   * dealing damage. `"soft_cover"` is the only value {@link AreaEffect.grants} takes today —
   * do not widen speculatively — and it is the Smoke Mine's whole payload (Core p.106: fills
   * its Burst with a cloud of soft cover, deals no damage at all).
   *
   * **The created disk's radius reuses {@link burstRadius} — deliberately no second radius
   * field.** A mine has ONE detonation-radius concept, and every mine checked to date that
   * carries an area payload has no damage payload to give `burstRadius` a competing meaning.
   * If RAW ever prints one whose two radii genuinely differ, split the field then.
   *
   * Absent means no area is ever created — the area arm is skipped entirely. See
   * `resolveMineDetonation` for how the created {@link AreaEffect.source} is resolved (the
   * DETONATING character, threaded in explicitly — never the deployer, never guessed) and
   * what happens when that detonator is unknown (an honest no-op, never a phantom cloud).
   */
  areaGrants?: "soft_cover";
  /**
   * The **deploying combatant** — frozen at spawn, read only by the turn-end arm sweep
   * (`ended === deployedBy` arms this mine). Absent marks a GM-setup mine placed with no
   * turn in progress, which arms immediately at spawn instead (see {@link armed}): there
   * being no `deployedBy` combatant means there is no future turn-end that could arm it.
   */
  deployedBy?: CombatantId;
  /**
   * An authorable OVERRIDE of the RAW default trigger predicate. Core p.106's MINE tag: "…
   * **unless otherwise specified** — is triggered when any character enters an adjacent
   * space." Absent reproduces that default: `resolveMineTriggers` fires for ANY
   * {@link isCharacter}, any side, the deployer included.
   *
   * `"ally"` is the Smoke Mine's "otherwise specified" case (its printed detail: "detonates
   * when any **allied** character moves over or adjacent to it") — it narrows the trigger to
   * a mover on the SAME side as this mine's OWN {@link deployedBy}.
   *
   * **Resolved against the DEPLOYER, never this mine's own `base.allegiance`.** A deployed
   * mine now stamps its deployer's side, so `sideOf(mine)` would usually give the same
   * answer — but {@link deployedBy} names a specific *combatant*, which is strictly more
   * precise than a side, and it is what lets an `"ally"`-triggered mine with no deployer (a
   * GM-setup mine) fail CLOSED, never admitting a mover via the proximity trigger. A
   * `sideOf(mine)` read has no "no deployer" state to detect: it would answer `"npc"` and
   * admit every NPC.
   *
   * `"remote"` is Thermite Charge's RAW text ("this charge must be remotely detonated as a
   * quick action"): the mine NEVER proximity-triggers, for any mover of any side — its only
   * detonation path is the ownership-gated Quick-action detonate pair. **Enforced in
   * `mineAdmitsTrigger`, NOT by suppressing {@link armed}** — the mine still arms normally at
   * the deployer's turn-end, so `armed` keeps its one meaning ("past the deployer's walk-away
   * window") for every mine regardless of trigger kind.
   *
   * `"flying"` is the Bouncing Mine's "detonates when a flying character passes over or adjacent
   * to it": only a mover carrying `Flying` sets it off. RAW's "up to 10 spaces high" is not
   * modelled, since the board keeps no altitude; every flyer counts.
   *
   * Deliberately a narrow, closed union — not a free-form trigger-predicate DSL. It models
   * the values real content needs; a later value widens the union without a reshape.
   */
  trigger?: "ally" | "remote" | "flying";
  /**
   * The detonation catches ONE character instead of the whole burst: the detonating character
   * picks it from the characters within {@link burstRadius} of the mine (the Grounding Mine:
   * "affecting a single character within range 5 of the mine"). The radius is reused as the
   * pick range, so there is still one detonation-radius concept. Absent means the ordinary
   * burst, every character in range.
   */
  singleTarget?: true;
  /**
   * The deploying `deploy_mine` atom authors `on_fail`/`on_pass` clauses, run per caught
   * character after its save (`resolveMineDetonation`). The clauses themselves stay on the
   * overlay entry the mine's `deployedFrom` names, the drone-aura precedent (`decisions/0201`),
   * so this flag only says there are some: it counts as a payload, and it makes a damageless
   * mine still catch characters.
   */
  clauses?: true;
  /**
   * What sets the mine off. Absent is the MINE tag's default, a character newly within Range 1.
   * `"over"`: a character whose move walks into the mine's own space, along the move's path (the
   * drone-aura walker, `moveWalk`), so passing over it counts; such a detonation catches only that
   * character. Webjaw Snare ("triggered when any character moves over it") and Javelin Rockets ("a
   * character moves into or passes above a chosen space"; RAW's "no more than 10 spaces up" is not
   * modelled, the board keeps no altitude).
   */
  reach?: "over";
  /**
   * `"detonator"`: the detonation catches only the character that set it off, not everyone in
   * {@link burstRadius} (the Blink Mine: "the character that triggered it"). A `reach: "over"` mine
   * already catches only its mover. Absent: the ordinary burst.
   */
  catches?: "detonator";
  /** `"deployer_turn_start"`: the mine is removed, unfired, at the start of its deployer's next turn (Javelin Rockets: "until the start of your next turn"). Absent: it lasts until it goes off or is disarmed. */
  expires?: "deployer_turn_start";
  /**
   * The mine stays on the map as an object once it goes off, instead of vanishing: a plain,
   * revealed deployable of this name, HP and Evasion on the mine's space, that can be attacked
   * (Webjaw Snare: "can't be attacked until it is triggered"). The detonation's clauses bind it as
   * `self`, so a status they plant with a `{kind:"turn", who:"source"}` expiry lasts until the
   * object is destroyed (it never takes a turn; `source_gone` ends the status when
   * it goes).
   */
  leaves?: { name: string; hp: number; evasion: number };
}

/**
 * A static effect a drone's aura applies to the characters inside it (`ll1-drones` D3,
 * `decisions/0201`), each read at one existing site:
 * - `ally_soft_cover`: a ranged attack's cover against a character on the drone's side floors to
 *   soft (`foldAttackCover`). The drone counts, as RAW Hive says.
 * - `deny_invisible`: a character hostile to the drone loses Invisible's miss chance (the
 *   target-side modifier fold).
 * - `deny_hide`: a character hostile to the drone can't take the Hide action (the Hide gate).
 */
export type AuraFacet = "ally_soft_cover" | "deny_invisible" | "deny_hide";

/**
 * A deployed drone's **aura**: a Burst of {@link radius} around the drone that moves with it
 * (`ll1-drones` D2, `decisions/0201`). A top-level `Combatant` field like {@link MineProfile},
 * frozen at deploy by `deploy_object.aura`. The field is wherever the drone is, so a move, a
 * redeploy, a recall or a destruction needs no sync: an unplaced or Destroyed drone projects
 * nothing (`liveAuras`). The deployer and the entry whose `on:"aura"` clauses fire are read off the
 * drone's `deployedFrom`, not repeated here.
 */
export type AuraProfile = {
  /** The Burst radius around the drone's space (Hive, Lotus and Sentinel: 2). */
  radius: number;
  /** The static facets the field applies. Absent when the aura only fires clauses. */
  facets?: AuraFacet[];
};

/**
 * A mech's **frozen on-foot pilot block** — the pilot's computed stats plus callsign/name
 * and its gear-weapon {@link WeaponProfile}s, snapshotted **once** at `spawnMech` alongside
 * the rest of `base`. Dismount/Eject/destruction mint the on-foot pilot combatant purely
 * from THIS frozen block, never a live roster or compendium read mid-encounter: an
 * in-encounter action must not depend on live roster state, and must tolerate a
 * since-deleted or since-edited roster pilot.
 *
 * **Deliberately duck-typed, not `@lancer-vtt/rules`' `ComputedPilotStats`** —
 * `@lancer-vtt/domain` must never depend on `@lancer-vtt/rules`, so the shape is copied
 * field-for-field instead of imported.
 *
 * **Mech-only, additive/optional**: absent for every non-mech kind, and Dismount/Eject
 * reject cleanly ("this mech carries no pilot data") rather than crash.
 */
export type FrozenPilotBlock = {
  /** The pilot's callsign, falling back to its name (mirrors `spawnPilot`'s own `name` pick). */
  callsign: string;
  /** The pilot's full name (the fallback when `callsign` is blank). */
  name: string;
  /** Constant 0.5 — no `pilot_size` bonus id exists in COMP/CON. */
  size: number;
  /** `6 + grit`, post `pilot_hp`. */
  hp: number;
  /** `0`, post `pilot_armor`. */
  armor: number;
  /** `10`, post `pilot_evasion`. */
  evasion: number;
  /** `10`, post `pilot_edef`. */
  edef: number;
  /** `4`, post `pilot_speed`. */
  speed: number;
  /** Constant 5 — no `pilot_sensor` bonus id exists in COMP/CON. */
  sensorRange: number;
  /**
   * `10 + grit` — the on-foot pilot's **save TARGET**, not its roll bonus. Deliberately still
   * named `save` (this block is persisted on every mech base and renaming it would cost a
   * migration branch of its own for no reader's benefit); `spawnDismountedPilot` freezes it
   * into {@link CombatantBase.saveTarget} and derives the pilot's roll bonus from
   * {@link attackBonus}, which IS grit — the RAW `:3970` unmounted carve-out.
   */
  save: number;
  /** Equals `grit`. */
  attackBonus: number;
  /** The pilot's gear-weapon {@link WeaponProfile}s, frozen through the same machinery `spawnPilot` uses. */
  weapons: WeaponProfile[];
  /**
   * The pilot's gear-EFFECT-bearing entity ids — the direct mirror of
   * {@link CombatantBase.pilotGearEffectIds}, frozen here so a Dismount/Eject-minted on-foot
   * pilot carries the SAME gear-effect vector a direct `spawnPilot` deploy does (Frag
   * Grenades, Patch, Corrective, Mobility Hardsuit's Boost-gated Flying, …). Crossing the
   * mech↔pilot boundary must not silently drop a pilot's carried gear effects. Omitted when
   * the pilot carries no gear.
   */
  pilotGearEffectIds?: string[];
  /**
   * The pilot's gear-granted **affordance records** — the direct mirror of
   * {@link CombatantBase.affordances}, frozen via the SAME helper `spawnPilot` calls, so a
   * Dismount/Eject-minted on-foot pilot carries the record table a direct `spawnPilot` deploy
   * carries rather than none at all: `spawnDismountedPilot` copies this straight onto the minted
   * combatant's base. It is the ONE frozen action-economy fact a pilot block carries — the
   * separate `actionIds` + `actionUsageCaps` maps beside it were deleted in `affordance-table`
   * Phase 3.1.
   *
   * Pilot gear's `Limited {N}` rides each record's `limited: {max}`, unpooled (no shipped pilot-gear
   * item mints more than one affordance). Omitted when the pilot's gear grants no actions.
   */
  affordances?: Affordance[];
  /**
   * The reach of each gear-granted action that declares one: the mirror of
   * {@link CombatantBase.actionRanges}, so a Dismount/Eject-minted pilot's Frag Grenade is gated at
   * Range 5 like a direct `spawnPilot` deploy's. Omitted when no gear action declares a range.
   */
  actionRanges?: Record<string, WeaponRange[]>;
}

/**
 * One **slot-resolved mount**, frozen at `spawnMech`. Mirrors a mech's `LoadoutData.mounts[]`
 * entry one-for-one, but resolved down to *which frozen weapon instance occupies which slot*
 * rather than the roster's `weaponId | null` shape.
 *
 * **`type` is the raw `MountData.type` string, verbatim — NOT a normalized fitting-size
 * enum**: `"Main"`, `"Heavy"`, `"Aux"`, `"Aux/Aux"`, `"Main/Aux"`, `"Flex"`. A single
 * normalized "fitting size" can't represent a `Main/Aux` mount losslessly — it has TWO
 * differently-sized slots under one mount, and 7 shipped core frames carry one. Display and
 * debug only: no consumer reads `type` for legality (System Trauma's mount-destruction gate
 * reads `slots[]`; aux-ness comes from each weapon's own frozen `WeaponProfile.mount`).
 *
 * **`slots` lists only OCCUPIED slots, in mount-slot order** — an empty roster slot
 * contributes no entry, mirroring the weapon freeze's own skip-if-empty walk so the two can
 * never disagree about which slots are "real". This matters for a consumer keying off
 * `slots[].weaponInstanceId`: an empty slot must never mint a phantom id. A fully-empty
 * mount freezes as `{ type, slots: [] }`.
 *
 * **`weaponInstanceId` is the SAME id the weapon freeze mints for that slot**
 * (`${mountIndex}:${slotIndex}`, 0-based) — deliberately a cross-reference into
 * `CombatantBase.weapons`, not a second identity namespace. Frame-integrated weapons (their
 * own `integrated:N` namespace) carry no mount and so never appear here at all.
 *
 * **Mech-only, additive/optional** on {@link CombatantBase}.
 */
export type FrozenMount = {
  /** The frame's raw mount-type string, verbatim (`MountData.type`) — see the type doc above. */
  type: string;
  /** Occupied slots only, in mount-slot order. */
  slots: { weaponInstanceId: string }[];
}

/**
 * One **frozen equipped system** — the systems-only counterpart to {@link WeaponProfile},
 * snapshotted at `spawnMech`. It is what gives "destroy a system of your choice" (Structure
 * Damage / System Trauma, Core p.80) a real target set, and what makes a passive/no-action
 * system (the common case — most systems grant no action) visible to combat state at all.
 *
 * **Systems only — no mods.** RAW's System Trauma choices are "all weapons on one mount" or
 * "a system"; a weapon-mod has no independent existence in either target set, since a
 * destroyed weapon takes its mod down with it.
 *
 * **`instanceId` namespaces as `system:${i}`**, `i` being the system's 0-based position in
 * the loadout's `systems[]` array — a disjoint namespace from every weapon-instance scheme,
 * so a destroyed-set keyed across both weapons and systems never collides. `id` is the
 * compendium system id (data lookup only); `name` is its display name, so the "which system
 * got destroyed" copy is never re-derived from the compendium mid-fight.
 *
 * **Mech-only, additive/optional** on {@link CombatantBase}.
 */
export type FrozenSystem = {
  /** Compendium system id — data-lookup identity only. */
  id: string;
  /** Per-instance identity, `system:${index in loadout.systems}` — see the type doc above. */
  instanceId: string;
  /** Display name (for the play-by-play / "system X was destroyed" copy). */
  name: string;
  /**
   * Frozen tag refs, mirroring {@link WeaponProfile.tags}: the SAME shape, snapshotted off
   * the compendium system's own `tags` at spawn. Read by `@lancer-vtt/rules`' System Trauma
   * destroy-target gate to exclude an Indestructible (`tg_indestructible`) system from the
   * "of your choice" target set — `rules` reads this field, `domain` never interprets it.
   */
  tags?: { id: string; val?: number }[];
}

/**
 * A pack's **structure damage table**, frozen at spawn for a combatant that rolls it instead of
 * the core mech Structure Damage table: the v3 NPC pack's "Monstrosity Structure Damage"
 * (`core-monstrosities`), named by the Monstrosity's Unique Physiology trait. The bands and their
 * titles and text come from the pack's `tables.json`; `@lancer-vtt/rules` owns what each band DOES,
 * keyed on `id`. A band whose `min`/`max` are `-1` is the "multiple 1s" row.
 */
export type FrozenStructureTable = {
  id: string;
  title: string;
  results: { min: number; max: number; title: string; result: string }[];
}

/**
 * The **frozen** base stat block, snapshotted once by a spawn adapter at the moment a
 * combatant is added to an encounter. After spawn this is immutable for the life of the
 * deployed combatant: the encounter tracks `current` values over it and never re-derives it
 * from the source.
 */
export type CombatantBase = {
  /** Max HP. Bounds `current.hp` to `[0, maxHp]`. */
  maxHp: number;
  /**
   * Max heat (heat cap). Bounds `current.heat`. **Absent** (not `null`) for kinds with no
   * heat track — presence IS the signal — and the reducer rejects setting heat on a
   * combatant whose `maxHeat` is absent. Read the presence through {@link hasHeatTrack},
   * never a direct `=== undefined` check at a new call site.
   */
  maxHeat?: number;
  /** Armor value. */
  armor: number;
  evasion: number;
  edef: number;
  /** Speed in spaces. */
  speed: number;
  /** Size (0.5, 1, 2, …). */
  size: number;
  /**
   * The **axis-less flat save roll bonus**, present on exactly the two kinds RAW gives one
   * (`decisions/0163`): the **on-foot pilot** (its GRIT — core book `:3970`, "unmounted
   * characters make all attacks and [rules text omitted] their
   * triggers") and the **drone** (`0` — `:5777`, "make all mech skill checks and saves at
   * +0"). **Absent on mechs and NPCs**, which roll the relevant HASE axis instead — a mech
   * save uses its mech skill (`:1093`, `:9777`), and NPC HASE are signed per-tier roll
   * bonuses that go negative (Aegis T1 is `Agility: -2`, `Engineering: +2`), so no single
   * flat number could stand in for all four axes.
   *
   * The resolution order every save site shares is `saveBonusFor(c, axis)`:
   * `base.saveBonus ?? base[axis] ?? 0` — this field first (it is the RAW override), then
   * the named axis, then `+0` (`:1090`, "You can always roll 1d20 with no bonuses against a
   * target number of 10"). Never read directly at a resolver; go through the helper so the
   * axis is honoured.
   *
   * Distinct from {@link saveTarget}, which is the *target number this combatant imposes on
   * others*. Until 2026-08-28 this field was named `save` and held that target, which is the
   * whole of the defect `decisions/0163` records: every save in the engine rolled
   * `d20 + saveTarget` against a DC of ~10 and could not fail.
   */
  saveBonus?: number;
  /**
   * The combatant's **forced-save DC** — the difficulty a *defender* must meet or beat when
   * **this** combatant forces a save on them. Lancer's "save target", read off the DATA and
   * never re-derived from a formula (`decisions/0163`, `decisions/0122`): a mech freezes
   * `compute()`'s folded `frame.stats.save + grit` (13 of 35 shipped frames print something
   * other than 10, and `cb_the_lesson_of_the_open_door` adds +2), an NPC freezes its class's
   * own per-tier Save Target stat (8–18 across the shipped roster). The `10 + Grit` /
   * `10 + Tier` formulas both spawn adapters used to compute were wrong for roughly half the
   * content and were deleted. An attacker's `force_save` reads the **attacker's**
   * `saveTarget` as the DC by default; a specific item may override with an explicit
   * per-atom `dc`. The defender rolls `d20 + saveBonusFor(defender, axis)` and must reach
   * this value.
   *
   * Distinct from {@link saveBonus} — this is the *target number* the combatant imposes on
   * others, that is the *roll bonus* it adds to its own saves. A frozen base that omits this
   * resolves a forced save against the fallback DC `10`, never a crash.
   */
  saveTarget?: number;
  /**
   * The flat to-hit bonus added to a `d20` ranged/melee attack roll. For a mech this is its
   * **grit** (`ceil(level/2)`). A combatant with no `attackBonus` resolves as `+0`.
   */
  attackBonus?: number;
  /**
   * The mech's **TECH ATTACK** stat — the bonus a tech attack (INVADE, a system's tech action)
   * rolls *instead of* Grit (Core, "[rules text omitted] bonus
   * instead of GRIT when you conduct electronic warfare"). Frozen at mech spawn from `compute()`'s
   * folded `frame.tech_attack + Systems` with the `tech_attack` bonus pass applied.
   *
   * **Mech-only.** An NPC has no Tech Attack stat: RAW has it roll `+SYSTEMS` (Core, NPC Quick
   * Tech: "Invade: The NPC makes a SYSTEMS vs E-DEFENSE tech attack"), which it already freezes
   * as {@link systems}. Absent on a mech (one frozen before this field existed), a tech attack
   * falls back to its Grit ({@link attackBonus}); absent on anything else, to {@link systems}, then
   * {@link attackBonus} — see `techAttackBonus` in `@lancer-vtt/rules`' `resolve/weapons.ts`.
   */
  techAttackBonus?: number;
  /**
   * The combatant's **Sensors range** in spaces — the maximum distance a **tech attack**
   * (INVADE and the other tech actions) can reach, the way a weapon attack is bounded by its
   * weapon reach. Frozen at spawn: a mech's frame Sensors stat, an NPC's per-tier
   * `sensor_range`.
   *
   * Absent leaves the tech-range gate standing down — range *unknown*, not zero, the same
   * posture as a weapon with no usable reach. A combatant that genuinely has no sensors
   * (some NPCs) also omits it and is left ungated.
   */
  sensors?: number;
  /**
   * Extra max HP each drone this combatant deploys gets — the pilot's `drone_hp` bonuses (Drone
   * Commander 1: "Your Drone systems gain +5 HP"), summed and frozen at spawn. Read by a
   * `deploy_object` of kind `"drone"`. Absent when the pilot holds none.
   */
  droneHpBonus?: number;
  /**
   * The pilot's raw **AGILITY** HASE skill — the *defender's* stat in a RAW Search contest
   * (`1d20 + searcher.systems` vs `1d20 + target.agility`, defender wins ties). Frozen at
   * spawn as the raw skill value, NOT a derived stat: evasion already folds agility, but
   * Search reads the unmodified axis. The Hidden/Search machinery reads it off the frozen
   * combatant, never a live roster pilot. NPCs carry it too, from the class's own `agility`.
   * Absent resolves a Search against a `0` fallback, never a crash.
   */
  agility?: number;
  /**
   * The pilot's raw **SYSTEMS** HASE skill — the *searcher's* stat in a RAW Search contest.
   * The raw skill, not a derived stat, with the same absence posture as {@link agility}, and
   * real for NPCs too.
   */
  systems?: number;
  /**
   * The pilot's raw **HULL** HASE skill — the axis a contested-HULL check (the Grapple break)
   * rolls on both sides, **and** the roll bonus for a HULL save (`saveBonusFor`). The raw
   * skill value, not a derived stat. Same absence posture as {@link agility}/{@link systems},
   * and real for NPCs too.
   */
  hull?: number;
  /**
   * The raw **ENGINEERING** HASE stat — the fourth axis COMP/CON's `INpcClassStats` carries
   * per-tier, and a mech's `pilotData.mechSkills.eng`. **Mechs carry it too** (since
   * `decisions/0163`): burn and dangerous terrain are ENGINEERING saves, and
   * {@link saveBonus}'s resolution order reads `base.engineering` for them, so a mech
   * without this axis would roll every ENGINEERING save at `+0`. The doc that used to sit
   * here — "Mechs never carry it… only the flat `base.save` bonus every self-save uses" —
   * was a fossil of the save-target-as-bonus confusion and is the reason burn's ENGINEERING
   * check did not read ENGINEERING. Same absence posture as the other three axes.
   */
  engineering?: number;
  /**
   * Max **structure** (the consequence track for HP — rulebook "STRUCTURE DAMAGE"). When a
   * combatant is reduced to 0 HP it takes 1 structure damage, rolls on the Structure Damage
   * table, and resets HP to full; at 0 structure it is destroyed. Player mechs have 4
   * STRUCTURE; most NPC mechs have 1. Bounds `current.structure` to `[0, maxStructure]`.
   *
   * **Absent** (not `null`) for kinds with no structure track — a pilot on foot, an
   * object/deployable/drone/mine — and the structure-damage check is then skipped (it just
   * takes HP damage and dies at 0 HP per its kind). Read the presence through
   * {@link hasStructureTrack}, never a direct check at a new call site.
   */
  maxStructure?: number;
  /**
   * The table this combatant's structure damage checks roll, when it is not the core mech table
   * — see {@link FrozenStructureTable}. Absent for every mech and for any NPC without a table
   * named by one of its features.
   */
  structureTable?: FrozenStructureTable;
  /**
   * The NPC tag an applied template forces (`"vehicle"`, `"ship"`), frozen at spawn
   * (`npc-gaps` 2.4). Absent for every NPC no template tags, and for every mech.
   */
  npcTag?: string;
  /**
   * Max **stress** (the consequence track for heat — rulebook "OVERHEATING AND STRESS").
   * When a mech takes heat over its HEAT CAP it takes 1 stress, rolls on the Overheating
   * table, and clears all heat; at 0 stress it suffers a reactor meltdown. Most mechs have 4
   * STRESS; NPCs typically have 1. Bounds `current.stress` to `[0, maxStress]`.
   *
   * **Absent** for a kind with no stress track, in which case overheating is skipped and
   * heat just clamps at the cap. Read the presence through {@link hasStressTrack}.
   */
  maxStress?: number;
  /**
   * Max **Repair Cap** (Core p. 82). Frozen at spawn from the computed `repcap` — the same
   * value that seeds `current.resources`' repair-cap entry — so the combat surface can show
   * "remaining / max" by reading the bound combatant: the *remaining* lives in the resource,
   * the *max* lives here. Freezing it keeps the encounter inspector off the live roster, and
   * keeps `@lancer-vtt/domain` rules-free (the caller hands the value in).
   *
   * Only mechs carry one — NPCs/pilots/objects leave it unset, exactly as they leave the
   * repair-cap resource unseeded.
   */
  repairCapMax?: number;
  /**
   * The combatant's **frozen weapon damage profiles**. Snapshotted at spawn by the spawn
   * adapter, which resolves each weapon out of the compendium once; the resolver reads damage
   * dice/type and mitigation tags off *this* list and never touches the compendium. A
   * `RequestAttack.weapon` id is looked up here. A weaponless combatant (or a base that
   * omits it) resolves with a fallback trivial damage profile, never a crash.
   */
  weapons?: WeaponProfile[];
  /**
   * What a talent rewrites on the carrier's **Improvised Attack**, frozen at spawn (Brawler rank 2,
   * [rules text omitted]+2 Kinetic damage").
   * `selectWeapon` lays it over the built-in `act_improvised_attack` profile. Absent: the built-in one.
   */
  improvisedAttack?: Partial<Pick<WeaponProfile, "damage" | "tags">>;
  /**
   * The pilot's **active-effect-bearing entity ids**, frozen at spawn. A flat list of
   * **overlay entity ids** the resolver gathers the pilot's *active/triggered* combat effects
   * from — talent **rank** ids (`${talentId}:${rank}`, one per cumulative rank 1..N, not just
   * the top rank) and **core-bonus** ids (`cb_…`, verbatim). The overlay loader walks *this*
   * frozen list, never a live roster pilot, and looks each id up in the loaded overlay, so a
   * talent's on-hit rider and a core bonus's conditional modifier contribute through the
   * **same** trigger/modifier path as a weapon's tags or a status.
   *
   * **Frozen at spawn, expanded once.** The cumulative-rank expansion is baked in by the
   * spawn adapter, so combat never re-derives it from the source pilot and a pilot edit
   * mid-fight does not retro-apply. The list is the *expanded id set*, not a
   * `{talentId, rank}` ref, because the only consumer is an overlay lookup by id — the
   * overlay entry IS the rich data, keyed by id.
   *
   * **NOT the passive stat bonuses.** Those are already folded into the frozen `base` at
   * build time; this is strictly the active/triggered/conditional kind the stat engine leaves
   * inert. Skill triggers are excluded, granting only flat trigger-roll dice.
   *
   * **Mechs only** — NPCs leave it unset, their features riding a separate adapter.
   */
  pilotEffectIds?: string[];
  /**
   * The frame's **trait-effect-bearing entity ids**, frozen at spawn — the direct mirror of
   * {@link pilotEffectIds}, sourced from the frame's `traits[]` instead of the pilot's
   * talents and core bonuses. The gather functions are source-agnostic (they only walk an id
   * list against the loaded overlay), so a frame-trait id gathers through the exact SAME
   * functions; this list, {@link pilotEffectIds}, and {@link pilotGearEffectIds} are merged
   * at every call site, never a parallel gather path.
   *
   * **Frame traits carry no native compendium id** (unlike a talent rank or a core bonus) —
   * the data supplies only each trait's display `name`. The id is therefore SYNTHESIZED at
   * freeze time as `${slugify(frame.name)}_${slugify(trait.name)}` (lowercase, non-alphanumeric
   * runs collapsed to one `_`). For the Everest this produces `everest_initiative` /
   * `everest_replaceable_parts` — the ids the pack entries assume. This freeze is what
   * SETTLES that convention.
   *
   * **Mechs only.** An unnamed trait entry (malformed data) is skipped, an honest no-op.
   */
  frameEffectIds?: string[];
  /**
   * The pilot's **gear-effect-bearing entity ids**, frozen at spawn — the direct mirror of
   * {@link pilotEffectIds}, sourced from the pilot's on-foot `gear` loadout (native `pg_…`
   * compendium ids). Gathers through the same source-agnostic functions and merges with the
   * other two lists at every call site.
   *
   * **Ids ride verbatim, unlike a frame trait's synthesized id.** A pilot-gear item carries a
   * native compendium id, exactly like a core bonus's `cb_…`, so the freeze is a straight
   * pass-through of `pilot.gear` — no synthesis, no compendium read. An id with no matching
   * overlay entry (most gear carries no DSL clause) is an honest no-op at gather time.
   *
   * **Pilot-shaped carriers only** — `spawnPilot` and `spawnDismountedPilot` set it.
   * **`spawnMech` deliberately does NOT**: pilot gear belongs to the pilot, not whichever
   * mech they're piloting, and RAW gives no fielded pilot-gear item an effect that acts on the
   * mech. Getting this backwards is what once let a mech's action bar mint and fire
   * Frag-Grenade/Patch/Corrective rows and gain Flying from its pilot's Mobility Hardsuit.
   */
  pilotGearEffectIds?: string[];
  /**
   * The **reach** of each granted action that declares one, frozen at spawn beside
   * {@link affordances} — keyed by the same affordance key ({@link affordanceKey}), valued with
   * the same `WeaponRange[]` vocabulary {@link weapons} freezes.
   *
   * **Why frozen rather than looked up:** the resolve path is a pure reducer with no
   * compendium handle, so a `request_activate` carrying a `site` had nothing to gate that
   * site against — RAW's thrown charges ("within Range 5") were unbounded, landing anywhere on
   * the map. Freezing the reach at spawn puts the number where the wall needs it.
   *
   * **Sparse by design:** only ids whose compendium action declares a non-empty `range`
   * appear, plus (NPC spawn only) a tech action with no `range`, frozen at the NPC's Sensors. A missing key means **ungated** — the same meaning `attackRange === null` carries
   * on the attack path — so a self/adjacent action, a deploy affordance, and a pilot-effect
   * row simply have no entry rather than a sentinel.
   */
  actionRanges?: Record<string, WeaponRange[]>;
  /**
   * The **frozen tech-attack activation** of each granted action whose RAW `actions[]` entry
   * declares `attack === "tech"` — keyed by the same affordance key as {@link affordances},
   * valued with the entry's normalized `activation` (`"quick_tech"`/`"full_tech"`). A mech
   * system whose own RAW ability IS a tech attack (Markerlight, and the licensed family
   * behind it) has no fire path without this; the engine's only other tech attack is the
   * hardcoded builtin `act_invade`.
   *
   * **One frozen fact, three readers, no drift** (the legality wall must stay compendium-free,
   * and this is the spawn-time answer it needs): `legalTechAttackWeaponIds` widens its
   * admitted set to this map's keys; `actionIdForAttackLike`/`intentCost` read the activation
   * to route the `full_tech`/`quick_tech` ledger id and cost; the action registry reads
   * `attack === "tech"` off the live compendium (not this frozen map) to decide the bar route.
   *
   * **Sparse, like {@link actionRanges}** — an ordinary granted action never lands a key —
   * and **universal, not `:0`-special-cased**: two shipped systems each carry TWO distinct
   * tech-attack actions on one item, and the freeze addresses both.
   *
   * **Mechs and NPCs.** `spawnNpc` freezes the same map over its merged feature list for every
   * feature action with a top-level `attack: "tech"` (Tear Down, Predatory Logic, Petrify, Impale
   * Systems, …), and additionally stamps the FEATURE's own printed tier-resolved `attackBonus`
   * and `accuracy` (Tear Down's "+2/+4/+6, +1 Accuracy") — `techAttackProfile` rolls those in
   * place of the NPC's Systems. A mech entry never carries either (a mech rolls its Tech Attack
   * stat). No pilot-gear entry carries `attack: "tech"`, so the pilot-gear freeze stays untouched.
   *
   * **A talent's own RANK ABILITY structurally can't reach this map.** `t_hacker`'s rank-3
   * "Last Argument of Kings" IS a tech attack in the data, but talent ranks freeze through
   * `freezePilotEffectIds`, which is pure over roster data with no compendium read — so it
   * cannot inspect an `actions[]` entry's `attack` field and mints only the bare
   * `${talentId}:${rank}` overlay key, never a composite id this map is keyed on. **That is
   * deliberate, not a gap to close**: the whole point of the pure freeze is that it doesn't
   * depend on which compendium the spawn driver holds. Consequently
   * `legalTechAttackWeaponIds` will correctly REJECT a talent-granted tech attack fired as
   * `intent.weapon`. A future session authoring one needs to widen this freeze (or give the
   * wall a second, pilot-effect-shaped admission path) BEFORE it can fire.
   *
   * **A talent-INTEGRATED SYSTEM grant has the SAME gap, for a different reason.** The action
   * freeze's only two inputs are the mech's manually-equipped systems and its integrated
   * *weapon* ids; it never reads `talentIntegratedGrants(...).systemIds` at all — unlike the
   * display/tag system freeze, which walks that as a third, disjoint source. So a
   * talent-integrated system's `actions[]` would be structurally missed here. Inert today (no
   * talent-integrated system in the pack carries `actions[]`), but granting one an action
   * requires ADDING that walk, not assuming it already happened.
   */
  techAttackActions?: Record<string, { activation: "quick_tech" | "full_tech"; attackBonus?: number; accuracy?: number }>;
  /**
   * The combatant's **core (universal) action vocabulary**, frozen at spawn — the composite
   * `<table>:<id>` ids of the RAW-catalog actions the combatant can take. The action registry
   * resolves each composite against the global core-action catalog and emits its **bare** `id`
   * on the outward descriptor. This is the core twin of {@link affordances}' granted seam: a
   * combatant's actions are the ids frozen on its base, for core and granted alike.
   *
   * **This is what removes per-kind dispatch from the rules layer.** The registry does not
   * pick one of three kind-keyed tables; the **spawn adapter** assembles this set (a
   * mech/drone/object/deployable → `mech:*`, an NPC → `npc:*`, a pilot → `pilot:*`) and the
   * registry reads whatever was frozen — so a new acting kind costs only its spawn adapter,
   * with zero registry edits.
   *
   * **Why composite internally, bare externally:** the three RAW tables reuse bare id strings
   * for *different* actions (14 collide, and `overwatch` is functionally divergent — a live
   * NPC affordance versus a reference-only mech/pilot reaction), so the catalog MUST be keyed
   * by the composite to keep the definitions distinct. The outward descriptor stays bare so
   * the downstream bare-id consumers (the budget ledger, reaction tracking, the frontend
   * aim-mode) are untouched. **Invariant:** a single combatant's `coreActionIds` must resolve
   * to *unique bare ids*, enforced in the registry.
   *
   * Typed optional purely so a hand-built fixture needn't stamp it; every spawn adapter
   * stamps a non-empty set, since every kind has a core vocabulary.
   */
  coreActionIds?: string[];
  /**
   * The **frozen affordance table** — one {@link Affordance} record per activatable thing this
   * combatant carries. Since `affordance-table` Phase 3.1 it is the ONLY frozen description of
   * the action economy: it replaced the three parallel string-keyed maps `actionIds` +
   * `actionUsageCaps` + `actionRecharge`, which are deleted (`decisions/0176`).
   *
   * Each record carries its own `cap` and `recharge` inline, so a reader asks once and gets
   * every economy fact off one object instead of indexing three parallel maps with a hand-built
   * string that only parses correctly if the reader already knows the carrier class.
   *
   * **Order and content, as frozen today** — the granted-class records first, in the spawn
   * walk's own order (integrated weapons, loadout weapons, equipped systems), then the
   * effect-class records for the frame traits / core system entries that carry a frozen cap,
   * then the overlay-mint arm's records (a system whose authored clause carries `limitedUses`
   * but whose compendium record has no `actions[]`/`deployables[]` — `ms_custom_paint_job` is
   * the worked case). {@link affordanceKey} is the one function that writes a `key`.
   *
   * **Written by every spawn adapter, read by every economy site.** `resolveAffordance`
   * (`rules/encounter/economy/carriedActions.ts`) is the one door that turns a wire id into a
   * record; `findAffordance` is the exact-key lookup for a caller that already holds the ledger
   * key. Optional/additive like every other frozen field, and a base with no affordance at all
   * simply omits it — but note the encounter schema version was bumped when the old maps went, so
   * a world persisted before this table existed fails to load loudly rather than coming up with
   * an empty economy (`decisions/0176`, "No migration path").
   *
   * **Not the whole affordance space by itself.** Some composite ids exist ONLY as the
   * enumerate-time overlay mint and are never cached onto frozen state
   * (`ms_type_i_flight_system:0` — its authored clause carries no `limitedUses`, so even the
   * overlay-cap freeze arm skips it), so the live question "what does this combatant carry right
   * now" is answered by `carriedAffordances(combatant, overlay)` — this list unioned with that
   * mint, minus a destroyed system's — never by this field alone. The browser bar and the
   * activate wall both go through that derivation for exactly this reason.
   */
  affordances?: Affordance[];
  /**
   * The NPC's **frozen non-weapon features** — the display-only Systems / Traits / Reactions /
   * Tech of its class `base_features`, snapshotted at spawn so the inspector renders a real
   * stat block. Weapon features freeze into {@link weapons} (resolvable); everything else
   * lands here. Single source per feature — no duplication between the two lists. The resolver
   * never reads this.
   */
  npcFeatures?: FrozenNpcFeature[];
  /**
   * The **once-per-turn action allowance overrides** — the "unless an ability explicitly
   * grants an extra use" exception seam for {@link canUseAction}'s default cap. Keyed by the
   * RAW catalog action id (`skirmish`, `boost`, `ram`, …); an id absent from this map, or the
   * whole map absent, defaults to an allowance of **1**. Frozen at spawn like the rest of
   * `CombatantBase` — data, not a special-cased branch, so an ability that grants "Boost twice
   * a turn" populates this map rather than forking the legality check.
   */
  actionAllowances?: Record<string, number>;
  /**
   * **No critical hits** (rulebook p.281: "No critical hits — except Veterans and Ultras").
   * When `true`, the attack resolver's crit check (`total >= 20` on a hit) treats a nat-19/20
   * as a plain hit for this combatant as **attacker** — no crit-dice pool, no `on_crit`
   * trigger. Frozen `true` unconditionally by `spawnNpc`, since every base-tier NPC is a
   * no-crit carrier by default; the Veteran/Ultra templates *clear* it for the NPCs RAW
   * exempts. **Absence means crits allowed** — a mech spawn never sets it.
   */
  noCrits?: true;
  /**
   * The **flat extra-activation bonus** — the ELITE template's `activations: +1` ("takes two
   * separate turns each round"). Frozen raw identity, NOT a resolved turn count: it is one
   * term `maxActivations` sums with the base 1 and, if present,
   * {@link activationsPctThreshold}'s live-derived bonus. Absent reads as `0`, so every
   * combatant without an extra-activation template takes exactly one turn per round.
   */
  extraActivations?: number;
  /**
   * The **player-count activation THRESHOLD** — the ULTRA template's `activations_pct`.
   * Despite the name this is not a scaled multiplier: COMP/CON grants exactly **+1**
   * activation when the party size meets or exceeds this value, never more. Frozen raw
   * identity — the threshold only, never the resolved player count or the resolved bonus —
   * because `maxActivations` derives the live party size and compares against it on every
   * call, so the bonus can never go stale relative to who is actually on the board. Absent
   * means no pct-threshold bonus at all, and the comparison is skipped entirely.
   */
  activationsPctThreshold?: number;
  /**
   * The **spatial contribution profile** for an `object`/`deployable` combatant — see
   * {@link ObjectProfile}. Absent for every other kind, and for an object authored with no
   * spatial effect (an inert prop). Read by the object-contributions seam, never by the
   * activation or attack machinery.
   */
  objectProfile?: ObjectProfile;
  /**
   * The mech's **frozen on-foot pilot block** — see {@link FrozenPilotBlock}. Frozen by
   * `spawnMech` alongside the rest of `base`; Dismount/Eject/destruction mint the on-foot
   * pilot combatant purely from this snapshot. **Mech-only, additive/optional.**
   */
  pilotBlock?: FrozenPilotBlock;
  /**
   * The classifier-derived **destruction outcome**, frozen at spawn — see
   * {@link DestructionOutcome} for the full contract. Absent only on a fixture that predates
   * the field, in which case both dispatch sites fall through to their non-matching default.
   */
  destructionOutcome?: DestructionOutcome;
  /**
   * The classifier-derived **side**, frozen at spawn — see {@link sideOf} for the contract and
   * the derivation per kind. **Mandatory, unlike `destructionOutcome`**: every combatant needs
   * a side (there is no "no side" concept the way there is a "no destruction-outcome dispatch
   * relevant to this kind" one), and `sideOf` is read pervasively — activation, engagement,
   * permissions — rather than by two mutually-exclusive dispatch sites, so an accidentally
   * omitted stamp needs to be a compile error, not a silent absence.
   */
  allegiance: Side;
  /**
   * The mech's **slot-resolved mounts**, frozen at spawn — see {@link FrozenMount}. Gives "all
   * weapons on one mount of your choice" (System Trauma, Core p.80) a real target set; before
   * this field, mount grouping was only implicit in each weapon's `${mountIndex}:${slotIndex}`
   * instance id. **Mech-only, additive/optional.**
   */
  mounts?: FrozenMount[];
  /**
   * The mech's **frozen equipped systems**, in loadout equip order — see
   * {@link FrozenSystem}. Gives "a system of your choice" (System Trauma, Core p.80) a real
   * target set, and makes a passive/no-action system visible to combat state at all; before
   * this field, only action-granting systems left any trace, via {@link affordances}.
   *
   * **Named `equippedSystems`, not `systems`** — `systems` is already the raw SYSTEMS HASE
   * skill number above. This is the *systems inventory*, an unrelated field that happens to
   * share the obvious English name.
   *
   * **Mech-only, additive/optional.**
   */
  equippedSystems?: FrozenSystem[];
  /**
   * The NPC's **active-effect-bearing feature ids** — the direct mirror of
   * {@link pilotEffectIds}, sourced from every merged NPC feature whose `type` is neither
   * `"Weapon"` (→ {@link weapons}) nor `"System"` (→ {@link equippedSystems}) — i.e. Trait,
   * Reaction, and Tech features. Those two other types already ride a real gather vector
   * (weapons via a real attack, Systems via {@link equippedSystems}/`SYSTEM_VECTOR`); before
   * this field, a Trait/Reaction/Tech feature's overlay entry loaded and validated but never
   * fired for a real spawn — `docs/agents/memories/pack-authoring.md` "NPC overlay entries:
   * the carrier type gate" documents the closed gap.
   *
   * Merged into the SAME flat list {@link pilotEffectIds}/{@link frameEffectIds}/
   * {@link pilotGearEffectIds} feed `combatantEffectIds` — the ids ride `PILOT_EFFECT_VECTOR`,
   * exactly like the pilot-gear gap closed 2026-07-25. No new vector object: a Trait/Reaction
   * feature's overlay entry gathers through the SAME pilot-effect gather every talent/frame
   * trait/pilot-gear entry already uses. **Never includes a System-typed feature** — that
   * would double-gather it through both this list and {@link equippedSystems} (the
   * Markerlight 4-heat-instead-of-2 hazard); an entry test pins this exclusion.
   *
   * **NPC-only.** Frozen by `spawnNpc` beside the {@link equippedSystems} freeze. Omitted when
   * the merged feature list carries no Trait/Reaction/Tech feature (the ordinary
   * optional-freeze convention every other field here uses).
   */
  npcFeatureEffectIds?: string[];
  /**
   * The **frozen teleport capability** (RAW Core p.63 TELEPORTATION) — presence gates whether
   * `teleport_token` is legal for this combatant AT ALL, and `range` is the ONE range wall it
   * enforces (footprint-to-footprint spaces). Spawn-frozen like every other component cluster
   * here: the wall must own the rule, so a caller-supplied range on the command itself would
   * be no wall — `range` lives here, never as a `teleport_token` command field.
   *
   * There is no authored teleport gear yet, so this is seeded via the GM's
   * `edit-base --teleport-range <n>` path for now. A real authored teleport system will freeze
   * it the same way `mounts`/`equippedSystems` are frozen. Absent for every combatant with no
   * teleport capability, and `teleport_token` rejects outright rather than crashing.
   */
  teleport?: { range: number };
}

/**
 * The classifier-derived, frozen-at-spawn **destruction outcome** for a combatant: what
 * happens when it reaches 0 HP or is marked `"Destroyed"`, cashed out ONCE at spawn from its
 * kind (and, for an NPC, its class `role`) rather than re-derived from kind or a runtime
 * status at each read site.
 *
 * Two independent dispatch points read this field, and each combatant only ever has ONE of
 * the four values live for it — which half of the union applies is implied by
 * {@link hasStructureTrack}, so this is a flat union rather than a `{onZeroHp, remains}`
 * two-key shape:
 *
 *   - **No structure track** (the damage cascade's no-structure branch —
 *     object/deployable/drone/pilot): `"destroyOutright"` — 0 HP destroys immediately;
 *     `"downAndOut"` — 0 HP instead lands the pilot-only Down and Out status. A further hit
 *     while already Down and Out still destroys outright, but that escalation is the cascade's
 *     own logic, not this field.
 *   - **Has a structure track** (the wreck conversion, read only once a `"Destroyed"` status
 *     has actually landed — mech/npc): `"wreck"` — an ordinary destroy converts to a wreck
 *     object at the footprint; `"corpse"` — a Biological carrier's destroy converts to NOTHING
 *     and stays a placed, `"Destroyed"` corpse (Core p.282: "a destroyed monster is a corpse,
 *     not a mech wreck").
 *
 * **The runtime `"Vaporized"` status stays a DYNAMIC override on top of this field** — a
 * reactor meltdown is a mid-fight event, not a spawn-time classifier — so the conversion
 * checks `Vaporized` FIRST and only falls through to this frozen field when the destroy wasn't
 * a vaporization. This field replaces only the Biological/kind-literal DEFAULT, never the
 * dynamic override.
 *
 * Stamped by every spawn adapter; a wreck is itself an `object`, so it inherits
 * `"destroyOutright"` through the same object spawn.
 */
export type DestructionOutcome = "destroyOutright" | "downAndOut" | "wreck" | "corpse";
