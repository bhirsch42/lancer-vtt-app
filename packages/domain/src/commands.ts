/**
 * Roster command variants — the reified, serializable state mutations for the
 * build-time roster domain.
 *
 * These are **fine-grained & semantic** (`select_frame`, `set_mech_skill`,
 * `equip_weapon`, …), never a coarse `update_pilot {patch}` (explicitly rejected
 * — diff-based inverses give meaningless undo labels). Each is a plain,
 * JSON-round-trippable object discriminated on `type`, carrying the `actorId`
 * that issued it (per-actor undo keys off it, mirroring the session domain).
 *
 * Ids that name freshly-created objects (`pilotId`, `mechId`, `loadoutId`) are
 * **minted by the caller and carried in the command**, not generated inside the
 * reducer. The reducer must stay pure/deterministic (same state + same command →
 * same result), and `create`'s inverse (`delete`) needs to name exactly what was
 * created — both require the id to live on the wire, not in a side effect.
 */

import type { ChosenDamageType, LoadoutData, MechData, MechSkills, MountData, NpcWear, PilotData, PrintedMechState, PrototypeConfig } from "./types";
import type { RepairTrack } from "./printedMech";

/**
 * The plain-string pilot fields collapsed into one `set_pilot_text` command. `callsign`/
 * `name`/`notes` are freeform, user-typed text; `image` is a server-resolved portrait
 * URL (set the same set-a-string-field way after a file upload, not hand-typed) — see
 * `PilotData.image`. Clearing any of them to `""` reads as "unset" at the display sites.
 */
export type PilotTextField = "callsign" | "name" | "image" | "notes";

/** A HASE mech skill key, used by `set_mech_skill`. */
export type MechSkillKey = keyof MechSkills;

/**
 * Create a new pilot. The `pilotId` is minted by the caller (so the inverse —
 * `delete_pilot` — can name it, and replay is deterministic). `owner` is the
 * issuing actor in a shared room, or `null` solo/offline.
 */
export type CreatePilotCommand = {
  type: "create_pilot";
  actorId: string;
  pilotId: string;
  callsign: string;
  name: string;
  /** Owner actor id, or `null` in solo/offline mode. */
  owner: string | null;
}

/** Delete a pilot. The inverse of `create_pilot`; also reachable directly. */
export type DeletePilotCommand = {
  type: "delete_pilot";
  actorId: string;
  pilotId: string;
}

/** Set one plain-string pilot field (callsign | name | image). Collapses trivial text. */
export type SetPilotTextCommand = {
  type: "set_pilot_text";
  actorId: string;
  pilotId: string;
  field: PilotTextField;
  value: string;
}

/** Set a pilot background, either a loaded datapack record or deliberate custom text. */
export type SetPilotBackgroundCommand = {
  type: "set_pilot_background";
  actorId: string;
  pilotId: string;
  /** The name snapshot, including a custom background's authored name; absent clears it. */
  name?: string;
  /** Present only when a record from a loaded content pack was selected. */
  ref?: { id: string; packId: string };
}

/** Name (or, with `bondmate` absent, clear) the pilot's Bondmate: another roster pilot, never itself. */
export type SetPilotBondmateCommand = {
  type: "set_pilot_bondmate";
  actorId: string;
  pilotId: string;
  bondmate?: string;
}

/**
 * Pick (or, with `damageType` absent, clear back to the per-attack pick) the damage type of a held
 * Set Damage Type pilot weapon (`PilotData.gearDamageTypes`). The pilot must hold `gearId`.
 */
export type SetPilotGearDamageTypeCommand = {
  type: "set_pilot_gear_damage_type";
  actorId: string;
  pilotId: string;
  gearId: string;
  damageType?: ChosenDamageType;
}

/**
 * Set (or, with `hp` absent, clear back to full) the pilot's carried on-foot HP between
 * encounters. A whole number ≥ 0; the reducer has no compendium to know the max, so the
 * spawn clamps.
 */
export type SetPilotHpCommand = {
  type: "set_pilot_hp";
  actorId: string;
  pilotId: string;
  hp?: number;
}

/**
 * A pilot's one-hour **Rest** (Core p.82): restore half its max HP, rounded up (Core p.10), which
 * also clears DOWN AND OUT. The rest of RAW's Rest is already true of the roster (heat and statuses
 * end with the fight) or is its own command (`spend_repairs`). `maxHp` rides the command (the
 * reducer has no compendium). Rejects a pilot already at full HP.
 */
export type RestCommand = {
  type: "rest";
  actorId: string;
  pilotId: string;
  maxHp: number;
}

