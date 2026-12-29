/**
 * The NPC command-menu tree (`npc-command-menu` 1.5) on real classes spawned off the purchased v3
 * NPC fixture (`lancer-npc-data-v3.lcp`, as `backend/src/npcLiveUnitCorrectness.integration.test.ts`
 * spawns them), read through the one unit action model ({@link unitActionData}) as the GM who
 * drives them. Every economy and ledger read is the engine's: Charge's discharge comes from a real
 * `resolveActivate`, the start-of-turn roll from `resolveRecharge`, and the rig's `cannotAttack` from
 * its shipped session-one sidecar entry.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip, parsePack, type RawPack } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, encodeWeaponModeLatch, freshActivation, loadedResourceKey, squareCell, weaponModeLatchKey, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, loadOverlay, loadSidecarChain, mergeOverlays, parseSidecar, refereeIntent, resolveActivate, resolveRecharge, scriptedDiceSource, spawnNpc, type LoadedOverlay, type NpcClassBlock, type SidecarFiles } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { CANT_MAKE_ATTACKS, FULL_TECH_REPEAT, NOTHING_TO_USE, NPC_STABILIZE_DETAIL, NPC_STABILIZE_ROW, commandMenuTree, pickReady, togglePick, type CommandMenuScreenId, type CommandMenuTree } from "./commandMenu";
import { unitActionData } from "./combatWindows/useUnitActionModel";
import { commandMenuPreviewAim, commandMenuRowEffect, commandMenuStateFor, type CommandMenuModel, type CommandMenuState } from "./commandMenuActions";
import { activateReachForAim, attackReachCellList, weaponRangeForAim } from "./attackRange";
import { npcLoadout } from "./unitLoadout";
import { overlayModeFor } from "../../routes/home/combatCells";
import { meleeReachForAim } from "./combatInspector";
import { directAttackIntent } from "../../routes/home/combatApp/attackIntentForAim";
import { overlay as coreOverlay } from "./commandMenuFixtures";

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const SESSION_ONE = join(REPO, "packs", "session-one");

function sessionOnePack() {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(SESSION_ONE, "content", file), "utf8"));
  const raw: RawPack = { manifest: read("lcp_manifest.json"), items: { npc_class: read("npc_classes.json"), npc_feature: read("npc_features.json") } };
  return parsePack(raw);
}

/** The session-one sidecar merged over the shipped core-rulebook overlay, the way `WorldRooms.boot` merges a world's packs. */
function withSessionOne(base: LoadedOverlay): LoadedOverlay {
  const dir = join(SESSION_ONE, "sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return mergeOverlays(base, loadSidecarChain([parseSidecar(files)]));
}

const compendium = loadCoreCompendium([v3, sessionOnePack()]);
const overlay = withSessionOne(coreOverlay);
const GM = "gm";

function spawn(args: { id: string; classId: string; optional?: string[]; elite?: boolean; at: [number, number] }): Combatant {
  const npcClass = compendium.getById("npc_class", args.classId) as NpcClassBlock | undefined;
  if (!npcClass) throw new Error(`${args.classId} not in the fixture`);
  const r = spawnNpc({ combatantId: args.id, npcClass, tier: 1, compendium, optionalFeatureIds: args.optional ?? [], ...(args.elite ? { templateIds: ["npct_elite"] } : {}) });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(args.at[0], args.at[1]) };
}

/** A pc-side target, npc-kind so no Brace halt (the backend tests' target). */
function target(id: string, at: [number, number]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "pc", maxHp: 30, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(at[0], at[1]),
  };
}

function apply(state: EncounterState, command: EncounterCommand): EncounterState {
  return unwrap(applyEncounter(state, command)).state;
}

