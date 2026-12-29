/**
 * The pilot command-menu tree (`pilot-command-menu` 1.5) on real on-foot pilots spawned through
 * `spawnPilot` off the core compendium, read through the one unit action model
 * ({@link unitActionData}) as the player who controls them. Every state change the tree reads goes
 * through a real in-process {@link EncounterRoom} (the room the server runs), so a Fight's ledger
 * and Loading, a Reload, a Frag Grenade's use, a Jockey's attach and a prepared hold are the
 * engine's own, never hand-built.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { UNPILOTED_STATUS, emptyEncounter, freshActivation, heldAction, squareCell, type Combatant, type EncounterCommand, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { JOCKEYED_STATUS, JOCKEYING_STATUS, scriptedDiceSource, spawnMech, spawnMine, spawnPilot } from "@lancer-vtt/rules";
import { ok, unwrap, type EncounterIntent } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "../../../../backend/src/encounterRoom";
import { HOLD_ROW_LABEL, JOCKEY_ROW_LABEL, heldLine, NOTHING_TO_RELOAD, PILOT_VERB_REASON, commandMenuTree, homeOf, usedKeyOf, type CommandMenuScreenId, type CommandMenuTree } from "./commandMenu";
import { unitActionData } from "./combatWindows/useUnitActionModel";
import { commandMenuPreviewAim, commandMenuRowEffect, commandMenuStateFor, fireCommitSpent } from "./commandMenuActions";
import { weaponRangeForAim } from "./attackRange";
import { meleeReachForAim, aimResolvesToFire } from "./combatInspector";
import { useUnitActionModel } from "./combatWindows/useUnitActionModel";
import type { ActionDraft } from "./combatInspector";
import type { UseEncounter } from "./useEncounter";
import { directAttackIntent } from "../../routes/home/combatApp/attackIntentForAim";
import { LITTLE_RED_BUS, overlay } from "./commandMenuFixtures";

const compendium = loadCoreCompendium();
const GRENADIER_GEAR = ["pg_light_signature", "pg_heavy_signature", "pg_frag_grenades", "pg_patch"];

class Silent implements RoomSocket {
  send(_data: string): void {}
}

function pilotData(id: string, gear: string[]): PilotData {
  return {
    id,
    callsign: id,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear,
    printedMechs: {},
    mechs: [],
    owner: "player",
  };
}

function pilot(id: string, gear: string[], at: [number, number]): Combatant {
  const r = spawnPilot({ combatantId: id, pilotData: pilotData(id, gear), compendium });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(at[0], at[1]) };
}

/** Little Red Bus (`commandMenuFixtures`), placed. */
function mech(id: string, at: [number, number], allegiance: "pc" | "npc"): Combatant {
  const data = { ...pilotData(`${id}-pilot`, []), mechs: [{ id: "m1", name: LITTLE_RED_BUS.name, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Fielded", mounts: LITTLE_RED_BUS.mounts, systems: LITTLE_RED_BUS.systems }] }] } as unknown as PilotData;
  const r = spawnMech({ combatantId: id, pilotData: data, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, name: id, pos: squareCell(at[0], at[1]), base: { ...r.value.base, allegiance }, ...(allegiance === "npc" ? { kind: "npc" as const } : {}) };
}

/**
 * A real room holding `units`, the PC phase open. Un-gated by default (no `roleOf`): the actor it
 * returns acts for whichever unit it names, and the room never folds an activation. `gated` wires
 * the server's roles instead: the actor is the GM (setup), and `player` is a player slot.
 */
function arena(units: Combatant[], dice: number[] = [], opts: { gated?: boolean } = {}) {
  const room = new EncounterRoom({ encounterId: "enc", initial: emptyEncounter("enc", "Landing Zone"), dice: scriptedDiceSource(dice), overlay, ...(opts.gated ? { roleOf: (slot: string) => (slot === "gm" ? ("gm" as const) : ("player" as const)) } : {}) });
  const actor = room.join(new Silent(), opts.gated ? "gm" : "player");
  const player = opts.gated ? room.join(new Silent(), "player") : actor;
  // Some resolutions settle asynchronously (a mine's check); `settle` awaits every one sent so far.
  const pending: Promise<void>[] = [];
  const track = (r: void | Promise<void>) => void (r instanceof Promise && pending.push(r));
  const command = (c: EncounterCommand) => track(room.handle(actor, { type: "encounter_command", seq: 1, command: c }));
  const intent = (i: EncounterIntent) => track(room.handle(actor, { type: "encounter_intent", intent: i }));
  const asPlayer = {
    command: (c: EncounterCommand) => track(room.handle(player, { type: "encounter_command", seq: 1, command: { ...c, actorId: player } })),
    intent: (i: EncounterIntent) => track(room.handle(player, { type: "encounter_intent", intent: i })),
  };
  const settle = () => Promise.all(pending.splice(0));
  // A pilot weapon's damage type is the attacker's pick (`tg_set_damage_type`): kinetic.
  const fight = (attacker: string, weapon: string) => {
    const id = room.state.combatants[attacker]!.base.weapons!.find((w) => w.instanceId === weapon)!.id;
    intent({ type: "request_attack", attacker, target: { kind: "unit", id: "foe" }, weapon, accuracy: 0, choices: { [`damage_type:${id}`]: "kinetic" } });
  };
  for (const u of units) {
    const { pos, ...unplaced } = u;
    command({ type: "add_combatant", actorId: actor, combatant: unplaced });
    if (pos) command({ type: "place_token", actorId: actor, combatantId: u.id, to: pos });
  }
  command({ type: "set_activation", actorId: actor, activation: freshActivation("pc") });
  return { room, actor, player, asPlayer, command, intent, fight, settle };
}

function treeFor(state: EncounterState, id: string, actorId: string): CommandMenuTree {
  const combatant = state.combatants[id]!;
  const model = unitActionData({ combatant, state, actorId, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false });
  return commandMenuTree({ model, combatant, state });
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

const LIGHT = "pilotgear:0";
const HEAVY = "pilotgear:1";

describe("the Grenadier (Light Signature, Heavy Signature, Frag Grenades, Patch)", () => {
  const grenadier = () => pilot("gren", GRENADIER_GEAR, [0, 0]);
  const target = () => mech("foe", [2, 0], "npc");

  test("four groups (Hack dropped), and each holds the tracker's Q1 rows", () => {
    const { room, actor, command } = arena([grenadier(), target()]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const tree = treeFor(room.state, "gren", actor);
    expect(rows(tree, "root").map((r) => r.label)).toEqual(["Attack", "Maneuver", "Gear", "Mech"]);
    expect(tree.screens.hack).toBeUndefined();
    expect(rows(tree, "attack").map((r) => [r.label, r.diamonds])).toEqual([
      ["Fight", 1],
      ["Jockey", 2],
      ["Reload", 1],
    ]);
    expect(rows(tree, "maneuver").map((r) => r.label)).toEqual(["Boost", "Hide", "Search", "Detect Mines", "Disarm Mine", "Prepare", "Disengage"]);
    expect(row(tree, "maneuver", "Prepare")).toMatchObject({ available: false, reason: "Resolves manually (engine pending)" });
    expect(row(tree, "maneuver", "Boost").available).toBe(true);
    // Patch is a Full action in lancer-data (the tracker's example priced it Quick).
    expect(rows(tree, "equipment").map((r) => [r.label, r.diamonds, r.available])).toEqual([
      ["Use Frag Grenade", 1, true],
      ["Use Patch", 2, true],
    ]);
    expect(rows(tree, "system").map((r) => [r.label, r.diamonds, r.reason])).toEqual([
      ["Mount", 2, PILOT_VERB_REASON.mount],
      ["Ride", 2, PILOT_VERB_REASON.ride],
      ["Dismount (ally)", 2, PILOT_VERB_REASON.ride_dismount],
    ]);
    // No Overwatch, Activate or Skill Check anywhere on the menu (Q9).
    const labels = Object.values(tree.screens).flatMap((s) => s.rows.map((r) => r.label));
    for (const absent of ["Overwatch", "Activate", "Skill Check", "Skirmish", "Quick Tech"]) expect(labels).not.toContain(absent);
  });

  test("Fight's weapon screen: Light Signature ◆ (Sidearm), Heavy Signature ◆◆, each with its range line", () => {
    const { room, actor, command } = arena([grenadier(), target()]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const tree = treeFor(room.state, "gren", actor);
    const fight = tree.screens.skirmish!;
    expect(fight.title).toBe("Fight");
    expect(fight.parent).toBe("attack");
    expect(fight.rows.map((r) => [r.label, r.kind, r.diamonds, r.secondary, r.available])).toEqual([
      ["Light Signature", "mount", 1, "Range 3 · Sidearm", true],
      ["Heavy Signature", "mount", 2, "Range 10 · Ordnance · Loading", true],
    ]);
    // A Fight weapon marks `fight` in the ledger, so the menu lands on Attack once it resolves.
    expect(fight.rows.map((r) => usedKeyOf(r, "skirmish"))).toEqual(["fight", "fight"]);
    expect(homeOf(tree, "fight")).toBe("attack");
  });

  test("after one Light Signature Fight the Sidearm row is still live, and the Heavy Signature asks for two diamonds", () => {
    const { room, actor, command, fight } = arena([grenadier(), target()], [20]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    fight("gren", LIGHT);
    expect(room.state.activation.turn.phase === "acting" && room.state.activation.turn.budget.actionUses?.["fight"]).toBe(1);
    const tree = treeFor(room.state, "gren", actor);
    expect(tree.diamondsLeft).toBe(1);
    expect(row(tree, "attack", "Fight")).toMatchObject({ available: true, usedThisTurn: false });
    expect(row(tree, "skirmish", "Light Signature")).toMatchObject({ available: true, diamonds: 1 });
    // Heavy Signature is Ordnance too: once the pilot has acted it may not fire this turn.
    expect(row(tree, "skirmish", "Heavy Signature").available).toBe(false);
  });

  test("Heavy Signature greys as Unloaded after it fires, and Reload is one click on it", () => {
    const { room, actor, command, intent, fight } = arena([grenadier(), target()], [20]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    let tree = treeFor(room.state, "gren", actor);
    expect(row(tree, "attack", "Reload")).toMatchObject({ available: false, reason: NOTHING_TO_RELOAD });
    fight("gren", HEAVY);
    command({ type: "end_turn", actorId: actor, combatantId: "gren" });
    // The next round: the Grenadier acts again, the Heavy Signature still unloaded.
    command({ type: "set_activation", actorId: actor, activation: freshActivation("pc") });
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    tree = treeFor(room.state, "gren", actor);
    expect(row(tree, "skirmish", "Heavy Signature")).toMatchObject({ available: false, reasonShort: "Unloaded · Reload to reload" });
    const reload = row(tree, "attack", "Reload");
    expect(reload).toMatchObject({ available: true, diamonds: 1, actionId: "reload", detail: "Heavy Signature" });
    expect(reload.child).toBeUndefined();
    expect(reload.weapons?.map((w) => w.key)).toEqual([HEAVY]);
    // The row's weapon is the one the room reloads.
    intent({ type: "request_reload", actor: "gren", weapon: reload.weapons![0]!.key });
    tree = treeFor(room.state, "gren", actor);
    // Reload is once per turn; the Heavy Signature is loaded again, now held only by Ordnance.
    expect(row(tree, "attack", "Reload")).toMatchObject({ available: false, reason: "Already used this turn", usedThisTurn: true });
    expect(row(tree, "skirmish", "Heavy Signature")).toMatchObject({ available: false, reasonShort: "Ordnance · fire before moving or acting" });
  });

  test("a Frag Grenade throw leaves its uses line", () => {
    const { room, actor, command, intent } = arena([grenadier(), target()], [1, 1, 1, 1, 1, 1, 1, 1]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    intent({ type: "request_activate", actor: "gren", action: "pg_frag_grenades:0", site: squareCell(4, 4) });
    const tree = treeFor(room.state, "gren", actor);
    // Once per turn, not spent: the grey line says so rather than "No uses remaining".
    expect(row(tree, "equipment", "Use Frag Grenade")).toMatchObject({ detail: "1 of 2 left", available: false, reason: "Already used this turn" });
  });
});

describe("a pilot with two Loading weapons unloaded", () => {
  test("Reload drills to a card listing both", () => {
    const { room, actor, command, fight } = arena([pilot("twin", ["pg_heavy_signature", "pg_heavy_signature"], [0, 0]), mech("foe", [2, 0], "npc")], [20, 20]);
    command({ type: "activate_unit", actorId: actor, combatantId: "twin" });
    fight("twin", "pilotgear:0");
    command({ type: "end_turn", actorId: actor, combatantId: "twin" });
    command({ type: "set_activation", actorId: actor, activation: freshActivation("pc") });
    command({ type: "activate_unit", actorId: actor, combatantId: "twin" });
    fight("twin", "pilotgear:1");
    command({ type: "end_turn", actorId: actor, combatantId: "twin" });
    command({ type: "set_activation", actorId: actor, activation: freshActivation("pc") });
    command({ type: "activate_unit", actorId: actor, combatantId: "twin" });
    const tree = treeFor(room.state, "twin", actor);
    expect(row(tree, "attack", "Reload")).toMatchObject({ available: true, child: "reload" });
    expect(rows(tree, "reload").map((r) => [r.label, r.actionId, r.weapons?.[0]?.key, r.diamonds, r.available])).toEqual([
      ["Heavy Signature", "reload", "pilotgear:0", 1, true],
      ["Heavy Signature", "reload", "pilotgear:1", 1, true],
    ]);
    expect(rows(tree, "reload").map((r) => usedKeyOf(r, "reload"))).toEqual(["reload", "reload"]);
  });
});

describe("Mount, Jockey and the follow-ups", () => {
  test("next to its own Unpiloted mech, Mount is live", () => {
    const { room, actor, command } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("bus", [1, 0], "pc")]);
    command({ type: "apply_status", actorId: actor, combatantId: "bus", status: "Unpiloted", partner: "gren" });
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const tree = treeFor(room.state, "gren", actor);
    expect(row(tree, "system", "Mount")).toMatchObject({ available: true, diamonds: 2, actionId: "mount" });
    // An allied mech beside it could be ridden, too.
    expect(row(tree, "system", "Ride").available).toBe(true);
  });

  test("next to a hostile NPC, Jockey is live; while Jockeying, the three follow-ups head the root; the Jockeyed NPC gets Shake Off", () => {
    const { room, actor, command, intent } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [1, 0], "npc")], [20, 1]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    expect(row(treeFor(room.state, "gren", actor), "attack", "Jockey")).toMatchObject({ available: true, diamonds: 2 });
    intent({ type: "request_jockey", actor: "gren", target: "foe" });
    expect(room.state.combatants["gren"]!.statuses.map((s) => s.name)).toContain(JOCKEYING_STATUS);
    expect(room.state.combatants["foe"]!.statuses.map((s) => s.name)).toContain(JOCKEYED_STATUS);
    command({ type: "end_turn", actorId: actor, combatantId: "gren" });
    command({ type: "set_activation", actorId: actor, activation: freshActivation("pc") });
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const tree = treeFor(room.state, "gren", actor);
    expect(rows(tree, "root").map((r) => r.label)).toEqual([JOCKEY_ROW_LABEL.jockey_distract, JOCKEY_ROW_LABEL.jockey_shred, JOCKEY_ROW_LABEL.jockey_damage, "Attack", "Maneuver", "Gear", "Mech"]);
    expect(rows(tree, "root").slice(0, 3).map((r) => [r.diamonds, r.available, r.detail])).toEqual([
      [2, true, "Jockeying foe"],
      [2, true, "Jockeying foe"],
      [2, true, "Jockeying foe"],
    ]);
    expect(row(tree, "attack", "Jockey")).toMatchObject({ available: false, reason: PILOT_VERB_REASON.jockeying });

    const npcTree = treeFor(room.state, "foe", actor);
    expect(rows(npcTree, "root")[0]).toMatchObject({ label: JOCKEY_ROW_LABEL.shake_off, diamonds: 2, detail: "Jockeyed by gren" });
  });
});

describe("a pilot holding a CLI-armed hold", () => {
  test("Release and Drop head the root", () => {
    const { room, actor, command } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [2, 0], "npc")]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    command({ type: "prepare", actorId: actor, combatantId: "gren", held: { readiedActionId: "skirmish", weapon: LIGHT, triggerText: "an enemy moves adjacent" } });
    expect(heldAction(room.state.activation, "gren")).not.toBeNull();
    const tree = treeFor(room.state, "gren", actor);
    // A holding unit's menu is compact (menu-advisory-diet F3): the line, then Release and Drop alone.
    expect(tree).toMatchObject({ compact: "wall", unitLine: heldLine("Skirmish"), endTurn: true });
    expect(rows(tree, "root").map((r) => [r.label, r.actionId, r.diamonds, r.available, r.free])).toEqual([
      [HOLD_ROW_LABEL.release, "release", 0, true, false],
      [HOLD_ROW_LABEL.drop_prepare, "drop_prepare", 0, true, true],
    ]);
  });
});

describe("a weaponless pilot", () => {
  test("Fight holds the unarmed strike", () => {
    const { room, actor, command } = arena([pilot("bare", [], [0, 0]), mech("foe", [1, 0], "npc")]);
    command({ type: "activate_unit", actorId: actor, combatantId: "bare" });
    const tree = treeFor(room.state, "bare", actor);
    const fight = rows(tree, "skirmish");
    expect(fight.map((r) => [r.id, r.diamonds, r.available])).toEqual([["unarmed_strike", 2, true]]);
    expect(usedKeyOf(fight[0]!, "skirmish")).toBe("fight");
    expect(row(tree, "attack", "Fight").diamonds).toBe(2);
  });
});

describe("the menu opens on a pilot (2.1)", () => {
  test("a controlled pilot reads READY, YOUR TURN, DONE across its turn; a player without control gets no menu", () => {
    const { room, actor, command } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [2, 0], "npc")]);
    const read = (canControl: boolean, viewer: { actorId: string; isGm: boolean } = { actorId: actor, isGm: false }) => commandMenuStateFor({ combatant: room.state.combatants["gren"]!, state: room.state, canControl, viewer });
    // `spawnPilot` sets no controller; the viewer is the pilot's player.
    command({ type: "set_controller", actorId: actor, combatantId: "gren", controllerSlotId: actor });
    expect(read(true)).toEqual({ kind: "enabled", headline: "READY" });
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    expect(read(true)).toEqual({ kind: "enabled", headline: "YOUR TURN" });
    command({ type: "end_turn", actorId: actor, combatantId: "gren" });
    expect(read(true)).toMatchObject({ kind: "explore", headline: "DONE" });
    expect(read(false, { actorId: "someone-else", isGm: false })).toBeNull();
  });
});

/**
 * The menu path into the room (2.2): the row's own effect runs the full model's handler, whose
 * intents and commands reach a real {@link EncounterRoom} through a stand-in for the page's
 * `useEncounter` (the three send paths it forwards, nothing else). Each unit starts `ready`, so the
 * room's pre-activation fold (the intents) or the handler's leading `activate_unit` (Boost) opens its
 * turn; a row the room refused would leave the state unchanged.
 */
describe("each pilot row reaches the room from READY (2.2)", () => {
  function menu(units: Combatant[], dice: number[] = []) {
    const a = arena(units, dice, { gated: true });
    for (const u of units) if (u.kind === "pilot") a.command({ type: "set_controller", actorId: a.actor, combatantId: u.id, controllerSlotId: a.player });
    const encounter = {
      isGm: false,
      dispatch: (c: EncounterCommand) => (a.asPlayer.command(c), ok(undefined)),
      dispatchGesture: (cs: EncounterCommand[]) => (cs.forEach(a.asPlayer.command), ok(undefined)),
      sendIntent: (i: EncounterIntent) => (a.asPlayer.intent(i), true),
    } as unknown as UseEncounter;
    // The GM's page, which drives the NPC.
    const gmEncounter = {
      isGm: true,
      dispatch: (c: EncounterCommand) => (a.command(c), ok(undefined)),
      dispatchGesture: (cs: EncounterCommand[]) => (cs.forEach(a.command), ok(undefined)),
      sendIntent: (i: EncounterIntent) => (a.intent(i), true),
    } as unknown as UseEncounter;
    let aim: ActionDraft | null = null;
    const modelOf = (id: string) => {
      const state = a.room.state;
      const gm = state.combatants[id]!.kind === "npc";
      return useUnitActionModel({ combatant: state.combatants[id]!, state, actorId: gm ? a.actor : a.player, isGm: gm, canControl: true, compendium, overlay, loadingOverlay: false, encounter: gm ? gmEncounter : encounter, aim, setAim: (x) => (aim = x) });
    };
    /** Choose the row labelled `label` on `screen` of `id`'s menu, as the menu's click does: the pilot's player, or the GM for an NPC. */
    const choose = (id: string, screen: CommandMenuScreenId, label: string) => {
      const model = modelOf(id);
      const r = row(commandMenuTree({ model, combatant: a.room.state.combatants[id]!, state: a.room.state }), screen, label);
      const effect = commandMenuRowEffect({ row: r, screen, model, unitId: id, setAim: (x) => (aim = x) });
      if (effect.kind === "none") throw new Error(`"${label}" does nothing`);
      effect.run();
      return effect.kind;
    };
    const nextRound = () => a.command({ type: "set_activation", actorId: a.actor, activation: freshActivation("pc") });
    return { ...a, modelOf, choose, nextRound, aim: () => aim };
  }
  const acting = (state: EncounterState) => (state.activation.turn.phase === "acting" ? state.activation.turn : undefined);

  test("Boost leads with the activation and adds its move", () => {
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [4, 0], "npc")]);
    expect(m.choose("gren", "maneuver", "Boost")).toBe("fire");
    expect(acting(m.room.state)?.actor).toBe("gren");
    expect(acting(m.room.state)?.budget.actions).toBe(1);
  });

  test("a Fight weapon arms the aim the board fires, booked as fight; Reload names the unloaded weapon", () => {
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [2, 0], "npc")], [20]);
    expect(m.choose("gren", "skirmish", "Heavy Signature")).toBe("target");
    const aim = m.aim();
    if (aim?.mode !== "skirmish") throw new Error("no skirmish aim");
    // The board's `fireAt` sends it from the player's socket.
    m.asPlayer.intent({ ...directAttackIntent(m.room.state, aim, "foe"), choices: { "damage_type:pg_heavy_signature": "kinetic" } });
    expect(acting(m.room.state)?.budget.actionUses?.["fight"]).toBe(1);
    m.command({ type: "end_turn", actorId: m.actor, combatantId: "gren" });
    m.nextRound();
    expect(m.choose("gren", "attack", "Reload")).toBe("fire");
    expect(acting(m.room.state)?.actor).toBe("gren");
    expect(m.room.state.combatants["gren"]!.current.resources?.["loaded:pilotgear:1"]).toBeUndefined();
  });

  test("Reload names its weapon: the second of two Loading weapons, when the first is loaded", () => {
    const m = menu([pilot("twin", ["pg_heavy_signature", "pg_heavy_signature"], [0, 0]), mech("foe", [2, 0], "npc")], [20]);
    m.asPlayer.intent({ type: "request_attack", attacker: "twin", target: { kind: "unit", id: "foe" }, weapon: "pilotgear:1", accuracy: 0, choices: { "damage_type:pg_heavy_signature": "kinetic" } });
    expect(m.room.state.combatants["twin"]!.current.resources?.["loaded:pilotgear:1"]).toBe(0);
    m.command({ type: "end_turn", actorId: m.actor, combatantId: "twin" });
    m.nextRound();
    expect(m.choose("twin", "attack", "Reload")).toBe("fire");
    expect(acting(m.room.state)?.actor).toBe("twin");
    expect(m.room.state.combatants["twin"]!.current.resources?.["loaded:pilotgear:1"]).toBeUndefined();
  });

  test("Detect Mines and Disarm Mine: the room takes both from a pilot", async () => {
    const mine = { ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 })), pos: squareCell(1, 0) };
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mine, mech("foe", [6, 6], "npc")], [20, 20]);
    expect(m.choose("gren", "maneuver", "Detect Mines")).toBe("fire");
    await m.settle();
    expect(acting(m.room.state)?.budget.actions).toBe(1);
    expect(m.choose("gren", "maneuver", "Disarm Mine")).toBe("chooser");
    m.modelOf("gren").fireDisarmMine("mine1");
    await m.settle();
    expect(acting(m.room.state)?.budget.actions).toBe(0);
    expect(m.room.state.combatants["mine1"]?.pos ?? null).toBeNull();
  });

  test("Mount climbs into its own Unpiloted mech from the chooser card", () => {
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("bus", [1, 0], "pc")]);
    m.command({ type: "apply_status", actorId: m.actor, combatantId: "bus", status: UNPILOTED_STATUS, partner: "gren" });
    expect(m.choose("gren", "system", "Mount")).toBe("chooser");
    expect(m.aim()).toEqual({ attackerId: "gren", mode: "mount" });
    m.modelOf("gren").fireMount("bus");
    expect(m.room.state.combatants["gren"]).toBeUndefined();
    expect(m.room.state.combatants["bus"]!.statuses.map((x) => x.name)).not.toContain(UNPILOTED_STATUS);
  });

  test("Jockey from the chooser card, Damage the next turn (4 kinetic), and the carrier's Shake Off", () => {
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [1, 0], "npc")], [20, 1, 20, 1]);
    expect(m.choose("gren", "attack", "Jockey")).toBe("chooser");
    m.modelOf("gren").fireJockey("foe");
    expect(m.room.state.combatants["gren"]!.statuses.map((x) => x.name)).toContain(JOCKEYING_STATUS);
    expect(acting(m.room.state)?.actor).toBe("gren");
    m.command({ type: "end_turn", actorId: m.actor, combatantId: "gren" });
    m.nextRound();
    const hp = m.room.state.combatants["foe"]!.current.hp;
    expect(m.choose("gren", "root", JOCKEY_ROW_LABEL.jockey_damage)).toBe("fire");
    expect(m.room.state.combatants["foe"]!.current.hp).toBe(hp - 4);
    m.command({ type: "end_turn", actorId: m.actor, combatantId: "gren" });
    m.command({ type: "set_activation", actorId: m.actor, activation: freshActivation("npc") });
    m.command({ type: "activate_unit", actorId: m.actor, combatantId: "foe" });
    expect(m.choose("foe", "root", JOCKEY_ROW_LABEL.shake_off)).toBe("fire");
    expect(m.room.state.combatants["foe"]!.statuses.map((x) => x.name)).not.toContain(JOCKEYED_STATUS);
  });

  test("Drop clears a pilot's hold; Release arms the release aim", () => {
    const m = menu([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [2, 0], "npc")]);
    m.command({ type: "activate_unit", actorId: m.actor, combatantId: "gren" });
    m.command({ type: "prepare", actorId: m.actor, combatantId: "gren", held: { readiedActionId: "skirmish", weapon: LIGHT, triggerText: "an enemy moves adjacent" } });
    expect(m.choose("gren", "root", HOLD_ROW_LABEL.release)).toBe("target");
    expect(m.aim()).toEqual({ attackerId: "gren", mode: "release" });
    expect(m.choose("gren", "root", HOLD_ROW_LABEL.drop_prepare)).toBe("fire");
    expect(heldAction(m.room.state.activation, "gren")).toBeNull();
  });
});

