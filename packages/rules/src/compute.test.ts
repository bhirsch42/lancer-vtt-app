import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, parsePack } from "@lancer-vtt/compendium";
import type { MechData, PilotData } from "@lancer-vtt/domain";
import { compute, getGrit } from "./compute";

// One shared compendium (core book) for the whole suite.
const compendium = loadCoreCompendium();

const EVEREST = "mf_standard_pattern_i_everest";
const GANDIVA = "mw_gandiva_missiles"; // Heavy mount, sp: 1

/**
 * Hand-built fixture: a level-2 pilot (grit = 1) with HASE hull 2 / agi 1 /
 * sys 1 / eng 2, flying an Everest with Gandiva Missiles (sp 1) in the Heavy
 * mount. Stats hand-computed from the spec Appendix against the Everest's base
 * stats (size 1, hp 10, evasion 8, edef 8, heatcap 6, repcap 5, sensor 10,
 * tech 0, save 10, speed 4, sp 6).
 */
function fixturePilot(): PilotData {
  const mech: MechData = {
    id: "m1",
    name: "Test Mech",
    frameId: EVEREST,
    activeLoadoutIndex: 0,
    loadouts: [
      {
        id: "l1",
        name: "Default",
        mounts: [
          { type: "Main", slots: [{ weaponId: null }] },
          { type: "Flex", slots: [{ weaponId: null }, { weaponId: null }] },
          { type: "Heavy", slots: [{ weaponId: GANDIVA }] },
        ],
      },
    ],
  };
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [mech],
    owner: "actor-1",
  };
}

describe("getGrit", () => {
  test("ceil(level/2)", () => {
    expect(getGrit(0)).toBe(0);
    expect(getGrit(1)).toBe(1);
    expect(getGrit(2)).toBe(1);
    expect(getGrit(5)).toBe(3);
    expect(getGrit(12)).toBe(6);
  });
});

describe("compute — Everest fixture (level 2, HASE 2/1/1/2, Gandiva in Heavy)", () => {
  const { pilot, mechs } = compute(fixturePilot(), compendium);

  test("pilot grit", () => {
    expect(pilot.grit).toBe(1);
  });

  test("one computed mech resolved", () => {
    expect(mechs).toHaveLength(1);
    expect(pilot.mechs).toHaveLength(1);
  });

  const stats = mechs[0]!.stats;

  test("HP = frame.hp(10) + grit(1) + hull*2(4) = 15", () => {
    expect(stats.hp).toBe(15);
  });
  test("evasion = 8 + agi(1) = 9", () => {
    expect(stats.evasion).toBe(9);
  });
  test("edef = 8 + sys(1) = 9", () => {
    expect(stats.edef).toBe(9);
  });
  test("speed = 4 + floor(agi/2 = 0) = 4", () => {
    expect(stats.speed).toBe(4);
  });
  test("heatcap = 6 + eng(2) = 8", () => {
    expect(stats.heatcap).toBe(8);
  });
  test("repcap = 5 + floor(hull/2 = 1) = 6", () => {
    expect(stats.repcap).toBe(6);
  });
  test("save = 10 + grit(1) = 11", () => {
    expect(stats.save).toBe(11);
  });
  test("sensorRange = 10", () => {
    expect(stats.sensorRange).toBe(10);
  });
  test("techAttack = 0 + sys(1) = 1", () => {
    expect(stats.techAttack).toBe(1);
  });
  test("spMax = 6 + grit(1) + floor(sys/2 = 0) = 7", () => {
    expect(stats.spMax).toBe(7);
  });
  test("spUsed = Gandiva sp(1) = 1", () => {
    expect(stats.spUsed).toBe(1);
  });
  test("size = 1", () => {
    expect(stats.size).toBe(1);
  });
  test("limitedBonus = floor(eng/2 = 1) = 1", () => {
    expect(stats.limitedBonus).toBe(1);
  });
});

describe("compute — equipped systems contribute to spUsed (mech-systems-mods Phase 2)", () => {
  const SYS_SP4 = "ms_deep_well_heat_sink"; // sp 4

  /** The Everest fixture, plus an SP-4 system equipped on the active loadout. */
  function withSystem(): PilotData {
    const p = fixturePilot();
    const mech = p.mechs[0]!;
    const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
    return {
      ...p,
      mechs: [{ ...mech, loadouts: [{ ...loadout, systems: [SYS_SP4] }] }],
    };
  }

  test("spUsed = Gandiva weapon sp(1) + system sp(4) = 5", () => {
    const { mechs } = compute(withSystem(), compendium);
    expect(mechs[0]!.stats.spUsed).toBe(5);
  });

  test("a loadout with no `systems` key forward-loads (spUsed unaffected, no throw)", () => {
    const { mechs } = compute(fixturePilot(), compendium);
    expect(mechs[0]!.stats.spUsed).toBe(1); // weapon only; systems absent ⇒ []
  });
});