/** The units placed on the NPC side's pick, and `actor` activated by the GM. */
function arena(units: Combatant[], actor: string): EncounterState {
  let state = emptyEncounter("enc", "Landing Zone");
  for (const c of units) {
    const { pos, ...unplaced } = c;
    state = apply(state, { type: "add_combatant", actorId: GM, combatant: unplaced });
    if (pos) state = apply(state, { type: "place_token", actorId: GM, combatantId: c.id, to: pos });
  }
  state = apply(state, { type: "set_activation", actorId: GM, activation: freshActivation("npc") });
  return apply(state, { type: "activate_unit", actorId: GM, combatantId: actor });
}

function treeFor(state: EncounterState, id: string, menuState?: CommandMenuState): CommandMenuTree {
  const combatant = state.combatants[id]!;
  const model = unitActionData({ combatant, state, actorId: GM, isGm: true, canControl: true, compendium, overlay, loadingOverlay: false });
  return commandMenuTree({ model, combatant, state, ...(menuState ? { menuState } : {}) });
}

/** The menu state the GM's menu opens `id` in (`commandMenuStateFor`). */
function menuStateOf(state: EncounterState, id: string): CommandMenuState {
  const m = commandMenuStateFor({ combatant: state.combatants[id]!, state, canControl: true, viewer: { actorId: GM, isGm: true } });
  if (!m) throw new Error(`no menu on ${id}`);
  return m;
}

function rows(tree: CommandMenuTree, id: CommandMenuScreenId) {
  const s = tree.screens[id];
  if (!s) throw new Error(`no ${id} screen`);
  return s.rows;
}

function row(tree: CommandMenuTree, id: CommandMenuScreenId, label: string) {
  const r = rows(tree, id).find((x) => x.label === label);
  if (!r) throw new Error(`no "${label}" on ${id}: ${rows(tree, id).map((x) => x.label).join(", ")}`);
  return r;
}

const CHARGE = "npcf_charge_cataphract:0";

function activate(state: EncounterState, actor: string, action: string): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor, action, toward: squareCell(9, 0) };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return apply(state, r.command);
}

