/**
 * Shared fixtures for the command-menu tests (`commandMenu.test.ts`, `commandMenuActions.test.ts`,
 * `TokenCommandMenu.render.test.tsx`): the two campaign mechs the prototype was drawn against,
 * Little Red Bus and Starfighter, built from their pilots' fielded loadouts
 * (`reference/campaign/characters/fire-horse.md` and `whiz.md`) through the real core compendium,
 * the real `spawnMech` and every shipped core-rulebook overlay entry. Test support only; nothing in
 * the app imports it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { HIDDEN_STATUS, activeAttack, applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type Combatant, type EncounterCommand, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { GRAPPLED_STATUS, SEED_OVERLAY, loadOverlay, parseOverlayEntry, spawnMech, spawnPilot, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { commandMenuTree, type CommandMenuChooserId, type CommandMenuRow, type CommandMenuScreenId, type CommandMenuTree, type FireCommit } from "./commandMenu";
import type { CommandMenuState } from "./commandMenuActions";
import { unitActionData } from "./combatWindows/useUnitActionModel";

export const compendium = loadCoreCompendium();
export const PLAYER = "actor-1";

/** Every shipped core-rulebook overlay entry, the set the runtime merges. */
function shippedOverlay(): LoadedOverlay {
  const dir = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
  const entries = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const gated = parseOverlayEntry(JSON.parse(readFileSync(join(dir, f), "utf8")));
      if (!gated.success) throw new Error(`shipped ${f} failed the schema gate: ${gated.error}`);
      return gated.data;
    });
  return { ...SEED_OVERLAY, ...loadOverlay(entries) };
}
export const overlay = shippedOverlay();

export type Build = { name: string; mounts: { type: string; slots: { weaponId: string }[] }[]; systems: string[] };

export const LITTLE_RED_BUS: Build = {
  name: "Little Red Bus",
  mounts: [
    { type: "Main", slots: [{ weaponId: "mw_shotgun" }] },
    { type: "Flex", slots: [{ weaponId: "mw_charged_blade" }] },
    { type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] },
  ],
  systems: ["ms_comp_con_class_assistant_unit", "ms_eva_module", "ms_type_3_projected_shield", "ms_custom_paint_job"],
};

export const STARFIGHTER: Build = {
  name: "Starfighter",
  mounts: [
    { type: "Main", slots: [{ weaponId: "mw_nexus_hunter_killer" }] },
    { type: "Flex", slots: [{ weaponId: "mw_nexus_light" }] },
    { type: "Heavy", slots: [{ weaponId: "mw_howitzer" }] },
  ],
  systems: ["ms_type_i_flight_system", "ms_manipulators", "ms_personalizations", "ms_comp_con_class_assistant_unit"],
};

function pilotFor(build: Build): PilotData {
  return {
    id: "p1",
    callsign: build.name.toUpperCase(),
    name: "Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: build.name,
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Fielded", mounts: build.mounts, systems: build.systems }],
      },
    ],
    owner: PLAYER,
  } as unknown as PilotData;
}

