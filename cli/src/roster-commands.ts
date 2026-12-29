/**
 * Roster command construction — the pure heart of the CLI's roster verbs.
 *
 * CLI-first (the project's headline mandate) means a CLI command *is* "construct
 * a `Command` from the shared/domain model and submit it to the reducer." Nothing
 * here mutates state or touches the filesystem; each function turns parsed args
 * into the exact same `RosterCommand` the webapp will later build. The driver
 * (`roster.ts`) feeds it to `applyRoster(state, command, ctx)` — the *same*
 * reducer the webapp and the ws roster room run, so the guardrails are
 * identical across every driver.
 *
 * Every command shape is imported from `@lancer-vtt/domain` — never an inline
 * JSON object — so the CLI can't drift from the command contract.
 *
 * The internal inverse-only commands (`restore_pilot` / `restore_mech` /
 * `restore_loadout` / `un_retrofit_mount`, `inverseOnly.ts`) are deliberately NOT
 * constructed here: a driver only ever mints them as inverses inside the reducer,
 * never as a user-facing verb, and the ws rooms refuse them at intake. Undo is the
 * user-facing reversal.
 */
import type {
  AddPilotGearCommand,
  ApplyNpcWearCommand,
  ClearNpcWearCommand,
  NpcWear,
  AttachModCommand,
  CreateMechCommand,
  CreatePilotCommand,
  DeleteMechCommand,
  DeletePilotCommand,
  DetachModCommand,
  EquipSystemCommand,
  EquipWeaponCommand,
  FullRepairCommand,
  FullRepairSquadCommand,
  MechSkillKey,
  PilotTextField,
  RemovePilotGearCommand,
  RenameMechCommand,
  RepairTrack,
  ReprintCommand,
  RetrofitMountCommand,
  RestoreDestroyedMechCommand,
  RestoreDestroyedMechContribution,
  SetActiveMechCommand,
  SelectFrameCommand,
  SetCoreBonusCommand,
  SetLevelCommand,
  SetMechSkillCommand,
  SetLicenseRankCommand,
  SetMechImageCommand,
  SetMechNotesCommand,
  SetMechPrototypeCommand,
  PrototypeConfig,
  SetPilotBackgroundCommand, SetPilotBondmateCommand, SetPilotGearDamageTypeCommand, ChosenDamageType,
  SetPilotHpCommand,
  RestCommand,
  SetPilotTextCommand,
  SetSkillTriggerCommand,
  SetTalentRankCommand,
  SpendRepairsCommand,
  UnequipSystemCommand,
  UnequipWeaponCommand,
} from "@lancer-vtt/domain";

/** The actor id the CLI issues roster commands as in solo/offline mode. */
export const CLI_ACTOR = "cli";

/** The HASE mech-skill keys the CLI accepts for `set-skill`. */
export const MECH_SKILL_KEYS: readonly MechSkillKey[] = ["hull", "agi", "sys", "eng"];

/** The plain-string pilot fields `set-pilot-text` accepts (`image` is a server-resolved portrait URL). */
export const PILOT_TEXT_FIELDS = ["callsign", "name", "background", "image", "notes"] as const;

export function createPilot(args: {
  pilotId: string;
  callsign: string;
  name: string;
  owner?: string | null;
  actorId?: string;
}): CreatePilotCommand {
  return {
    type: "create_pilot",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    callsign: args.callsign,
    name: args.name,
    // Solo/offline: no actor identity, so owner is null (matches the reducer's
    // default + the PilotData.owner contract).
    owner: args.owner ?? null,
  };
}

export function deletePilot(pilotId: string, actorId = CLI_ACTOR): DeletePilotCommand {
  return { type: "delete_pilot", actorId, pilotId };
}

export function setPilotText(args: {
  pilotId: string;
  field: PilotTextField;
  value: string;
  actorId?: string;
}): SetPilotTextCommand {
  return {
    type: "set_pilot_text",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    field: args.field,
    value: args.value,
  };
}

/** CLI custom-background path; selecting a pack record is the editor's richer flow. */
export function setPilotBackground(args: { pilotId: string; name: string; actorId?: string }): SetPilotBackgroundCommand {
  return { type: "set_pilot_background", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, name: args.name };
}

/** Set the pilot's carried on-foot HP, or clear it back to full with `hp` absent. */
export function setPilotHp(args: { pilotId: string; hp?: number; actorId?: string }): SetPilotHpCommand {
  return { type: "set_pilot_hp", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, ...(args.hp !== undefined ? { hp: args.hp } : {}) };
}

/** A pilot's one-hour Rest: half its max HP back (`rest`). */
export function rest(args: { pilotId: string; maxHp: number; actorId?: string }): RestCommand {
  return { type: "rest", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, maxHp: args.maxHp };
}