describe("Elite Cataphract T1: the groups, Charge and Impale, the Ram Cannon", () => {
  const cataphract = () => spawn({ id: "cat", classId: "npcc_cataphract", optional: ["npcf_charge_cataphract"], elite: true, at: [0, 0] });

  test("the five groups read Attack, Hack, Maneuver, Features, System, holding the tracker's Q1 rows", () => {
    const tree = treeFor(arena([cataphract()], "cat"), "cat");
    expect(rows(tree, "root").map((r) => r.label)).toEqual(["Attack", "Hack", "Maneuver", "Features", "System"]);
    expect(rows(tree, "attack").map((r) => r.label)).toEqual(["Skirmish", "Barrage", "Ram", "Grapple", "Improvised Attack"]);
    expect(rows(tree, "hack").map((r) => r.label)).toEqual(["Quick Tech", "Full Tech"]);
    expect(rows(tree, "quick_tech").map((r) => r.label)).toEqual(["Lock On", "Invade"]);
    expect(rows(tree, "maneuver").map((r) => r.label)).toEqual(["Boost", "Hide", "Search", "Detect Mines", "Disarm Mine", "Prepare", "Disengage"]);
    expect(rows(tree, "equipment").map((r) => [r.label, r.diamonds, r.recharge])).toEqual([
      ["Charge", 1, { on: 5, charged: true }],
      ["Impale", 2, { on: 6, charged: true }],
    ]);
    expect(rows(tree, "system").map((r) => [r.label, r.diamonds, r.detail])).toEqual([["Stabilize", 2, NPC_STABILIZE_DETAIL]]);
    expect(rows(tree, "equipment").every((r) => r.available)).toBe(true);
  });

  test("Charge reads discharged once it has activated, and stays so on a start-of-turn 3; Impale stays live with its 6+", () => {
    const charged = activate(arena([cataphract()], "cat"), "cat", CHARGE);
    const after = treeFor(charged, "cat");
    expect(row(after, "equipment", "Charge")).toMatchObject({ available: false, reason: "Discharged · recharges on a 5+", recharge: { on: 5, charged: false } });
    expect(row(after, "equipment", "Impale")).toMatchObject({ available: true, recharge: { on: 6, charged: true } });
    // The Elite's second turn: the start-of-turn roll is a 3, so Charge stays discharged.
    const roll = resolveRecharge(charged, "cat", scriptedDiceSource([3]))!;
    const three = apply(charged, { type: "apply_resolved", actorId: GM, steps: roll.steps });
    expect(row(treeFor(three, "cat"), "equipment", "Charge").reason).toBe("Discharged · recharges on a 5+");
    expect(row(treeFor(three, "cat"), "equipment", "Impale").available).toBe(true);
  });

  test("the Ram Cannon's row states both profiles, then the mode latched this turn; the in-reach count drops the other mode's reach", () => {
    // A pc-side unit 4 away: in Range 5, beyond Threat 2.
    const state = arena([cataphract(), target("far", [4, 0])], "cat");
    const cat = state.combatants["cat"]!;
    const ram = cat.base.weapons!.find((w) => w.id === "npcf_ram_cannon_cataphract")!;
    const mountRow = () => rows(treeFor(latched, "cat"), "skirmish")[0]!;
    let latched = state;
    expect(mountRow().weapons![0]!.mode).toBe("Melee within Threat 2 · ranged to Range 5");
    expect(mountRow().inReach).toBe(1);
    const latch = (mode: "melee" | "ranged") => {
      const c = state.combatants["cat"]!;
      const resources = { ...c.current.resources, [weaponModeLatchKey(ram.instanceId!)]: encodeWeaponModeLatch(state.activation.turnOrdinal, mode) };
      return { ...state, combatants: { ...state.combatants, cat: { ...c, current: { ...c.current, resources } } } };
    };
    latched = latch("melee");
    expect(mountRow().weapons![0]!.mode).toBe("Melee this turn");
    expect(mountRow().inReach).toBe(0);
    latched = latch("ranged");
    expect(mountRow().weapons![0]!.mode).toBe("Ranged this turn");
    expect(mountRow().inReach).toBe(1);
  });
});

describe("Sniper: the Superheavy rifle", () => {
  const sniper = () => spawn({ id: "sn", classId: "npcc_sniper", at: [0, 0] });

  test("Skirmish greys the rifle as Barrage only; the Barrage card takes it alone", () => {
    const tree = treeFor(arena([sniper()], "sn"), "sn");
    expect(rows(tree, "skirmish")[0]).toMatchObject({ available: false, reasonShort: "Superheavy · Barrage only" });
    const barrage = tree.screens.barrage!;
    const rifle = barrage.rows[0]!;
    expect(rifle).toMatchObject({ available: true, superheavy: true, secondary: "Superheavy Rifle" });
    const picks = togglePick(barrage, [], rifle);
    expect(picks).toEqual([rifle.id]);
    expect(pickReady(barrage, picks)).toBe(true);
  });

  test("the rifle greys Ordnance after the Sniper moves, and Unloaded once it has fired", () => {
    const state = arena([sniper()], "sn");
    const moved = apply(state, { type: "move_token", actorId: GM, combatantId: "sn", to: squareCell(1, 0) });
    expect(rows(treeFor(moved, "sn"), "barrage")[0]).toMatchObject({ available: false, reasonShort: "Ordnance · fire before moving or acting" });
    const sn = state.combatants["sn"]!;
    const key = sn.base.weapons![0]!.instanceId!;
    const fired = { ...state, combatants: { ...state.combatants, sn: { ...sn, current: { ...sn.current, resources: { ...sn.current.resources, [loadedResourceKey(key)]: 0 } } } } };
    expect(rows(treeFor(fired, "sn"), "barrage")[0]).toMatchObject({ available: false, reasonShort: "Unloaded · Stabilize to reload" });
  });
});