describe("compute — equipped system bonuses flow into the computed block (mech-systems-mods Phase 4)", () => {
  // Real core proof: ms_personalizations (sp 1) carries bonus { id: "hp", val: 2 }.
  // `hp` IS a computed stat, so the system's bonus visibly flows through compute.ts.
  const SYS_HP2 = "ms_personalizations";

  /** The Everest fixture, plus the hp+2 system equipped on the active loadout. */
  function withHpSystem(): PilotData {
    const p = fixturePilot();
    const mech = p.mechs[0]!;
    const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
    return {
      ...p,
      mechs: [{ ...mech, loadouts: [{ ...loadout, systems: [SYS_HP2] }] }],
    };
  }

  test("HP = base 15 + system hp bonus(2) = 17", () => {
    const { mechs } = compute(withHpSystem(), compendium);
    expect(mechs[0]!.stats.hp).toBe(17);
  });

  test("the same system's sp(1) is also charged in spUsed (Gandiva 1 + system 1 = 2)", () => {
    const { mechs } = compute(withHpSystem(), compendium);
    expect(mechs[0]!.stats.spUsed).toBe(2);
  });

  test("without the system, HP stays at the base 15 (the bonus is the cause)", () => {
    const { mechs } = compute(fixturePilot(), compendium);
    expect(mechs[0]!.stats.hp).toBe(15);
  });
});

describe("compute — taken core-bonus bonuses flow into the computed block (core-bonuses Phase 2)", () => {
  // Real core proof, no synthetic fixture: cb_reinforced_frame (IPS-N) carries
  // bonus { id: "hp", val: 5 }. `hp` IS a computed stat, so the taken core
  // bonus visibly flows through compute.ts's collectPilotBonuses (pilot-scoped:
  // it applies to whatever mech the pilot is flying). The budget + per-mfr prereq
  // are enforced upstream at set_core_bonus time, never here — compute derives
  // over whatever the raw pilot holds, so the test just lists the id.
  const CB_HP5 = "cb_reinforced_frame";

  function withCoreBonus(): PilotData {
    return { ...fixturePilot(), coreBonuses: [CB_HP5] };
  }

  test("HP = base 15 + core-bonus hp(5) = 20", () => {
    const { mechs } = compute(withCoreBonus(), compendium);
    expect(mechs[0]!.stats.hp).toBe(20);
  });

  test("without the core bonus, HP stays at the base 15 (the bonus is the cause)", () => {
    const { mechs } = compute(fixturePilot(), compendium);
    expect(mechs[0]!.stats.hp).toBe(15);
  });

  test("a core bonus applies pilot-wide — to every mech the pilot flies", () => {
    const p = withCoreBonus();
    const second: MechData = { ...p.mechs[0]!, id: "m2", name: "Second Mech" };
    const { mechs } = compute({ ...p, mechs: [p.mechs[0]!, second] }, compendium);
    expect(mechs).toHaveLength(2);
    expect(mechs[0]!.stats.hp).toBe(20);
    expect(mechs[1]!.stats.hp).toBe(20);
  });

  test("a +heatcap core bonus (cb_superior_by_design) lands on heatcap too", () => {
    // heatcap base = 6 + eng(2) = 8; cb_superior_by_design carries heatcap +2
    // (alongside an `immunity` choice id that's collected-but-deferred).
    const { mechs } = compute(
      { ...fixturePilot(), coreBonuses: ["cb_superior_by_design"] },
      compendium,
    );
    expect(mechs[0]!.stats.heatcap).toBe(10);
  });
});

describe("compute — HASE scaling sanity (level 6, HASE 4/2/3/4)", () => {
  test("higher HASE moves the derived stats", () => {
    const p = fixturePilot();
    p.level = 6; // grit = 3
    p.mechSkills = { hull: 4, agi: 2, sys: 3, eng: 4 };
    const { pilot, mechs } = compute(p, compendium);
    expect(pilot.grit).toBe(3);
    const s = mechs[0]!.stats;
    expect(s.hp).toBe(10 + 3 + 4 * 2); // 21
    expect(s.evasion).toBe(8 + 2); // 10
    expect(s.edef).toBe(8 + 3); // 11
    expect(s.speed).toBe(4 + Math.floor(2 / 2)); // 5
    expect(s.heatcap).toBe(6 + 4); // 10
    expect(s.repcap).toBe(5 + Math.floor(4 / 2)); // 7
    expect(s.save).toBe(10 + 3); // 13
    expect(s.spMax).toBe(6 + 3 + Math.floor(3 / 2)); // 10
    expect(s.limitedBonus).toBe(Math.floor(4 / 2)); // 2
  });
});