/**
 * Set a pilot's level (0–12). Drives grit and the HASE budget (`2 + level`). The reducer
 * rejects a level whose budgets can't hold the pilot's current allocation, *and* a drop
 * to LL0 while a talent or skill trigger is held above rank 1 (the LL0 shape wall's back
 * door — see `rankCeilingAtLevel` in `budgets.ts`).
 */
export type SetLevelCommand = {
  type: "set_level";
  actorId: string;
  pilotId: string;
  level: number;
}

/**
 * Set one HASE mech skill to an absolute value (0–6). The reducer rejects if the
 * resulting Σ(hull,agi,sys,eng) would exceed the `2 + level` budget, or the value
 * is out of 0–6 — a raw-only rule (no compendium needed).
 */
export type SetMechSkillCommand = {
  type: "set_mech_skill";
  actorId: string;
  pilotId: string;
  skill: MechSkillKey;
  value: number;
}

/**
 * Set a pilot **skill trigger** to an absolute rank (1–3), or `0` to remove it.
 * The reducer rejects an out-of-range rank, or an allocation whose total ranks
 * would exceed the `4 + level` budget (raw-only — skills carry no compendium-side
 * rule beyond existing as an id; resolution against the compendium happens at
 * read/UI time). At LL0 it additionally rejects any rank above 1 — four *distinct*
 * +2 triggers (`rankCeilingAtLevel`). Its inverse is a symmetric `set_skill_trigger` back to the prior
 * rank (`0` if the trigger wasn't owned) — a `Record` value swap, no lossy capture.
 */
export type SetSkillTriggerCommand = {
  type: "set_skill_trigger";
  actorId: string;
  pilotId: string;
  /** Compendium skill id. */
  skillId: string;
  /** 0 (remove) … 3. */
  rank: number;
}

/**
 * Set a pilot **talent** to an absolute rank (1–3), or `0` to remove it. The rank
 * is the highest unlocked rank (ranks are cumulative 1..N). The reducer resolves
 * the talent against `ctx.compendium` (reference-dependent) to range-check
 * `rank ≤ talent.ranks.length`, and rejects an allocation whose total ranks would
 * exceed the `3 + level` budget. At LL0 it additionally rejects any rank above 1 —
 * three *distinct* rank-I talents (`rankCeilingAtLevel`). Inverse is a symmetric `set_talent_rank` back to
 * the prior rank (`0` if not owned) — a `Record` value swap, no lossy capture.
 */
export type SetTalentRankCommand = {
  type: "set_talent_rank";
  actorId: string;
  pilotId: string;
  /** Compendium talent id. */
  talentId: string;
  /** 0 (remove) … talent.ranks.length. */
  rank: number;
}

/**
 * Set a pilot **license** to an absolute rank (1–3), or `0` to remove it. Keyed by
 * license id (a license ≈ a frame). The reducer rejects an out-of-range rank
 * (`0–3`), or an allocation whose total *budgeted* ranks would exceed the per-LL
 * budget (`Σ non-GMS ranks ≤ level`; GMS is seeded, free, and excluded). Raw-only —
 * a license id carries no compendium-side rule beyond existing (the equip gate that
 * reads `license_level` lives in `licenses.ts`). Its inverse is a symmetric `set_license_rank`
 * back to the prior rank (`0` if not owned) — an array value swap, no lossy capture.
 */
export type SetLicenseRankCommand = {
  type: "set_license_rank";
  actorId: string;
  pilotId: string;
  /** Compendium license id (`slug(license name)`). */
  licenseId: string;
  /** 0 (remove) … 3. */
  rank: number;
}

/**
 * Take (`taken: true`) or clear (`taken: false`) a pilot **core bonus**, by
 * compendium `core_bonus` id. Core bonuses are rankless — held or not — so this is a
 * boolean toggle, not a rank (contrast `set_license_rank`). Reference-dependent on a
 * take: the reducer resolves `bonusId` against `ctx.compendium` to read its `source`
 * (the manufacturer) and gates the take two ways — the per-LL **budget**
 * (`coreBonusBudget = floor(level/3)`) and the per-manufacturer **prerequisite**
 * (`meetsCoreBonusPrereq`: a Big-Four bonus needs 3 manufacturer ranks each; GMS is
 * always available). A clear is raw-only (removal needs no compendium, never exceeds a
 * budget). Its inverse is a symmetric `set_core_bonus` back to the prior held-state —
 * an id-list swap, no lossy capture (the `set_talent_rank` model).
 */