describe("Assault: a Barrage picks weapons", () => {
  test("the card picks two weapons, each row's secondary its size and class", () => {
    const tree = treeFor(arena([spawn({ id: "as", classId: "npcc_assault", at: [0, 0] })], "as"), "as");
    const barrage = tree.screens.barrage!;
    expect(barrage.rows.map((r) => [r.label, r.secondary])).toEqual([
      ["Heavy Assault Rifle", "Main Rifle"],
      ["Combat Knife", "Auxiliary Melee"],
    ]);
    expect(barrage.pick).toMatchObject({ count: 2, confirmLabel: "Confirm weapons", noun: "weapon" });
    const picks = barrage.rows.reduce<string[]>((p, r) => togglePick(barrage, p, r), []);
    expect(pickReady(barrage, picks)).toBe(true);
  });
});

describe("an NPC's Full Tech takes two different Quick Techs (Core p.280)", () => {
  const assault = () => arena([spawn({ id: "as", classId: "npcc_assault", at: [0, 0] })], "as");

  test("the pick-two card never takes the same option twice", () => {
    const tree = treeFor(assault(), "as");
    const card = tree.screens.full_tech!;
    expect(card.pick).toMatchObject({ count: 2, repeat: false });
    const lockOn = row(tree, "full_tech", "Lock On");
    expect(togglePick(card, togglePick(card, [], lockOn), lockOn)).toEqual([]);
  });

  test("with the lock open after Lock On, the live card greys Lock On and leaves Invade", () => {
    const state = apply(assault(), { type: "open_attack", actorId: GM, combatantId: "as", action: "full_tech", weapon: "lock_on" });
    const combatant = state.combatants.as!;
    const model = unitActionData({ combatant, state, actorId: GM, isGm: true, canControl: true, compendium, overlay, loadingOverlay: false });
    const tree = commandMenuTree({ model, combatant, state, lock: activeAttack(state.activation) });
    expect(row(tree, "full_tech", "Lock On")).toMatchObject({ available: false, reason: FULL_TECH_REPEAT });
    expect(row(tree, "full_tech", "Invade").available).toBe(true);
  });
});

describe("the terraforming rig (session-one): cannotAttack", () => {
  test("its Quick and Full Tech grey Invade as Can't make attacks, and leave Lock On live", () => {
    const tree = treeFor(arena([spawn({ id: "rig", classId: "npcc_terraforming_rig", at: [0, 0] })], "rig"), "rig");
    for (const screen of ["quick_tech", "full_tech"] as const) {
      expect(row(tree, screen, "Invade")).toMatchObject({ available: false, reason: CANT_MAKE_ATTACKS });
      expect(row(tree, screen, "Lock On").available).toBe(true);
    }
    expect(rows(tree, "attack").map((r) => r.label)).not.toContain("Skirmish");
  });
});