/** The mech placed, controlled by {@link PLAYER}, and `ready` (not yet activated). */
export function placed(build: Build, resources: Record<string, number> = {}): EncounterState {
  const r = spawnMech({ combatantId: "m", pilotData: pilotFor(build), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${r.error}`);
  const combatant: Combatant = {
    ...r.value,
    controllerSlotId: PLAYER,
    current: { ...r.value.current, resources: { ...r.value.current.resources, ...resources } },
  };
  let state = emptyEncounter("enc", "Landing Zone");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant })).state;
  return unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
}

/**
 * The Grenadier on foot (Light Signature, Heavy Signature, Frag Grenades, Patch; `pilot-command-menu`),
 * through the real `spawnPilot`, placed as `m` and controlled by {@link PLAYER}, and activated, so the
 * helpers below that read `m` serve it too.
 */
export function activatedGrenadier(): EncounterState {
  const pilotData = { ...pilotFor(LITTLE_RED_BUS), callsign: "GRENADIER", mechs: [], gear: ["pg_light_signature", "pg_heavy_signature", "pg_frag_grenades", "pg_patch"] } as unknown as PilotData;
  const r = spawnPilot({ combatantId: "m", pilotData, compendium });
  if (!r.ok) throw new Error(r.error);
  let state = emptyEncounter("enc", "Landing Zone");
  state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...r.value, controllerSlotId: PLAYER } })).state;
  state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "m", to: squareCell(0, 0) })).state;
  return apply(state, { type: "activate_unit", actorId: PLAYER, combatantId: "m" });
}

export function apply(state: EncounterState, command: EncounterCommand): EncounterState {
  return unwrap(applyEncounter(state, command)).state;
}

export function activated(build: Build, resources?: Record<string, number>): EncounterState {
  return apply(placed(build, resources), { type: "activate_unit", actorId: PLAYER, combatantId: "m" });
}

/** A Quick action spent: one real Boost. */
export function afterBoost(state: EncounterState): EncounterState {
  return apply(state, { type: "boost", actorId: PLAYER, combatantId: "m" });
}

/** The Rapid Burst Jump Jet's Fly, the one shipped opt-in rider on Boost (authored default off). */
export const FLY_RIDER = { key: "optIn:rapid_burst_jump_jet_fly", name: "rapid_burst_jump_jet_fly", label: "Rapid Burst Jump Jet Fly", default: false };

/** `state` as the room projects it for a mech whose Boost carries the Fly rider (`optInActionRiders`). */
export function withBoostRider(state: EncounterState): EncounterState {
  return { ...state, optInActionRiders: { m: { boost: [FLY_RIDER] } } } as EncounterState;
}

/** `state` with the mech's weapons and mounts stripped: a weaponless mech (an empty loadout). */
export function weaponless(state: EncounterState): EncounterState {
  const m = state.combatants["m"]!;
  return { ...state, combatants: { ...state.combatants, m: { ...m, base: { ...m.base, weapons: [], mounts: [] } } } };
}

/**
 * `state` (the unit acting) after a Skirmish with a live Backswing Cut reservation on the Charged
 * Blade (mount 1): Skirmish is used this turn, and the status the room stamps names the weapon.
 */
export function withBackswing(state: EncounterState): EncounterState {
  const m = state.combatants["m"]!;
  const blade = (m.base.weapons ?? []).find((w) => w.id === "mw_charged_blade")!;
  const turn = state.activation.turn;
  if (turn.phase !== "acting") throw new Error("withBackswing needs the unit acting");
  const budget = { ...turn.budget, actions: turn.budget.actions - 1, actionUses: { ...turn.budget.actionUses, skirmish: 1 } };
  return {
    ...state,
    activation: { ...state.activation, turn: { ...turn, budget } },
    combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, { name: "Backswing Cut Ready", expiry: { kind: "until_removed" }, source: "m", weapon: weaponInstanceKey(blade) }] } },
  };
}

export function treeFor(state: EncounterState, viewer: { actorId: string; canControl: boolean; isGm?: boolean } = { actorId: PLAYER, canControl: true }, menuState?: CommandMenuState): CommandMenuTree {
  const combatant = state.combatants["m"]!;
  const model = unitActionData({ combatant, state, compendium, overlay, loadingOverlay: false, isGm: false, ...viewer });
  return commandMenuTree({ model, combatant, state, ...(menuState !== undefined ? { menuState } : {}) });
}

/**
 * The tree the menu host builds: the unit's open attack lock (`activeAttack` while it acts) and the
 * menu's local fire commitment, as `TokenCommandMenuHost` passes them.
 */
export function fireTreeFor(state: EncounterState, commit: FireCommit | null = null): CommandMenuTree {
  const combatant = state.combatants["m"]!;
  const model = unitActionData({ combatant, state, compendium, overlay, loadingOverlay: false, isGm: false, actorId: PLAYER, canControl: true });
  const turn = state.activation.turn;
  const lock = turn.phase === "acting" && turn.actor === "m" ? activeAttack(state.activation) : null;
  return commandMenuTree({ model, combatant, state, lock, commit });
}

/** The tree with a hosted chooser armed on the unit (the host passes `commandMenuChooserFor`'s answer). */
export function chooserTreeFor(state: EncounterState, chooser: CommandMenuChooserId): CommandMenuTree {
  const combatant = state.combatants["m"]!;
  const model = unitActionData({ combatant, state, compendium, overlay, loadingOverlay: false, isGm: false, actorId: PLAYER, canControl: true });
  return commandMenuTree({ model, combatant, state, chooser });
}

/** A shot landing on the lock, as the room folds it (the reducer stores what it is given). */
export function shot(state: EncounterState, args: { action: "skirmish" | "barrage"; weapon: string; mounts: string[] }): EncounterState {
  const prior = activeAttack(state.activation);
  return apply(state, {
    type: "open_attack",
    actorId: PLAYER,
    combatantId: "m",
    action: args.action,
    weapon: args.weapon,
    mounts: args.mounts,
    ...(prior ? {} : { ordnanceWindow: true }),
  });
}

/** A Full Tech pick landing on the lock (`open_attack` with the option id as its "weapon"), as the room folds it. */
export function techShot(state: EncounterState, option: string): EncounterState {
  return apply(state, { type: "open_attack", actorId: PLAYER, combatantId: "m", action: "full_tech", weapon: option });
}

/**
 * The mech Grappled with an adjacent partner, "Pegasus" (`e`, a GM-held copy of the same mech,
 * `size` its Size): `attacker` says whether the mech started the grapple (`Grappled.source` is
 * itself) or is the defender. Both sides carry the mutual marker, as the engine applies it.
 */
export function grappledWith(state: EncounterState, args: { attacker: boolean; size?: number }): EncounterState {
  const m = state.combatants["m"]!;
  const source = args.attacker ? "m" : "e";
  const marker = (partner: string) => ({ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" as const }, partner, source });
  const partner: Combatant = {
    ...m,
    id: "e",
    name: "Pegasus",
    controllerSlotId: null,
    pos: squareCell(1, 0),
    base: { ...m.base, size: args.size ?? m.base.size },
    statuses: [marker("m")],
  };
  return { ...state, combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, marker("e")] }, e: partner } };
}

/**
 * `state` with a hostile copy of the mech (`allegiance: "npc"`, GM-held) at each of `hostiles`
 * (ids `h0`, `h1`, …), a Hidden one at each of `hidden` (`x0`, …), and a friendly copy at each of
 * `allies` (`a0`, …): the units a mount's "N in reach" counts, or must not.
 */
export function withUnits(state: EncounterState, args: { hostiles?: [number, number][]; hidden?: [number, number][]; allies?: [number, number][] }): EncounterState {
  const m = state.combatants["m"]!;
  const copy = (id: string, at: [number, number], kind: { allegiance: "pc" | "npc"; hidden: boolean }): Combatant => ({
    ...m,
    id,
    name: id,
    controllerSlotId: null,
    pos: squareCell(at[0], at[1]),
    base: { ...m.base, allegiance: kind.allegiance },
    statuses: kind.hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] : [],
  });
  const combatants = { ...state.combatants };
  (args.hostiles ?? []).forEach((at, i) => (combatants[`h${i}`] = copy(`h${i}`, at, { allegiance: "npc", hidden: false })));
  (args.hidden ?? []).forEach((at, i) => (combatants[`x${i}`] = copy(`x${i}`, at, { allegiance: "npc", hidden: true })));
  (args.allies ?? []).forEach((at, i) => (combatants[`a${i}`] = copy(`a${i}`, at, { allegiance: "pc", hidden: false })));
  return { ...state, combatants };
}

export function screen(tree: CommandMenuTree, id: CommandMenuScreenId) {
  const s = tree.screens[id];
  if (!s) throw new Error(`no ${id} screen`);
  return s;
}

export function rowOf(tree: CommandMenuTree, id: CommandMenuScreenId, rowId: string): CommandMenuRow {
  const r = screen(tree, id).rows.find((x) => x.id === rowId);
  if (!r) throw new Error(`no row ${rowId} on ${id}: ${screen(tree, id).rows.map((x) => x.id).join(", ")}`);
  return r;
}

export function rowByLabel(tree: CommandMenuTree, id: CommandMenuScreenId, label: string): CommandMenuRow {
  const r = screen(tree, id).rows.find((x) => x.label === label);
  if (!r) throw new Error(`no row "${label}" on ${id}: ${screen(tree, id).rows.map((x) => x.label).join(", ")}`);
  return r;
}
