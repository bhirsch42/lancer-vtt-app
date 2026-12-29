/**
 * The `lvtt roster <verb>` command family: constructs a `RosterCommand` and applies
 * it through a {@link RosterDriver} — the SAME `applyRoster` reducer runs at the
 * other end whichever transport is in play. The reducer's guardrails (HASE budget,
 * size-fit, occupancy, level bounds) surface here as clean CLI errors, exactly as
 * they do in the UI — one reducer, every driver.
 *
 * One transport (see {@link runRoster}): the **ws-client** path — a thin client of a
 * running, authoritative server. Authenticate as the GM over `/ws/game`, send the
 * command over `/ws/roster`, await the broadcast; the server owns the truth. A
 * `--server`/`LVTT_SERVER` is required — there is no local-authority file mode.
 *
 * The verb logic is transport-agnostic: it builds a command and applies it. The
 * compendium ctx for reference-dependent verbs (`select-frame`, `equip`) is loaded
 * locally and injected at the reducer call site; it never touches a file or the wire.
 *
 * Each handler returns an exit code and does its own output (human + `--json`):
 * 0 ok, 1 op failed, 2 usage, 3 transport.
 */
import { encounterCommitScope, mechScope, npcWearScope, pilotScope, CHOSEN_DAMAGE_TYPES, PROTOTYPE_REVISIONS, PROTOTYPE_WEAPON_TYPES, squadFullRepairPlan, squadRepairScope } from "@lancer-vtt/domain";
import type {
  ChosenDamageType,
  MechSkillKey,
  PrototypeConfig,
  PrototypeRevision,
  NpcWear,
  PilotTextField,
  RepairTrack,
  RestoreDestroyedMechContribution,
  RosterCommand,
} from "@lancer-vtt/domain";
import {
  printedMechMaxes,
  parseSidecar,
  mergeOverlays,
  loadSidecarChain,
  SEED_OVERLAY,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import { hasFlag, optionValue, optionValues, type ParsedArgs } from "./args";
import { EXIT, makeReporter, type Reporter } from "./report";
import { need, needInt } from "./argHelpers";
import {
  MECH_SKILL_KEYS,
  PILOT_TEXT_FIELDS,
  addPilotGear,
  applyNpcWear,
  attachMod,
  clearNpcWear,
  createMech,
  renameMech,
  setActiveMech,
  setMechImage,
  setMechNotes,
  setMechPrototype,
  createPilot,
  deleteMech,
  deletePilot,
  detachMod,
  equipSystem,
  equipWeapon,
  fullRepair,
  fullRepairSquad,
  removePilotGear,
  reprint,
  restoreDestroyedMech,
  retrofitMount,
  selectFrame,
  spendRepairs,
  setCoreBonus,
  setLevel,
  setLicenseRank,
  setMechSkill,
  setPilotBackground,
  setPilotBondmate,
  setPilotGearDamageType,
  setPilotHp,
  rest,
  setPilotText,
  setSkillTrigger,
  setTalentRank,
  unequipSystem,
  unequipWeapon,
} from "./roster-commands";
import {
  buildCompendium,
  loadWorldPacks,
  resolvePacksDir,
  rosterPacks,
} from "./roster";
import {
  WsRosterDriver,
  type RosterDriver,
} from "./roster-driver";
import {
  RosterSessionError,
  resolveServerUrl,
} from "./roster-session";
import { CredentialUsageError, resolveCredential } from "./wsRoundTrip";
import { findPilot, pilotSummary, pilotView, renderPilotView } from "./roster-view";
import { readSidecarDir } from "./sidecar";
import { GAME_SLOTS_PATH, MECH_PORTRAITS_CATEGORY, PILOT_PORTRAITS_CATEGORY, err, errorMessage, newTokenImageVersion, ok, type Result, type SlotListResponse } from "@lancer-vtt/shared";
import { uploadImageFile } from "./uploadImage";

type RosterCtx = {
  json: boolean;
  /** The server URL, for the `ls` header. */
  source: string;
  /** The shared reporter bound to (`json`, "roster"). */
  r: Reporter;
}

/** A handler operates on an already-connected driver; mutations commit through it. */
type RosterHandler = (parsed: ParsedArgs, ctx: RosterCtx, roster: RosterDriver) => Promise<number>;

/** Resolve a `--pilot <ref>` (id or callsign/name substring) to a pilot id, or null. */
type ResolvePilotIdArgs = {
  ctx: RosterCtx;
  parsed: ParsedArgs;
  roster: RosterDriver;
  verb: string;
};

function resolvePilotId(args: ResolvePilotIdArgs): string | null {
  const { ctx, parsed, roster, verb } = args;
  const ref = need({ r: ctx.r, parsed, key: "pilot", verb: verb });
  if (ref === null) return null;
  const pilot = findPilot(roster.state, ref);
  if (!pilot) {
    ctx.r.fail(`${verb}: no pilot matching "${ref}"`, EXIT.failed);
    return null;
  }
  return pilot.id;
}

/**
 * Apply a roster command through the driver, surfacing a rejection as a clean CLI
 * failure (exit 1) — the proof the reducer guardrails fire at the CLI.
 * Returns true on success.
 */
async function tryApply(ctx: RosterCtx, roster: RosterDriver, command: RosterCommand): Promise<boolean> {
  const result = await roster.apply(command);
  if (!result.ok) {
    ctx.r.fail(result.error, EXIT.failed, { command });
    return false;
  }
  return true;
}

// ── verbs ──────────────────────────────────────────────────────────────────────

const vLs: RosterHandler = async (_parsed, ctx, roster) => {
  const pilots = Object.values(roster.state.pilots);
  ctx.r.out(
    () => {
      console.log(`roster: ${pilots.length} pilot(s) — ${ctx.source}`);
      for (const p of pilots) console.log(`  ${pilotSummary(p)}`);
    },
    { ok: true, source: ctx.source, pilots },
  );
  return EXIT.ok;
};

/**
 * `--pack <sidecar>` (opt-in) loads the SAME `SEED_OVERLAY ∪ <sidecar>` union
 * `lvtt overlay gaps`/`validate` build, so `roster show`'s per-item
 * `⚠ fiction-only in this client` marker (talents/systems/gear) is checked against the real
 * shipped content, not the intrinsics-only default — see {@link FictionOnlyMark}'s doc for why
 * `pilotView` refuses to guess at a sidecar rather than defaulting to one. Omitted, `pilotView`
 * gets no `overlay` and renders no markers at all, never a false "everything is fiction".
 */
async function loadShowOverlay(packDir: string | undefined): Promise<LoadedOverlay | undefined> {
  if (packDir === undefined) return undefined;
  const parsedSidecar = parseSidecar(await readSidecarDir(packDir));
  for (const rj of parsedSidecar.rejected) {
    console.error(
      `lvtt roster: WARNING — "${packDir}" entry "${rj.id}" failed the schema gate and is excluded from the fiction-only check: ${rj.reason}`,
    );
  }
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsedSidecar]));
}