describe("Phase 2: the menu on NPCs", () => {
  test("an Elite Berserker's menu reads READY, WAITING, READY, DONE across its two turns (commandMenuStateFor)", () => {
    const berserker = spawn({ id: "bz", classId: "npcc_berserker", elite: true, at: [0, 0] });
    const pc = target("pc", [6, 0]);
    let state = emptyEncounter("enc", "Landing Zone");
    for (const c of [berserker, pc]) {
      const { pos, ...unplaced } = c;
      state = apply(state, { type: "add_combatant", actorId: GM, combatant: unplaced });
      state = apply(state, { type: "place_token", actorId: GM, combatantId: c.id, to: pos! });
    }
    state = apply(state, { type: "set_activation", actorId: GM, activation: freshActivation("npc") });
    const read = (s: EncounterState) => {
      const m = commandMenuStateFor({ combatant: s.combatants["bz"]!, state: s, canControl: true, viewer: { actorId: GM, isGm: true } });
      return m ? `${m.headline}${m.kind === "explore" ? `: ${m.reason}` : ""}` : null;
    };
    const turn = (s: EncounterState, id: string) => apply(apply(s, { type: "activate_unit", actorId: GM, combatantId: id }), { type: "end_turn", actorId: GM, combatantId: id });
    expect(read(state)).toBe("READY");
    state = turn(state, "bz");
    expect(read(state)).toBe("WAITING: Enemy side's pick");
    state = turn(state, "pc");
    expect(read(state)).toBe("READY");
    state = turn(state, "bz");
    expect(read(state)).toBe("DONE: Acts again next round");
  });

  test("a player without a grant gets no menu on a hostile NPC; an object gets none", () => {
    const state = arena([spawn({ id: "sn", classId: "npcc_sniper", at: [0, 0] })], "sn");
    expect(commandMenuStateFor({ combatant: state.combatants["sn"]!, state, canControl: false, viewer: { actorId: "p1", isGm: false } })).toBeNull();
    expect(commandMenuStateFor({ combatant: { ...state.combatants["sn"]!, kind: "object" }, state, canControl: true, viewer: { actorId: GM, isGm: true } })).toBeNull();
  });

  test("NPC Stabilize fires on the click through the model's stabilizeNpc; no chooser arms", () => {
    const state = arena([spawn({ id: "sn", classId: "npcc_sniper", at: [0, 0] })], "sn");
    const tree = treeFor(state, "sn");
    const stabilize = row(tree, "system", "Stabilize");
    expect(stabilize.actionId).toBe(NPC_STABILIZE_ROW);
    const calls: string[] = [];
    const aims: unknown[] = [];
    const data = unitActionData({ combatant: state.combatants["sn"]!, state, actorId: GM, isGm: true, canControl: true, compendium, overlay, loadingOverlay: false });
    const none = (): never => undefined as never;
    const model: CommandMenuModel = {
      views: data.views,
      grantedViews: data.grantedViews,
      backswingWeaponId: data.backswingWeaponId,
      boost: none, hide: none, disengage: none, overcharge: none, shutDown: none, bootUp: none, engageCompCon: none, takeBackCompCon: none, detectMine: none,
      stabilizeNpc: () => { calls.push("stabilizeNpc"); return true; },
      fireGranted: none, releaseGrapple: none, breakGrapple: none, contestGrapple: none,
      reload: none, jockeyMenu: none, shakeOff: none, dropHeld: none,
    };
    const effect = commandMenuRowEffect({ row: stabilize, screen: "system", model, unitId: "sn", setAim: (a) => void aims.push(a) });
    expect(effect.kind).toBe("fire");
    if (effect.kind !== "none") effect.run();
    expect(calls).toEqual(["stabilizeNpc"]);
    expect(aims).toEqual([]);
  });

  test("a Ram Cannon Skirmish names the latched mode, so a ranged-latched shot at an adjacent unit is not read as melee", () => {
    const state = arena([spawn({ id: "cat", classId: "npcc_cataphract", at: [0, 0] }), target("adj", [1, 0])], "cat");
    const cat = state.combatants["cat"]!;
    const ram = cat.base.weapons!.find((w) => w.id === "npcf_ram_cannon_cataphract")!.instanceId!;
    const aim = { attackerId: "cat", mode: "skirmish" as const, weaponId: ram, profileId: "", accuracy: 0 };
    expect(directAttackIntent(state, aim, "adj").mode).toBeUndefined();
    const resources = { ...cat.current.resources, [weaponModeLatchKey(ram)]: encodeWeaponModeLatch(state.activation.turnOrdinal, "ranged") };
    const latched = { ...state, combatants: { ...state.combatants, cat: { ...cat, current: { ...cat.current, resources } } } };
    expect(directAttackIntent(latched, aim, "adj").mode).toBe("ranged");
  });
});

