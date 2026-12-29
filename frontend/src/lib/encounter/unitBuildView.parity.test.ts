/**
 * The reconciliation's proof (`decisions/0206`): a roster build read through the BUILD adapters
 * ({@link mechBuildView}, {@link pilotBuildView}) and the same build spawned into a fight and read
 * through the WEAR derivations (`descriptiveStatCells` over the frozen base, {@link mechLoadout},
 * {@link pilotLoadout}) give the same stat cells and the same weapon, system, core and gear rows.
 * Live-state pills (LOADED, uses left) are WEAR's alone, so rows compare on everything else.
 *
 * The build is chosen to reach the paths a drift would hide in: a pilot at LL4 (grit, HASE), a core
 * bonus that rewrites weapon range (Neurolink) and one that adds a mount (Integrated Weapon), a
 * modded weapon, talents with ranks, and on-foot gear with a weapon, armor and a limited item.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { compute, spawnMech, spawnPilot } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { descriptiveStatCells, haseStatCells } from "./combatWindows/unitStats";
import { mechBuildView, pilotBuildView } from "./unitBuildView";
import { mechLoadout, pilotLoadout, type LoadoutGroup, type LoadoutRow } from "./unitLoadout";

const compendium = loadCoreCompendium();

const PILOT: PilotData = {
  id: "p1",
  callsign: "FIRE HORSE",
  name: "Amelia Earhart",
  level: 4,
  mechSkills: { hull: 1, agi: 2, sys: 0, eng: 3 },
  skills: { sk_act_unseen_or_unheard: 1, sk_apply_fists_to_faces: 2 },
  talents: { t_ace: 2, t_brawler: 1 },
  licenses: [],
  coreBonuses: ["cb_neurolink_targeting", "cb_integrated_weapon"],
  gear: ["pg_light_signature", "pg_assault_hardsuit", "pg_patch"],
  printedMechs: {},
  owner: "slot-1",
  mechs: [
    {
      id: "m1",
      name: "Little Red Bus",
      frameId: "mf_standard_pattern_i_everest",
      activeLoadoutIndex: 0,
      loadouts: [
        {
          id: "l1",
          name: "Fielded",
          mounts: [
            { type: "Main", slots: [{ weaponId: "mw_shotgun", modId: "wm_thermal_charge" }] },
            { type: "Flex", slots: [{ weaponId: "mw_charged_blade" }] },
            { type: "Heavy", slots: [{ weaponId: "mw_anti_materiel_rifle" }] },
          ],
          systems: ["ms_comp_con_class_assistant_unit", "ms_eva_module", "ms_type_3_projected_shield"],
        },
      ],
    },
  ],
};

function inFight(combatant: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "Parity"), { type: "add_combatant", actorId: "gm", combatant })).state;
}

/** A row as both postures must agree on it: everything but the live-state pills. */
const shape = (r: LoadoutRow) => ({ key: r.key, kind: r.kind, name: r.name, meta: r.meta, text: r.text, tags: r.chips.filter((c) => c.tone === "tag").map((c) => c.label) });
const rows = (groups: readonly LoadoutGroup[], id: string) => (groups.find((g) => g.id === id)?.rows ?? []).filter((r) => r.variant === undefined).map(shape);