export type SetCoreBonusCommand = {
  type: "set_core_bonus";
  actorId: string;
  pilotId: string;
  /** Compendium core-bonus id (`cb_`-prefixed). */
  bonusId: string;
  /** true = take the bonus, false = clear it. */
  taken: boolean;
}

/**
 * Add a **pilot personal-gear** item (compendium `pilot_gear` id) to a pilot's on-foot
 * loadout — distinct from the mech loadout. The gear list is a flat id list with no
 * duplicates, so a re-add of an already-held id is a no-op. Reference-dependent: the
 * reducer resolves `gearId` against `ctx.compendium` to read its `type`, derives the
 * category (weapon/armor/gear), and hard-rejects an add that would exceed that
 * category's RAW limit (2/1/3 from `rules.json`, single-sourced through `pilotGear.ts`).
 * Per RAW (Core p. 34) there is NO LL/license gate. Its inverse is a symmetric
 * `remove_pilot_gear` when the add actually added (else an `add_pilot_gear` no-op,
 * the prev-state model so a re-add round-trips). No bonus flow — the armor `bonuses`
 * target a pilot stat sheet the app doesn't compute yet (`pilot-combat-stats`).
 */
export type AddPilotGearCommand = {
  type: "add_pilot_gear";
  actorId: string;
  pilotId: string;
  /** Compendium pilot-gear id (`pg_`-prefixed). */
  gearId: string;
}

/**
 * Remove a **pilot personal-gear** item from a pilot's on-foot loadout. The inverse of
 * `add_pilot_gear`; also reachable directly. Raw-only — removal needs no compendium and
 * never exceeds a limit. Its inverse re-adds the same id when one was actually removed
 * (else a `remove_pilot_gear` no-op round-trip), the `set_core_bonus`/prev-state model.
 */
export type RemovePilotGearCommand = {
  type: "remove_pilot_gear";
  actorId: string;
  pilotId: string;
  /** Compendium pilot-gear id (`pg_`-prefixed). */
  gearId: string;
}

/**
 * Create a mech under a pilot. `mechId` + `loadoutId` are caller-minted (see file
 * header). The mech starts frameless with a single empty loadout; a `select_frame`
 * later materializes its mount/slot layout.
 */
export type CreateMechCommand = {
  type: "create_mech";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  name: string;
}

/** Delete a mech. The inverse of `create_mech`; also reachable directly. */
export type DeleteMechCommand = {
  type: "delete_mech";
  actorId: string;
  pilotId: string;
  mechId: string;
}

/** Rename a mech (its freeform `name`). Inverse is a symmetric `rename_mech` to the prior name. */
export type RenameMechCommand = {
  type: "rename_mech";
  actorId: string;
  pilotId: string;
  mechId: string;
  name: string;
}

/**
 * Set a mech's **portrait image** (`MechData.image`) to a server-resolved upload URL, after the
 * browser POSTs the file to `POST /api/uploads/mech-portraits/<mechId>` — see `MechData.image`.
 * A **dedicated** command, not folded into a collapsed text-field setter: the mech command family
 * is one command per field (`rename_mech`, `select_frame`, `set_active_mech`), unlike the pilot
 * side's collapsed `set_pilot_text`. Clearing to `""` reads as "unset" (mirrors `PilotTextField`'s
 * convention). Inverse is a symmetric `set_mech_image` carrying the prior value.
 */
export type SetMechImageCommand = {
  type: "set_mech_image";
  actorId: string;
  pilotId: string;
  mechId: string;
  image: string;
}

/**
 * Set a mech's **freeform notes** (`MechData.notes`) — player-owned prose, not structured
 * data, not rules-bearing. A **dedicated** command, not folded
 * into a collapsed text-field setter — same rationale as `SetMechImageCommand` above: the
 * mech command family is one command per field, unlike the pilot side's collapsed
 * `set_pilot_text`. Clearing to `""` reads as "unset" (mirrors `PilotTextField`'s and
 * `SetMechImageCommand`'s convention). Inverse is a symmetric `set_mech_notes` carrying the
 * prior value.
 */
export type SetMechNotesCommand = {
  type: "set_mech_notes";
  actorId: string;
  pilotId: string;
  mechId: string;
  notes: string;
}

/**
 * Set (or, with `prototype` absent, clear) a mech's **prototype weapon settings**
 * (`MechData.prototype`): the Engineer's two Revision picks and the rolled Limited uses. The
 * reducer checks the shape (two distinct Revisions, uses a whole number ≥ 1); the inverse carries
 * the prior value.
 */