describe("2.4: hover previews on NPC rows", () => {
  test("a mount, Ram, Grapple, Improvised Attack, a tech option and a targeted feature each preview an aim with a reach; Charge and Impale go through grantedAimFor", () => {
    const state = arena([spawn({ id: "cat", classId: "npcc_cataphract", optional: ["npcf_charge_cataphract"], elite: true, at: [0, 0] }), target("pc", [3, 0])], "cat");
    const tree = treeFor(state, "cat");
    const data = unitActionData({ combatant: state.combatants["cat"]!, state, actorId: GM, isGm: true, canControl: true, compendium, overlay, loadingOverlay: false });
    const menuState = commandMenuStateFor({ combatant: state.combatants["cat"]!, state, canControl: true, viewer: { actorId: GM, isGm: true } })!;
    expect(menuState.kind).toBe("enabled");
    const model = { views: data.views, grantedViews: data.grantedViews, backswingWeaponId: data.backswingWeaponId } as unknown as CommandMenuModel;
    const preview = (screen: CommandMenuScreenId, label: string) => commandMenuPreviewAim({ row: row(tree, screen, label), screen, model, unitId: "cat" });
    const cat = state.combatants["cat"]!;
    const mount = commandMenuPreviewAim({ row: rows(tree, "skirmish")[0]!, screen: "skirmish", model, unitId: "cat" })!;
    expect(mount.mode).toBe("skirmish");
    expect(weaponRangeForAim(cat, mount, state.activation.turnOrdinal)).not.toBeNull();
    for (const label of ["Ram", "Grapple", "Improvised Attack"]) expect(meleeReachForAim(preview("attack", label)!)).not.toBeNull();
    expect(preview("quick_tech", "Invade")).toMatchObject({ mode: "quick_tech", optionId: "invade" });
    // Charge and Impale are self-targeted rows (their heading and picks come as prompts once fired),
    // so grantedAimFor arms nothing and they paint no wash, as a mech's self-targeted granted row.
    expect(data.grantedViews.map((v) => v.targeting)).toEqual(["self", "self"]);
    expect(preview("equipment", "Charge")).toBeNull();
    expect(preview("equipment", "Impale")).toBeNull();
  });

  test("the Sniper's Mark Target, a targeted feature, previews its activate aim", () => {
    const state = arena([spawn({ id: "sn", classId: "npcc_sniper", at: [0, 0] }), target("pc", [5, 0])], "sn");
    const tree = treeFor(state, "sn");
    const data = unitActionData({ combatant: state.combatants["sn"]!, state, actorId: GM, isGm: true, canControl: true, compendium, overlay, loadingOverlay: false });
    const menuState = commandMenuStateFor({ combatant: state.combatants["sn"]!, state, canControl: true, viewer: { actorId: GM, isGm: true } })!;
    const model = { views: data.views, grantedViews: data.grantedViews, backswingWeaponId: data.backswingWeaponId } as unknown as CommandMenuModel;
    const mark = rows(tree, "equipment")[0]!;
    const aim = commandMenuPreviewAim({ row: mark, screen: "equipment", model, unitId: "sn" })!;
    expect(aim).toMatchObject({ mode: "activate" });
    // range-hover: the board washes its frozen reach red, where it used to fall through to the move wash.
    const sn = state.combatants["sn"]!;
    const reach = activateReachForAim(sn, aim)!;
    expect(reach.length).toBeGreaterThan(0);
    expect(overlayModeFor(aim, "sn", { viewMode: "play", directionPromptActive: false, activateReach: true })).toBe("attack");
    expect(attackReachCellList(state, sn, reach)!.length).toBeGreaterThan(0);
    // The GM's sheet row for the same feature previews the same aim.
    const loadout = npcLoadout({ combatant: sn, state, compendium, overlay, loadingOverlay: false });
    expect(loadout.groups.flatMap((g) => g.rows).filter((r) => r.preview?.mode === "activate").map((r) => r.preview)).toEqual([aim]);
    // Its weapon rows preview a Skirmish each; the ABOUT row nothing.
    const weapons = loadout.groups.find((g) => g.id === "weapons")!.rows;
    for (const w of weapons) expect(w.preview).toMatchObject({ attackerId: "sn", mode: "skirmish", weaponId: w.key });
    expect(loadout.groups.flatMap((g) => g.rows).find((r) => r.kind === "ABOUT")?.preview).toBeUndefined();
  });
});