describe("a pilot's Fight commit (2.3)", () => {
  test("is spent once the fight count moves, though the Sidearm row stays live", () => {
    const { room, actor, command, fight } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("foe", [2, 0], "npc")], [20]);
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const model = unitActionData({ combatant: room.state.combatants["gren"]!, state: room.state, actorId: actor, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false });
    const commit = { action: "skirmish" as const, mounts: [LIGHT], ledger: { key: "fight", at: 0 } };
    const uses = () => (room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget.actionUses : undefined);
    expect(fireCommitSpent({ commit, model, actionUses: uses() })).toBe(false);
    fight("gren", LIGHT);
    const after = unitActionData({ combatant: room.state.combatants["gren"]!, state: room.state, actorId: actor, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false });
    expect(after.views.find((v) => v.id === "fight")?.usedUp).toBe(false);
    expect(fireCommitSpent({ commit, model: after, actionUses: uses() })).toBe(true);
  });
});

describe("hover previews for pilot rows (2.4)", () => {
  test("a Fight weapon previews its own reach; Mount, Jockey and Ride their adjacency; Frag Grenade its throw", () => {
    const { room, actor, command } = arena([pilot("gren", GRENADIER_GEAR, [0, 0]), mech("bus", [1, 0], "pc"), mech("foe", [0, 1], "npc")]);
    command({ type: "apply_status", actorId: actor, combatantId: "bus", status: UNPILOTED_STATUS, partner: "gren" });
    command({ type: "activate_unit", actorId: actor, combatantId: "gren" });
    const state = room.state;
    const gren = state.combatants["gren"]!;
    const full = useUnitActionModel({ combatant: gren, state, actorId: actor, isGm: false, canControl: true, compendium, overlay, loadingOverlay: false, encounter: {} as UseEncounter, aim: null, setAim: () => {} });
    const tree = commandMenuTree({ model: full, combatant: gren, state });
    const preview = (screen: CommandMenuScreenId, label: string) => commandMenuPreviewAim({ row: row(tree, screen, label), screen, model: full, unitId: "gren" });

    const light = preview("skirmish", "Light Signature")!;
    const heavy = preview("skirmish", "Heavy Signature")!;
    expect(weaponRangeForAim(gren, light, 0)).toEqual([{ kind: "range", val: 3 }]);
    expect(weaponRangeForAim(gren, heavy, 0)).toEqual([{ kind: "range", val: 10 }]);
    for (const [screen, label, mode] of [["system", "Mount", "mount"], ["system", "Ride", "ride"], ["attack", "Jockey", "jockey"]] as const) {
      const aim = preview(screen, label)!;
      expect(aim).toEqual({ attackerId: "gren", mode });
      expect(meleeReachForAim(aim)).toEqual([{ kind: "threat", val: 1 }]);
      // Armed from its card, a click on the mech on the board takes it too.
      expect(aimResolvesToFire(aim, "bus")).toBe(true);
    }
    expect(preview("equipment", "Use Frag Grenade")).toMatchObject({ attackerId: "gren", mode: "activate_cell", actionId: "pg_frag_grenades:0" });
  });
});