export type SetMechPrototypeCommand = {
  type: "set_mech_prototype";
  actorId: string;
  pilotId: string;
  mechId: string;
  prototype?: PrototypeConfig;
}

/**
 * Set the pilot's **active mech** (`PilotData.activeMechId`). The reducer rejects a `mechId` the
 * pilot doesn't own. Its inverse is a symmetric `set_active_mech` back to the prior active id —
 * but the prior may have been `null`/`undefined` (no explicit pick), which this command can't
 * carry; the reducer captures that with an inverse to the *currently-resolved* active id instead,
 * so undo lands on the same active mech the user saw (the fallback is computed, not stored).
 */
export type SetActiveMechCommand = {
  type: "set_active_mech";
  actorId: string;
  pilotId: string;
  mechId: string;
}

/**
 * Select (or change) a mech's frame. The reducer resolves `frameId` against
 * `ctx.compendium` (reference-dependent) and rebuilds the active loadout's
 * mount/slot layout from the frame's `mounts` array. **Changing frame clears the
 * loadout's weapons** (mounts differ between frames; see the reducer for the
 * rationale and the inverse handling).
 */
export type SelectFrameCommand = {
  type: "select_frame";
  actorId: string;
  pilotId: string;
  mechId: string;
  frameId: string;
}

/**
 * Equip a weapon into a specific slot of a specific mount on a mech's loadout.
 * Mount/slot are addressed by index (frame-fixed positions). The
 * reducer enforces size-fit (reference-dependent: weapon size vs slot fitting,
 * read from `ctx.compendium`) and one-per-slot occupancy (raw-only).
 */
export type EquipWeaponCommand = {
  type: "equip_weapon";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  weaponId: string;
}

/** Clear a weapon slot. The inverse of `equip_weapon`; also reachable directly. */
export type UnequipWeaponCommand = {
  type: "unequip_weapon";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
}

/**
 * Equip a mech **system** onto a loadout (append by compendium system id). Systems
 * are loadout-scoped, not mount-bound — no slot addressing (mirrors COMP/CON's
 * `MechLoadout._systems`). Reference-dependent: the reducer resolves `systemId`
 * against `ctx.compendium` to read its `sp` cost and hard-rejects when the resulting
 * SP-used would exceed the mech's SP budget (`computeSpMax`, the same wall the UI
 * mirrors). Its inverse is a symmetric `unequip_system` removing the same id — ids
 * are fully recoverable, so no lossy capture command (the `equip_weapon` model).
 */
export type EquipSystemCommand = {
  type: "equip_system";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  /** Compendium system id to equip. */
  systemId: string;
}

/**
 * Remove a mech system from a loadout (the first occurrence of `systemId`). The
 * inverse of `equip_system`; also reachable directly. Its inverse re-equips the same
 * id (or, if the id wasn't present, unequips again — a no-op round-trip), so it's
 * raw-only — removal needs no compendium and never exceeds budget.
 */
export type UnequipSystemCommand = {
  type: "unequip_system";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  /** Compendium system id to remove. */
  systemId: string;
}

/**
 * Attach a weapon **mod** to an equipped weapon in a specific slot of a specific
 * mount (mount/slot addressed by index, like `equip_weapon`). The mod rides the
 * host weapon (one per weapon, mirroring COMP/CON's `MechWeapon._mod`). Reference-
 * dependent — the reducer resolves `modId` against `ctx.compendium` for its `sp`
 * cost and `allowed_types`, and enforces four gates: (1) the slot holds a weapon;
 * (2) the slot doesn't already hold a mod; (3) **type-fit** — the host weapon's
 * `type` is in the mod's `allowed_types`; (4) **SP budget** — the resulting SP-used
 * (with the mod's SP charged through the host weapon) must fit the mech's budget.
 * Its inverse is a symmetric `detach_mod` (ids recoverable, no lossy capture).
 */
export type AttachModCommand = {
  type: "attach_mod";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  /** Compendium weapon-mod id to attach. */
  modId: string;
}

/**
 * Detach the weapon mod from a slot (clear `modId`). The inverse of `attach_mod`;
 * also reachable directly. Raw-only — removal never needs a compendium and never
 * overflows budget. Its inverse re-attaches the cleared mod (or, if the slot held
 * no mod, detaches again — a no-op round-trip), the `unequip_weapon` model.
 */
export type DetachModCommand = {
  type: "detach_mod";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
}

