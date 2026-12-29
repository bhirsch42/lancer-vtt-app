/**
 * The unit sheet's loadout model (`unit-sheet-redesign` 4.5) on real spawns: an Everest built
 * through the real `spawnMech` (the command-menu fixtures' Little Red Bus, with a talent), an Elite
 * Cataphract and an Ace through the real `spawnNpc` off the v3 NPC pack. Every state pill is read
 * back through the same ledgers the menu reads, so each case sets the ledger, not the pill.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { destroyedItemResourceKey, loadedResourceKey, weaponInstanceKey, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { spawnMech, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { LITTLE_RED_BUS, activatedGrenadier, overlay, placed } from "./commandMenuFixtures";
import { featureChips, mechLoadout, npcLoadout, pilotLoadout, type LoadoutGroup, type LoadoutRow } from "./unitLoadout";

const REPO = join(import.meta.dir, "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = loadCoreCompendium([v3]);

function group(groups: readonly LoadoutGroup[], id: string): LoadoutGroup {
  const g = groups.find((x) => x.id === id);
  if (!g) throw new Error(`no ${id} group: ${groups.map((x) => x.id).join(", ")}`);
  return g;
}

function row(rows: readonly LoadoutRow[], name: string): LoadoutRow {
  const r = rows.find((x) => x.name === name);
  if (!r) throw new Error(`no "${name}" row: ${rows.map((x) => x.name).join(", ")}`);
  return r;
}

const pills = (r: LoadoutRow) => r.chips.filter((c) => c.tone !== "tag").map((c) => c.label);
const tags = (r: LoadoutRow) => r.chips.filter((c) => c.tone === "tag").map((c) => c.label);

function withResources(state: EncounterState, id: string, resources: Record<string, number>): Combatant {
  const c = state.combatants[id]!;
  return { ...c, current: { ...c.current, resources: { ...c.current.resources, ...resources } } };
}

describe("mechLoadout: an Everest (Little Red Bus)", () => {
  const state = placed(LITTLE_RED_BUS);
  const mech = state.combatants["m"]!;
  const amr = mech.base.weapons!.find((w) => w.id === "mw_anti_materiel_rifle")!;

  test("groups in order: WEAPONS in mount order, SYSTEMS, then CORE · TALENTS · TRAITS", () => {
    const groups = mechLoadout({ combatant: mech, state, compendium });
    expect(groups.map((g) => g.title)).toEqual(["WEAPONS", "SYSTEMS", "CORE · TALENTS · TRAITS"]);
    expect(group(groups, "weapons").rows.map((r) => r.name)).toEqual(["Shotgun", "Charged Blade", "Anti-Materiel Rifle"]);
    expect(group(groups, "systems").rows.map((r) => r.name)).toEqual(["COMP/CON-Class Assistant Unit", "EVA Module", "Type-3 Projected Shield", "Custom Paint Job"]);
    const core = group(groups, "core").rows;
    expect(core.map((r) => r.kind)).toEqual(["CORE", "TRT", "TRT"]);
    expect(core[0]!.name).toBe("Hyperspec Fuel Injector");
    expect(core[0]!.meta).toBe("POWER UP");
    // The core's one use a scene, off `featureState` on the core activation's frozen affordance.
    expect(pills(core[0]!)).toEqual(["1 OF 1 LEFT"]);
    expect(core.slice(1).map((r) => r.name)).toEqual(["Initiative", "Replaceable parts"]);
  });

  test("the AMR's row: range and damage, its tags, LOADED, and its tag rules as the rule text", () => {
    const r = row(group(mechLoadout({ combatant: mech, state, compendium }), "weapons").rows, "Anti-Materiel Rifle");
    expect(r.meta).toBe("Range 20 · 2d6 KIN");
    expect(tags(r)).toEqual(["HEAVY RIFLE", "ACCURATE", "AP", "LOADING", "ORDNANCE"]);
    expect(pills(r)).toEqual(["LOADED"]);
    expect(r.text).toContain("<b>LOADING</b>");
  });

  test("after firing, the AMR reads UNLOADED (the menu's own verdict)", () => {
    const fired = withResources(state, "m", { [loadedResourceKey(weaponInstanceKey(amr))]: 0 });
    const r = row(group(mechLoadout({ combatant: fired, state, compendium }), "weapons").rows, "Anti-Materiel Rifle");
    expect(pills(r)).toEqual(["UNLOADED"]);
  });

  test("a destroyed weapon and a destroyed system read DESTROYED, and nothing else", () => {
    const shield = mech.base.equippedSystems!.find((s) => s.id === "ms_type_3_projected_shield")!;
    const wrecked = withResources(state, "m", { [destroyedItemResourceKey(weaponInstanceKey(amr))]: 1, [destroyedItemResourceKey(shield.instanceId)]: 1 });
    const groups = mechLoadout({ combatant: wrecked, state, compendium });
    const amrRow = row(group(groups, "weapons").rows, "Anti-Materiel Rifle");
    expect(pills(amrRow)).toEqual(["DESTROYED"]);
    expect(amrRow.destroyed).toBe(true);
    expect(pills(row(group(groups, "systems").rows, "Type-3 Projected Shield"))).toEqual(["DESTROYED"]);
  });

  test("talents come off the frozen pilot effect ids, one row per talent at its rank, with each rank's text", () => {
    const pilot = { id: "p1", callsign: "BUS", name: "Pilot", level: 2, mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 }, skills: {}, talents: { t_ace: 2 }, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, mechs: [{ id: "m1", name: "Bus", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Fielded", mounts: [], systems: [] }] }], owner: "p" } as unknown as PilotData;
    const r = spawnMech({ combatantId: "t", pilotData: pilot, mechIdx: 0, compendium });
    if (!r.ok) throw new Error(r.error);
    const core = group(mechLoadout({ combatant: r.value, state, compendium }), "core").rows;
    const ace = row(core, "Ace II");
    expect(ace.kind).toBe("TAL");
    const talent = compendium.getById("talent", "t_ace")!;
    expect(ace.text).toContain(talent.ranks[1]!.name.toUpperCase());
    expect(ace.text).not.toContain(talent.ranks[2]!.name.toUpperCase());
  });
});

function spawnClass(classId: string, args: { optional?: string[]; elite?: boolean } = {}): Combatant {
  const npcClass = compendium.getById("npc_class", classId) as NpcClassBlock | undefined;
  if (!npcClass) throw new Error(`${classId} not in the fixture`);
  const r = spawnNpc({ combatantId: "n", npcClass, tier: 1, compendium, optionalFeatureIds: args.optional ?? [], ...(args.elite ? { templateIds: ["npct_elite"] } : {}) });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("npcLoadout", () => {
  const state = placed(LITTLE_RED_BUS);
  const load = (c: Combatant) => npcLoadout({ combatant: c, state, compendium, overlay, loadingOverlay: false });

  test("an Elite Cataphract: weapons first, then its features; Charge is RECHARGE 5+ and CHARGED, then DISCHARGED", () => {
    const cat = spawnClass("npcc_cataphract", { optional: ["npcf_charge_cataphract"], elite: true });
    const fresh = load(cat);
    expect(fresh.groups[0]!.title).toBe("WEAPONS");
    expect(fresh.groups[0]!.rows.map((r) => r.name)).toContain("Ram Cannon");
    const charge = row(group(fresh.groups, "features").rows, "Charge");
    expect(tags(charge)).toContain("RECHARGE 5+");
    expect(pills(charge)).toEqual(["CHARGED"]);

    const discharged: Combatant = { ...cat, current: { ...cat.current, affordanceState: { ...cat.current.affordanceState, "npcf_charge_cataphract:0": { discharged: true } } } };
    expect(pills(row(group(load(discharged).groups, "features").rows, "Charge"))).toEqual(["DISCHARGED"]);
  });

  test("the Elite template's text goes in the ABOUT row, last", () => {
    const rows = group(load(spawnClass("npcc_cataphract", { elite: true })).groups, "features").rows;
    const about = rows[rows.length - 1]!;
    expect(about.kind).toBe("ABOUT");
    expect(about.name).toContain("Elite");
    expect(about.text).toContain("<b>ELITE</b>");
  });

  test("an Ace: its destroyed SSC Flight System reads DESTROYED, and its reaction (Barrel Roll) comes apart for REACTIONS", () => {
    const ace = spawnClass("npcc_ace");
    const flight = ace.base.npcFeatures!.find((f) => f.name === "SSC Flight System")!;
    const wrecked: Combatant = { ...ace, current: { ...ace.current, resources: { ...ace.current.resources, [destroyedItemResourceKey(flight.instanceId!)]: 1 } } };
    const loadout = load(wrecked);
    const row_ = row(group(loadout.groups, "features").rows, "SSC Flight System");
    expect(pills(row_)).toEqual(["DESTROYED"]);
    expect(row_.destroyed).toBe(true);
    expect(loadout.reactions.map((r) => r.name)).toEqual(["Barrel Roll"]);
    expect(group(loadout.groups, "features").rows.some((r) => r.name === "Barrel Roll")).toBe(false);
  });
});

describe("npcLoadout: a spent clause cap shows on its trait row (event-engine-costs D12)", () => {
  const state = placed(LITTLE_RED_BUS);
  const berserker = spawnClass("npcc_berserker");
  const aggression = (c: Combatant) => row(group(npcLoadout({ combatant: c, state, compendium, overlay, loadingOverlay: false }).groups, "features").rows, "Aggression");

  test("Aggression reads 1/ROUND, and 1/ROUND · SPENT once the Berserker has taken damage this round", () => {
    expect(tags(aggression(berserker))).toContain("1/ROUND");
    expect(pills(aggression(berserker))).toEqual([]);
    const spent: Combatant = { ...berserker, current: { ...berserker.current, resources: { ...berserker.current.resources, "consume_cap:aggression": 1 } } };
    expect(pills(aggression(spent))).toEqual(["1/ROUND · SPENT"]);
  });
});

describe("npcLoadout: a deploy-only System (npc-gaps 1.2)", () => {
  const state = placed(LITTLE_RED_BUS);
  const RAZOR = "npcf_razor_swarms_hive";
  const razorRow = (o: typeof overlay) => row(group(npcLoadout({ combatant: spawnClass("npcc_hive"), state, compendium, overlay: o, loadingOverlay: false }).groups, "features").rows, "Razor Swarms");
  // Test-local overlays, so the verdict does not move when the shipped corpus does.
  const without = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== RAZOR)) as typeof overlay;
  const authored = { ...without, [RAZOR]: { id: RAZOR, effects: [{ kind: "action" as const, activation: "quick" as const, effect: [{ op: "advisory" as const, message: "x" }] }] } };

  test("Razor Swarms' row prints its deployable's rule text and its Recharge 4+ state off the frozen deploy affordance", () => {
    const r = razorRow(authored);
    expect(r.text).toContain("<b>RAZOR SWARM</b> Deploy a Blast 1 razor swarm");
    expect(tags(r)).toContain("RECHARGE 4+");
    expect(pills(r)).toEqual(["CHARGED"]);
  });

  test("the GM marker shows on the unauthored deployable and not on an authored one", () => {
    expect(razorRow(without).gmRuled).toBe(true);
    expect(razorRow(authored).gmRuled).toBe(false);
  });
});

describe("npcLoadout: the GM marker on weapons (npc-gaps 1.7)", () => {
  const state = placed(LITTLE_RED_BUS);
  const HARPOON = "npcf_harpoon_cannon_berserker";
  const berserker = spawnClass("npcc_berserker", { optional: [HARPOON, "npcf_nail_gun_berserker"] });
  const weapons = (o: typeof overlay) => group(npcLoadout({ combatant: berserker, state, compendium, overlay: o, loadingOverlay: false }).groups, "weapons").rows;
  // Test-local overlays, so the verdict does not move when the shipped corpus does.
  const without = Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== HARPOON)) as typeof overlay;
  const authored = { ...without, [HARPOON]: { id: HARPOON, effects: [{ kind: "triggered" as const, on: "attack" as const, match: { family: "attack" as const, hit: true }, effect: [{ op: "advisory" as const, message: "x" }] }] } };

  test("the Harpoon Cannon's unautomated on-hit pull marks its row; an authored entry clears it; the Chain Axe (authored crit) is unmarked", () => {
    expect(row(weapons(without), "Harpoon Cannon").gmRuled).toBe(true);
    expect(row(weapons(authored), "Harpoon Cannon").gmRuled).toBe(false);
    expect(row(weapons(authored), "Chain Axe").gmRuled).toBe(false);
  });

  test("the Nail Gun's structured on-hit rider prints its detail and marks the row", () => {
    const nail = row(weapons(Object.fromEntries(Object.entries(overlay).filter(([id]) => id !== "npcf_nail_gun_berserker")) as typeof overlay), "Nail Gun");
    expect(nail.text).toContain("<b>ON HIT</b> Target rolls an Agility save. On a failure, they are Immobilized");
    expect(nail.gmRuled).toBe(true);
  });

  test("nothing is marked while the overlay loads", () => {
    const rows = group(npcLoadout({ combatant: berserker, state, compendium, overlay: without, loadingOverlay: true }).groups, "weapons").rows;
    expect(rows.some((r) => r.gmRuled)).toBe(false);
  });
});

describe("featureChips", () => {
  test("a round cap reads 1/ROUND, and 1/ROUND · SPENT once used", () => {
    expect(featureChips({ destroyed: false, uses: { left: 1, max: 1, per: "round" }, roundRate: 1 })).toEqual([{ label: "1/ROUND", tone: "tag" }]);
    expect(featureChips({ destroyed: false, uses: { left: 0, max: 1, per: "round" }, roundRate: 1, usedThisRound: true })).toEqual([{ label: "1/ROUND · SPENT", tone: "off" }]);
  });

  test("a round rate beside a Limited pool reads both pills (decisions/0202: Drop Bomb)", () => {
    expect(featureChips({ destroyed: false, uses: { left: 2, max: 3, per: "scene" }, roundRate: 1 })).toEqual([
      { label: "1/ROUND", tone: "tag" },
      { label: "2 OF 3 LEFT", tone: "on" },
    ]);
    expect(featureChips({ destroyed: false, uses: { left: 2, max: 3, per: "scene" }, roundRate: 1, usedThisRound: true })).toEqual([
      { label: "1/ROUND · SPENT", tone: "off" },
      { label: "2 OF 3 LEFT", tone: "on" },
    ]);
  });

  test("scene uses read N OF M LEFT, off at zero", () => {
    expect(featureChips({ destroyed: false, uses: { left: 2, max: 3, per: "scene" } })).toEqual([{ label: "2 OF 3 LEFT", tone: "on" }]);
    expect(featureChips({ destroyed: false, uses: { left: 0, max: 3, per: "scene" } })).toEqual([{ label: "0 OF 3 LEFT", tone: "off" }]);
  });
});

describe("pilotLoadout: the Grenadier on foot (7.1)", () => {
  const state = activatedGrenadier();
  const pilot = state.combatants["m"]!;
  // The roster's gear list, plus a hardsuit, which the frozen base carries no trace of.
  const gearIds = ["pg_light_signature", "pg_heavy_signature", "pg_frag_grenades", "pg_patch", "pg_light_hardsuit"];
  const fragKey = pilot.base.affordances!.find((a) => a.source.kind === "granted" && a.source.itemId === "pg_frag_grenades")!.key;

  test("WEAPONS off the frozen base, then ARMOR and GEAR off the roster's gear list", () => {
    const groups = pilotLoadout({ combatant: pilot, state, compendium, gearIds });
    expect(groups.map((g) => g.title)).toEqual(["WEAPONS", "ARMOR", "GEAR"]);
    expect(group(groups, "weapons").rows.map((r) => r.name)).toEqual(["Light Signature", "Heavy Signature"]);
    expect(group(groups, "armor").rows.map((r) => [r.kind, r.name])).toEqual([["ARMOR", "Light Hardsuit"]]);
    expect(group(groups, "gear").rows.map((r) => r.name)).toEqual(["Frag Grenades", "Patch"]);
    expect(row(group(groups, "gear").rows, "Patch").text).toContain("restoring half their maximum HP");
  });

  test("a gear row's uses read featureState: Frag Grenades 2 OF 2, then 1 OF 2 after a throw; LIMITED is the pill, not a tag", () => {
    const fresh = row(group(pilotLoadout({ combatant: pilot, state, compendium, gearIds }), "gear").rows, "Frag Grenades");
    expect(pills(fresh)).toEqual(["2 OF 2 LEFT"]);
    expect(tags(fresh).some((t) => t.startsWith("LIMITED"))).toBe(false);
    const thrown: Combatant = { ...pilot, current: { ...pilot.current, affordanceState: { ...pilot.current.affordanceState, [fragKey]: { uses: 1 } } } };
    expect(pills(row(group(pilotLoadout({ combatant: thrown, state, compendium, gearIds }), "gear").rows, "Frag Grenades"))).toEqual(["1 OF 2 LEFT"]);
  });

  test("a pilot the roster no longer has shows its weapons only", () => {
    expect(pilotLoadout({ combatant: pilot, state, compendium, gearIds: [] }).map((g) => g.id)).toEqual(["weapons"]);
  });
});