/** Name the pilot's Bondmate (another pilot's id), or clear it with `bondmate` absent. */
export function setPilotBondmate(args: { pilotId: string; bondmate?: string; actorId?: string }): SetPilotBondmateCommand {
  return { type: "set_pilot_bondmate", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, ...(args.bondmate !== undefined ? { bondmate: args.bondmate } : {}) };
}

/** Pick a held Set Damage Type pilot weapon's damage type, or clear it (back to per attack) with `damageType` absent. */
export function setPilotGearDamageType(args: { pilotId: string; gearId: string; damageType?: ChosenDamageType; actorId?: string }): SetPilotGearDamageTypeCommand {
  return { type: "set_pilot_gear_damage_type", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, gearId: args.gearId, ...(args.damageType !== undefined ? { damageType: args.damageType } : {}) };
}

export function setLevel(pilotId: string, level: number, actorId = CLI_ACTOR): SetLevelCommand {
  return { type: "set_level", actorId, pilotId, level };
}

export function setMechSkill(args: {
  pilotId: string;
  skill: MechSkillKey;
  value: number;
  actorId?: string;
}): SetMechSkillCommand {
  return {
    type: "set_mech_skill",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    skill: args.skill,
    value: args.value,
  };
}

export function setSkillTrigger(args: {
  pilotId: string;
  skillId: string;
  rank: number;
  actorId?: string;
}): SetSkillTriggerCommand {
  return {
    type: "set_skill_trigger",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    skillId: args.skillId,
    rank: args.rank,
  };
}

export function setTalentRank(args: {
  pilotId: string;
  talentId: string;
  rank: number;
  actorId?: string;
}): SetTalentRankCommand {
  return {
    type: "set_talent_rank",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    talentId: args.talentId,
    rank: args.rank,
  };
}

export function setLicenseRank(args: {
  pilotId: string;
  licenseId: string;
  rank: number;
  actorId?: string;
}): SetLicenseRankCommand {
  return {
    type: "set_license_rank",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    licenseId: args.licenseId,
    rank: args.rank,
  };
}

export function setCoreBonus(args: {
  pilotId: string;
  bonusId: string;
  taken: boolean;
  actorId?: string;
}): SetCoreBonusCommand {
  return {
    type: "set_core_bonus",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    bonusId: args.bonusId,
    taken: args.taken,
  };
}

export function addPilotGear(args: {
  pilotId: string;
  gearId: string;
  actorId?: string;
}): AddPilotGearCommand {
  return {
    type: "add_pilot_gear",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    gearId: args.gearId,
  };
}

export function removePilotGear(args: {
  pilotId: string;
  gearId: string;
  actorId?: string;
}): RemovePilotGearCommand {
  return {
    type: "remove_pilot_gear",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    gearId: args.gearId,
  };
}

export function createMech(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  name: string;
  actorId?: string;
}): CreateMechCommand {
  return {
    type: "create_mech",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    name: args.name,
  };
}

export function deleteMech(args: {
  pilotId: string;
  mechId: string;
  actorId?: string;
}): DeleteMechCommand {
  return {
    type: "delete_mech",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
  };
}

export function renameMech(args: {
  pilotId: string;
  mechId: string;
  name: string;
  actorId?: string;
}): RenameMechCommand {
  return {
    type: "rename_mech",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    name: args.name,
  };
}

export function setMechImage(args: {
  pilotId: string;
  mechId: string;
  image: string;
  actorId?: string;
}): SetMechImageCommand {
  return {
    type: "set_mech_image",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    image: args.image,
  };
}

/** Set the mech's Engineer prototype settings (Revisions, Limited roll), or clear them with `prototype` absent. */
export function setMechPrototype(args: { pilotId: string; mechId: string; prototype?: PrototypeConfig; actorId?: string }): SetMechPrototypeCommand {
  return { type: "set_mech_prototype", actorId: args.actorId ?? CLI_ACTOR, pilotId: args.pilotId, mechId: args.mechId, ...(args.prototype !== undefined ? { prototype: args.prototype } : {}) };
}

export function setMechNotes(args: {
  pilotId: string;
  mechId: string;
  notes: string;
  actorId?: string;
}): SetMechNotesCommand {
  return {
    type: "set_mech_notes",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    notes: args.notes,
  };
}

export function setActiveMech(args: {
  pilotId: string;
  mechId: string;
  actorId?: string;
}): SetActiveMechCommand {
  return {
    type: "set_active_mech",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
  };
}

export function selectFrame(args: {
  pilotId: string;
  mechId: string;
  frameId: string;
  actorId?: string;
}): SelectFrameCommand {
  return {
    type: "select_frame",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    frameId: args.frameId,
  };
}