/**
 * **Mount Retrofitting** (`cb_mount_retrofitting`, GMS core bonus, RAW: "Replace one
 * mount with a Main/Aux mount") — a player CHOICE with NO lancer-data `bonuses` row
 * (unlike `add_mount`/`range`), so this is a dedicated construction command, hard-gated
 * on the pilot holding the bonus (a literal id check — there is no structural
 * compendium row to generalize over, unlike `composedMounts.ts`'s `resolveBonusMountGrant`).
 * `mountIdx` must address a **native** mount (`< loadout.mounts.length` — never a
 * bonus-mount tail index); RAW allows exactly ONE retrofit per mech, so a second
 * `retrofit_mount` while `loadout.retrofit` is already set is a hard reject (undo first
 * to re-choose). The type-swap itself is a **composed override**
 * (`composedMounts.ts` presents the mount as `"Main/Aux"` only while the bonus is held —
 * untaking it reverts the DISPLAYED type for free, no separate command) — this command
 * only stores WHICH native mount was chosen (`LoadoutData.retrofit`). What IS a real,
 * permanent storage mutation here (survives an untake; only `undo` reverses it): the
 * mount's `slots` are reshaped to the Main/Aux fixed 2-slot layout immediately, and any
 * weapon that no longer fits its new corresponding slot (`weaponFitsSlot` against
 * `["Main","Auxiliary"]`) is dropped. Its inverse is the internal `un_retrofit_mount`,
 * which captures the WHOLE pre-retrofit mount (type + slots + weapon/mod) for a lossless
 * undo — a piecewise re-derivation would be lossy, the `restore_loadout`/`restore_mech`
 * whole-struct-capture precedent.
 */
export type RetrofitMountCommand = {
  type: "retrofit_mount";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  /** Index into `loadout.mounts` — a NATIVE mount only, never a bonus-mount tail index. */
  mountIdx: number;
}

/**
 * Internal inverse of `retrofit_mount`: restore the captured pre-retrofit `originalMount`
 * (type + slots, weapon(s)/mod(s) included) verbatim over `loadout.mounts[mountIdx]`, and
 * clear `loadout.retrofit`. Its own inverse is the forward `retrofit_mount` (mirrors
 * `restore_mech`'s pattern — re-running it against the now-restored state reproduces the
 * same drop deterministically, since the drop is a pure function of the stored mount +
 * compendium weapon sizes).
 */
export type UnRetrofitMountCommand = {
  type: "un_retrofit_mount";
  actorId: string;
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  /** The captured pre-retrofit `MountData` (type + slots) to restore verbatim. */
  originalMount: MountData;
}

// ── printed-mech state (between-encounter attrition + repair) ───────────────────────

/**
 * **Spend Repairs** on a printed mech's consequence track (printed-mech-state, Core p. 82):
 * 1 Repair restores HP to full; 2 Repairs repair +1 Structure; 2 Repairs repair +1 Stress.
 * Draws the cost down from the mech's Repair Cap *remaining* (absent record ⇒ starts at the
 * computed Repair Cap max) and **hard-rejects when the cap can't cover the cost**. Clamps the
 * repaired track to its blueprint-derived max, then stores a **sparse** record (pristine
 * fields dropped; a fully-pristine result deletes the `printedMechs` key).
 *
 * **Carries the blueprint-derived maxima** (`maxHp`/`maxStructure`/`maxStress`/`repairCapMax`):
 * the domain reducer must stay pure and may NOT import `@lancer-vtt/rules` `compute`, so the
 * caller derives the maxima live (via `compute`) and passes them in — the same "rules computes,
 * domain stores" split the spawn adapter uses. Inverse is the internal
 * `restore_printed_mech_state` capturing the prior record (or its absence).
 *
 * **`track: "item"`** (Core p. 82: "repair a destroyed
 * weapon or system") restores ONE destroyed item named by `itemKey` (the bare key stored in
 * {@link "./types".PrintedMechState.destroyedItems} — a weapon's instance key or a system's
 * frozen `instanceId`) instead of touching hp/structure/stress. Still 1 Repair
 * ({@link "./printedMech".REPAIR_COST_ITEM}). The reducer hard-rejects when `itemKey` is
 * missing or names an item that isn't currently in `destroyedItems` (nothing to repair).
 */