describe("compute — partial / unresolved mechs", () => {
  test("a mech with no frame is omitted", () => {
    const p = fixturePilot();
    p.mechs[0]!.frameId = null;
    const { mechs } = compute(p, compendium);
    expect(mechs).toHaveLength(0);
  });

  test("a mech with an unknown frame id is omitted", () => {
    const p = fixturePilot();
    p.mechs[0]!.frameId = "mf_does_not_exist";
    const { mechs } = compute(p, compendium);
    expect(mechs).toHaveLength(0);
  });

  test("empty loadout: spUsed is 0, stats still compute", () => {
    const p = fixturePilot();
    p.mechs[0]!.loadouts[0]!.mounts = [];
    const { mechs } = compute(p, compendium);
    expect(mechs[0]!.stats.spUsed).toBe(0);
    expect(mechs[0]!.stats.hp).toBe(15);
  });
});

/**
 * A synthetic pack with two `core_bonus` fixtures carrying `pilot_*` bonuses —
 * no core content carries any (only the 5 pilot-gear armor items do), so this
 * is the seam that proves `computePilotStats` feeds `collectPilotBonuses`'
 * output (talent ranks + core bonuses), not just gear.
 * `cb_test_pilot_hp` is additive-only (proves feed-both in isolation);
 * `cb_test_pilot_evasion_add` is additive on an id armor also sets via
 * `replace` (proves replace+additive stacking on one id when combined with
 * gear, per `bonus.ts`'s overwrite > replace > additive precedence).
 */
const PILOT_BONUS_FIXTURE_PACK = parsePack({
  manifest: { name: "pilot-combat-stats-test-fixtures", author: "test", version: "1.0.0" },
  items: {
    core_bonus: [
      { id: "cb_test_pilot_hp", name: "Test HP Bonus", bonuses: [{ id: "pilot_hp", val: 5 }] },
      {
        id: "cb_test_pilot_evasion_add",
        name: "Test Evasion Additive Bonus",
        bonuses: [{ id: "pilot_evasion", val: 3 }],
      },
    ],
  },
});
const compendiumWithFixtures = loadCoreCompendium([PILOT_BONUS_FIXTURE_PACK]);