const vShow: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "show" });
  if (pilotId === null) return EXIT.failed;
  const overlay = await loadShowOverlay(optionValue(parsed, "pack"));
  // Recompute the stat block on demand from raw state + compendium — computed stats are a
  // pure derivation, never stored.
  const view = pilotView(roster.state.pilots[pilotId]!, roster.compendium, overlay);
  ctx.r.out(() => console.log(renderPilotView(view)), { ok: true, pilot: view });
  return EXIT.ok;
};

const vCreatePilot: RosterHandler = async (parsed, ctx, roster) => {
  const callsign = need({ r: ctx.r, parsed, key: "callsign", verb: "create-pilot" });
  if (callsign === null) return EXIT.usage;
  const name = optionValue(parsed, "name") ?? callsign;
  const pilotId = optionValue(parsed, "pilot-id") ?? crypto.randomUUID();
  // `--owner <slotId>` binds the pilot to a player slot (the GM, who the CLI
  // authenticates as, may create a pilot owned by anyone). Omitted ⇒ `null`
  // (a GM-owned/unassigned pilot), matching the createPilot builder default.
  const owner = optionValue(parsed, "owner") ?? null;
  if (!(await tryApply(ctx, roster, createPilot({ pilotId, callsign, name, owner })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`created pilot "${callsign}" — ${pilotId}`),
    { ok: true, pilotId, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vSetPilotText: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-pilot-text" });
  if (pilotId === null) return EXIT.failed;
  const candidate = optionValue(parsed, "field");
  if (!candidate || !(PILOT_TEXT_FIELDS as readonly string[]).includes(candidate)) {
    return ctx.r.fail(`set-pilot-text: --field must be one of ${PILOT_TEXT_FIELDS.join("|")}`, EXIT.usage);
  }
  const field = candidate as (typeof PILOT_TEXT_FIELDS)[number];
  const value = need({ r: ctx.r, parsed, key: "value", verb: "set-pilot-text" });
  if (value === null) return EXIT.usage;
  const command = field === "background"
    ? setPilotBackground({ pilotId, name: value })
    : setPilotText({ pilotId, field: field as PilotTextField, value });
  if (!(await tryApply(ctx, roster, command))) return EXIT.failed;
  ctx.r.out(() => console.log(`set ${field} = "${value}"`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetBondmate: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-bondmate" });
  if (pilotId === null) return EXIT.failed;
  let bondmate: string | undefined;
  if (!hasFlag(parsed, "clear")) {
    const ref = need({ r: ctx.r, parsed, key: "bondmate", verb: "set-bondmate" });
    if (ref === null) return EXIT.usage;
    const mate = findPilot(roster.state, ref);
    if (!mate) return ctx.r.fail(`set-bondmate: no pilot matching "${ref}"`, EXIT.failed);
    bondmate = mate.id;
  }
  if (!(await tryApply(ctx, roster, setPilotBondmate({ pilotId, ...(bondmate !== undefined ? { bondmate } : {}) })))) return EXIT.failed;
  ctx.r.out(() => console.log(bondmate === undefined ? "cleared bondmate" : `set bondmate = ${bondmate}`), { ok: true, bondmate: bondmate ?? null, undoState: roster.undoState() });
  return EXIT.ok;
};

/**
 * `set-pilot-hp --pilot <ref> --hp <n> | --clear` — the pilot's carried on-foot HP between
 * encounters (`PilotData.currentHp`). END COMBAT's commit writes it; this is the hand edit for a
 * Rest (Core p.82: half HP) or a fight the app didn't see. `--clear` is full HP.
 */
const vSetPilotHp: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-pilot-hp" });
  if (pilotId === null) return EXIT.failed;
  let hp: number | undefined;
  if (!hasFlag(parsed, "clear")) {
    const raw = need({ r: ctx.r, parsed, key: "hp", verb: "set-pilot-hp" });
    if (raw === null) return EXIT.usage;
    hp = Number(raw);
    if (Number.isNaN(hp)) return ctx.r.fail(`set-pilot-hp: --hp must be a number (got "${raw}")`, EXIT.usage);
  }
  if (!(await tryApply(ctx, roster, setPilotHp({ pilotId, ...(hp !== undefined ? { hp } : {}) })))) return EXIT.failed;
  const view = pilotView(roster.state.pilots[pilotId]!, roster.compendium);
  ctx.r.out(() => console.log(`${view.callsign}: HP ${view.currentHp}/${view.combat.hp}`), { ok: true, currentHp: view.currentHp, maxHp: view.combat.hp, undoState: roster.undoState() });
  return EXIT.ok;
};

/**
 * `rest --pilot <ref>` — the pilot's one-hour Rest (Core p.82): half its max HP back, rounded up.
 * Heat and statuses already end with the fight; spend Repairs with `repair`.
 */
const vRest: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "rest" });
  if (pilotId === null) return EXIT.failed;
  const maxHp = pilotView(roster.state.pilots[pilotId]!, roster.compendium).combat.hp;
  if (!(await tryApply(ctx, roster, rest({ pilotId, maxHp })))) return EXIT.failed;
  const view = pilotView(roster.state.pilots[pilotId]!, roster.compendium);
  ctx.r.out(() => console.log(`${view.callsign} rested: HP ${view.currentHp}/${view.combat.hp}`), { ok: true, currentHp: view.currentHp, maxHp: view.combat.hp, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetLevel: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-level" });
  if (pilotId === null) return EXIT.failed;
  const level = needInt({ r: ctx.r, parsed, key: "level", verb: "set-level" });
  if (level === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setLevel(pilotId, level)))) return EXIT.failed;
  ctx.r.out(() => console.log(`set level = ${level}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetSkill: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-skill" });
  if (pilotId === null) return EXIT.failed;
  const skill = optionValue(parsed, "skill") as MechSkillKey | undefined;
  if (!skill || !MECH_SKILL_KEYS.includes(skill)) {
    return ctx.r.fail(`set-skill: --skill must be one of ${MECH_SKILL_KEYS.join("|")}`, EXIT.usage);
  }
  const value = needInt({ r: ctx.r, parsed, key: "value", verb: "set-skill" });
  if (value === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setMechSkill({ pilotId, skill, value })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set ${skill} = ${value}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetTrigger: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-trigger" });
  if (pilotId === null) return EXIT.failed;
  const skillId = need({ r: ctx.r, parsed, key: "skill", verb: "set-trigger" });
  if (skillId === null) return EXIT.usage;
  const rank = needInt({ r: ctx.r, parsed, key: "value", verb: "set-trigger" });
  if (rank === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setSkillTrigger({ pilotId, skillId, rank })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set trigger ${skillId} = rank ${rank}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetTalent: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-talent" });
  if (pilotId === null) return EXIT.failed;
  const talentId = need({ r: ctx.r, parsed, key: "talent", verb: "set-talent" });
  if (talentId === null) return EXIT.usage;
  const rank = needInt({ r: ctx.r, parsed, key: "rank", verb: "set-talent" });
  if (rank === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setTalentRank({ pilotId, talentId, rank })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set talent ${talentId} = rank ${rank}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetLicense: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-license" });
  if (pilotId === null) return EXIT.failed;
  const licenseId = need({ r: ctx.r, parsed, key: "license", verb: "set-license" });
  if (licenseId === null) return EXIT.usage;
  const rank = needInt({ r: ctx.r, parsed, key: "rank", verb: "set-license" });
  if (rank === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setLicenseRank({ pilotId, licenseId, rank })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set license ${licenseId} = rank ${rank}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetCoreBonus: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-core-bonus" });
  if (pilotId === null) return EXIT.failed;
  const bonusId = need({ r: ctx.r, parsed, key: "bonus", verb: "set-core-bonus" });
  if (bonusId === null) return EXIT.usage;
  // `--clear` clears the bonus; absent, the verb takes it (budget + per-manufacturer
  // prereq gated in the reducer — same wall the UI mirrors).
  const taken = !hasFlag(parsed, "clear");
  if (!(await tryApply(ctx, roster, setCoreBonus({ pilotId, bonusId, taken })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`${taken ? "took" : "cleared"} core bonus ${bonusId}`),
    { ok: true, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vAddGear: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "add-gear" });
  if (pilotId === null) return EXIT.failed;
  const gearId = need({ r: ctx.r, parsed, key: "gear", verb: "add-gear" });
  if (gearId === null) return EXIT.usage;
  // The per-category limit (2 weapon / 1 armor / 3 gear) is gated in the reducer —
  // the same wall the kit affordance mirrors. Surfaces here as a clean failure.
  if (!(await tryApply(ctx, roster, addPilotGear({ pilotId, gearId })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`added pilot gear ${gearId}`),
    { ok: true, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

/**
 * `gear-damage --pilot <ref> --gear <gearId> --damage <kinetic|energy|explosive> | --clear` — the
 * damage type of a held Set Damage Type pilot weapon (the Signatures), frozen onto it at spawn;
 * `--clear` puts it back to the per-attack pick.
 */
const vGearDamage: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "gear-damage" });
  if (pilotId === null) return EXIT.failed;
  const gearId = need({ r: ctx.r, parsed, key: "gear", verb: "gear-damage" });
  if (gearId === null) return EXIT.usage;
  let damageType: ChosenDamageType | undefined;
  if (!hasFlag(parsed, "clear")) {
    const raw = need({ r: ctx.r, parsed, key: "damage", verb: "gear-damage" });
    if (raw === null) return EXIT.usage;
    damageType = CHOSEN_DAMAGE_TYPES.find((d) => d === raw.trim().toLowerCase());
    if (damageType === undefined) return ctx.r.fail(`gear-damage: unknown damage type "${raw}" (one of ${CHOSEN_DAMAGE_TYPES.join(", ")})`, EXIT.usage);
  }
  if (!(await tryApply(ctx, roster, setPilotGearDamageType({ pilotId, gearId, ...(damageType ? { damageType } : {}) })))) return EXIT.failed;
  ctx.r.out(() => console.log(damageType === undefined ? `${gearId}: damage type picked per attack` : `${gearId}: ${damageType}`), { ok: true, damageType: damageType ?? null, undoState: roster.undoState() });
  return EXIT.ok;
};

const vRemoveGear: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "remove-gear" });
  if (pilotId === null) return EXIT.failed;
  const gearId = need({ r: ctx.r, parsed, key: "gear", verb: "remove-gear" });
  if (gearId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, removePilotGear({ pilotId, gearId })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`removed pilot gear ${gearId}`),
    { ok: true, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vCreateMech: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "create-mech" });
  if (pilotId === null) return EXIT.failed;
  const name = need({ r: ctx.r, parsed, key: "name", verb: "create-mech" });
  if (name === null) return EXIT.usage;
  const mechId = optionValue(parsed, "mech-id") ?? crypto.randomUUID();
  const loadoutId = optionValue(parsed, "loadout-id") ?? crypto.randomUUID();
  if (!(await tryApply(ctx, roster, createMech({ pilotId, mechId, loadoutId, name })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`created mech "${name}" — ${mechId} (loadout ${loadoutId})`),
    { ok: true, mechId, loadoutId, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vDeleteMech: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "delete-mech" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "delete-mech" });
  if (mechId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, deleteMech({ pilotId, mechId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`deleted mech ${mechId}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vRenameMech: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "rename-mech" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "rename-mech" });
  if (mechId === null) return EXIT.usage;
  const name = need({ r: ctx.r, parsed, key: "name", verb: "rename-mech" });
  if (name === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, renameMech({ pilotId, mechId, name })))) return EXIT.failed;
  ctx.r.out(() => console.log(`renamed mech ${mechId} to "${name}"`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

/**
 * `prototype --pilot <ref> --mech <id> [--type <t>] [--damage <d>] [--revisions a,b] [--uses <n>] | --clear`
 * — the Engineer's Full Repair settings for the mech's prototype weapon (`MechData.prototype`): the
 * weapon type (Melee takes Threat 1, the rest Range 10) and damage type, two Revisions from optics,
 * computer, shielding (rank 2+), and the Limited roll the player made. The flags given replace the
 * whole record. The spawn freezes them onto the weapon; `--clear` removes them.
 */
const vPrototype: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "prototype" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "prototype" });
  if (mechId === null) return EXIT.usage;
  let prototype: PrototypeConfig | undefined;
  if (!hasFlag(parsed, "clear")) {
    const revRaw = optionValue(parsed, "revisions");
    const usesRaw = optionValue(parsed, "uses");
    const typeRaw = optionValue(parsed, "type");
    const damageRaw = optionValue(parsed, "damage");
    if (revRaw === undefined && usesRaw === undefined && typeRaw === undefined && damageRaw === undefined) {
      return ctx.r.fail("prototype: pass any of --type <t>, --damage <d>, --revisions a,b, --uses <n>, or --clear", EXIT.usage);
    }
    const weaponType = typeRaw === undefined ? undefined : PROTOTYPE_WEAPON_TYPES.find((t) => t.toLowerCase() === typeRaw.trim().toLowerCase());
    if (typeRaw !== undefined && weaponType === undefined) return ctx.r.fail(`prototype: unknown weapon type "${typeRaw}" (one of ${PROTOTYPE_WEAPON_TYPES.join(", ")})`, EXIT.usage);
    const damageType = damageRaw === undefined ? undefined : CHOSEN_DAMAGE_TYPES.find((d) => d === damageRaw.trim().toLowerCase());
    if (damageRaw !== undefined && damageType === undefined) return ctx.r.fail(`prototype: unknown damage type "${damageRaw}" (one of ${CHOSEN_DAMAGE_TYPES.join(", ")})`, EXIT.usage);
    const revisions = revRaw?.split(",").map((r) => r.trim().toLowerCase());
    const unknown = revisions?.find((r) => !(PROTOTYPE_REVISIONS as readonly string[]).includes(r));
    if (unknown !== undefined) return ctx.r.fail(`prototype: unknown Revision "${unknown}" (one of ${PROTOTYPE_REVISIONS.join(", ")})`, EXIT.usage);
    const uses = usesRaw === undefined ? undefined : Number(usesRaw);
    if (uses !== undefined && Number.isNaN(uses)) return ctx.r.fail(`prototype: --uses must be a number (got "${usesRaw}")`, EXIT.usage);
    prototype = {
      ...(weaponType ? { weaponType } : {}),
      ...(damageType ? { damageType } : {}),
      ...(revisions ? { revisions: revisions as PrototypeRevision[] } : {}),
      ...(uses !== undefined ? { limitedUses: uses } : {}),
    };
  }
  if (!(await tryApply(ctx, roster, setMechPrototype({ pilotId, mechId, ...(prototype ? { prototype } : {}) })))) return EXIT.failed;
  const line =
    prototype === undefined
      ? "cleared"
      : [prototype.weaponType, prototype.damageType, prototype.revisions?.join(" + ") ?? "no Revisions", prototype.limitedUses !== undefined ? `Limited ${prototype.limitedUses}` : undefined].filter(Boolean).join(", ");
  ctx.r.out(() => console.log(`prototype on mech ${mechId}: ${line}`), { ok: true, prototype: prototype ?? null, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSetMechNotes: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-mech-notes" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "set-mech-notes" });
  if (mechId === null) return EXIT.usage;
  const notes = need({ r: ctx.r, parsed, key: "notes", verb: "set-mech-notes" });
  if (notes === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setMechNotes({ pilotId, mechId, notes })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set notes on mech ${mechId}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

/**
 * Resolve an image verb's `--image <url> | --file <path> | --clear` to the value to store (`""`
 * clears), or the exit code it already reported. `--file` uploads under `category` with a per-upload
 * id, like `token-image`: a stable id would overwrite the previous file in place, and undo restores
 * the previous URL.
 */
async function resolveImageArg(args: { ctx: RosterCtx; parsed: ParsedArgs; verb: string; category: string; ownerId: string }): Promise<Result<string, number>> {
  const { ctx, parsed, verb, category, ownerId } = args;
  const url = optionValue(parsed, "image");
  const file = optionValue(parsed, "file");
  const clear = hasFlag(parsed, "clear");
  if ([url !== undefined, file !== undefined, clear].filter(Boolean).length !== 1) {
    return err(ctx.r.fail(`${verb}: needs exactly one of --image <url>, --file <path> or --clear`, EXIT.usage));
  }
  if (clear) return ok("");
  if (file === undefined) return ok(url!);
  const uploaded = await uploadImageFile({ serverUrl: ctx.source, category, id: `${ownerId.replace(/[^A-Za-z0-9_-]/g, "_")}--v${newTokenImageVersion()}`, path: file });
  if (!uploaded.ok) return err(ctx.r.fail(`${verb}: ${uploaded.error}`, EXIT.failed));
  return uploaded;
}

const vMechImage: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "mech-image" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "mech-image" });
  if (mechId === null) return EXIT.usage;
  const mech = roster.state.pilots[pilotId]?.mechs.find((m) => m.id === mechId);
  if (!mech) return ctx.r.fail(`mech-image: no mech ${mechId} on that pilot`, EXIT.failed);
  const resolved = await resolveImageArg({ ctx, parsed, verb: "mech-image", category: MECH_PORTRAITS_CATEGORY, ownerId: mechId });
  if (!resolved.ok) return resolved.error;
  const image = resolved.value;
  const previous = mech.image ?? "";
  if (!(await tryApply(ctx, roster, setMechImage({ pilotId, mechId, image })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`mech-image: ${mech.name} → ${image || "cleared"}${previous ? ` (was ${previous})` : ""}`),
    { ok: true, image, previous, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vPilotImage: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "pilot-image" });
  if (pilotId === null) return EXIT.failed;
  const resolved = await resolveImageArg({ ctx, parsed, verb: "pilot-image", category: PILOT_PORTRAITS_CATEGORY, ownerId: pilotId });
  if (!resolved.ok) return resolved.error;
  const image = resolved.value;
  const pilot = roster.state.pilots[pilotId]!;
  const previous = pilot.image ?? "";
  if (!(await tryApply(ctx, roster, setPilotText({ pilotId, field: "image", value: image })))) return EXIT.failed;
  ctx.r.out(
    () => console.log(`pilot-image: ${pilot.callsign} → ${image || "cleared"}${previous ? ` (was ${previous})` : ""}`),
    { ok: true, image, previous, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vSetActiveMech: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "set-active-mech" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "set-active-mech" });
  if (mechId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, setActiveMech({ pilotId, mechId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`set active mech ${mechId}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vDeletePilot: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "delete-pilot" });
  if (pilotId === null) return EXIT.failed;
  if (!(await tryApply(ctx, roster, deletePilot(pilotId)))) return EXIT.failed;
  ctx.r.out(() => console.log(`deleted pilot ${pilotId}`), { ok: true, undoState: roster.undoState() });
  return EXIT.ok;
};

const vSelectFrame: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "select-frame" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "select-frame" });
  if (mechId === null) return EXIT.usage;
  const frameId = need({ r: ctx.r, parsed, key: "frame", verb: "select-frame" });
  if (frameId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, selectFrame({ pilotId, mechId, frameId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`selected frame ${frameId} on mech ${mechId}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vEquip: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "equip" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "equip" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "equip" });
  if (loadoutId === null) return EXIT.usage;
  const mountIdx = needInt({ r: ctx.r, parsed, key: "mount", verb: "equip" });
  if (mountIdx === null) return EXIT.usage;
  const slotIdx = needInt({ r: ctx.r, parsed, key: "slot", verb: "equip" });
  if (slotIdx === null) return EXIT.usage;
  const weaponId = need({ r: ctx.r, parsed, key: "weapon", verb: "equip" });
  if (weaponId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, equipWeapon({ pilotId, mechId, loadoutId, mountIdx, slotIdx, weaponId }))))
    return EXIT.failed;
  ctx.r.out(() => console.log(`equipped ${weaponId} at mount ${mountIdx}/slot ${slotIdx}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vUnequip: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "unequip" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "unequip" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "unequip" });
  if (loadoutId === null) return EXIT.usage;
  const mountIdx = needInt({ r: ctx.r, parsed, key: "mount", verb: "unequip" });
  if (mountIdx === null) return EXIT.usage;
  const slotIdx = needInt({ r: ctx.r, parsed, key: "slot", verb: "unequip" });
  if (slotIdx === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, unequipWeapon({ pilotId, mechId, loadoutId, mountIdx, slotIdx })))) return EXIT.failed;
  ctx.r.out(() => console.log(`unequipped mount ${mountIdx}/slot ${slotIdx}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vEquipSystem: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "equip-system" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "equip-system" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "equip-system" });
  if (loadoutId === null) return EXIT.usage;
  const systemId = need({ r: ctx.r, parsed, key: "system", verb: "equip-system" });
  if (systemId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, equipSystem({ pilotId, mechId, loadoutId, systemId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`equipped system ${systemId} on mech ${mechId}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vUnequipSystem: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "unequip-system" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "unequip-system" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "unequip-system" });
  if (loadoutId === null) return EXIT.usage;
  const systemId = need({ r: ctx.r, parsed, key: "system", verb: "unequip-system" });
  if (systemId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, unequipSystem({ pilotId, mechId, loadoutId, systemId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`unequipped system ${systemId} on mech ${mechId}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vAttachMod: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "attach-mod" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "attach-mod" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "attach-mod" });
  if (loadoutId === null) return EXIT.usage;
  const mountIdx = needInt({ r: ctx.r, parsed, key: "mount", verb: "attach-mod" });
  if (mountIdx === null) return EXIT.usage;
  const slotIdx = needInt({ r: ctx.r, parsed, key: "slot", verb: "attach-mod" });
  if (slotIdx === null) return EXIT.usage;
  const modId = need({ r: ctx.r, parsed, key: "mod", verb: "attach-mod" });
  if (modId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, attachMod({ pilotId, mechId, loadoutId, mountIdx, slotIdx, modId }))))
    return EXIT.failed;
  ctx.r.out(() => console.log(`attached mod ${modId} at mount ${mountIdx}/slot ${slotIdx}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

const vDetachMod: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "detach-mod" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "detach-mod" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "detach-mod" });
  if (loadoutId === null) return EXIT.usage;
  const mountIdx = needInt({ r: ctx.r, parsed, key: "mount", verb: "detach-mod" });
  if (mountIdx === null) return EXIT.usage;
  const slotIdx = needInt({ r: ctx.r, parsed, key: "slot", verb: "detach-mod" });
  if (slotIdx === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, detachMod({ pilotId, mechId, loadoutId, mountIdx, slotIdx })))) return EXIT.failed;
  ctx.r.out(() => console.log(`detached mod at mount ${mountIdx}/slot ${slotIdx}`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

/**
 * `retrofit-mount --pilot <ref> --mech <id> --loadout <id> --mount <i>` — Mount
 * Retrofitting (`cb_mount_retrofitting`, "Replace one mount with a Main/Aux mount").
 * No `un-retrofit-mount` verb: `un_retrofit_mount` is inverse-only (refused at wire
 * intake, `inverseOnly.ts`); undo is the reversal, as for every verb here.
 */
const vRetrofitMount: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "retrofit-mount" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "retrofit-mount" });
  if (mechId === null) return EXIT.usage;
  const loadoutId = need({ r: ctx.r, parsed, key: "loadout", verb: "retrofit-mount" });
  if (loadoutId === null) return EXIT.usage;
  const mountIdx = needInt({ r: ctx.r, parsed, key: "mount", verb: "retrofit-mount" });
  if (mountIdx === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, retrofitMount({ pilotId, mechId, loadoutId, mountIdx })))) return EXIT.failed;
  ctx.r.out(() => console.log(`retrofitted mount ${mountIdx} to Main/Aux`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

/**
 * `repair --pilot <ref> --mech <mechId> (--hp | --structure | --stress | --item <key> |
 * --limited)` — Spend Repairs on a printed mech's consequence track (Core p. 82): HP→full
 * (1 Repair), +1 Structure (2), +1 Stress (2), repair ONE destroyed weapon/system named by
 * `--item <key>` (1 Repair — `key` is the bare instance key from
 * `printedMechs[mechId].destroyedItems`, e.g. `0:0` or `system:1`), or `--limited`
 * (2 Repairs, `rest_limited_charge_replenish` — t_grease_monkey:1's talent-granted option:
 * replenishes 1 charge on EVERY currently-consumed Limited weapon/system at once, no key
 * needed) — drawing the cost from
 * the mech's Repair Cap remaining. The blueprint-derived maxima are computed live
 * (`printedMechMaxes`) and ride the command; the reducer rejects an over-Cap spend, an
 * `--item` key that isn't currently destroyed, or a `--limited` spend with nothing consumed
 * to replenish, surfaced here as a clean exit-1 failure.
 */
const vRepair: RosterHandler = async (parsed, ctx, roster) => {
  const pilotRef = need({ r: ctx.r, parsed, key: "pilot", verb: "repair" });
  if (pilotRef === null) return EXIT.usage;
  const pilot = findPilot(roster.state, pilotRef);
  if (!pilot) return ctx.r.fail(`repair: no pilot matching "${pilotRef}"`, EXIT.failed);
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "repair" });
  if (mechId === null) return EXIT.usage;
  const mech = pilot.mechs.find((m) => m.id === mechId);
  if (!mech) return ctx.r.fail(`repair: pilot "${pilot.callsign}" has no mech "${mechId}"`, EXIT.failed);

  const tracks: RepairTrack[] = [];
  if (hasFlag(parsed, "hp")) tracks.push("hp");
  if (hasFlag(parsed, "structure")) tracks.push("structure");
  if (hasFlag(parsed, "stress")) tracks.push("stress");
  const itemKey = optionValue(parsed, "item");
  if (itemKey !== undefined) tracks.push("item");
  if (hasFlag(parsed, "limited")) tracks.push("limited");
  if (tracks.length !== 1) {
    return ctx.r.fail("repair: pass exactly one of --hp | --structure | --stress | --item <key> | --limited", EXIT.usage);
  }
  const track = tracks[0]!;

  const maxes = printedMechMaxes({ pilot, mechId, compendium: roster.compendium });
  if (!maxes) {
    return ctx.r.fail(`repair: mech "${mech.name}" has no resolved frame; can't derive Repair Cap`, EXIT.failed);
  }
  if (!(await tryApply(ctx, roster, spendRepairs({ pilotId: pilot.id, mechId, track, itemKey, ...maxes })))) {
    return EXIT.failed;
  }
  const printed = roster.state.pilots[pilot.id]?.printedMechs[mechId];
  ctx.r.out(
    () => console.log(`repaired ${track} on ${mech.name} — ${printed ? JSON.stringify(printed) : "fully repaired (pristine)"}`),
    { ok: true, printed: printed ?? null, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

/**
 * `full-repair --pilot <ref> --mech <mechId>` — Full Repair a printed mech: delete its
 * persisted wear (back to pristine; next deploy is full). Raw-only.
 */
const vFullRepair: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "full-repair" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "full-repair" });
  if (mechId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, fullRepair({ pilotId, mechId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`full-repaired mech "${mechId}" (back to pristine)`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

/**
 * The lancers: pilots owned by a player-role slot, read off the server's public slot list. The
 * same rule as the web's `lancerPilots` (`frontend/src/routes/home/rolodex/lancers.ts`), so a
 * GM-built pilot (no owner, or the GM's slot) is never part of "the squad".
 */
async function lancerPilotIds(ctx: RosterCtx, roster: RosterDriver): Promise<Result<string[], string>> {
  const url = new URL(ctx.source);
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  const response = await fetch(`${url.origin}${GAME_SLOTS_PATH}`);
  if (!response.ok) return err(`the server returned ${response.status} for ${GAME_SLOTS_PATH}`);
  const { slots } = (await response.json()) as SlotListResponse;
  const players = new Set(slots.filter((s) => s.role === "player").map((s) => s.id));
  return ok(Object.values(roster.state.pilots).filter((p) => p.owner !== null && players.has(p.owner)).map((p) => p.id));
}

/**
 * `full-repair-squad [--pilot <ref> ...]` — the GM's Full Repair of the whole squad (Core p.82):
 * every lancer's active mech back to pristine and carried HP back to full, as ONE command. With
 * no `--pilot`, the squad is every pilot a player slot owns. `undo --squad-repair` reverts it.
 */
const vFullRepairSquad: RosterHandler = async (parsed, ctx, roster) => {
  const refs = optionValues(parsed, "pilot");
  let pilotIds: string[];
  if (refs.length > 0) {
    pilotIds = [];
    for (const ref of refs) {
      const pilot = findPilot(roster.state, ref);
      if (!pilot) return ctx.r.fail(`full-repair-squad: no pilot matching "${ref}"`, EXIT.failed);
      pilotIds.push(pilot.id);
    }
  } else {
    const lancers = await lancerPilotIds(ctx, roster);
    if (!lancers.ok) return ctx.r.fail(`full-repair-squad: ${lancers.error}`, EXIT.failed);
    pilotIds = lancers.value;
  }
  const plan = squadFullRepairPlan(roster.state, pilotIds);
  if (!(await tryApply(ctx, roster, fullRepairSquad({ pilotIds })))) return EXIT.failed;
  ctx.r.out(
    () => {
      for (const e of plan) {
        const mech = e.mech === "repair" ? `${e.mechName} repaired` : e.mech === "vaporized" ? `${e.mechName} VAPORIZED (reprint it)` : e.mech === "none" ? "no mech" : `${e.mechName} already pristine`;
        console.log(`${e.callsign}: ${mech}; pilot HP ${e.pilotHp ? "restored" : "already full"}`);
      }
    },
    { ok: true, plan, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

/**
 * `restore-wreck --pilot <ref> --mech <mechId> --contrib <pilot>:<mech>:<repairs> [...]` —
 * the pooled 4-Repair restore of a destroyed wreck (Core p. 82). Each
 * `--contrib` pledges Repairs drawn from THAT contributor's own mech's Repair Cap remaining
 * (may repeat the same pilot/mech, or draw from a different pilot entirely — RAW's "anyone can
 * contribute"). The reducer hard-rejects unless contributions total exactly 4, unless the
 * target is a `destroyed: "wreck"` record, and per-contributor on overdraw.
 */
const vRestoreWreck: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "restore-wreck" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "restore-wreck" });
  if (mechId === null) return EXIT.usage;

  const raw = optionValues(parsed, "contrib");
  if (raw.length === 0) {
    return ctx.r.fail("restore-wreck: needs at least one --contrib <pilot>:<mech>:<repairs>", EXIT.usage);
  }
  const contributions: RestoreDestroyedMechContribution[] = [];
  for (const entry of raw) {
    const parts = entry.split(":");
    if (parts.length !== 3) {
      return ctx.r.fail(`restore-wreck: --contrib must be <pilot>:<mech>:<repairs> (got "${entry}")`, EXIT.usage);
    }
    const [pilotRef, cMechId, repairsStr] = parts as [string, string, string];
    const cPilot = findPilot(roster.state, pilotRef);
    if (!cPilot) return ctx.r.fail(`restore-wreck: no pilot matching "${pilotRef}" in --contrib`, EXIT.failed);
    const cMech = cPilot.mechs.find((m) => m.id === cMechId);
    if (!cMech) return ctx.r.fail(`restore-wreck: pilot "${cPilot.callsign}" has no mech "${cMechId}" in --contrib`, EXIT.failed);
    const repairs = Number(repairsStr);
    if (!Number.isFinite(repairs) || repairs <= 0) {
      return ctx.r.fail(`restore-wreck: --contrib repairs must be a positive whole number (got "${repairsStr}")`, EXIT.usage);
    }
    const maxes = printedMechMaxes({ pilot: cPilot, mechId: cMechId, compendium: roster.compendium });
    if (!maxes) {
      return ctx.r.fail(`restore-wreck: contributor mech "${cMech.name}" has no resolved frame; can't derive Repair Cap`, EXIT.failed);
    }
    contributions.push({ pilotId: cPilot.id, mechId: cMechId, repairs, repairCapMax: maxes.repairCapMax });
  }

  if (!(await tryApply(ctx, roster, restoreDestroyedMech({ pilotId, mechId, contributions })))) return EXIT.failed;
  const printed = roster.state.pilots[pilotId]?.printedMechs[mechId];
  ctx.r.out(
    () => console.log(`restored wreck "${mechId}" — ${printed ? JSON.stringify(printed) : "fully repaired (pristine)"}`),
    { ok: true, printed: printed ?? null, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

/**
 * `reprint --pilot <ref> --mech <mechId>` — the vaporized exit: unconditionally
 * deletes the mech's persisted destroyed/attrition record (works on a wreck or
 * ordinary attrition too, but is the *only* recovery path for `destroyed: "vaporized"`).
 */
const vReprint: RosterHandler = async (parsed, ctx, roster) => {
  const pilotId = resolvePilotId({ ctx, parsed, roster, verb: "reprint" });
  if (pilotId === null) return EXIT.failed;
  const mechId = need({ r: ctx.r, parsed, key: "mech", verb: "reprint" });
  if (mechId === null) return EXIT.usage;
  if (!(await tryApply(ctx, roster, reprint({ pilotId, mechId })))) return EXIT.failed;
  ctx.r.out(() => console.log(`reprinted mech "${mechId}" (record cleared)`), {
    ok: true,
    undoState: roster.undoState(),
  });
  return EXIT.ok;
};

/** One keyed NPC's wear as a CLI line: `rocket  hp 27 · stress 1`, or `pristine`. */
function npcWearLine(key: string, wear: NpcWear | undefined): string {
  if (!wear) return `${key}  pristine`;
  const parts = (["hp", "structure", "stress"] as const).flatMap((t) => (wear[t] !== undefined ? [`${t} ${wear[t]}`] : []));
  if (wear.destroyed) parts.push("DESTROYED");
  return `${key}  ${parts.join(" · ")}`;
}

/** Parse an optional whole-number ≥ 0 `--<key>`: `undefined` when absent, `null` after a usage error. */
function optionalTrack(ctx: RosterCtx, parsed: ParsedArgs, key: string): number | undefined | null {
  const raw = optionValue(parsed, key);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    ctx.r.fail(`npc-wear set: --${key} must be a whole number ≥ 0 (got "${raw}")`, EXIT.usage);
    return null;
  }
  return n;
}

/**
 * `npc-wear set <key> [--hp n] [--structure n] [--stress n] [--destroyed]` / `clear <key>` /
 * `list` — the allied-NPC wear ledger (`decisions/0196`), GM-only. `set` REPLACES the key's
 * entry with exactly the tracks named (an unnamed track is full); `clear` empties it, so the NPC
 * spawns pristine. Values are current HP / Structure / Stress, not damage taken.
 */
const vNpcWear: RosterHandler = async (parsed, ctx, roster) => {
  const sub = parsed.positionals[2];
  const key = parsed.positionals[3];
  if (sub === "list") {
    const ledger = roster.state.npcWear ?? {};
    ctx.r.out(
      () => {
        const keys = Object.keys(ledger);
        if (keys.length === 0) console.log("no NPC carries wear");
        for (const k of keys) console.log(npcWearLine(k, ledger[k]));
      },
      { ok: true, npcWear: ledger },
    );
    return EXIT.ok;
  }
  if ((sub !== "set" && sub !== "clear") || key === undefined) {
    return ctx.r.fail("npc-wear needs `set <key> [--hp n] [--structure n] [--stress n] [--destroyed]`, `clear <key>` or `list`", EXIT.usage);
  }
  if (sub === "clear") {
    if (!(await tryApply(ctx, roster, clearNpcWear({ key })))) return EXIT.failed;
    ctx.r.out(() => console.log(`${key}: wear cleared (spawns pristine)`), { ok: true, key, undoState: roster.undoState() });
    return EXIT.ok;
  }
  const wear: NpcWear = {};
  for (const t of ["hp", "structure", "stress"] as const) {
    const v = optionalTrack(ctx, parsed, t);
    if (v === null) return EXIT.usage;
    if (v !== undefined) wear[t] = v;
  }
  if (hasFlag(parsed, "destroyed")) wear.destroyed = true;
  if (!(await tryApply(ctx, roster, applyNpcWear({ key, wear })))) return EXIT.failed;
  const stored = roster.state.npcWear?.[key];
  ctx.r.out(() => console.log(npcWearLine(key, stored)), { ok: true, key, wear: stored ?? null, undoState: roster.undoState() });
  return EXIT.ok;
};

/**
 * The undo sub-partition `undo`/`redo` walk. The room files every roster inverse under
 * `pilot:<id>` (pilot-record edits and the mech lifecycle) or `mech:<id>` (build edits:
 * frame, equip, mods, rename, set-active) — `scopeOfRosterCommand` — so the verb must
 * name one: `--mech <id>` selects the mech scope, else `--pilot <ref>` the pilot scope.
 * `--commit <encounter>` selects an `encounter commit`'s scope (`encounterCommitScope`), and
 * `--npc-wear <key>` a keyed NPC's direct wear edits (`npcWearScope`), and `--squad-repair` a
 * `full-repair-squad` (`squadRepairScope`).
 * An unresolvable `--pilot` ref is taken as a literal pilot id, so a deleted pilot's
 * `delete-pilot` can still be undone by id.
 */
function undoScope(args: ResolvePilotIdArgs): string | null {
  const { ctx, parsed, roster, verb } = args;
  const encounterId = optionValue(parsed, "commit");
  if (encounterId !== undefined) return encounterCommitScope(encounterId);
  const npcKey = optionValue(parsed, "npc-wear");
  if (npcKey !== undefined) return npcWearScope(npcKey);
  if (hasFlag(parsed, "squad-repair")) return squadRepairScope();
  const mechId = optionValue(parsed, "mech");
  if (mechId !== undefined) return mechScope(mechId);
  const ref = optionValue(parsed, "pilot");
  if (ref === undefined) {
    ctx.r.fail(`${verb} requires --pilot <ref> (pilot-record edits), --mech <id> (build edits) --commit <encounter> (an encounter commit) --npc-wear <key> (a keyed NPC's wear) or --squad-repair (a full-repair-squad)`, EXIT.usage);
    return null;
  }
  return pilotScope(findPilot(roster.state, ref)?.id ?? ref);
}

const vUndo: RosterHandler = async (parsed, ctx, roster) => {
  const scope = undoScope({ parsed, ctx, roster, verb: "undo" });
  if (scope === null) return EXIT.usage;
  const { noop } = await roster.undo(scope);
  ctx.r.out(
    () => console.log(noop ? `nothing to undo in ${scope}` : `undone (${scope}).`),
    { ok: true, noop, scope, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vRedo: RosterHandler = async (parsed, ctx, roster) => {
  const scope = undoScope({ parsed, ctx, roster, verb: "redo" });
  if (scope === null) return EXIT.usage;
  const { noop } = await roster.redo(scope);
  ctx.r.out(
    () => console.log(noop ? `nothing to redo in ${scope}` : `redone (${scope}).`),
    { ok: true, noop, scope, undoState: roster.undoState() },
  );
  return EXIT.ok;
};

const vPacks: RosterHandler = async (_parsed, ctx, roster) => {
  const packs = rosterPacks(roster.compendium);
  ctx.r.out(
    () => {
      console.log(`roster pack set (the reducer ctx; never on the wire):`);
      for (const p of packs) console.log(`  ${p.id}  v${p.version}`);
    },
    { ok: true, packs },
  );
  return EXIT.ok;
};

/** Map of roster verb → handler. Exported for help/listing. */
export const ROSTER_VERBS = {
  ls: vLs,
  show: vShow,
  packs: vPacks,
  "create-pilot": vCreatePilot,
  "delete-pilot": vDeletePilot,
  "set-pilot-text": vSetPilotText,
  "pilot-image": vPilotImage,
  "set-level": vSetLevel,
  "set-bondmate": vSetBondmate,
  "set-skill": vSetSkill,
  "set-trigger": vSetTrigger,
  "set-talent": vSetTalent,
  "set-license": vSetLicense,
  "set-core-bonus": vSetCoreBonus,
  "add-gear": vAddGear,
  "gear-damage": vGearDamage,
  "remove-gear": vRemoveGear,
  "create-mech": vCreateMech,
  "delete-mech": vDeleteMech,
  "rename-mech": vRenameMech,
  "set-mech-notes": vSetMechNotes,
  prototype: vPrototype,
  "mech-image": vMechImage,
  "set-active-mech": vSetActiveMech,
  "select-frame": vSelectFrame,
  equip: vEquip,
  unequip: vUnequip,
  "equip-system": vEquipSystem,
  "unequip-system": vUnequipSystem,
  "attach-mod": vAttachMod,
  "detach-mod": vDetachMod,
  "retrofit-mount": vRetrofitMount,
  repair: vRepair,
  "full-repair": vFullRepair,
  "full-repair-squad": vFullRepairSquad,
  "restore-wreck": vRestoreWreck,
  reprint: vReprint,
  "npc-wear": vNpcWear,
  "set-pilot-hp": vSetPilotHp,
  rest: vRest,
  undo: vUndo,
  redo: vRedo,
} as const;

/**
 * Resolve the roster server URL the CLI acts as a ws client of: an explicit `--server`
 * flag, or the `LVTT_SERVER` / `LVTT_URL` env var. Returns `null` when none is
 * configured — a usage error (there is no local-authority file mode to fall back to).
 */
function rosterServerUrl(parsed: ParsedArgs, env: Record<string, string | undefined>): string | null {
  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) return null;
  return resolveServerUrl(flag, env);
}

/**
 * Dispatch `lvtt roster <verb> ...`. The CLI is a ws client of the authoritative
 * server (`--server` / `LVTT_SERVER` / `LVTT_URL` is required): authenticate with
 * the resolved credential (`--as`/`--host-key`, `resolveCredential` — D1-D4,
 * `projects/lvtt-player-credential.md`), send the command over `/ws/roster`, await
 * the broadcast. The server runs the same `applyRoster` reducer the CLI builds
 * commands for. A player credential is not asserted GM here (D5) — a non-owning
 * command comes back as a server `permission` rejection, not a CLI-side error.
 */
export async function runRoster(parsed: ParsedArgs, json: boolean, env: Record<string, string | undefined>): Promise<number> {
  const r = makeReporter(json, "roster");
  const serverUrl = rosterServerUrl(parsed, env);

  // Validate the verb before opening any connection.
  const verb = parsed.positionals[1];
  if (verb === undefined) return r.fail("roster needs a verb — run `lvtt roster --help`", EXIT.usage);
  const handler = ROSTER_VERBS[verb as keyof typeof ROSTER_VERBS] as RosterHandler | undefined;
  if (!handler) return r.fail(`unknown roster verb "${verb}" — run \`lvtt roster --help\``, EXIT.usage);

  // The CLI is a ws client of the authoritative server; there is no local mode.
  if (serverUrl === null) {
    return r.fail(
      "roster needs a server — pass --server <ws-url> or set LVTT_SERVER (the local-authority roster file mode was retired)",
      EXIT.usage,
    );
  }

  const ctx: RosterCtx = { json, source: serverUrl, r };
  try {
    // A malformed --as/--host-key combination never opens a connection — a usage
    // error (EXIT.usage), not a transport failure.
    const credential = resolveCredential(parsed, env);
    // Load the same GM world packs the server serves (`<LVTT_WORLD>/packs/*.lcp`,
    // or an explicit `--packs`) into the CLI's reducer/`show` compendium, so a
    // talent/frame/weapon id the server resolves resolves identically here —
    // mirrors `encounter-cli`'s spawn compendium.
    const packs = await loadWorldPacks(resolvePacksDir(optionValue(parsed, "packs"), env));
    const driver = await WsRosterDriver.connect({ serverUrl, credential, compendium: buildCompendium(packs) });
    return await handler(parsed, ctx, driver);
  } catch (err) {
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    if (err instanceof RosterSessionError) return r.fail(err.message, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}