describe("the Goliath's Crush Targeting: a Quick Tech, so a Full Tech pick (landing-zone 8.2)", () => {
  test("the Full Tech card lists Crush Targeting beside the built-ins, and the Quick Tech card doesn't", () => {
    const tree = treeFor(arena([spawn({ id: "gol", classId: "npcc_goliath", at: [2, 2] }), target("pc", [6, 2])], "gol"), "gol");
    const crush = rows(tree, "full_tech").find((r) => r.actionId === "npcf_crush_targeting_goliath:0");
    expect(crush).toMatchObject({ label: "Crush Targeting", available: true });
    expect(rows(tree, "quick_tech").some((r) => r.actionId === "npcf_crush_targeting_goliath:0")).toBe(false);
  });
});

describe("advisories on an NPC (menu-advisory-diet)", () => {
  const cataphract = () => spawn({ id: "cat", classId: "npcc_cataphract", optional: ["npcf_charge_cataphract"], elite: false, at: [0, 0] });

  test("a DONE NPC's menu is compact: the line, its reaction, no rows (F1)", () => {
    const state = apply(arena([cataphract(), target("pc", [6, 0])], "cat"), { type: "end_turn", actorId: GM, combatantId: "cat" });
    const menuState = menuStateOf(state, "cat");
    expect(menuState).toMatchObject({ headline: "DONE", reason: "Acts again next round" });
    const tree = treeFor(state, "cat", menuState);
    expect(tree).toMatchObject({ compact: "done", unitLine: "Acts again next round", endTurn: false, counters: false });
    expect(rows(tree, "root")).toEqual([]);
    expect(tree.reaction?.open).toBe(true);
  });

  test("off-turn a Discharged feature keeps its own reason; its neighbours are greyed by the wall alone", () => {
    const charged = activate(arena([cataphract(), target("pc", [6, 0])], "cat"), "cat", CHARGE);
    const waiting = apply(apply(charged, { type: "end_turn", actorId: GM, combatantId: "cat" }), { type: "activate_unit", actorId: GM, combatantId: "pc" });
    const menuState = menuStateOf(waiting, "cat");
    expect(menuState).toMatchObject({ headline: "DONE" });
    // WAITING with the round still open: the pc acting reads its name.
    const tree = treeFor(waiting, "cat", { kind: "explore", headline: "WAITING", reason: "pc's turn" });
    expect(row(tree, "equipment", "Charge")).toMatchObject({ available: false, reason: "Discharged · recharges on a 5+" });
    expect(row(tree, "equipment", "Charge").blockedBy).toBeUndefined();
    expect(row(tree, "equipment", "Impale")).toMatchObject({ available: false, blockedBy: "unit", reason: "pc's turn" });
  });

  test("an Assault, with no feature to activate, reads Nothing to use on Features", () => {
    const tree = treeFor(arena([spawn({ id: "as", classId: "npcc_assault", at: [0, 0] })], "as"), "as");
    expect(rows(tree, "equipment")).toEqual([]);
    expect(rows(tree, "root").find((r) => r.id === "equipment")).toMatchObject({ label: "Features", available: false, reason: NOTHING_TO_USE });
    expect(rows(tree, "root").find((r) => r.id === "equipment")!.blockedBy).toBeUndefined();
  });
});