export type SpendRepairsCommand = {
  type: "spend_repairs";
  actorId: string;
  pilotId: string;
  mechId: string;
  /** Which track this Repair restores (`hp` = full; `structure`/`stress` = +1; `item` = one destroyed item). */
  track: RepairTrack;
  /** Blueprint-derived max HP (`compute`'s `hp`). */
  maxHp: number;
  /** Blueprint-derived max structure. */
  maxStructure: number;
  /** Blueprint-derived max stress. */
  maxStress: number;
  /** Blueprint-derived Repair Cap max (`compute`'s `repcap`). */
  repairCapMax: number;
  /**
   * Blueprint-derived override of the `structure` track's per-point Repair cost
   * (`compute`'s `ComputedMechStats.structureRepairCost`) —
   * absent falls back to the flat `REPAIR_COST_STRUCTURE` default (every non-Everest frame).
   * Caller-computed exactly like `maxHp`/`maxStructure`/etc. above (this reducer never resolves
   * a frame itself).
   */
  structureRepairCost?: number;
  /** The destroyed item's bare key to restore — required (and only meaningful) when `track === "item"`. */
  itemKey?: string;
}

// `RepairTrack`'s `"limited"` member needs no field of its own
// here — unlike `"item"`, it has no `itemKey`: RAW's "replenish 1 use of ALL Limited weapons
// and systems" is a blanket spend over every currently-consumed Limited charge at once
// (`printedMech.ts`'s `replenishLimitedUsed`), not a per-item pick.

/**
 * **Full Repair** a printed mech (printed-mech-state, Core p. 82): restore it to pristine by
 * **deleting its `printedMechs[mechId]` key** (absent == pristine / fully repaired). Raw-only —
 * needs no compendium and no maxima. The inverse is the internal `restore_printed_mech_state`
 * capturing the prior record (a lossy delete, so a plain re-apply can't round-trip).
 */
export type FullRepairCommand = {
  type: "full_repair";
  actorId: string;
  pilotId: string;
  mechId: string;
}

/**
 * **Commit** a printed mech's post-fight state back to the roster (printed-mech-state, the
 * encounter→roster writeback). Writes the **already-sparse** record produced by the caller-side
 * commit extractor (which has the compendium to drop pristine fields): each field is optional,
 * and an all-absent payload deletes the `printedMechs` key (pristine). The reducer is trusted
 * storage (no maxima, no clamping) — the extractor built the payload from a real, already-clamped
 * combatant. Separate from any "end encounter" verb so the two compose. Inverse is
 * the internal `restore_printed_mech_state`.
 *
 * **`destroyed`**: when the committed combatant ended destroyed, the
 * extractor sets this instead of the track fields above (which are omitted entirely — they're
 * meaningless mid-destruction).
 *
 * **`ejectSpent`**: set when the committed combatant carries the
 * live Eject-lockout resource — the exact `destroyed`-field pattern, additive alongside the
 * track fields (Eject persistence and ordinary attrition are independent).
 *
 * **`destroyedItems`**: the committed combatant's live
 * `destroyed:<key>` resource markers, read off `current.resources` by the extractor — additive
 * alongside the track fields, and (mirroring `destroyed` above) NEVER set together with
 * `destroyed`: a wreck/vaporized commit's items are moot, so the extractor omits this field
 * whenever it sets `destroyed`.
 *
 * **`limitedUsed`** (`rest_limited_charge_replenish`): the
 * committed combatant's live consumed-charge counts, read off
 * `current.affordanceState` (keyed by `weaponInstanceKey`) by the extractor (`limitedUsedCounts`) — the exact `destroyedItems`
 * pattern, one field over, and (same reasoning) never set alongside `destroyed`.
 *
 * **`limitedSystemUsed`** (`limited_system_charge_namespace`):
 * the committed combatant's live consumed-charge counts for granted
 * actions whose frozen affordance record carries a `limited` pool (an ordinary RAW "1/scene"
 * ability is a `cap` rate and is never captured), keyed by `limited.pool ?? key` and read off `current.affordanceState` by the extractor (`limitedSystemUsedCounts`) — the `limitedUsed`
 * pattern, one field over, same "never set alongside `destroyed`" rule.
 */
export type ApplyPrintedMechStateCommand = {
  type: "apply_printed_mech_state";
  actorId: string;
  pilotId: string;
  mechId: string;
  hp?: number;
  structure?: number;
  stress?: number;
  repairsRemaining?: number;
  destroyed?: "wreck" | "vaporized";
  ejectSpent?: true;
  destroyedItems?: string[];
  limitedUsed?: Record<string, number>;
  limitedSystemUsed?: Record<string, number>;
}