export function equipWeapon(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  weaponId: string;
  actorId?: string;
}): EquipWeaponCommand {
  return {
    type: "equip_weapon",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    mountIdx: args.mountIdx,
    slotIdx: args.slotIdx,
    weaponId: args.weaponId,
  };
}

export function unequipWeapon(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  actorId?: string;
}): UnequipWeaponCommand {
  return {
    type: "unequip_weapon",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    mountIdx: args.mountIdx,
    slotIdx: args.slotIdx,
  };
}

export function equipSystem(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  systemId: string;
  actorId?: string;
}): EquipSystemCommand {
  return {
    type: "equip_system",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    systemId: args.systemId,
  };
}

export function unequipSystem(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  systemId: string;
  actorId?: string;
}): UnequipSystemCommand {
  return {
    type: "unequip_system",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    systemId: args.systemId,
  };
}

export function attachMod(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  modId: string;
  actorId?: string;
}): AttachModCommand {
  return {
    type: "attach_mod",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    mountIdx: args.mountIdx,
    slotIdx: args.slotIdx,
    modId: args.modId,
  };
}

export function detachMod(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  slotIdx: number;
  actorId?: string;
}): DetachModCommand {
  return {
    type: "detach_mod",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    mountIdx: args.mountIdx,
    slotIdx: args.slotIdx,
  };
}

/**
 * Mount Retrofitting (`cb_mount_retrofitting`): replace one NATIVE mount with Main/Aux.
 * The reducer gates on the bonus, the native index and one-retrofit-per-mech; its
 * inverse `un_retrofit_mount` is inverse-only, so undo is the reversal.
 */
export function retrofitMount(args: {
  pilotId: string;
  mechId: string;
  loadoutId: string;
  mountIdx: number;
  actorId?: string;
}): RetrofitMountCommand {
  return {
    type: "retrofit_mount",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    loadoutId: args.loadoutId,
    mountIdx: args.mountIdx,
  };
}

// ── printed-mech state (between-encounter attrition + repair) ───────────────────────

export function spendRepairs(args: {
  pilotId: string;
  mechId: string;
  track: RepairTrack;
  maxHp: number;
  maxStructure: number;
  maxStress: number;
  repairCapMax: number;
  /** See `SpendRepairsCommand.structureRepairCost`. */
  structureRepairCost?: number;
  /** Required (and only meaningful) when `track === "item"` — the destroyed item's bare key. */
  itemKey?: string;
  actorId?: string;
}): SpendRepairsCommand {
  return {
    type: "spend_repairs",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    track: args.track,
    maxHp: args.maxHp,
    maxStructure: args.maxStructure,
    maxStress: args.maxStress,
    repairCapMax: args.repairCapMax,
    ...(args.structureRepairCost !== undefined ? { structureRepairCost: args.structureRepairCost } : {}),
    ...(args.itemKey !== undefined ? { itemKey: args.itemKey } : {}),
  };
}

export function fullRepair(args: {
  pilotId: string;
  mechId: string;
  actorId?: string;
}): FullRepairCommand {
  return {
    type: "full_repair",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
  };
}

/** Full Repair the squad: each pilot's active mech and carried HP (`full_repair_squad`). */
export function fullRepairSquad(args: { pilotIds: string[]; actorId?: string }): FullRepairSquadCommand {
  return { type: "full_repair_squad", actorId: args.actorId ?? CLI_ACTOR, pilotIds: args.pilotIds };
}

/** Pooled 4-Repair restore of a destroyed wreck. */
export function restoreDestroyedMech(args: {
  pilotId: string;
  mechId: string;
  contributions: RestoreDestroyedMechContribution[];
  actorId?: string;
}): RestoreDestroyedMechCommand {
  return {
    type: "restore_destroyed_mech",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
    contributions: args.contributions,
  };
}

/** Unconditional reprint (the vaporized exit). */
export function reprint(args: {
  pilotId: string;
  mechId: string;
  actorId?: string;
}): ReprintCommand {
  return {
    type: "reprint",
    actorId: args.actorId ?? CLI_ACTOR,
    pilotId: args.pilotId,
    mechId: args.mechId,
  };
}

export function applyNpcWear(args: { key: string; wear: NpcWear; actorId?: string }): ApplyNpcWearCommand {
  return { type: "apply_npc_wear", actorId: args.actorId ?? CLI_ACTOR, key: args.key, wear: args.wear };
}

export function clearNpcWear(args: { key: string; actorId?: string }): ClearNpcWearCommand {
  return { type: "clear_npc_wear", actorId: args.actorId ?? CLI_ACTOR, key: args.key };
}