describe("Elite Ace T1: Strafe's 1/round", () => {
  const STRAFE = "npcf_strafe_ace:0";

  test("after one Strafe the row reads Used this round, on the Elite's second turn too", () => {
    let state = arena([spawn({ id: "ace", classId: "npcc_ace", optional: ["npcf_strafe_ace"], elite: true, at: [0, 0] })], "ace");
    expect(row(treeFor(state, "ace"), "equipment", "Strafe").available).toBe(true);
    // The referee folds the round cap's spend beside the activation, as the room does.
    const plan = refereeIntent(state, { type: "request_activate", actor: "ace", action: STRAFE, toward: squareCell(0, 20) }, { actorId: GM, dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    state = plan.finalState;
    expect(row(treeFor(state, "ace"), "equipment", "Strafe")).toMatchObject({ available: false, reason: "Used this round" });
    state = apply(state, { type: "end_turn", actorId: GM, combatantId: "ace" });
    state = apply(state, { type: "set_activation", actorId: GM, activation: { ...state.activation, activeSide: "npc", turn: { phase: "idle" } } });
    state = apply(state, { type: "activate_unit", actorId: GM, combatantId: "ace" });
    expect(row(treeFor(state, "ace"), "equipment", "Strafe")).toMatchObject({ available: false, reason: "Used this round" });
  });
});

// `decisions/0202`: Bombing Bay is Limited 3 and its Drop Bomb is 1/round, so the record carries both
// facts. The overlay entry is inert and test-local (no production clause exists for Drop Bomb), as in
// `backend/src/npcFrequencyCap.integration.test.ts`.
describe("Elite Ace T1: Drop Bomb's 1/round beside its Limited 3", () => {
  const DROP_BOMB = "npcf_bombing_bay_ace:0";
  const bombOverlay = mergeOverlays(overlay, loadOverlay([{ id: "npcf_bombing_bay_ace", effects: [{ kind: "action", activation: "free", effect: [] }] }]));
  const bombTree = (state: EncounterState) => {
    const combatant = state.combatants["ace"]!;
    const model = unitActionData({ combatant, state, actorId: GM, isGm: true, canControl: true, compendium, overlay: bombOverlay, loadingOverlay: false });
    return commandMenuTree({ model, combatant, state });
  };
  const bomb = (state: EncounterState) => {
    const plan = refereeIntent(state, { type: "request_activate", actor: "ace", action: DROP_BOMB }, { actorId: GM, dice: scriptedDiceSource([]), overlay: bombOverlay, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    return plan.finalState;
  };
  const dropBomb = (state: EncounterState) => rows(bombTree(state), "equipment").find((r) => r.actionId === DROP_BOMB)!;

  test("after one bomb the row reads Used this round with 2 of 3 left; once the pool is empty it reads No uses remaining", () => {
    let state = arena([spawn({ id: "ace", classId: "npcc_ace", optional: ["npcf_bombing_bay_ace"], elite: true, at: [0, 0] })], "ace");
    expect(dropBomb(state)).toMatchObject({ available: true, detail: "3 of 3 left" });
    state = bomb(state);
    expect(dropBomb(state)).toMatchObject({ available: false, reason: "Used this round", detail: "2 of 3 left" });

    const pool = npcLoadout({ combatant: state.combatants["ace"]!, state, compendium, overlay: bombOverlay, loadingOverlay: false });
    const chips = pool.groups.flatMap((g) => g.rows).find((r) => r.name === "Bombing Bay")?.chips.map((c) => c.label);
    expect(chips).toEqual(expect.arrayContaining(["1/ROUND · SPENT", "2 OF 3 LEFT"]));

    // Two more rounds (a fresh activation clears the round ledger) spend the pool; the verdict moves to the empty pool.
    for (let i = 0; i < 2; i++) {
      state = apply(state, { type: "set_activation", actorId: GM, activation: freshActivation("npc") });
      state = apply(state, { type: "activate_unit", actorId: GM, combatantId: "ace" });
      state = bomb(state);
    }
    expect(dropBomb(state)).toMatchObject({ available: false, reason: "No uses remaining" });
  });
});