/**
 * One pilot's pledge toward a pooled **restore_destroyed_mech** (Core p. 82: "while resting…
 * anyone can contribute… the only time pilots can share Repairs"). `repairs` is drawn from
 * *this* contributor's own `printedMechs[mechId].repairsRemaining` (their own mech, not
 * necessarily the one being restored) — a per-contributor overdraw is a hard reject.
 * `repairCapMax` is the blueprint-derived Repair Cap max (`compute`'s `repcap`) the reducer
 * needs to resolve that contributor's sparse `repairsRemaining` (absent ⇒ full cap); it can't
 * import `compute` itself (the reducer stays reference-free).
 */
export type RestoreDestroyedMechContribution = {
  pilotId: string;
  mechId: string;
  repairs: number;
  repairCapMax: number;
}

/**
 * **Restore a destroyed wreck** (Core p. 82's pooled
 * 4-Repair restore): legal only when the target `printedMechs[mechId]` carries
 * `destroyed: "wreck"` (a vaporized mech has nothing to restore — `full_repair`/this both
 * reject it; only `reprint` clears it). `contributions` must total **exactly 4** Repairs, pooled
 * from any pilots' mechs (each contributor's own Repair Cap remaining is drawn down, hard-reject
 * on overdraw). Result is RAW-exact: the target's record becomes `{structure: 1, stress: 1}`
 * (HP absent ⇒ full, Repair Cap remaining untouched, marker cleared). Inverse is a `batch` of
 * one internal `restore_printed_mech_state` per touched pilot/mech (the target plus every
 * distinct contributor).
 */
export type RestoreDestroyedMechCommand = {
  type: "restore_destroyed_mech";
  actorId: string;
  /** The destroyed mech being restored. */
  pilotId: string;
  mechId: string;
  contributions: RestoreDestroyedMechContribution[];
}

/**
 * **Reprint** a mech (the vaporized exit — Core p. 82): deletes the
 * `printedMechs[mechId]` record **unconditionally**, regardless of what it holds (a vaporized
 * marker, a wreck marker, or ordinary attrition). Licensing is the cheap version, a named
 * non-goal — building the blueprint licenses printing it, and the RAW "only one mech printed at
 * a time" rule is already structurally enforced by the 0-or-1 record-per-blueprint shape.
 * Inverse is the internal `restore_printed_mech_state` capturing the prior record.
 */
export type ReprintCommand = {
  type: "reprint";
  actorId: string;
  pilotId: string;
  mechId: string;
}

/**
 * Record (or clear) when encounter `encounterId` was committed back to the roster —
 * `RosterState.encounterCommits[encounterId]`. GM-only. The commit flow issues it inside the
 * same `batch` as its `apply_printed_mech_state` commands, so one undo reverts both. `at` is an
 * ISO timestamp; `null` removes the entry (the inverse of a first record). Its inverse is
 * another `record_encounter_commit` carrying the prior value or `null`.
 */
export type RecordEncounterCommitCommand = {
  type: "record_encounter_commit";
  actorId: string;
  encounterId: string;
  at: string | null;
}

/**
 * **Full Repair the squad** in one gesture (Core p.82: "at least 10 hours in a secure location"):
 * for each named pilot, delete its **active** mech's `printedMechs` record (as `full_repair`) and
 * clear its carried on-foot HP back to full (as `set_pilot_hp` with no `hp`). GM-only. The caller
 * names the pilots because "the squad" is the player-owned pilots, which only the Game room's
 * slot list knows (`lancerPilots`). A vaporized active mech is skipped (only `reprint` clears it);
 * the other mechs a pilot owns are left alone. Rejects an empty list, an unknown pilot, or a squad
 * with nothing to repair. Undo is one step in `squadRepairScope`: the inverse is a `batch`
 * of the per-pilot restores. See `squadFullRepairPlan`.
 */
export type FullRepairSquadCommand = {
  type: "full_repair_squad";
  actorId: string;
  pilotIds: string[];
}

/**
 * Set keyed NPC `key`'s carried wear — `RosterState.npcWear[key]` — replacing any prior entry.
 * GM-only. `wear`'s fields are absolute current values; an empty `wear` (every track full, not
 * destroyed) removes the entry, so the ledger stays sparse. The END COMBAT commit sends one per
 * keyed NPC inside its batch. Inverse: `apply_npc_wear` with the prior entry, or `clear_npc_wear`
 * when there was none.
 */
export type ApplyNpcWearCommand = {
  type: "apply_npc_wear";
  actorId: string;
  key: string;
  wear: NpcWear;
}

/**
 * Remove keyed NPC `key`'s carried wear, so it spawns pristine (the fiction repaired it).
 * GM-only. Clearing an absent key is a no-op. Inverse: `apply_npc_wear` with the prior entry.
 */