describe("mech: buildView(mech) and wearView(spawnMech(mech)) agree", () => {
  const computed = compute(PILOT, compendium);
  const build = mechBuildView({ pilot: PILOT, mech: PILOT.mechs[0]!, computed: computed.mechs[0], grit: computed.pilot.grit, compendium, wear: false });
  const spawned = spawnMech({ combatantId: "m", pilotData: PILOT, mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(spawned.error);
  const c = spawned.value;
  const wear = mechLoadout({ combatant: c, state: inFight(c), compendium });

  test("the stat cells and the HASE cells", () => {
    expect(build.stats).toEqual(descriptiveStatCells(c.base, { grit: true }));
    expect(build.hase).toEqual(haseStatCells(c.base));
  });

  test("the vitals' maxima are the frozen tracks' maxima", () => {
    expect(build.vitals).toBeDefined();
    const v = build.vitals!;
    expect([v.hp.max, v.heat.max, v.structure.max, v.stress.max, v.repair.max]).toEqual([c.base.maxHp, c.base.maxHeat!, c.base.maxStructure!, c.base.maxStress!, c.base.repairCapMax!]);
  });

  test("the weapon rows, Neurolink's range included", () => {
    const weapons = rows(build.groups, "weapons").filter((r) => r.kind === "WPN");
    expect(weapons.length).toBe(3);
    expect(weapons).toEqual(rows(wear, "weapons"));
  });

  test("the system rows and the CORE · TALENTS · TRAITS rows", () => {
    expect(rows(build.groups, "systems")).toEqual(rows(wear, "systems"));
    const core = rows(build.groups, "core");
    expect(core.map((r) => r.kind)).toContain("TAL");
    expect(core).toEqual(rows(wear, "core"));
  });

  test("BUILD adds what the frozen base drops: the mod, the locked or empty slots, the bonus mount", () => {
    const all = build.groups.find((g) => g.id === "weapons")!.rows;
    expect(all.filter((r) => r.variant === "sub").map((r) => r.kind)).toEqual(["MOD"]);
    expect(all.some((r) => r.variant === "empty" || r.variant === "locked")).toBe(true);
    expect(all.some((r) => r.section === "INTEGRATED WEAPON MOUNT")).toBe(true);
  });
});

describe("pilot: buildView(pilot) and wearView(spawnPilot(pilot)) agree", () => {
  const computed = compute(PILOT, compendium);
  const build = pilotBuildView({ pilot: PILOT, computed: computed.pilot, compendium, wear: false });
  const spawned = spawnPilot({ combatantId: "p", pilotData: PILOT, compendium });
  if (!spawned.ok) throw new Error(spawned.error);
  const c = spawned.value;
  const wear = pilotLoadout({ combatant: c, state: inFight(c), compendium, gearIds: PILOT.gear });

  test("the stat cells and the HP max", () => {
    expect(build.stats).toEqual(descriptiveStatCells(c.base, { grit: true }));
    expect(build.hp?.max).toBe(c.base.maxHp);
  });

  test("the weapon, armor and gear rows", () => {
    for (const id of ["weapons", "armor", "gear"]) {
      expect(rows(build.loadout, id).length).toBeGreaterThan(0);
      expect(rows(build.loadout, id)).toEqual(rows(wear, id));
    }
  });
});

describe("an Engineer's prototype weapon: build and spawn read the same Full Repair settings (`ll1-features` 8.6)", () => {
  const ENGINEER: PilotData = {
    ...PILOT,
    talents: { t_engineer: 2 },
    coreBonuses: [],
    mechs: [{ ...PILOT.mechs[0]!, loadouts: [{ id: "l1", name: "Fielded", mounts: [], systems: [] }], prototype: { revisions: ["computer", "shielding"], limitedUses: 7 } }],
  };
  const computed = compute(ENGINEER, compendium);
  const build = mechBuildView({ pilot: ENGINEER, mech: ENGINEER.mechs[0]!, computed: computed.mechs[0], grit: computed.pilot.grit, compendium, wear: false });
  const spawned = spawnMech({ combatantId: "m", pilotData: ENGINEER, mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(spawned.error);
  const c = spawned.value;
  const wear = mechLoadout({ combatant: c, state: inFight(c), compendium });

  test("the prototype weapon row is the same in both, and carries the settings", () => {
    const proto = (g: readonly LoadoutGroup[]) => rows(g, "weapons").filter((r) => r.name === "Prototype Weapon II");
    expect(proto(build.groups)).toHaveLength(1);
    expect(proto(build.groups)[0]!.tags).toEqual(expect.arrayContaining(["SMART", "SHIELDING · +2 HEAT"]));
    expect(proto(build.groups)).toEqual(proto(wear));
    // The Limited roll is a live pill, WEAR's alone: the fight starts with all 7.
    expect(wear.find((g) => g.id === "weapons")!.rows.find((r) => r.name === "Prototype Weapon II")!.chips.map((ch) => ch.label)).toContain("7 OF 7 LEFT");
  });
});