describe("compute — on-foot pilot combat stats (ComputedPilot.combat, pilot-combat-stats Phase 1)", () => {
  test("bare pilot (no gear/talents/core-bonuses) = rules.json bases + grit-on-HP-only", () => {
    // fixturePilot() is level 2 → grit 1.
    const { pilot } = compute(fixturePilot(), compendium);
    expect(pilot.combat).toEqual({
      size: 0.5,
      hp: 7, // 6 + grit(1)
      armor: 0,
      evasion: 10,
      edef: 10,
      speed: 4,
      sensorRange: 5,
      save: 11, // 10 + grit(1)
      attackBonus: 1, // == grit, not grit-added
      techAttack: 1, // == grit, not grit-added
    });
  });

  test("Light Hardsuit: HP+3, evasion/edef/speed all replace to 10/10/4 (NOT additive to 20)", () => {
    const p = { ...fixturePilot(), gear: ["pg_light_hardsuit"] };
    const { pilot } = compute(p, compendium);
    expect(pilot.combat.hp).toBe(10); // 6 + grit(1) + 3
    expect(pilot.combat.armor).toBe(0); // Light Hardsuit carries no pilot_armor
    // The gotcha this pins: pilot_evasion:10 replace on a base of 10 yields 10,
    // never a naive-sum 20.
    expect(pilot.combat.evasion).toBe(10);
    expect(pilot.combat.edef).toBe(10);
    expect(pilot.combat.speed).toBe(4);
  });

  test("Assault Hardsuit: armor 1 (exercises pilot_armor, base 0)", () => {
    const p = { ...fixturePilot(), gear: ["pg_assault_hardsuit"] };
    const { pilot } = compute(p, compendium);
    expect(pilot.combat.armor).toBe(1);
    expect(pilot.combat.hp).toBe(10); // 6 + grit(1) + 3
    expect(pilot.combat.evasion).toBe(8);
    expect(pilot.combat.edef).toBe(8);
    expect(pilot.combat.speed).toBe(4);
  });

  test("Heavy Hardsuit: armor 2 (exercises pilot_armor)", () => {
    const p = { ...fixturePilot(), gear: ["pg_heavy_hardsuit"] };
    const { pilot } = compute(p, compendium);
    expect(pilot.combat.armor).toBe(2);
    expect(pilot.combat.hp).toBe(10);
    expect(pilot.combat.evasion).toBe(6);
    expect(pilot.combat.edef).toBe(8);
    expect(pilot.combat.speed).toBe(3);
  });

  test("an unresolvable gear id is skipped (no throw, stats stay at bare bases)", () => {
    const p = { ...fixturePilot(), gear: ["pg_does_not_exist"] };
    const { pilot } = compute(p, compendium);
    expect(pilot.combat.hp).toBe(7);
    expect(pilot.combat.armor).toBe(0);
  });

  test("replace + additive stacking on one id: Mobility Hardsuit's evasion-replace(10) + a synthetic additive core-bonus(+3) = 13, never the naive sum 23", () => {
    const p = {
      ...fixturePilot(),
      gear: ["pg_mobility_hardsuit"], // pilot_evasion: 10, replace
      coreBonuses: ["cb_test_pilot_evasion_add"], // pilot_evasion: +3, additive
    };
    const { pilot } = compute(p, compendiumWithFixtures);
    expect(pilot.combat.evasion).toBe(13);
    // edef/speed on the same item are untouched by the additive-evasion bonus.
    expect(pilot.combat.edef).toBe(10);
    expect(pilot.combat.speed).toBe(5);
  });

  test("feed-both: a synthetic core-bonus's pilot_hp bonus flows with NO gear equipped", () => {
    const p = { ...fixturePilot(), coreBonuses: ["cb_test_pilot_hp"] };
    const { pilot } = compute(p, compendiumWithFixtures);
    expect(pilot.combat.hp).toBe(12); // 6 + grit(1) + core-bonus(5)
    expect(pilot.combat.armor).toBe(0);
    expect(pilot.combat.evasion).toBe(10);
  });

  test("without the synthetic core bonus, HP stays at the bare base (the bonus is the cause)", () => {
    const { pilot } = compute(fixturePilot(), compendiumWithFixtures);
    expect(pilot.combat.hp).toBe(7);
  });

  test("grit scales HP and save only — evasion/edef/speed/sensors don't move with level", () => {
    const p = fixturePilot();
    p.level = 6; // grit = 3
    const { pilot } = compute(p, compendium);
    expect(pilot.grit).toBe(3);
    expect(pilot.combat.hp).toBe(9); // 6 + grit(3)
    expect(pilot.combat.evasion).toBe(10);
    expect(pilot.combat.edef).toBe(10);
    expect(pilot.combat.speed).toBe(4);
    expect(pilot.combat.save).toBe(13); // 10 + grit(3)
    expect(pilot.combat.sensorRange).toBe(5);
    expect(pilot.combat.attackBonus).toBe(3);
    expect(pilot.combat.techAttack).toBe(3);
  });

  test("D9.1: pilot save target is 10 + grit, RAW p.74 (grit-reaches-save-rolls)", () => {
    const bare = fixturePilot(); // level 2, grit 1
    expect(compute(bare, compendium).pilot.combat.save).toBe(11);

    const higherLevel = { ...fixturePilot(), level: 8 }; // grit = 4
    expect(compute(higherLevel, compendium).pilot.combat.save).toBe(14);

    const level0 = { ...fixturePilot(), level: 0 }; // grit = 0
    expect(compute(level0, compendium).pilot.combat.save).toBe(10);
  });
});

describe("computeMech — structureRepairCost (ll0-dsl-primitives-2 Phase G.2, everest_replaceable_parts)", () => {
  test("Everest (carries the 'Replaceable parts' trait's cheap_struct bonus): structureRepairCost is 1, not the flat default 2", () => {
    const { mechs } = compute(fixturePilot(), compendium);
    expect(mechs[0]!.stats.structureRepairCost).toBe(1);
  });

  test("control — a non-Everest frame with no cheap_struct bonus: structureRepairCost stays the RAW default 2", () => {
    const p = fixturePilot();
    p.mechs[0]!.frameId = "mf_blackbeard"; // IPS-N frame, no trait bonuses relevant here
    const { mechs } = compute(p, compendium);
    expect(mechs[0]!.stats.structureRepairCost).toBe(2);
  });
});