export type ClearNpcWearCommand = {
  type: "clear_npc_wear";
  actorId: string;
  key: string;
}

// ── Internal inverse-only commands ─────────────────────────────────────────────
//
// These are NOT user-facing; they exist purely as the inverses of the `delete_*`
// and `select_frame` commands, where a public command can't losslessly undo the
// mutation (re-creating a pilot/mech from public commands would lose ids, loadout
// layouts, equipped weapons). Each carries a *captured raw subtree* so undo/redo
// of a destructive command round-trips exactly. A driver constructs them only as
// inverses, never as primary user intents, and the roster room refuses one sent over
// the wire. This banner is not the membership list: `inverseOnly.ts` is.

/** Splice a captured raw pilot back in. The inverse of `delete_pilot`. */
export type RestorePilotCommand = {
  type: "restore_pilot";
  actorId: string;
  pilot: PilotData;
}

/** Splice a captured raw mech back into its pilot. The inverse of `delete_mech`. */
export type RestoreMechCommand = {
  type: "restore_mech";
  actorId: string;
  pilotId: string;
  mech: MechData;
}

/**
 * Restore a mech's frame id + a captured loadout (with its weapons) verbatim. The
 * inverse of `select_frame` (which rebuilds an empty mount layout and so can't
 * itself restore the prior frame's weapons).
 */
export type RestoreLoadoutCommand = {
  type: "restore_loadout";
  actorId: string;
  pilotId: string;
  mechId: string;
  /** The frame id to restore (may be `null` if the mech was frameless before). */
  frameId: string | null;
  loadoutIndex: number;
  loadout: LoadoutData;
}

/**
 * Restore a printed mech's `printedMechs[mechId]` record verbatim (printed-mech-state). The
 * single internal inverse of all three printed-mech mutations (`spend_repairs`, `full_repair`,
 * `apply_printed_mech_state`): `state` is the prior {@link PrintedMechState} to splice back, or
 * **`null` to restore the key to absent** (pristine — the inverse of a delete or a create). Its
 * own inverse captures the current record (or its absence) the same way, so undo↔redo of any
 * printed-mech mutation round-trips exactly. A driver constructs this only as an inverse, never
 * as a user intent.
 */
export type RestorePrintedMechStateCommand = {
  type: "restore_printed_mech_state";
  actorId: string;
  pilotId: string;
  mechId: string;
  /** The prior record to restore, or `null` to restore the key to absent (pristine). */
  state: PrintedMechState | null;
}

/**
 * Apply a list of roster commands atomically. Generic batch shape from `shared/`
 * is reused at the type level via {@link RosterCommand}'s self-reference; the
 * generic `applyWithReducer` owns the batch machinery.
 */
export type RosterBatchCommand = {
  type: "batch";
  commands: RosterCommand[];
}

/** Every reified roster state mutation. */
export type RosterCommand =
  | CreatePilotCommand
  | DeletePilotCommand
  | SetPilotTextCommand
  | SetPilotBackgroundCommand
  | SetPilotBondmateCommand
  | SetPilotGearDamageTypeCommand
  | SetPilotHpCommand
  | RestCommand
  | SetLevelCommand
  | SetMechSkillCommand
  | SetSkillTriggerCommand
  | SetTalentRankCommand
  | SetLicenseRankCommand
  | SetCoreBonusCommand
  | AddPilotGearCommand
  | RemovePilotGearCommand
  | CreateMechCommand
  | DeleteMechCommand
  | RenameMechCommand
  | SetMechImageCommand
  | SetMechNotesCommand
  | SetMechPrototypeCommand
  | SetActiveMechCommand
  | SelectFrameCommand
  | EquipWeaponCommand
  | UnequipWeaponCommand
  | EquipSystemCommand
  | UnequipSystemCommand
  | AttachModCommand
  | DetachModCommand
  | RetrofitMountCommand
  | UnRetrofitMountCommand
  | SpendRepairsCommand
  | FullRepairCommand
  | FullRepairSquadCommand
  | ApplyPrintedMechStateCommand
  | RestoreDestroyedMechCommand
  | ReprintCommand
  | RecordEncounterCommitCommand
  | ApplyNpcWearCommand
  | ClearNpcWearCommand
  | RestorePilotCommand
  | RestoreMechCommand
  | RestoreLoadoutCommand
  | RestorePrintedMechStateCommand
  | RosterBatchCommand;

/** A roster command minus the batch wrapper — what the leaf reducer handles. */
export type RosterLeafCommand = Exclude<RosterCommand, RosterBatchCommand>;
