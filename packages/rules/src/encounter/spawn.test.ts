import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadCoreCompendium, loadPackFromZip, parsePack } from "@lancer-vtt/compendium";
import {
  findAffordance,
  applyEncounter,
  BIOLOGICAL_STATUS,
  CORE_POWER_POOL,
  emptyEncounter,
  hasStatus,
  isActor,
  isCharacter,
  REPAIR_CAP_RESOURCE,
  sideOf,
  weaponInstanceKey,
  type AffordanceCap,
  type AffordanceLimited,
  type Combatant,
  type CombatantBase,
  type EncounterState,
  type PilotData,
  type TableCheckStep,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { compute } from "../compute";
import { scriptedDiceSource } from "../dice";
import { gatherHandlersAt, loadOverlay } from "./effects";
import { resolveStructureDamage } from "./tables";
import { checkActivateSiteRange } from "./economy/attackGates";
import {
  applyNpcStatBonuses,
  composeNpcFeatures,
  resolveOriginFeatures,
  computeNpcOptionalBudgets,
  resolveNpcStats,
  frameEffectEntries,
  freezeFrameTraitEffectIds,
  gearDeployableMineProfile,
  resolvePilotRangeBonus,
  slugifySnake,
  spawnDrone,
  spawnMech,
  spawnMine,
  spawnMineFromGear,
  spawnNpc,
  spawnObject,
  spawnObjectGroup,
  spawnPilot,
  type NpcClassBlock,
  type NpcTemplateBlock,
} from "./spawn";
import { coreActionIdsFor } from "./coreActionCatalog";
import { enumerateActions } from "./actionRegistry";
import { checkGrantedActionLegality } from "./economy";
import { spawnDismountedPilot } from "./pilotBridge";

/**
 * The granted-class affordance **keys** a frozen base carries, in table order — the record-table
 * successor to the deleted `base.actionIds` (`affordance-table` Phase 3.1). Effect-class records
 * (frame traits, core systems) are filtered out, exactly as `actionIds` never held them, so an
 * assertion written against the old map keeps its exact meaning.
 */
function grantedKeys(base: CombatantBase): string[] {
  return (base.affordances ?? []).filter((a) => a.source.kind === "granted").map((a) => a.key);
}

/**
 * Every frozen cap a base carries, keyed by affordance key — the record-table successor to the
 * deleted `base.actionUsageCaps`. A derived VIEW for assertions only: the caps live inline on the
 * records now, and production reads them there (`findAffordance(...)?.cap`), never through a
 * reconstituted map.
 */
function frozenCaps(base: CombatantBase): Record<string, AffordanceCap> | undefined {
  const out = Object.fromEntries((base.affordances ?? []).flatMap((a) => (a.cap ? [[a.key, a.cap] as const] : [])));
  return Object.keys(out).length > 0 ? out : undefined;
}

/** {@link frozenCaps}' sibling for the other fact: every frozen Limited pool, keyed by affordance key (`decisions/0202`). */
function frozenPools(base: CombatantBase): Record<string, AffordanceLimited> | undefined {
  const out = Object.fromEntries((base.affordances ?? []).flatMap((a) => (a.limited ? [[a.key, a.limited] as const] : [])));
  return Object.keys(out).length > 0 ? out : undefined;
}

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
/** Every frame's core system activation freezes this pool: 1 Core Power, persisted until Full Repair (Core p.32, p.263). */
const CORE_POWER_LIMITED: AffordanceLimited = { max: 1, pool: CORE_POWER_POOL };

/** A level-2 pilot flying an Everest (frame resolves). */
function everestPilot(): PilotData {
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
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "actor-1",
  };
}

/** A pilot with a frameless mech (compute omits it). */
function framelessPilot(): PilotData {
  return {
    id: "p2",
    callsign: "NOFRAME",
    name: "Frameless",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [{ id: "m9", name: "Skeleton", frameId: null, activeLoadoutIndex: 0, loadouts: [] }],
    owner: null,
  };
}

describe("spawnMech (the proven spine — real computed Everest)", () => {
  test("freezes the computed mech block as the combatant base", () => {
    const pilot = everestPilot();
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    // The base must match compute()'s output exactly (the snapshot is compute()).
    const { mechs } = compute(pilot, compendium);
    const s = mechs[0]!.stats;
    expect(r.value.base.maxHp).toBe(s.hp);
    expect(r.value.base.maxHeat).toBe(s.heatcap);
    expect(r.value.base.evasion).toBe(s.evasion);
    expect(r.value.base.edef).toBe(s.edef);
    expect(r.value.base.speed).toBe(s.speed);
    expect(r.value.base.size).toBe(s.size);
    // The overloaded `save` field is GONE from a spawned mech — and, since Phase 2 step 4,
    // gone from `CombatantBase` itself, so its absence is now a TYPE guarantee rather than an
    // assertion (`decisions/0163`). The DC a mech imposes is `saveTarget`; its save ROLL BONUS
    // is the relevant HASE axis, all four of which are frozen below. The pilot/drone-only
    // `saveBonus` is deliberately NOT written, and that one still needs asserting.
    expect(r.value.base.saveBonus).toBeUndefined();
    // Armor read from the frame stats directly (compute omits it).
    expect(r.value.base.armor).toBe(compendium.getById("frame", EVEREST)!.stats.armor);
    // attackBonus = the pilot's grit (the mech's weapon to-hit bonus).
    const { pilot: cp } = compute(pilot, compendium);
    expect(r.value.base.attackBonus).toBe(cp.grit);
    // All FOUR HASE axes are frozen off `pilotData.mechSkills` — including ENGINEERING, which
    // `spawnMech` omitted until `decisions/0163`. Burn and dangerous terrain are ENGINEERING
    // saves; without this freeze the check that names ENGINEERING rolls the `+0` floor, which
    // is exactly the bug the decision records.
    expect(r.value.base.hull).toBe(pilot.mechSkills.hull);
    expect(r.value.base.agility).toBe(pilot.mechSkills.agi);
    expect(r.value.base.systems).toBe(pilot.mechSkills.sys);
    expect(r.value.base.engineering).toBe(pilot.mechSkills.eng);
    // saveTarget = the COMPUTED save target (`compute()`'s folded `frame.save + grit`, after
    // the `save` BonusId pass), not a re-derived `10 + grit` formula — see `decisions/0163`.
    // The Everest prints Save Target 10, so both readings coincide here; the Gorgon test
    // below is the one that can tell them apart.
    expect(r.value.base.saveTarget).toBe(s.save);
    expect(r.value.base.saveTarget).toBe(10 + cp.grit); // Everest-specific: printed 10.
    // sensors = the mech's frame Sensors range (the tech-attack reach).
    expect(r.value.base.sensors).toBe(s.sensorRange);
    // The raw AGILITY/SYSTEMS HASE skills frozen off the source pilot's mechSkills (the two
    // axes a RAW Search contest reads) — raw skills, not derived stats.
    expect(r.value.base.agility).toBe(pilot.mechSkills.agi);
    expect(r.value.base.systems).toBe(pilot.mechSkills.sys);
    // The raw HULL HASE skill frozen off the source pilot's mechSkills (the axis a
    // contested-HULL check reads) — a raw skill, not a derived stat.
    expect(r.value.base.hull).toBe(pilot.mechSkills.hull);
    // The consequence tracks, frozen off the frame (player mechs are 4/4; Everest is 4/4).
    const frame = compendium.getById("frame", EVEREST)!;
    expect(r.value.base.maxStructure).toBe(frame.stats.structure);
    expect(r.value.base.maxStress).toBe(frame.stats.stress);
    expect(r.value.current.structure).toBe(frame.stats.structure);
    expect(r.value.current.stress).toBe(frame.stats.stress);
    // The Repair Cap *max* is frozen on the base from the computed `repcap` (so the combat
    // inspector reads "remaining / max" off the bound combatant); the *remaining* seeds `current`.
    expect(r.value.base.repairCapMax).toBe(s.repcap);
    expect(r.value.current.resources?.[REPAIR_CAP_RESOURCE]).toBe(s.repcap);
  });

  test("spawns full HP, zero heat, no statuses, mech kind", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("mech");
    expect(r.value.id).toBe("c1");
    expect(r.value.name).toBe("Everest One");
    expect(r.value.current.hp).toBe(r.value.base.maxHp);
    expect(r.value.current.heat).toBe(0);
    expect(r.value.statuses).toEqual([]);
    expect(r.value.sourceRef).toBe(EVEREST);
  });

  test("frameless mech is a clean rejection, not a crash", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: framelessPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/frame/i);
  });

  test("out-of-range mech index is a clean rejection", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 5, compendium });
    expect(r.ok).toBe(false);
  });

  test("mech-destruction D9: a destroyed (wreck) printed mech can't be deployed", () => {
    const pilot = everestPilot();
    const wrecked: PilotData = { ...pilot, printedMechs: { m1: { destroyed: "wreck" } } };
    const r = spawnMech({ combatantId: "c1", pilotData: wrecked, mechIdx: 0, compendium });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/destroyed/i);
  });

  test("mech-destruction D9: a vaporized printed mech can't be deployed either", () => {
    const pilot = everestPilot();
    const vaporized: PilotData = { ...pilot, printedMechs: { m1: { destroyed: "vaporized" } } };
    const r = spawnMech({ combatantId: "c1", pilotData: vaporized, mechIdx: 0, compendium });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/destroyed/i);
  });

  test("a plain attrition record (no destroyed marker) still deploys fine", () => {
    const pilot = everestPilot();
    const damaged: PilotData = { ...pilot, printedMechs: { m1: { hp: 4 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: damaged, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
  });

  // ── the imposed save DC is the PRINTED save target, not a `10 + grit` formula ──────────
  // `decisions/0163` / the `save-bonus-vs-save-target` Phase 1 cut. The Everest tests above
  // cannot distinguish the two readings (the Everest prints 10); these can, because they use
  // the two carriers the old formula silently discarded: a frame whose printed Save Target
  // isn't 10, and the one `save` BonusId in the shipped data.
  describe("saveTarget is the printed/computed save target (decisions/0163)", () => {
    /** A level-2 pilot flying the named frame; `mechSkills` match {@link everestPilot}. */
    function pilotFlying(frameId: string, coreBonuses: string[] = []): PilotData {
      const p = everestPilot();
      p.coreBonuses = coreBonuses;
      p.mechs[0] = { ...p.mechs[0]!, frameId };
      return p;
    }

    // Every frame in the SHIPPED compendium whose printed Save Target is NOT 10 — the exact
    // set the `10 + grit` formula was wrong for. Values read off the two base packs
    // (`decisions/0122`: the data outranks the book on numbers): nine from
    // `@massif/lancer-data` (the core book's 29 frames) and four more from
    // `@massif/long-rim-data`, which the tracker's core-only census didn't count.
    const NON_TEN_FRAMES: Array<[string, number]> = [
      // core book
      ["mf_vlad", 11],
      ["mf_black_witch", 11],
      ["mf_dusk_wing", 11],
      ["mf_goblin", 11],
      ["mf_minotaur", 11],
      ["mf_napoleon", 11],
      ["mf_tokugawa", 11],
      ["mf_gorgon", 12],
      ["mf_iskander", 12],
      // Long Rim (the second always-on base pack)
      ["mf_caliban", 11],
      ["mf_kobold", 11],
      ["mf_lich", 11],
      ["mf_sunzi", 11],
    ];

    test("the Gorgon imposes `12 + grit`, not `10 + grit`", () => {
      const pilot = pilotFlying("mf_gorgon");
      const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const { pilot: cp } = compute(pilot, compendium);
      expect(compendium.getById("frame", "mf_gorgon")!.stats.save).toBe(12);
      expect(cp.grit).toBe(1); // level 2 ⇒ ceil(2/2)
      expect(r.value.base.saveTarget).toBe(13);
      // The witness: the deleted formula would have frozen 11 here.
      expect(r.value.base.saveTarget).not.toBe(10 + cp.grit);
    });

    test("every non-10 frame freezes its printed Save Target + grit", () => {
      for (const [frameId, printed] of NON_TEN_FRAMES) {
        const frame = compendium.getById("frame", frameId);
        expect(frame?.stats.save).toBe(printed); // the data still says what we think it does
        const pilot = pilotFlying(frameId);
        const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        const { pilot: cp } = compute(pilot, compendium);
        expect(r.value.base.saveTarget).toBe(printed + cp.grit);
      }
    });

    test("the non-10 census is exactly these frames — every other shipped frame prints 10", () => {
      const frames = compendium.list("frame") as Array<{ id: string; stats: { save?: number } }>;
      expect(frames.length).toBe(35); // 29 core + 6 Long Rim
      const nonTen = frames.filter((f) => (f.stats.save ?? 10) !== 10).map((f) => f.id).sort();
      expect(nonTen).toEqual(NON_TEN_FRAMES.map(([id]) => id).sort());
      // The scale of what the formula discarded: 13 of 35 frames, not a corner case.
      expect(nonTen.length).toBe(13);
    });

    test("`cb_the_lesson_of_the_open_door` (+2 SAVE TARGET) reaches the frozen DC", () => {
      const plain = spawnMech({ combatantId: "c1", pilotData: pilotFlying(EVEREST), mechIdx: 0, compendium });
      const opened = spawnMech({
        combatantId: "c2",
        pilotData: pilotFlying(EVEREST, ["cb_the_lesson_of_the_open_door"]),
        mechIdx: 0,
        compendium,
      });
      expect(plain.ok).toBe(true);
      expect(opened.ok).toBe(true);
      if (!plain.ok || !opened.ok) return;
      expect(plain.value.base.saveTarget).toBe(11); // Everest 10 + grit 1
      // The HORUS core bonus is the ONE `save` BonusId carrier in the shipped data; the
      // deleted formula threw it away, freezing 11 for both mechs.
      expect(opened.value.base.saveTarget).toBe(13);
    });
  });
});

describe("spawnMech freezes weapon profiles (A2 — Decision 3)", () => {
  /** An Everest with an Assault Rifle (Kinetic 1d6, Reliable 2) equipped in the Main mount. */
  function armedPilot(): PilotData {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }],
      },
    ];
    return p;
  }

  test("the equipped weapon's damage profile + tags are frozen on the base", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: armedPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const weapons = r.value.base.weapons ?? [];
    expect(weapons).toHaveLength(1);
    expect(weapons[0]).toMatchObject({
      id: "mw_assault_rifle",
      name: "Assault Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 2, // tg_reliable val 2
    });
    // The weapon CLASS freezes through the SAME spawn path (mount/loadout namespace, `0:0`) —
    // the `weapon_type` predicate's one source.
    expect(weapons[0]!.type).toBe("Rifle");
  });

  // Two mounts carrying the SAME compendium weapon must freeze to two DISTINCT instance ids
  // (so combat can tell the copies apart), while both still share the same compendium `id`
  // (name/damage/tags lookups stay keyed on it). Without `WeaponProfile.instanceId`, so
  // this assertion (defined + distinct) would fail — `instanceId` would be `undefined`
  // on both entries, which is neither defined nor "distinct."
  test("the same weapon equipped in two mounts freezes two distinct instance ids, same compendium id", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [
          { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
          { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
        ],
      },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const weapons = r.value.base.weapons ?? [];
    expect(weapons).toHaveLength(2);
    expect(weapons[0]!.id).toBe("mw_assault_rifle");
    expect(weapons[1]!.id).toBe("mw_assault_rifle");
    expect(weapons[0]!.instanceId).toBeDefined();
    expect(weapons[1]!.instanceId).toBeDefined();
    expect(weapons[0]!.instanceId).not.toBe(weapons[1]!.instanceId);
    // The mount/slot-derived scheme (`${mountIndex}:${slotIndex}`) is stable, not just
    // "some unique string" — pin the exact ids so a scheme change is a deliberate edit.
    expect(weapons[0]!.instanceId).toBe("0:0");
    expect(weapons[1]!.instanceId).toBe("1:0");
  });

  test("a weaponless loadout freezes an empty weapons list", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toEqual([]);
  });

  test("an empty slot is skipped", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      { id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: null }] }] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toEqual([]);
  });

  // A frame's integrated weapon (the Barbarossa's Apocalypse Rail, a
  // Ship-class weapon that never sits in a mount slot) deploys automatically at spawn,
  // frozen with its multi-profile Charge-Rail tiers.
  test("a frame's integrated weapon deploys automatically (Barbarossa → Apocalypse Rail)", () => {
    const p = everestPilot();
    p.mechs[0]!.frameId = "mf_barbarossa";
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rail = (r.value.base.weapons ?? []).find((w) => w.id === "mw_barbarossa_integrated");
    expect(rail).toBeDefined();
    // Integrated weapons aren't mount/slot-indexed, so they get their own `integrated:${index}`
    // namespace (never collides with `${mount}:${slot}`).
    expect(rail?.instanceId).toBe("integrated:0");
    // Spot-checks the SAME single freeze site on a SECOND namespace (`integrated:N`) — proves
    // `freezeWeaponProfile` isn't a mount/loadout-only freeze. The Apocalypse Rail is
    // compendium-classed "Spool Weapon".
    expect(rail?.type).toBe("Spool Weapon");
    // Its four Charge-Rail tiers froze as alternate profiles (slug ids).
    expect(rail?.profiles?.map((x) => x.id)).toEqual([
      "mw_barbarossa_integrated__charge_rail_4",
      "mw_barbarossa_integrated__charge_rail_3",
      "mw_barbarossa_integrated__charge_rail_2",
      "mw_barbarossa_integrated__charge_rail_1",
    ]);
  });
});

describe("spawnMech auto-arms talent-integrated weapons (`talent-integrated-gear-auto-grant` Phase 1)", () => {
  test("an Engineer-r1 pilot's mech carries Prototype Weapon I as a frozen, fireable weapon under an integrated:N key", () => {
    const p = everestPilot();
    p.talents = { t_engineer: 1 };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const proto = (r.value.base.weapons ?? []).find((w) => w.id === "mw_prototype_1");
    expect(proto).toBeDefined();
    expect(proto?.instanceId).toBe("integrated:0");
    // Fireability is `base.weapons` membership alone (`selectWeapon` in `resolve/weapons.ts` reads `attacker.base.weapons`
    // directly for a standard weapon attack — no mount/loadout entry required, exactly like the
    // frame-integrated Apocalypse Rail above). NOTE: `mw_prototype_1` carries no compendium
    // `actions[]` array in real data (verified against `@massif/lancer-data` — none of the 4
    // talent-integrated weapons do; they fire via the ordinary Attack action, not a granted one),
    // so the granted affordance list is correctly empty here — there is no granted attack action to assert.
  });

  test("a talentless pilot's mech carries no Prototype Weapon I", () => {
    const p = everestPilot();
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.value.base.weapons ?? []).some((w) => w.id === "mw_prototype_1")).toBe(false);
  });

  test("an Engineer-r3 pilot's mech carries Prototype Weapon III ONLY — I and II are absent (D2 exclusive-skip, not cumulative)", () => {
    const p = everestPilot();
    p.talents = { t_engineer: 3 };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ids = (r.value.base.weapons ?? []).map((w) => w.id);
    expect(ids).toContain("mw_prototype_3");
    expect(ids).not.toContain("mw_prototype_1");
    expect(ids).not.toContain("mw_prototype_2");
  });

  test("frame-integrated weapons freeze BEFORE talent-integrated ones, sharing one sequential integrated:N namespace", () => {
    const p = everestPilot();
    p.mechs[0]!.frameId = "mf_barbarossa";
    p.talents = { t_engineer: 1 };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rail = (r.value.base.weapons ?? []).find((w) => w.id === "mw_barbarossa_integrated");
    const proto = (r.value.base.weapons ?? []).find((w) => w.id === "mw_prototype_1");
    expect(rail?.instanceId).toBe("integrated:0");
    expect(proto?.instanceId).toBe("integrated:1");
  });
});

describe("spawnMech auto-arms talent-integrated systems (`talent-integrated-gear-auto-grant` Phase 2)", () => {
  const AMMO_CASE_1 = "ms_walking_armory_1";
  // A real, simple loadout system (not talent-gated) — used to prove the talent-integrated
  // namespace is disjoint from the ordinary loadout namespace, mirroring the sibling
  // mount/system-freeze describe's PAINT_JOB fixture.
  const PAINT_JOB = "ms_custom_paint_job";

  test("a Walking-Armory-r1 pilot's mech carries Ammo Case I in frozen equippedSystems under a talentsystem:N key", () => {
    const p = everestPilot();
    p.talents = { t_walking_armory: 1 };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ammo = (r.value.base.equippedSystems ?? []).find((s) => s.id === AMMO_CASE_1);
    expect(ammo).toBeDefined();
    expect(ammo?.instanceId).toBe("talentsystem:0");
  });

  test("a talentless pilot's mech carries no Ammo Case system", () => {
    const p = everestPilot();
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.value.base.equippedSystems ?? []).some((s) => s.id === AMMO_CASE_1)).toBe(false);
  });

  test("a Walking-Armory-r3 pilot's mech carries Ammo Case III ONLY — I and II are absent (D2 exclusive-skip, not cumulative)", () => {
    const p = everestPilot();
    p.talents = { t_walking_armory: 3 };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ids = (r.value.base.equippedSystems ?? []).map((s) => s.id);
    expect(ids).toContain("ms_walking_armory_3");
    expect(ids).not.toContain("ms_walking_armory_1");
    expect(ids).not.toContain("ms_walking_armory_2");
  });

  test("a talent-integrated system's talentsystem:N key is DISJOINT from a loadout system's system:N — no destroyed-set collision", () => {
    const p = everestPilot();
    p.talents = { t_walking_armory: 1 };
    p.mechs[0]!.loadouts = [{ id: "l1", name: "Default", mounts: [], systems: [PAINT_JOB] }];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const paintJob = (r.value.base.equippedSystems ?? []).find((s) => s.id === PAINT_JOB);
    const ammo = (r.value.base.equippedSystems ?? []).find((s) => s.id === AMMO_CASE_1);
    expect(paintJob?.instanceId).toBe("system:0"); // loadout namespace, position 0 in loadout.systems[]
    expect(ammo?.instanceId).toBe("talentsystem:0"); // talent-integrated namespace, its own 0-based count
    // The load-bearing proof: two DIFFERENT namespace prefixes, never the same key — a destroyed-set
    // entry for one can never accidentally address the other, even though both happen to be index 0.
    expect(paintJob!.instanceId).not.toBe(ammo!.instanceId);
  });
});

describe("spawnMech freezes Neurolink Targeting's +3 Range onto ranged weapons (core-bonus-construction-wiring Phase 1, decisions/0107 D2)", () => {
  /** An Everest with an Assault Rifle (Range 10) in the Main mount, a Tactical Melee Weapon (Threat 1) in an Aux mount. */
  function neurolinkPilot(): PilotData {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [
          { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] },
          { type: "Aux", slots: [{ weaponId: "mw_tactical_melee_weapon" }] },
        ],
      },
    ];
    return p;
  }

  test("a pilot NOT holding the core bonus freezes native Range — control", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: neurolinkPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rifle = (r.value.base.weapons ?? []).find((w) => w.id === "mw_assault_rifle");
    expect(rifle?.range).toEqual([{ kind: "range", val: 10 }]);
    const knife = (r.value.base.weapons ?? []).find((w) => w.id === "mw_tactical_melee_weapon");
    expect(knife?.range).toEqual([{ kind: "threat", val: 1 }]);
  });

  test("a pilot holding cb_neurolink_targeting gets +3 on the Range-type band only", () => {
    const p = neurolinkPilot();
    p.coreBonuses = ["cb_neurolink_targeting"];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rifle = (r.value.base.weapons ?? []).find((w) => w.id === "mw_assault_rifle");
    // Range 10 -> 13.
    expect(rifle?.range).toEqual([{ kind: "range", val: 13 }]);
    // Threat-only (melee) weapon is untouched — Neurolink Targeting says "ranged weapons," not Threat.
    const knife = (r.value.base.weapons ?? []).find((w) => w.id === "mw_tactical_melee_weapon");
    expect(knife?.range).toEqual([{ kind: "threat", val: 1 }]);
  });

  test("resolvePilotRangeBonus sums across multiple range-type core bonuses (homebrew stacking) and ignores everything else", () => {
    const p = everestPilot();
    // A real core bonus with no `bonuses` array at all (cb_mount_retrofitting) contributes 0.
    p.coreBonuses = ["cb_neurolink_targeting", "cb_mount_retrofitting"];
    expect(resolvePilotRangeBonus(p, compendium)).toBe(3);

    p.coreBonuses = [];
    expect(resolvePilotRangeBonus(p, compendium)).toBe(0);

    // An unresolvable core-bonus id is an honest no-op (missing-content degrade), not a crash.
    p.coreBonuses = ["cb_does_not_exist"];
    expect(resolvePilotRangeBonus(p, compendium)).toBe(0);
  });
});

describe("spawnMech freezes a weapon in the Improved Armament Flex mount (core-bonus-construction-wiring Phase 2 session B, decisions/0107 D1)", () => {
  /**
   * A pilot holding Improved Armament with a weapon already stored in the dedicated
   * `improvedArmamentMount` field. 0 native mounts (well under the `<3` cap), so the
   * Flex bonus mount composes in at composed index 0 — freeze-time composition reads
   * `loadout.mounts` + the pilot's held core bonus, not the frame's real mount count.
   */
  function improvedArmamentPilot(): PilotData {
    const p = everestPilot();
    p.coreBonuses = ["cb_improved_armament"];
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [], // 0 native mounts — under the <3 cap
        improvedArmamentMount: { type: "Flex", slots: [{ weaponId: "mw_assault_rifle" }] },
      },
    ];
    return p;
  }

  test("the Flex-mount weapon arms in base.weapons AND base.mounts carries a matching weaponInstanceId (freezeWeapons/freezeMounts consistency)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: improvedArmamentPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const weapons = r.value.base.weapons ?? [];
    const rifle = weapons.find((w) => w.id === "mw_assault_rifle");
    expect(rifle).toBeDefined();
    // Composed index 0 (the Flex tail — native `mounts.length` is 0 on this fixture).
    expect(rifle?.instanceId).toBe("0:0");

    const mounts = r.value.base.mounts ?? [];
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.type).toBe("Flex");
    // The cross-reference: freezeMounts' weaponInstanceId must be the SAME id
    // freezeWeapons minted for that slot, or the two would silently disagree.
    expect(mounts[0]!.slots).toEqual([{ weaponInstanceId: "0:0" }]);
  });

  test("without the core bonus held, the Flex mount doesn't compose in — the stored weapon doesn't arm (but isn't lost, D1)", () => {
    const p = improvedArmamentPilot();
    p.coreBonuses = []; // untake — dedicated storage in the fixture still holds the weapon
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons ?? []).toEqual([]);
    expect(r.value.base.mounts).toBeUndefined();
  });

  test("at the <3 native-mount cap (3 native mounts), the Flex mount is excluded even though the bonus is held", () => {
    const p = improvedArmamentPilot();
    p.mechs[0]!.loadouts[0]!.mounts = [
      { type: "Main", slots: [{ weaponId: null }] },
      { type: "Main", slots: [{ weaponId: null }] },
      { type: "Heavy", slots: [{ weaponId: null }] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons ?? []).toEqual([]);
    const mounts = r.value.base.mounts ?? [];
    expect(mounts).toHaveLength(3); // native mounts only — no Flex tail
    expect(mounts.some((m) => m.type === "Flex")).toBe(false);
  });
});

describe("spawnMech freezes a weapon in the Integrated Weapon Aux mount (core-bonus-construction-wiring Phase 3, decisions/0107 D1)", () => {
  /**
   * A pilot holding Integrated Weapon with a weapon already stored in the
   * dedicated `integratedWeaponMount` field. 0 native mounts; Integrated Weapon
   * carries NO cap (unlike Improved Armament's `<3`), so the Aux bonus mount
   * composes in at composed index 0 regardless of native mount count.
   */
  function integratedWeaponPilot(): PilotData {
    const p = everestPilot();
    p.coreBonuses = ["cb_integrated_weapon"];
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [], // 0 native mounts
        integratedWeaponMount: { type: "Aux", slots: [{ weaponId: "mw_missile_rack" }] },
      },
    ];
    return p;
  }

  test("the Aux-mount weapon arms in base.weapons AND base.mounts carries a matching weaponInstanceId (freezeWeapons/freezeMounts consistency)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: integratedWeaponPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const weapons = r.value.base.weapons ?? [];
    const rack = weapons.find((w) => w.id === "mw_missile_rack");
    expect(rack).toBeDefined();
    // Composed index 0 (the Aux tail — native `mounts.length` is 0 on this fixture).
    expect(rack?.instanceId).toBe("0:0");

    const mounts = r.value.base.mounts ?? [];
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.type).toBe("Aux");
    // The cross-reference: freezeMounts' weaponInstanceId must be the SAME id
    // freezeWeapons minted for that slot, or the two would silently disagree.
    expect(mounts[0]!.slots).toEqual([{ weaponInstanceId: "0:0" }]);
  });

  test("without the core bonus held, the Aux mount doesn't compose in — the stored weapon doesn't arm (but isn't lost, D1)", () => {
    const p = integratedWeaponPilot();
    p.coreBonuses = []; // untake — dedicated storage in the fixture still holds the weapon
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons ?? []).toEqual([]);
    expect(r.value.base.mounts).toBeUndefined();
  });

  test("no cap: the Aux mount still composes in at 3 native mounts, where Improved Armament would have been excluded", () => {
    const p = integratedWeaponPilot();
    p.mechs[0]!.loadouts[0]!.mounts = [
      { type: "Main", slots: [{ weaponId: null }] },
      { type: "Main", slots: [{ weaponId: null }] },
      { type: "Heavy", slots: [{ weaponId: null }] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const weapons = r.value.base.weapons ?? [];
    expect(weapons.some((w) => w.id === "mw_missile_rack")).toBe(true);
    const mounts = r.value.base.mounts ?? [];
    expect(mounts).toHaveLength(4); // 3 native + the uncapped Aux tail
    expect(mounts[3]!.type).toBe("Aux");
  });

  test("both bonuses held: the Flex AND Aux mounts both compose in and both arm, in the pinned order", () => {
    const p = integratedWeaponPilot();
    p.coreBonuses = ["cb_improved_armament", "cb_integrated_weapon"];
    p.mechs[0]!.loadouts[0]!.improvedArmamentMount = { type: "Flex", slots: [{ weaponId: "mw_assault_rifle" }] };
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const mounts = r.value.base.mounts ?? [];
    expect(mounts.map((m) => m.type)).toEqual(["Flex", "Aux"]);
    const weapons = r.value.base.weapons ?? [];
    expect(weapons.some((w) => w.id === "mw_assault_rifle")).toBe(true);
    expect(weapons.some((w) => w.id === "mw_missile_rack")).toBe(true);
  });
});

describe("spawnMech freezes slot-resolved mounts + equipped systems (system-trauma-destruction Phase 1)", () => {
  // Lancaster (IPS-N) — a real core frame with exactly one mount, a Main/Aux, which is the
  // regression case that motivated this project's gate: `MountData.type` for a Main/Aux mount
  // can't collapse to a single normalized fitting size (it has TWO differently-sized slots), so
  // `FrozenMount.type` freezes the raw string verbatim.
  const LANCASTER = "mf_lancaster";
  // A real, simple, no-action (passive) system — proves a passive system freezes into
  // `base.equippedSystems` even though it grants no `actionIds` entry.
  const PAINT_JOB = "ms_custom_paint_job";

  /** An Everest with an Assault Rifle in a single Main mount — mirrors the sibling describe's `armedPilot`. */
  function armedMainPilot(): PilotData {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      { id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] },
    ];
    return p;
  }

  function lancasterPilot(): PilotData {
    const p = everestPilot();
    p.mechs[0]!.frameId = LANCASTER;
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [{ type: "Main/Aux", slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }] }],
        systems: [PAINT_JOB],
      },
    ];
    return p;
  }

  test("base.mounts membership + slot order match the loadout (Main mount, one weapon)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: armedMainPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.mounts).toEqual([{ type: "Main", slots: [{ weaponInstanceId: "0:0" }] }]);
  });

  test("base.equippedSystems match the loadout's systems, id/instanceId/name", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      { id: "l1", name: "Default", mounts: [], systems: [PAINT_JOB] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // `freezeSystems` freezes `tags` too (the SAME `freezeTagRefs` helper weapons use) — Custom
    // Paint Job's real compendium data carries `tg_unique` + `tg_indestructible`, so both
    // round-trip onto the frozen system.
    expect(r.value.base.equippedSystems).toEqual([
      {
        id: PAINT_JOB,
        instanceId: "system:0",
        name: compendium.getById("system", PAINT_JOB)!.name,
        tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }],
      },
    ]);
  });

  // REGRESSION TEST (the case that motivated the gate): a Main/Aux mount's raw `type` string
  // must round-trip losslessly, and BOTH its differently-sized slots (Main + Auxiliary) must
  // freeze in order — a normalized single fitting-size enum could not represent this mount.
  test("a Main/Aux mount freezes type === \"Main/Aux\" losslessly, both slots present in order", () => {
    const p = lancasterPilot();
    // occupy BOTH slots so slot order is provably preserved across the differently-sized pair.
    p.mechs[0]!.loadouts[0]!.mounts[0]!.slots = [{ weaponId: "mw_assault_rifle" }, { weaponId: "mw_assault_rifle" }];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.mounts).toEqual([
      {
        type: "Main/Aux",
        slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }],
      },
    ]);
    // The mount's raw type is exactly the frame's own MOUNT_SLOT_SIZES key — not a normalized
    // fitting-size enum ("Main"/"Auxiliary"/…) that could only name ONE slot size.
    expect(r.value.base.mounts![0]!.type).toBe("Main/Aux");
  });

  test("an empty slot is not frozen — no phantom weaponInstanceId", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      { id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: null }] }] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.mounts).toEqual([{ type: "Main", slots: [] }]);
  });

  test("an unresolved system id honest-degrades (skipped, not a crash) alongside a resolved one", () => {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      { id: "l1", name: "Default", mounts: [], systems: ["ms_does_not_exist", PAINT_JOB] },
    ];
    const r = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The unresolved id at index 0 contributes nothing; the resolved one at index 1 still
    // freezes, keyed by ITS OWN array position (`system:1`), not renumbered to `system:0`.
    expect(r.value.base.equippedSystems).toEqual([
      {
        id: PAINT_JOB,
        instanceId: "system:1",
        name: compendium.getById("system", PAINT_JOB)!.name,
        tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }],
      },
    ]);
  });

  test("a mount-less, systemless loadout omits both fields (empty-when-absent, like actionIds/npcFeatures)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // everestPilot()'s stock loadout has no mounts array at all and no systems — both freeze
    // functions return `[]`, and (mirroring `actionIds`/`npcFeatures`'s omit-when-empty
    // discipline) an empty result is OMITTED rather than frozen as a bare `[]`.
    expect(r.value.base.mounts).toBeUndefined();
    expect(r.value.base.equippedSystems).toBeUndefined();
  });
});

describe("spawnMech freezes two Auxiliary weapons on one Flex mount (mount-model-fidelity Phase 2, task 2.1)", () => {
  /**
   * `MOUNT_SLOT_SIZES.Flex = ["Flex", "Auxiliary"]` makes this loadout legally buildable —
   * RAW core p.32: "[rules text omitted]
   * ." `freezeWeapons`/`freezeMounts` both walk `composedMounts` and mint
   * `${mountIndex}:${slotIndex}` per OCCUPIED slot, so a two-slot Flex mount mints TWO
   * weapon instances under ONE `FrozenMount` with no engine change. This test asserts that
   * claim against the real `spawnMech` + the real compendium, not a synthetic fixture — the
   * Everest's own real frame mounts are `["Main", "Flex", "Heavy"]` (verified against
   * `reference/lancer-data/lib/frames.json`), so the Flex sits at native mount index 1.
   */
  function flexTwoAuxPilot(): PilotData {
    const p = everestPilot();
    p.mechs[0]!.loadouts = [
      {
        id: "l1",
        name: "Default",
        mounts: [
          { type: "Main", slots: [{ weaponId: null }] },
          { type: "Flex", slots: [{ weaponId: "mw_pistol" }, { weaponId: "mw_hand_cannon" }] },
          { type: "Heavy", slots: [{ weaponId: null }] },
        ],
      },
    ];
    return p;
  }

  test("both Flex slots freeze into base.weapons as distinct instances (1:0, 1:1) under ONE FrozenMount", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: flexTwoAuxPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const weapons = r.value.base.weapons ?? [];
    const pistol = weapons.find((w) => w.id === "mw_pistol");
    const cannon = weapons.find((w) => w.id === "mw_hand_cannon");
    expect(pistol).toBeDefined();
    expect(cannon).toBeDefined();
    // Composed mount index 1 (Main=0, Flex=1, Heavy=2) — slot order preserved.
    expect(pistol?.instanceId).toBe("1:0");
    expect(cannon?.instanceId).toBe("1:1");
    // Both frozen profiles are genuinely Auxiliary-sized — the field `isRiderShot`
    // (economy.ts) gates on, distinct from the mount's own `type`.
    expect(pistol?.mount).toBe("Auxiliary");
    expect(cannon?.mount).toBe("Auxiliary");

    // ONE FrozenMount (not two) carries BOTH weapon-instance ids, in slot order — the exact
    // structure `isRiderShot`/`mountIndexOf` (economy.ts) group a mount's shots by.
    const mounts = r.value.base.mounts ?? [];
    expect(mounts).toHaveLength(3);
    expect(mounts[1]!.type).toBe("Flex");
    expect(mounts[1]!.slots).toEqual([{ weaponInstanceId: "1:0" }, { weaponInstanceId: "1:1" }]);
  });
});

describe("spawnNpc (synthetic block — free data ships no NPC content)", () => {
  /**
   * Synthetic NPC class block. Mixes scalar and per-tier-array storage to
   * exercise the demand-driven normalization (the v2/v3 seam): hp/evasion are
   * tiered arrays, size/armor are scalars.
   */
  const grunt: NpcClassBlock = {
    id: "npcc_grunt",
    name: "Test Grunt",
    stats: {
      hp: [6, 10, 14], // tiered
      evasion: [8, 10, 12], // tiered
      edef: [8, 8, 8],
      armor: 1, // scalar
      speed: 4, // scalar
      size: 1, // scalar
      // Deliberately NOT `[10, 11, 12]`. The old fixture's save ladder happened to equal
      // `10 + tier`, so it could not tell the class's printed Save Target apart from the
      // formula that used to be frozen here — the same coincidence that hid the defect in
      // production. This ladder is shaped like the real roster instead (Bastion prints 8 at
      // T1, Archer 16 at T3), so every `saveTarget` assertion below is a real witness.
      save: [8, 13, 16],
    },
  };

  test("reads tiered stats at the requested tier (tier 1)", () => {
    const r = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 1, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.maxHp).toBe(6);
    expect(r.value.base.evasion).toBe(8);
    // An NPC's save ROLL BONUS is its signed per-tier HASE axis, never a flat field. Only the
    // imposed DC survives, on `saveTarget`; the axis-less `saveBonus` stays absent, which is
    // the half a type cannot check (`decisions/0163`).
    expect(r.value.base.saveBonus).toBeUndefined();
    // saveTarget = the class's own printed per-tier Save Target (`decisions/0163`), NOT the
    // deleted `10 + tier` formula — which could only ever emit 10/11/12 and would have
    // frozen 11 here.
    expect(r.value.base.saveTarget).toBe(8);
    expect(r.value.base.saveTarget).not.toBe(10 + 1);
  });

  test("reads tiered stats at tier 3", () => {
    const r = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 3, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.maxHp).toBe(14);
    expect(r.value.base.evasion).toBe(12);
    expect(r.value.base.saveTarget).toBe(16);
    expect(r.value.base.saveTarget).not.toBe(10 + 3);
  });

  test("normalizes scalar stats (tier-invariant)", () => {
    const r1 = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 1, compendium });
    const r3 = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 3, compendium });
    expect(r1.ok && r3.ok).toBe(true);
    if (!r1.ok || !r3.ok) return;
    expect(r1.value.base.armor).toBe(1);
    expect(r3.value.base.armor).toBe(1);
    expect(r1.value.base.size).toBe(1);
  });

  // `unit-control-assignment` Phase E.1: an NPC can be born owned. The defaults must leave every
  // pre-Phase-E caller byte-identical, and the args must land on exactly the two fields.
  test("owner + side default to GM-owned, NPC-side — byte-identical to passing today's values", () => {
    const bare = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 2, compendium });
    const explicit = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 2, compendium, controllerSlotId: null, allegiance: "npc" });
    expect(bare.ok && explicit.ok).toBe(true);
    if (!bare.ok || !explicit.ok) return;
    expect(bare.value.controllerSlotId).toBeNull();
    expect(bare.value.base.allegiance).toBe("npc");
    expect(JSON.stringify(bare.value)).toBe(JSON.stringify(explicit.value));
  });

  test("controllerSlotId + allegiance args are honored, and touch nothing else", () => {
    const bare = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 2, compendium });
    const owned = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 2, compendium, controllerSlotId: "alice", allegiance: "pc" });
    expect(bare.ok && owned.ok).toBe(true);
    if (!bare.ok || !owned.ok) return;
    expect(owned.value.controllerSlotId).toBe("alice");
    expect(owned.value.base.allegiance).toBe("pc");
    const reverted: Combatant = { ...owned.value, controllerSlotId: null, base: { ...owned.value.base, allegiance: "npc" } };
    expect(reverted).toEqual(bare.value);
  });

  // `between-encounter-flow` 3.2: a keyed allied NPC seeds its carried wear (`decisions/0196`).
  describe("a keyed (persistent) NPC", () => {
    const rig: NpcClassBlock = { id: "npcc_rig", name: "Test Rig", stats: { hp: [40, 45, 50], structure: [2, 2, 3], stress: [2, 2, 3], size: 2 } };

    test("seeds HP / Structure / Stress from its wear and stamps the key", () => {
      const c = unwrap(spawnNpc({ combatantId: "r", npcClass: rig, tier: 1, compendium, persistent: { key: "rocket", wear: { hp: 27, structure: 1 } } }));
      expect(c.current.hp).toBe(27);
      expect(c.current.structure).toBe(1);
      expect(c.current.stress).toBe(2);
      expect(c.persistentNpcKey).toBe("rocket");
    });

    test("with no carried wear it spawns pristine, still keyed; without a key it is unkeyed", () => {
      const keyed = unwrap(spawnNpc({ combatantId: "r", npcClass: rig, tier: 1, compendium, persistent: { key: "rocket" } }));
      const bare = unwrap(spawnNpc({ combatantId: "r", npcClass: rig, tier: 1, compendium }));
      expect(keyed.current).toEqual(bare.current);
      expect(keyed.persistentNpcKey).toBe("rocket");
      expect("persistentNpcKey" in bare).toBe(false);
    });

    test("clamps a carried value above a lower tier's max", () => {
      const c = unwrap(spawnNpc({ combatantId: "r", npcClass: rig, tier: 1, compendium, persistent: { key: "rocket", wear: { hp: 48, stress: 3 } } }));
      expect(c.current.hp).toBe(40);
      expect(c.current.stress).toBe(2);
    });

    test("refuses a key marked destroyed", () => {
      const r = spawnNpc({ combatantId: "r", npcClass: rig, tier: 1, compendium, persistent: { key: "rocket", wear: { destroyed: true } } });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("rocket\" is destroyed");
    });
  });

  // A weaponless NPC (no `base_features` at all) still freezes `base.mounts` — to an EMPTY
  // array, never `undefined`. This is the deliberate divergence from `spawnMech`'s "omit when
  // empty" convention (see the freeze-site comment in `spawnNpc`): an NPC's synthetic mount set
  // is always fully known from its frozen weapon list, so PRESENCE (even `[]`) is what tells
  // `resolveStructureDamage`'s gate "this combatant's loadout structure IS modeled" — letting a
  // genuinely gearless NPC reach the RAW no-valid-target → Direct Hit escalation instead of the
  // "model gap" warning dead-end.
  test("a weaponless NPC freezes base.mounts as an EMPTY array, not undefined", () => {
    const r = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 1, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toBeUndefined(); // mirrors the existing omit-when-empty display fields
    expect(r.value.base.mounts).toEqual([]);
  });

  test("a class with no heatcap stat omits maxHeat (Biological signature), spawns full HP, npc kind", () => {
    const r = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 2, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("npc");
    expect(r.value.base.maxHeat).toBeUndefined();
    expect(r.value.base.maxHp).toBe(10);
    expect(r.value.current.hp).toBe(10);
    expect(r.value.name).toBe("Test Grunt");
    expect(r.value.sourceRef).toBe("npcc_grunt");
  });

  test("npc-turn-control Phase 1: freezes heatcap/stress/HASE/noCrits (a real heat-tracking class)", () => {
    const heated: NpcClassBlock = {
      id: "npcc_heated",
      name: "Heated Grunt",
      stats: {
        hp: 10,
        heatcap: [6, 7, 8], // tiered — present ⇒ maxHeat freezes a real number.
        stress: 2, // scalar — an "extra Stress" NPC (standard overheating table, not Exposed).
        structure: 2, // scalar — an "extra Structure" NPC (standard structure table, not 1-struct).
        hull: [1, 2, 3],
        agility: [-1, 0, 1],
        systems: 2,
        engineering: [0, 1, 2],
      },
    };
    const r1 = spawnNpc({ combatantId: "c1", npcClass: heated, tier: 1, compendium });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.value.base.maxHeat).toBe(6);
    expect(r1.value.base.maxStress).toBe(2);
    expect(r1.value.current.stress).toBe(2);
    expect(r1.value.base.maxStructure).toBe(2);
    expect(r1.value.base.hull).toBe(1);
    expect(r1.value.base.agility).toBe(-1);
    expect(r1.value.base.systems).toBe(2);
    expect(r1.value.base.engineering).toBe(0);
    expect(r1.value.base.noCrits).toBe(true);

    const r3 = spawnNpc({ combatantId: "c1", npcClass: heated, tier: 3, compendium });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.value.base.maxHeat).toBe(8);
    expect(r3.value.base.hull).toBe(3);
    expect(r3.value.base.engineering).toBe(2);
  });

  test("a heatcap of 0 omits maxHeat, same as an absent heatcap", () => {
    const zeroHeat: NpcClassBlock = { id: "npcc_zero_heat", name: "Zero Heat", stats: { hp: 10, heatcap: 0 } };
    const r = spawnNpc({ combatantId: "c1", npcClass: zeroHeat, tier: 1, compendium });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.base.maxHeat).toBeUndefined();
  });

  test("HASE/engineering default to 0 when the block carries none (fallback, not a crash)", () => {
    const r = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 1, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.hull).toBe(0);
    expect(r.value.base.agility).toBe(0);
    expect(r.value.base.systems).toBe(0);
    expect(r.value.base.engineering).toBe(0);
    // grunt has no stress/structure stat either — both default to 1 (most NPCs).
    expect(r.value.base.maxStress).toBe(1);
    expect(r.value.current.stress).toBe(1);
    expect(r.value.base.maxStructure).toBe(1);
  });

  test("shutdown-bootup-selfdestruct Phase 4: role \"biological\" attaches the Biological status at spawn", () => {
    const bio: NpcClassBlock = { id: "npcc_bio", name: "Bio Grunt", role: "biological", stats: { hp: 10 } };
    const r = spawnNpc({ combatantId: "c1", npcClass: bio, tier: 1, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(hasStatus(r.value.statuses, BIOLOGICAL_STATUS)).toBe(true);
    const inst = r.value.statuses.find((s) => s.name === BIOLOGICAL_STATUS);
    expect(inst?.expiry).toEqual({ kind: "until_removed" });
  });

  test("role is read case-insensitively (\"Biological\", \"BIOLOGICAL\")", () => {
    for (const role of ["Biological", "BIOLOGICAL", "BioLogical"]) {
      const r = spawnNpc({ combatantId: "c1", npcClass: { id: "x", name: "X", role, stats: { hp: 10 } }, tier: 1, compendium });
      expect(r.ok).toBe(true);
      if (r.ok) expect(hasStatus(r.value.statuses, BIOLOGICAL_STATUS)).toBe(true);
    }
  });

  test("a non-biological role (or no role at all) spawns clean — no Biological status", () => {
    const vehicle: NpcClassBlock = { id: "npcc_veh", name: "Vehicle Grunt", role: "vehicle", stats: { hp: 10 } };
    const r1 = spawnNpc({ combatantId: "c1", npcClass: vehicle, tier: 1, compendium });
    expect(r1.ok).toBe(true);
    if (r1.ok) expect(r1.value.statuses).toEqual([]);

    // grunt carries no `role` at all (and no heatcap ⇒ maxHeat omitted) — confirms the
    // attach keys on `role`, never on the drone-shared `maxHeat` absence heat signal.
    const r2 = spawnNpc({ combatantId: "c2", npcClass: grunt, tier: 1, compendium });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.value.base.maxHeat).toBeUndefined();
      expect(r2.value.statuses).toEqual([]);
    }
  });

  test("empty / missing stat block is a clean rejection", () => {
    expect(spawnNpc({ combatantId: "c1", npcClass: { id: "x", name: "Empty" }, tier: 1, compendium }).ok).toBe(false);
    expect(spawnNpc({ combatantId: "c1", npcClass: { id: "x", name: "ZeroHp", stats: { hp: 0 } }, tier: 1, compendium }).ok).toBe(false);
  });

  test("reads the `evade` key (the real Massif stat name) as evasion", () => {
    // The synthetic fixture uses `evasion`; the REAL NPC `.lcp` (v2 + v3) names this
    // stat `evade`. The adapter accepts both — a regression here silently zeroes
    // every real NPC's evasion.
    const evadeGrunt: NpcClassBlock = {
      id: "npcc_evade",
      name: "Evade Grunt",
      stats: { hp: 10, evade: [8, 10, 12] },
    };
    expect((spawnNpc({ combatantId: "c1", npcClass: evadeGrunt, tier: 1, compendium }) as { ok: true; value: { base: { evasion: number } } }).value.base.evasion).toBe(8);
    expect((spawnNpc({ combatantId: "c1", npcClass: evadeGrunt, tier: 3, compendium }) as { ok: true; value: { base: { evasion: number } } }).value.base.evasion).toBe(12);
  });

  test("freezes Sensors range when the block carries it; omits it otherwise (range-enforcement Phase 2)", () => {
    // A block with no sensor stat ⇒ no `sensors` (tech stands ungated — range unknown, not zero).
    const r0 = spawnNpc({ combatantId: "c1", npcClass: grunt, tier: 1, compendium });
    expect(r0.ok).toBe(true);
    if (r0.ok) expect(r0.value.base.sensors).toBeUndefined();
    // A block carrying `sensor_range` ⇒ frozen (read scalar-or-tiered like every other stat).
    const sensed: NpcClassBlock = { id: "npcc_sensed", name: "Sensed", stats: { hp: 10, sensor_range: [5, 10, 15] } };
    const r1 = spawnNpc({ combatantId: "c1", npcClass: sensed, tier: 1, compendium });
    const r2 = spawnNpc({ combatantId: "c1", npcClass: sensed, tier: 2, compendium });
    if (r1.ok) expect(r1.value.base.sensors).toBe(5);
    if (r2.ok) expect(r2.value.base.sensors).toBe(10);
  });

  test("reads the `sensor` key (the REAL Massif stat name) as Sensors range", () => {
    // Real Massif NPC data (confirmed against both the v2 and v3 fixture packs) keys this
    // stat `sensor`, not `sensor_range`/`sensors` — a regression here silently freezes
    // every real NPC's `base.sensors` back to `undefined`, standing down `checkTechRange`/
    // Search's gating.
    const scalarSensor: NpcClassBlock = { id: "npcc_sensor_scalar", name: "Sensor Scalar", stats: { hp: 10, sensor: 10 } };
    const r0 = spawnNpc({ combatantId: "c1", npcClass: scalarSensor, tier: 1, compendium });
    if (r0.ok) expect(r0.value.base.sensors).toBe(10);

    const tieredSensor: NpcClassBlock = {
      id: "npcc_sensor_tiered",
      name: "Sensor Tiered",
      stats: { hp: 10, sensor: [8, 10, 10] },
    };
    const r1 = spawnNpc({ combatantId: "c1", npcClass: tieredSensor, tier: 1, compendium });
    const r2 = spawnNpc({ combatantId: "c1", npcClass: tieredSensor, tier: 3, compendium });
    if (r1.ok) expect(r1.value.base.sensors).toBe(8);
    if (r2.ok) expect(r2.value.base.sensors).toBe(10);
  });
});

describe("spawnNpc against the REAL Massif NPC fixtures (end-to-end data path)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  for (const file of ["lancer-core-npcs-v2.lcp", "lancer-npc-data-v3.lcp"]) {
    test(`${file}: every NPC class spawns a working tier-1 combatant`, () => {
      const pack = loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, file))));
      const comp = new Compendium([pack]);
      const classes = pack.items.npc_class as NpcClassBlock[];
      expect(classes.length).toBe(33);
      let nonZeroEvasion = 0;
      let withWeapons = 0;
      let withHeatCap = 0;
      let noHeatCap = 0;
      const tierOneSaveTargets = new Set<number>();
      // The Biological classes (no Heat Cap in real data — `npcc_human`/`squad`/`monstrosity`
      // all carry `heatcap: 0`) — the only ones that should omit `maxHeat`.
      const BIOLOGICAL = ["npcc_human", "npcc_squad", "npcc_monstrosity"];
      for (const cls of classes) {
        const r = spawnNpc({ combatantId: `c-${cls.id}`, npcClass: cls, tier: 1, compendium: comp });
        // No real class resolves to a 0-HP shell at tier 1.
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        expect(r.value.base.maxHp).toBeGreaterThan(0);
        expect(r.value.kind).toBe("npc");
        // maxHeat freezes from the real `heatcap` stat — omitted only for the Biological
        // classes (heatcap 0/absent), a positive number for everyone else.
        if (BIOLOGICAL.includes(cls.id ?? "")) {
          expect(r.value.base.maxHeat).toBeUndefined();
          noHeatCap++;
        } else {
          expect(r.value.base.maxHeat).toBeGreaterThan(0);
          withHeatCap++;
        }
        // Every real class defaults to 1 STRUCTURE / 1 STRESS (neither key ships in the data)
        // and is a no-crit carrier by default.
        expect(r.value.base.maxStructure).toBe(1);
        expect(r.value.base.maxStress).toBe(1);
        expect(r.value.current.stress).toBe(1);
        expect(r.value.base.noCrits).toBe(true);
        // saveTarget is the class's own printed per-tier Save Target, read off the data
        // (`decisions/0163`) — never a formula. The deleted `10 + tier` froze 11 for every
        // class here; the real tier-1 roster spans 8..12, asserted as a census below.
        // Read the printed tier-1 Save Target straight off the class data and compare. This
        // used to compare `saveTarget` against `base.save` — which was the same read, so it
        // could not discriminate; now that `save` is gone (`decisions/0163`) the comparison is
        // against the DATA, which is what `decisions/0122` says outranks any formula.
        const printedSave = (cls.stats as { save?: number | number[] }).save;
        expect(r.value.base.saveTarget).toBe(Array.isArray(printedSave) ? printedSave[0] : printedSave);
        tierOneSaveTargets.add(r.value.base.saveTarget!);
        if (r.value.base.evasion > 0) nonZeroEvasion++;
        if ((r.value.base.weapons ?? []).length > 0) withWeapons++;
      }
      // The `evade` alias actually lands: most real classes carry a positive evade.
      expect(nonZeroEvasion).toBeGreaterThan(0);
      // base_features freeze — most classes arrive with a weapon.
      expect(withWeapons).toBeGreaterThan(0);
      // Sanity: both the heat-capped majority and the Biological minority are represented.
      expect(withHeatCap).toBeGreaterThan(0);
      expect(noHeatCap).toBe(BIOLOGICAL.length);
      // The census witness for `decisions/0163`: the shipped tier-1 Save Targets are NOT all
      // 11. `10 + tier` could only emit 10/11/12; even at tier 1 alone the real data reaches
      // 8 (Bastion, BELOW the formula's floor) and 12.
      expect([...tierOneSaveTargets].sort((a, b) => a - b)).toEqual([8, 10, 11, 12]);
    });
  }

  // The headline freeze — deploy Ace at each tier off the REAL v3 fixture and assert its
  // frozen loadout (weapons + flat tier-damage + per-weapon attackBonus + the non-weapon
  // stat block).
  describe("freezes Ace's base_features (v3 fixture)", () => {
    const v3 = new Compendium([
      loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")))),
    ]);
    const aceClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;

    // Ace's base_features (canonical, per the v2 fixture's explicit list + v3's `base:true`
    // flags): SSC Flight System (System), Missile Launcher (Weapon), Barrel Roll (Reaction).
    // Missile Swarm is an OPTIONAL feature — NOT base.
    const MISSILE_LAUNCHER_DMG = [4, 6, 8]; // Explosive, per tier
    const ATTACK_BONUS = [1, 2, 3]; // per tier
    // Ace's printed Save Target, per tier, off the class stat block. Note T3 = 14 — two above
    // anything the deleted `10 + tier` formula could emit.
    const SAVE_TARGET = [10, 12, 14];

    for (const tier of [1, 2, 3] as const) {
      test(`tier ${tier}: imposes its printed Save Target (${SAVE_TARGET[tier - 1]}), not \`10 + tier\``, () => {
        const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier, compendium: v3 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.base.saveTarget).toBe(SAVE_TARGET[tier - 1]!);
      });
    }

    test("the tier-3 Ace's imposed DC is 14 — the headline Phase 1 demo (decisions/0163)", () => {
      const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 3, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.base.saveTarget).toBe(14);
      // The witness: the deleted formula's ceiling was 12, so this value was unreachable.
      expect(r.value.base.saveTarget).toBeGreaterThan(10 + 3);
    });

    for (const tier of [1, 2, 3] as const) {
      test(`tier ${tier}: Missile Launcher freezes flat damage + per-weapon attackBonus`, () => {
        const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier, compendium: v3 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const weapons = r.value.base.weapons ?? [];
        const launcher = weapons.find((w) => w.id === "npcf_missile_launcher_ace");
        expect(launcher).toBeDefined();
        // Flat per-tier damage resolved into a {count:0, sides:0, bonus:N} profile.
        expect(launcher!.damage).toEqual({
          count: 0,
          sides: 0,
          bonus: MISSILE_LAUNCHER_DMG[tier - 1]!,
          type: "explosive",
        });
        // Per-weapon to-hit, tier-resolved.
        expect(launcher!.attackBonus).toBe(ATTACK_BONUS[tier - 1]!);
        // Structured range bands, frozen via the shared core (also feeds the attack-range overlay).
        expect(launcher!.range).toEqual([
          { kind: "range", val: 10 },
          { kind: "blast", val: 1 },
        ]);
        // NPC weapon features aren't mount/slot-indexed, so they get `npc:${index}` — the
        // feature's position in the class's feature list.
        expect(launcher!.instanceId).toMatch(/^npc:\d+$/);
      });
    }

    // Each frozen NPC weapon gets a SYNTHETIC singleton `FrozenMount` — NPCs have no real mount
    // concept, so RAW's "all weapons on one mount of your choice" collapses to "one weapon of
    // your choice" per weapon.
    test("Missile Launcher freezes a singleton synthetic mount cross-referencing its own instance id", () => {
      const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const launcher = (r.value.base.weapons ?? []).find((w) => w.id === "npcf_missile_launcher_ace");
      expect(launcher).toBeDefined();
      const instanceId: string = launcher!.instanceId!;
      expect(instanceId).toMatch(/^npc:\d+$/);
      expect(r.value.base.mounts).toEqual([{ type: "npc", slots: [{ weaponInstanceId: instanceId }] }]);
      // Exactly one mount, one weapon each — never "all weapons on one mount" for an NPC.
      expect(r.value.base.mounts).toHaveLength(1);
      expect(r.value.base.mounts![0]!.slots).toHaveLength(1);
    });

    test("non-weapon base features land in npcFeatures (the display stat block)", () => {
      const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const names = (r.value.base.npcFeatures ?? []).map((f) => f.name).sort();
      expect(names).toEqual(["Barrel Roll", "SSC Flight System"]);
      const flight = (r.value.base.npcFeatures ?? []).find((f) => f.name === "SSC Flight System");
      expect(flight?.type).toBe("System");
      expect(flight?.effect).toMatch(/can fly/i);
      // Weapon features do NOT duplicate into the display list (single source per feature).
      expect(names).not.toContain("Missile Launcher");
      // Missile Swarm is optional (not a base feature) — absent from both lists.
      expect((r.value.base.weapons ?? []).some((w) => w.id === "npcf_missile_swarm_ace")).toBe(false);
    });

    // Ace's SSC Flight System is a real, pure-display `type: "System"` feature (no `actions[]`,
    // no `bonuses[]`). It freezes into `base.equippedSystems` with `id = featureId` (the
    // load-bearing correlation — this one grants no action, so destroying it has no mechanical
    // footprint at all, only the display DESTROYED tag), and its `npcFeatures` display twin gets
    // the SAME `instanceId` so an inspector can key a DESTROYED tag off one shared id without
    // re-deriving the correlation.
    test("SSC Flight System (a pure-display System) freezes into equippedSystems with id = featureId, twin-marked in npcFeatures", () => {
      const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.base.equippedSystems).toEqual([
        { id: "npcf_ssc_flight_system_ace", instanceId: "system:0", name: "SSC Flight System" },
      ]);
      const flight = (r.value.base.npcFeatures ?? []).find((f) => f.name === "SSC Flight System");
      expect(flight?.instanceId).toBe("system:0");
      // Barrel Roll is a Reaction — it never lands in `equippedSystems`, so it never gets an
      // `instanceId` twin either (RAW core p.282: only Systems are System-Trauma-destroyable).
      const barrelRoll = (r.value.base.npcFeatures ?? []).find((f) => f.name === "Barrel Roll");
      expect(barrelRoll?.instanceId).toBeUndefined();
    });

    test("a base_features id that doesn't resolve is skipped, never a crash", () => {
      const broken: NpcClassBlock = {
        id: "npcc_broken",
        name: "Broken",
        stats: { hp: 10 },
        base_features: ["npcf_does_not_exist", "npcf_missile_launcher_ace"],
      };
      const r = spawnNpc({ combatantId: "c1", npcClass: broken, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      // The missing id is dropped; the resolvable one still freezes.
      expect((r.value.base.weapons ?? []).map((w) => w.id)).toEqual(["npcf_missile_launcher_ace"]);
    });
  });
});

// ── `spawnNpc`'s `equippedSystems` discriminator + the granted-action-id correlation, over
// synthetic fixtures (isolates the freeze logic from real-content quirks) ────────────
describe("spawnNpc freezes `type === \"System\"` features into equippedSystems (`npc-gear-destruction` Phase 2)", () => {
  test("only `type === \"System\"` features land in equippedSystems — Trait/Reaction/Tech never do (RAW core p.282: \"Because Traits aren't systems, they can't be disabled or destroyed\")", () => {
    const sys = { id: "npcf_test_system", name: "Test System", type: "System" };
    const trait = { id: "npcf_test_trait", name: "Test Trait", type: "Trait" };
    const reaction = { id: "npcf_test_reaction", name: "Test Reaction", type: "Reaction" };
    const tech = { id: "npcf_test_tech", name: "Test Tech", type: "Tech" };
    const comp = new Compendium([
      parsePack({
        manifest: { name: "synthetic-mixed-features", author: "test", version: "0.0.1" },
        items: { npc_feature: [sys, trait, reaction, tech] },
      }),
    ]);
    const mixedClass: NpcClassBlock = {
      id: "npcc_mixed",
      name: "Mixed",
      stats: { hp: 10 },
      base_features: ["npcf_test_system", "npcf_test_trait", "npcf_test_reaction", "npcf_test_tech"],
    };
    const r = spawnNpc({ combatantId: "c1", npcClass: mixedClass, tier: 1, compendium: comp });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The destroy-target set (`resolveStructureDamage` reads ONLY `base.equippedSystems`) contains
    // exactly the one System feature — the Trait/Reaction/Tech features structurally cannot appear
    // there regardless of how many of them the NPC carries.
    expect((r.value.base.equippedSystems ?? []).map((s) => s.id)).toEqual(["npcf_test_system"]);
    // All four still show up for display (npcFeatures is the union, unaffected by destroyability).
    const names = (r.value.base.npcFeatures ?? []).map((f) => f.name).sort();
    expect(names).toEqual(["Test Reaction", "Test System", "Test Tech", "Test Trait"]);
  });

  test("a System feature's `actions[]` freeze the SAME id prefix that equippedSystems carries — the load-bearing correlation", () => {
    const systemWithAction = {
      id: "npcf_test_system_with_action",
      name: "Test System With Action",
      type: "System",
      actions: [{ name: "Test Action", detail: "Do a thing." }],
    };
    const comp = new Compendium([
      parsePack({
        manifest: { name: "synthetic-system-action", author: "test", version: "0.0.1" },
        items: { npc_feature: [systemWithAction] },
      }),
    ]);
    const cls: NpcClassBlock = {
      id: "npcc_action_system",
      name: "Action System Class",
      stats: { hp: 10 },
      base_features: ["npcf_test_system_with_action"],
    };
    const r = spawnNpc({ combatantId: "c1", npcClass: cls, tier: 1, compendium: comp });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.equippedSystems).toEqual([
      { id: "npcf_test_system_with_action", instanceId: "system:0", name: "Test System With Action" },
    ]);
    expect(grantedKeys(r.value.base)).toEqual(["npcf_test_system_with_action:0"]);
    // THE correlation the whole destroy-a-system path depends on: the frozen system's `id` is the
    // EXACT prefix of its granted action's composite id — this is what lets `destroyedSystemItemIds`
    // (`actionRegistry.ts`) drop the action once the system is destroyed, with zero new registry code.
    const systemId = r.value.base.equippedSystems![0]!.id;
    expect(grantedKeys(r.value.base)![0]!.startsWith(`${systemId}:`)).toBe(true);
  });

  // NOTE: an `f.id === undefined` System feature (the honest-degrade skip in `spawnNpc`'s freeze
  // loop, mirroring `freezeSystems`' own unresolved-id skip) has no fixture here — the compendium
  // pack schema (`packages/compendium/src/pack.ts`'s `npc_feature` zod schema) REQUIRES `id` at
  // parse time, so no real or synthetic pack-authored feature can ever reach `spawnNpc` without
  // one; the skip is defensive-only (see the code comment at the freeze site), not a reachable case
  // to regression-test.
});

// ── `spawnNpc`'s `npcFeatureEffectIds` freeze — the Trait/Reaction/Tech carrier vector
// (Gap A, `npc-features-fielded-roster` Phase 1) ─────────────────────────────────────
describe("spawnNpc freezes non-Weapon, non-System features into npcFeatureEffectIds (Gap A)", () => {
  test("Trait/Reaction/Tech feature ids land in npcFeatureEffectIds; a System feature's id never does (synthetic fixture)", () => {
    const sys = { id: "npcf_test_system", name: "Test System", type: "System" };
    const trait = { id: "npcf_test_trait", name: "Test Trait", type: "Trait" };
    const reaction = { id: "npcf_test_reaction", name: "Test Reaction", type: "Reaction" };
    const tech = { id: "npcf_test_tech", name: "Test Tech", type: "Tech" };
    const comp = new Compendium([
      parsePack({
        manifest: { name: "synthetic-mixed-features-2", author: "test", version: "0.0.1" },
        items: { npc_feature: [sys, trait, reaction, tech] },
      }),
    ]);
    const mixedClass: NpcClassBlock = {
      id: "npcc_mixed2",
      name: "Mixed2",
      stats: { hp: 10 },
      base_features: ["npcf_test_system", "npcf_test_trait", "npcf_test_reaction", "npcf_test_tech"],
    };
    const r = spawnNpc({ combatantId: "c1", npcClass: mixedClass, tier: 1, compendium: comp });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.value.base.npcFeatureEffectIds ?? []).sort()).toEqual(
      ["npcf_test_reaction", "npcf_test_tech", "npcf_test_trait"].sort(),
    );
    // The System feature's id lands in equippedSystems and NEVER also in npcFeatureEffectIds —
    // the double-gather exclusion (Q1 pin 1).
    expect(r.value.base.equippedSystems?.map((s) => s.id)).toEqual(["npcf_test_system"]);
    expect(r.value.base.npcFeatureEffectIds ?? []).not.toContain("npcf_test_system");
  });

  test("no fielded feature is left with zero gather vectors: a merged feature with no id contributes nothing to either list, honest degrade", () => {
    // A feature missing `id` (malformed data) is skipped by BOTH the equippedSystems freeze and
    // the npcFeatureEffectIds freeze — neither list ever carries an undefined entry.
    const noId = { name: "No Id Trait", type: "Trait" };
    const comp = new Compendium([
      parsePack({
        manifest: { name: "synthetic-no-id-feature", author: "test", version: "0.0.1" },
        items: { npc_feature: [{ id: "npcf_no_id_placeholder", ...noId }] },
      }),
    ]);
    const cls: NpcClassBlock = {
      id: "npcc_no_id",
      name: "No Id",
      stats: { hp: 10 },
      base_features: [],
    };
    const r = spawnNpc({ combatantId: "c1", npcClass: cls, tier: 1, compendium: comp });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.npcFeatureEffectIds).toBeUndefined();
  });

  describe("real v3 fixture: no double-gather (pin 1.4a)", () => {
    const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
    const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
    const cataphractClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;

    test("a spawned Cataphract's Point-Defense Shield (System) rides equippedSystems/SYSTEM_VECTOR exactly once, and Trample (Trait) rides npcFeatureEffectIds/PILOT_EFFECT_VECTOR exactly once — never both", () => {
      const r = spawnNpc({ combatantId: "cataphract-1", npcClass: cataphractClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const PDS = "npcf_point_defense_shield_cataphract";
      const TRAMPLE = "npcf_trample_cataphract";

      // Frozen-list disjointness — the shape the freeze in `spawn/npc.ts` guarantees.
      expect(r.value.base.equippedSystems?.map((s) => s.id)).toContain(PDS);
      expect(r.value.base.equippedSystems?.map((s) => s.id)).not.toContain(TRAMPLE);
      expect(r.value.base.npcFeatureEffectIds).toContain(TRAMPLE);
      expect(r.value.base.npcFeatureEffectIds ?? []).not.toContain(PDS);

      // Gather-count witness: an overlay entry per real id, each with a distinguishable
      // `on:"action"` triggered clause (mirrors `loader.test.ts`'s pg_mobility_hardsuit shape),
      // driven through the ACTUAL gather composition (`gatherHandlersAt`, which walks
      // STATUS_VECTOR + PILOT_EFFECT_VECTOR + SYSTEM_VECTOR) rather than the frozen arrays
      // directly — this is what would catch a Markerlight-class double-gather (a feature
      // reachable through TWO vectors at once) even if the frozen-array assertions above
      // somehow missed it.
      const overlay = loadOverlay([
        { id: PDS, effects: [{ kind: "triggered", on: "action", effect: [{ op: "add_status", status: "PDS_MARK", target: "self" }] }] },
        { id: TRAMPLE, effects: [{ kind: "triggered", on: "action", effect: [{ op: "add_status", status: "TRAMPLE_MARK", target: "self" }] }] },
      ]);
      let state: EncounterState = emptyEncounter("enc", "Arena");
      state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
      const handlers = gatherHandlersAt({ state, carrierId: r.value.id, overlay, family: "action" });
      const countMarking = (statusName: string): number =>
        handlers.filter((h) => h.effect.kind === "triggered" && h.effect.effect.some((op) => op.op === "add_status" && op.status === statusName)).length;
      expect(countMarking("PDS_MARK")).toBe(1);
      expect(countMarking("TRAMPLE_MARK")).toBe(1);
    });
  });

  describe("real v3 fixture: Traits are never System Trauma targets (pin 1.4b)", () => {
    const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
    const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
    const berserkerClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_berserker")!;

    test("a spawned Berserker's System Trauma destroy-target set is empty — RAW Core p.282: \"Because Traits aren't systems, they can't be disabled or destroyed\"", () => {
      const r = spawnNpc({ combatantId: "berserker-1", npcClass: berserkerClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      // The Berserker's non-weapon features (Stampede Defense, Avalanche Charge, Aggression) are
      // all Trait-typed — none is System-typed, so `base.equippedSystems` is empty/omitted. The
      // System Trauma destroy-target set (`tables.ts`'s internal `allValidSystemIndices`) is
      // derived SOLELY by reducing `base.equippedSystems ?? []`, so an empty/omitted
      // `equippedSystems` IS the empty target set — there is no other input to that reduction.
      expect(r.value.base.equippedSystems ?? []).toEqual([]);
      // Confirm the Traits landed somewhere real (the gather vector, not silently dropped) —
      // otherwise "no System Trauma target" would be trivially true for the wrong reason.
      expect(r.value.base.npcFeatureEffectIds).toContain("npcf_stampede_defense_berserker");
    });

    test("driven through resolveStructureDamage on the real Berserker: a 2-4/4-6(system) row destroys the Chain Axe mount, never a Trait — Core p.80 category-flip", () => {
      // Same spawn as above, but this time the pin is proven on the OUTPUT of the real
      // System Trauma engine (`resolveStructureDamage`, `tables.ts:457`), not just on the input
      // `allValidSystemIndices` reduces over. `equippedSystems` is empty (proven above), so
      // `allValidSystemIndices` can NEVER return a valid system index for this NPC — meaning
      // the "system" category is structurally unreachable on a Berserker, and the mandatory
      // category-flip (Core p.80: the rolled category has no valid choice → the OTHER category)
      // must send every System Trauma roll — even one that rolls "system" (d6 4-6) — to the
      // Berserker's one real mount (its Chain Axe, frozen at `npc:0`) instead.
      const r = spawnNpc({ combatantId: "berserker-1", npcClass: berserkerClass, tier: 1, compendium: v3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const TRAIT_IDS = [
        "npcf_stampede_defense_berserker",
        "npcf_aggression_berserker",
        "npcf_avalanche_charge_berserker",
      ];
      // marked:1 -> rollD6Pool draws ONE face; scripted 3 -> lowest=3 (the 2-4 "System Trauma"
      // row). The second scripted roll is the row's own category d6 (`tables.ts`'s `cat`); 5
      // lands 4-6, the "system"-preferred half — the harder case for this pin, since it forces
      // the category-flip logic to actually run rather than mount being asked for directly.
      const res = resolveStructureDamage({
        combatant: r.value,
        marked: 1,
        remainingStructure: r.value.base.maxStructure ?? 1,
        dice: scriptedDiceSource([3, /* cat */ 5]),
        turnOrdinal: 0,
      });
      const witness = res.steps.find((s) => s.op === "table_check") as TableCheckStep | undefined;
      expect(witness?.row).toBe("System Trauma");
      const destroyItemSteps = res.steps.filter((s) => s.op === "destroy_item") as {
        op: "destroy_item";
        target: string;
        key: string;
        destroyed: boolean;
      }[];
      // The ONLY thing destroyed is the Chain Axe weapon instance on mount 0 (`npc:0`) — the
      // category-flip landed on "mount", exactly as the empty `equippedSystems` set demands.
      expect(destroyItemSteps).toEqual([{ op: "destroy_item", target: "berserker-1", key: "npc:0", destroyed: true }]);
      // None of the three Trait feature ids is ever an item-destruction target — they aren't
      // system/weapon instance keys at all, so this also guards against a future regression
      // that starts keying a destroy step off a feature id directly.
      for (const traitId of TRAIT_IDS) {
        expect(destroyItemSteps.some((s) => s.key === traitId)).toBe(false);
      }
      // No whole-combatant `destroy` step either — this is a System Trauma mount hit, not a
      // Crushing Hit (that would need >=2 ones on the d6 pool, impossible with marked:1).
      expect(res.steps.some((s) => s.op === "destroy")).toBe(false);
      expect(res.warnings.join(" ")).toContain("mount 0");
    });
  });
});

// ── template/optional composition + NPC bonus engine ─────────────────────────────────

describe("spawnNpc composes templates + optional features (npc-deploy-composition Phase 1, real v3 fixture)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const aceClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
  const humanClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_human")!;

  test("resolveOriginFeatures UNIONS the origin-side arrays with the feature-side edges (npc-compendium-rendering Phase 1)", () => {
    // Since `linkV3Features`, a v3 class arrives carrying BOTH mechanisms: synthesized
    // `base_features`/`optional_features` AND its features' own `origin`/`base`. A
    // prefer-explicit short-circuit would then narrow the pool to what the v3 pack itself
    // declared, silently dropping anything a LATER-merged supplementary pack contributes by
    // pointing `origin` at an existing class. Both halves must be offered, exactly once each.
    const supplement = parsePack({
      manifest: { name: "supplementary-ace-optional", author: "test", version: "0.0.1" },
      items: {
        npc_feature: [
          { id: "npcf_supplement_ace_optional", name: "Supplement Optional", origin: "npcc_ace", type: "Trait" },
          { id: "npcf_supplement_ace_base", name: "Supplement Base", origin: "npcc_ace", type: "Trait", base: true },
        ],
      },
    });
    const merged = new Compendium([
      loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")))),
      supplement,
    ]);
    const ace = (merged.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;
    const pool = resolveOriginFeatures({
      originId: ace.id,
      explicitBase: ace.base_features,
      explicitOptional: ace.optional_features,
      compendium: merged,
    });
    const baseIds = pool.base.map((f) => f.id);
    const optionalIds = pool.optional.map((f) => f.id);
    // The pack's own three base / five optional survive, each listed exactly once...
    expect(baseIds.filter((id) => id === "npcf_missile_launcher_ace").length).toBe(1);
    expect(optionalIds.filter((id) => id === "npcf_strafe_ace").length).toBe(1);
    expect(baseIds.length).toBe(4);
    expect(optionalIds.length).toBe(6);
    // ...and the supplementary pack's two land in the right buckets.
    expect(baseIds).toContain("npcf_supplement_ace_base");
    expect(optionalIds).toContain("npcf_supplement_ace_optional");
    // No id straddles the two buckets.
    expect(baseIds.filter((id) => optionalIds.includes(id))).toEqual([]);
  });

  test("GRUNT's Chaff (hp:1 overwrite) beats both a high base HP and a stacked additive optional bonus", () => {
    // Human's base HP is 6; Grunt's Chaff overwrites HP to 1 unconditionally (a Trait base
    // feature — proof the pre-pass isn't weapon-only). The chosen optional `npcf_veteran_human`
    // ALSO targets hp, additively, +2 at tier 1 — overwrite must still win outright (Bonus.Int
    // precedence: overwrite ignores the base AND every other bonus, additive included).
    const r = spawnNpc({
      combatantId: "c1",
      npcClass: humanClass,
      tier: 1,
      compendium: v3,
      templateIds: ["npct_grunt"],
      optionalFeatureIds: ["npcf_veteran_human"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.maxHp).toBe(1);
    // Weak's structure/stress overwrite (also `npct_grunt` base) applies the same way.
    expect(r.value.base.maxStructure).toBe(1);
    expect(r.value.base.maxStress).toBe(1);
  });

  test("Veteran + Elite stack their Reinforced structure bonuses additively: 1 base + 1 + 1 = 3", () => {
    const r = spawnNpc({
      combatantId: "c1",
      npcClass: aceClass,
      tier: 1,
      compendium: v3,
      templateIds: ["npct_veteran", "npct_elite"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.maxStructure).toBe(3);
    expect(r.value.base.maxStress).toBe(3);
    // Both templates' base features (weapons/traits) merged in too — sanity, not the point of this pin.
    expect(r.value.templateIds).toEqual(["npct_veteran", "npct_elite"]);
  });

  test("`npcf_kai_bioplating_assassin` (a CLASS base feature, not a template) contributes its agility +1 — proof the pass covers every merged feature, not just template ones", () => {
    // Real v3/v2 data: Kai Bioplating is a `base: true` feature of `npcc_assassin` itself (no
    // template applied at all here) — the bonus pre-pass must still pick it up.
    const assassinClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_assassin")!;
    const r = spawnNpc({ combatantId: "c1", npcClass: assassinClass, tier: 1, compendium: v3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Base agility at tier 1 is 2 (`stats.agility: [2,3,4]`); Kai Bioplating adds +1.
    expect(r.value.base.agility).toBe(3);
  });

  test("Ship's Massive Size sets Size 4 (`npc-gaps` 1.6): its `override: true` is an overwrite, so a Size-1 Assault and a Size-3 Goliath both spawn Size 4, not 5 and 7", () => {
    // RAW (Ship template, Massive Size): "The Ship is Size 4." The v3 bonus is
    // `{ id: "size", val: 4, override: true }`; COMP/CON's `Bonus.ts` reads only `overwrite`, so it
    // adds instead. `decisions/0122`: the structured flag says "set", and the print agrees.
    const assaultClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_assault")!;
    const goliathClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_goliath")!;
    expect(resolveNpcStats(assaultClass, 1).size).toBe(1);
    expect(resolveNpcStats(goliathClass, 1).size).toBe(3);
    for (const npcClass of [assaultClass, goliathClass]) {
      const r = spawnNpc({ combatantId: "c1", npcClass, tier: 1, compendium: v3, templateIds: ["npct_ship"] });
      if (!r.ok) throw new Error(r.error);
      expect([npcClass.id, r.value.base.size]).toEqual([npcClass.id, 4]);
    }
  });

  test("Evasive and Legion raise Evasion and E-Defense to 20 at most (`npc-gaps` 1.7: \"to a maximum of 20\")", () => {
    const byId = (id: string) => (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === id)!;
    const ultra = (id: string, feature: string, tier: 1 | 2 | 3) => {
      const r = spawnNpc({ combatantId: "c1", npcClass: byId(id), tier, compendium: v3, templateIds: ["npct_ultra"], optionalFeatureIds: [feature] });
      if (!r.ok) throw new Error(r.error);
      return r.value.base;
    };
    // Tier-3 Ace: Evasion 18, +4 would be 22. Tier-1 Ace: 4 points of headroom, the full +4.
    expect(resolveNpcStats(byId("npcc_ace"), 3).evasion).toBe(18);
    expect(ultra("npcc_ace", "npcf_evasive_ultra", 3).evasion).toBe(20);
    expect(ultra("npcc_ace", "npcf_evasive_ultra", 1).evasion).toBe(resolveNpcStats(byId("npcc_ace"), 1).evasion + 4);
    // Tier-3 Witch: E-Defense 20 already; Legion leaves it at 20.
    expect(resolveNpcStats(byId("npcc_witch"), 3).edef).toBe(20);
    expect(ultra("npcc_witch", "npcf_legion_ultra", 3).edef).toBe(20);
  });

  test("`activations`/`activations_pct` are honored (`npc-multi-activation`, `decisions/0071`) — `deploy_count`/`sizes` stay skipped", () => {
    // ELITE's Ready And Waiting grants `activations +1` — it freezes `base.extraActivations`
    // (NOT a field literally named `activations`, which never exists on `CombatantBase`), and
    // `activations` does NOT appear in `skippedBonusIds` — it is honored, not skipped. None of
    // ELITE's OTHER stats (structure/stress, the Reinforced bonus) are perturbed by the
    // activation-bonus split.
    const elite = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3, templateIds: ["npct_elite"] });
    expect(elite.ok).toBe(true);
    if (!elite.ok) return;
    expect((elite.value.base as Record<string, unknown>).activations).toBeUndefined();
    expect(elite.value.base.extraActivations).toBe(1);
    expect(elite.value.base.activationsPctThreshold).toBeUndefined();

    // ULTRA's Shock And Awe grants BOTH `activations +1` and `activations_pct: 5` — it freezes
    // both frozen components; the pct threshold is the raw `val`, never a resolved bonus/count.
    const ultra = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3, templateIds: ["npct_ultra"] });
    expect(ultra.ok).toBe(true);
    if (!ultra.ok) return;
    expect(ultra.value.base.extraActivations).toBe(1);
    expect(ultra.value.base.activationsPctThreshold).toBe(5);

    // `activations`/`activations_pct` do NOT appear in `skippedBonusIds` (the pre-pass
    // return, not carried onto the spawned `Combatant` — read it directly off
    // `applyNpcStatBonuses`, the same way the CLI's skip note does). `deploy_count`/`sizes`
    // are unrelated bonus ids that remain visibly skipped — this pin isn't a blanket
    // "everything is honored now," just these two named ids.
    const eliteComposition = composeNpcFeatures({ npcClass: aceClass, templateIds: ["npct_elite"], optionalFeatureIds: [], compendium: v3 });
    const eliteBonusPass = applyNpcStatBonuses({
      stats: resolveNpcStats(aceClass, 1),
      features: eliteComposition.features,
      tier: 1,
    });
    expect(eliteBonusPass.skippedBonusIds).not.toContain("activations");
    expect(eliteBonusPass.skippedBonusIds).not.toContain("activations_pct");

    const ultraComposition = composeNpcFeatures({ npcClass: aceClass, templateIds: ["npct_ultra"], optionalFeatureIds: [], compendium: v3 });
    const ultraBonusPass = applyNpcStatBonuses({
      stats: resolveNpcStats(aceClass, 1),
      features: ultraComposition.features,
      tier: 1,
    });
    expect(ultraBonusPass.skippedBonusIds).not.toContain("activations");
    expect(ultraBonusPass.skippedBonusIds).not.toContain("activations_pct");
  });

  test("`deploy_count`/`sizes` remain skipped-by-design (unrelated to the activation-bonus honoring above)", () => {
    // A synthetic feature carrying both ids alongside a recognized `hp` bonus — proves the
    // skip list still fires for ids this engine genuinely doesn't model, post-2.1.
    const syntheticSkips = {
      id: "npcf_synthetic_deploy_size_skip_test",
      name: "Synthetic Deploy/Size Skip Test",
      origin: "npcc_ace",
      type: "Trait",
      bonuses: [
        { id: "hp", val: 1 },
        { id: "deploy_count", val: 2 },
        { id: "sizes", val: "1,1" },
      ],
    };
    const comp = new Compendium([
      loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")))),
      parsePack({
        manifest: { name: "synthetic-deploy-size-skip", author: "test", version: "0.0.1" },
        items: { npc_feature: [syntheticSkips] },
      }),
    ]);
    const composition = composeNpcFeatures({ npcClass: aceClass, templateIds: [], optionalFeatureIds: ["npcf_synthetic_deploy_size_skip_test"], compendium: comp });
    const bonusPass = applyNpcStatBonuses({ stats: resolveNpcStats(aceClass, 1), features: composition.features, tier: 1 });
    expect(bonusPass.skippedBonusIds).toContain("deploy_count");
    expect(bonusPass.skippedBonusIds).toContain("sizes");
    expect(bonusPass.extraActivations).toBeUndefined();
    expect(bonusPass.activationsPctThreshold).toBeUndefined();
  });

  test("maxHeat stays omitted (Biological) AFTER the bonus pass runs (order-of-operations invariant)", () => {
    // Human is Biological (`heatcap: 0`) — applying Grunt (unrelated hp/structure/stress
    // overwrites, no heatcap bonus) must still leave maxHeat omitted: the omission-derivation
    // reads the POST-bonus heatcap, and an absent heatcap bonus leaves 0 untouched.
    const r = spawnNpc({ combatantId: "c1", npcClass: humanClass, tier: 1, compendium: v3, templateIds: ["npct_grunt"] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.base.maxHeat).toBeUndefined();

    // Conversely, a synthetic heatcap bonus DOES flip a 0-cap class to a real number — proving the
    // order is "bonus pass, THEN derive presence/absence," not the other way around.
    const syntheticHeatBoost = {
      id: "npcf_synthetic_heatcap_boost",
      name: "Synthetic Heatcap Boost",
      origin: "npcc_human",
      type: "Trait",
      bonuses: [{ id: "heatcap", val: 5 }],
    };
    const comp = new Compendium([
      loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")))),
      parsePack({
        manifest: { name: "synthetic-heatcap", author: "test", version: "0.0.1" },
        items: { npc_feature: [syntheticHeatBoost] },
      }),
    ]);
    const r2 = spawnNpc({
      combatantId: "c1",
      npcClass: humanClass,
      tier: 1,
      compendium: comp,
      optionalFeatureIds: ["npcf_synthetic_heatcap_boost"],
    });
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.value.base.maxHeat).toBe(5);
  });

  test("dedup: the same optional feature id listed twice merges only once", () => {
    const r = spawnNpc({
      combatantId: "c1",
      npcClass: aceClass,
      tier: 1,
      compendium: v3,
      optionalFeatureIds: ["npcf_bombing_bay_ace", "npcf_bombing_bay_ace"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const bombingBayRows = (r.value.base.npcFeatures ?? []).filter((f) => f.name === "Bombing Bay");
    expect(bombingBayRows).toHaveLength(1);
  });

  test("instance ids stay positional over the MERGED feature list, and are stable across repeated spawns", () => {
    // Merged order: class base (SSC Flight[0,sys], Missile Launcher[1,wpn], Barrel Roll[2,rxn])
    // → (no templates) → chosen class optional Missile Swarm[3,wpn].
    const spawnOnce = () =>
      spawnNpc({
        combatantId: "c1",
        npcClass: aceClass,
        tier: 1,
        compendium: v3,
        optionalFeatureIds: ["npcf_missile_swarm_ace"],
      });
    const r1 = spawnOnce();
    const r2 = spawnOnce();
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    const idOf = (r: typeof r1, weaponId: string) => r.value.base.weapons?.find((w) => w.id === weaponId)?.instanceId;
    expect(idOf(r1, "npcf_missile_launcher_ace")).toBe("npc:1");
    expect(idOf(r1, "npcf_missile_swarm_ace")).toBe("npc:3");
    // Stable across repeated calls with identical args (deterministic, not random).
    expect(idOf(r2, "npcf_missile_launcher_ace")).toBe(idOf(r1, "npcf_missile_launcher_ace"));
    expect(idOf(r2, "npcf_missile_swarm_ace")).toBe(idOf(r1, "npcf_missile_swarm_ace"));
  });

  test("templateIds freezes only the templates that actually resolved (honest degrade), omitted entirely when empty", () => {
    const r0 = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3 });
    expect(r0.ok).toBe(true);
    if (r0.ok) expect(r0.value.templateIds).toBeUndefined();

    const r1 = spawnNpc({
      combatantId: "c1",
      npcClass: aceClass,
      tier: 1,
      compendium: v3,
      templateIds: ["npct_veteran", "npct_does_not_exist"],
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) expect(r1.value.templateIds).toEqual(["npct_veteran"]);
  });

  test("noCrits clears by template identity (Veteran/Ultra), stays set for every other combination", () => {
    const base = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3 });
    if (base.ok) expect(base.value.base.noCrits).toBe(true);

    const elite = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3, templateIds: ["npct_elite"] });
    if (elite.ok) expect(elite.value.base.noCrits).toBe(true); // Elite is NOT the RAW exception

    const veteran = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3, templateIds: ["npct_veteran"] });
    if (veteran.ok) expect(veteran.value.base.noCrits).toBeUndefined();

    const ultra = spawnNpc({ combatantId: "c1", npcClass: aceClass, tier: 1, compendium: v3, templateIds: ["npct_ultra"] });
    if (ultra.ok) expect(ultra.value.base.noCrits).toBeUndefined();
  });

  test("granted actionIds freeze composite `<featureId>:<index>` for template-borne action features", () => {
    // Veteran's `npcf_parting_gift_veteran` (an OPTIONAL feature of the template) carries one
    // `actions[]` entry (Self-Destruct) — chosen here to prove the freeze also covers a
    // template's OPTIONAL list, not just its base features.
    const r = spawnNpc({
      combatantId: "c1",
      npcClass: aceClass,
      tier: 1,
      compendium: v3,
      templateIds: ["npct_veteran"],
      optionalFeatureIds: ["npcf_parting_gift_veteran"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toContain("npcf_parting_gift_veteran:0");
    // Ace's own base Barrel Roll reaction also freezes (class-base action, unaffected by templates).
    expect(grantedKeys(r.value.base)).toContain("npcf_barrel_roll_ace:0");
  });
});

describe("composeNpcFeatures + computeNpcOptionalBudgets (npc-deploy-composition Phase 1, budget arithmetic)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const aceClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;

  test("class default budget is {min:0, max:2} when the class sets no explicit override", () => {
    const composition = composeNpcFeatures({ npcClass: aceClass, templateIds: [], optionalFeatureIds: [], compendium: v3 });
    const budgets = computeNpcOptionalBudgets({ npcClass: aceClass, templates: composition.templates, tier: 1 });
    expect(budgets.classBudget).toEqual({ sourceId: "npcc_ace", min: 0, max: 2 });
    expect(budgets.templateBudgets).toEqual([]);
  });

  test("Elite tops up the class budget by exactly 1 (its own list offers nothing)", () => {
    const composition = composeNpcFeatures({
      npcClass: aceClass,
      templateIds: ["npct_elite"],
      optionalFeatureIds: [],
      compendium: v3,
    });
    const budgets = computeNpcOptionalBudgets({ npcClass: aceClass, templates: composition.templates, tier: 1 });
    expect(budgets.classBudget).toEqual({ sourceId: "npcc_ace", min: 1, max: 3 });
    expect(budgets.templateBudgets).toEqual([{ sourceId: "npct_elite", min: 0, max: 0 }]);
  });

  test("Veteran's own-list budget scales by `optionalPerTier * tier` (1 × tier 2 = 2)", () => {
    const composition = composeNpcFeatures({
      npcClass: aceClass,
      templateIds: ["npct_veteran"],
      optionalFeatureIds: [],
      compendium: v3,
    });
    const budgets = computeNpcOptionalBudgets({ npcClass: aceClass, templates: composition.templates, tier: 2 });
    expect(budgets.templateBudgets).toEqual([{ sourceId: "npct_veteran", min: 2, max: 2 }]);
    // The class budget is untouched by Veteran (it carries no `optionalClassMin/Max`).
    expect(budgets.classBudget).toEqual({ sourceId: "npcc_ace", min: 0, max: 2 });
  });

  test("a synthetic template's full budget shape (own list + class top-up, both PerTier) composes correctly", () => {
    // No shipped template exercises every field at once — a synthetic one proves the full
    // formula (decision 8) rather than just the two real-data slices above.
    const synthetic: NpcTemplateBlock = {
      id: "npct_synthetic",
      name: "Synthetic",
      optionalMin: 1,
      optionalMax: 2,
      optionalPerTier: 1,
      optionalClassMin: 1,
      optionalClassMax: 1,
      optionalClassPerTier: 1,
    };
    const comp = new Compendium([
      loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp")))),
      parsePack({
        manifest: { name: "synthetic-template", author: "test", version: "0.0.1" },
        items: { npc_template: [synthetic] },
      }),
    ]);
    const composition = composeNpcFeatures({
      npcClass: aceClass,
      templateIds: ["npct_synthetic"],
      optionalFeatureIds: [],
      compendium: comp,
    });
    const budgets = computeNpcOptionalBudgets({ npcClass: aceClass, templates: composition.templates, tier: 2 });
    // Own list: min 1 + 1*2 = 3, max 2 + 1*2 = 4.
    expect(budgets.templateBudgets).toEqual([{ sourceId: "npct_synthetic", min: 3, max: 4 }]);
    // Class top-up: min 0 + 1 + 1*2 = 3, max 2 + 1 + 1*2 = 5.
    expect(budgets.classBudget).toEqual({ sourceId: "npcc_ace", min: 3, max: 5 });
  });
});

// ── printed-mech state: deploy-seed + breadcrumbs ────────────────────────────────────

describe("spawnMech seeds from printedMechs + sets commit breadcrumbs (printed-mech-state)", () => {
  test("a pristine pilot (no printedMechs entry) deploys full + full Repair Cap", () => {
    const pilot = everestPilot();
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { mechs } = compute(pilot, compendium);
    expect(r.value.current.hp).toBe(r.value.base.maxHp);
    // Repair Cap remaining rides the generic resource under "repair_cap", seeded to the
    // computed repcap max when the mech is pristine.
    expect(r.value.current.resources?.repair_cap).toBe(mechs[0]!.stats.repcap);
    // Breadcrumbs: mech id + pilot id, for the post-fight commit writeback.
    expect(r.value.sourcePrintedMechId).toBe("m1");
    expect(r.value.pilotId).toBe("p1");
  });

  test("a damaged printed mech carries reduced HP/structure and spent Repair Cap into deploy", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { hp: 3, structure: 2, repairsRemaining: 1 } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.hp).toBe(3);
    expect(r.value.current.structure).toBe(2);
    // stress was absent in the record → pristine (full).
    expect(r.value.current.stress).toBe(r.value.base.maxStress ?? undefined);
    expect(r.value.current.resources?.repair_cap).toBe(1);
    // Heat is never carried (Rest-cleared) — always seeds 0.
    expect(r.value.current.heat).toBe(0);
  });
});

describe("spawnMech freezes base.pilotBlock (pilots-on-foot-combat D2, Phase 2)", () => {
  test("freezes the ComputedPilotStats 10-field seam + callsign/name, matching spawnPilot's own read of the same block", () => {
    const pilot = everestPilot();
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { pilot: computedPilot } = compute(pilot, compendium);
    const block = r.value.base.pilotBlock;
    expect(block).toBeDefined();
    expect(block?.callsign).toBe("RAVEN");
    expect(block?.name).toBe("Test Pilot");
    expect(block?.hp).toBe(computedPilot.combat.hp);
    expect(block?.armor).toBe(computedPilot.combat.armor);
    expect(block?.evasion).toBe(computedPilot.combat.evasion);
    expect(block?.edef).toBe(computedPilot.combat.edef);
    expect(block?.speed).toBe(computedPilot.combat.speed);
    expect(block?.size).toBe(computedPilot.combat.size);
    expect(block?.sensorRange).toBe(computedPilot.combat.sensorRange);
    expect(block?.save).toBe(computedPilot.combat.save);
    expect(block?.attackBonus).toBe(computedPilot.combat.attackBonus);
  });

  test("callsign falls back to name when blank (mirrors spawnPilot's own fallback)", () => {
    const pilot = everestPilot();
    pilot.callsign = "";
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotBlock?.callsign).toBe("Test Pilot");
  });

  test("freezes the pilot's gear-weapon WeaponProfiles via the pilotgear:${i} namespace, matching spawnPilot verbatim", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_light_a_c"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const weapons = r.value.base.pilotBlock?.weapons ?? [];
    expect(weapons.length).toBe(1);
    expect(weapons[0]!.id).toBe("pg_light_a_c");
    expect(weapons[0]!.instanceId).toBe("pilotgear:0");
    // The landmine pin: `pg_light_a_c`'s compendium `type` is `"Weapon"`, the pilot-gear-KIND
    // classifier (armor/utility/weapon), not a mech weapon-class value — `normalizeWeaponType`'s
    // closed set correctly drops it rather than freezing a false "Weapon" weapon class.
    expect(weapons[0]!.type).toBeUndefined();
  });

  test("a gearless pilot freezes weapons: [] (empty, not omitted — a mech always carries a pilotBlock)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotBlock?.weapons).toEqual([]);
  });
});

describe("spawnMech re-seeds Eject persistence on redeploy (pilots-on-foot-combat D9.5)", () => {
  test("no ejectSpent marker → no Eject-lockout resource, no Impaired status (the ordinary case)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.resources?.eject_lockout).toBeUndefined();
    expect(r.value.statuses).toEqual([]);
  });

  test("ejectSpent: true re-seeds the Eject-lockout resource AND Impaired — the exact `destroyed`-marker re-seed pattern", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { ejectSpent: true } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.resources?.eject_lockout).toBe(1);
    expect(r.value.statuses).toEqual([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
  });

  test("ejectSpent composes with ordinary attrition (both re-seed together)", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { hp: 4, ejectSpent: true } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.hp).toBe(4);
    expect(r.value.current.resources?.eject_lockout).toBe(1);
  });
});

describe("spawnMech re-seeds destroyedItems on redeploy (system-trauma-destruction Phase 3)", () => {
  test("no destroyedItems marker → no destroyed:<key> resources (the ordinary case)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.resources?.["destroyed:0:0"]).toBeUndefined();
  });

  test("destroyedItems re-seeds a destroyed:<key> resource marker for each persisted key", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { destroyedItems: ["0:0", "system:1"] } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.resources?.["destroyed:0:0"]).toBe(1);
    expect(r.value.current.resources?.["destroyed:system:1"]).toBe(1);
  });

  test("destroyedItems composes with ordinary attrition + ejectSpent (all re-seed together)", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { hp: 4, ejectSpent: true, destroyedItems: ["1:0"] } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.hp).toBe(4);
    expect(r.value.current.resources?.eject_lockout).toBe(1);
    expect(r.value.current.resources?.["destroyed:1:0"]).toBe(1);
  });
});

describe("spawnMech re-seeds limitedUsed on redeploy (LL0 DSL Primitives III, P5, rest_limited_charge_replenish)", () => {
  test("no limitedUsed marker → no limited:<key> resources (the ordinary case)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState?.["0:0"]?.uses).toBeUndefined();
  });

  test("limitedUsed re-seeds a limited:<key> resource with the persisted consumed COUNT for each key", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { limitedUsed: { "0:0": 2, "1:0": 1 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState?.["0:0"]?.uses).toBe(2);
    expect(r.value.current.affordanceState?.["1:0"]?.uses).toBe(1);
  });

  test("limitedUsed composes with ordinary attrition + destroyedItems (all re-seed together)", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { hp: 4, destroyedItems: ["1:0"], limitedUsed: { "0:0": 1 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.hp).toBe(4);
    expect(r.value.current.resources?.["destroyed:1:0"]).toBe(1);
    expect(r.value.current.affordanceState?.["0:0"]?.uses).toBe(1);
  });
});

describe("spawnMech re-seeds the affordanceState ledger on redeploy (affordance-table Phase 2.1)", () => {
  // The re-seed has to hit BOTH ledgers, and this is not decoration: `limitedUsedCounts` — the
  // commit extractor's read — moved onto `current.affordanceState` in 2.1, so a redeploy that
  // restored only the prefixed `resources` slot would hand the NEXT commit an empty ledger and
  // silently give the charge back. Full Repair is supposed to be the only thing that clears it.
  test("limitedUsed re-seeds the ledger's `uses` beside its limited:<key> resource", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { limitedUsed: { "0:0": 2, "1:0": 1 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState).toEqual({ "0:0": { uses: 2 }, "1:0": { uses: 1 } });
  });

  test("limitedSystemUsed re-seeds the SAME flat ledger under its granted-action affordance key — one table, two disjoint id namespaces", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 2 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState).toEqual({ "0:0": { uses: 1 }, "ms_sys_a:0": { uses: 2 } });
  });

  test("no persisted charges → NO affordanceState field at all (sparse, exactly like a fresh spawn)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState).toBeUndefined();
  });
});

describe("spawnMech re-seeds limitedSystemUsed on redeploy (LL0 DSL Primitives IV, P4, limited_system_charge_namespace)", () => {
  test("no limitedSystemUsed marker → no affordanceState uses (the ordinary case)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState?.["ms_sys_a:0"]?.uses).toBeUndefined();
  });

  test("limitedSystemUsed re-seeds affordanceState[<id>].uses with the persisted consumed COUNT for each granted-action id", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { limitedSystemUsed: { "ms_sys_a:0": 2, "ms_sys_b:0": 1 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState?.["ms_sys_a:0"]?.uses).toBe(2);
    expect(r.value.current.affordanceState?.["ms_sys_b:0"]?.uses).toBe(1);
  });

  test("limitedSystemUsed composes with limitedUsed + ordinary attrition (both bags re-seed together, in their own separate namespaces)", () => {
    const pilot = everestPilot();
    pilot.printedMechs = { m1: { hp: 4, limitedUsed: { "0:0": 1 }, limitedSystemUsed: { "ms_sys_a:0": 1 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.hp).toBe(4);
    expect(r.value.current.affordanceState?.["0:0"]?.uses).toBe(1);
    expect(r.value.current.affordanceState?.["ms_sys_a:0"]?.uses).toBe(1);
  });

  // The capture keys a pooled charge by its pool name; this is the other half of the round
  // trip. The re-seed writes the key verbatim, and both walls read `limited.pool ?? key`, so a
  // persisted pool count has to close the real affordance, not just sit in the ledger.
  test("pooled-limited-charge-redeploy: a persisted POOL key (ms_turret_drones: 3) closes the real ms_turret_drones:0 on the action bar AND at checkGrantedActionLegality", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_turret_drones"];
    pilot.printedMechs = { m1: { limitedSystemUsed: { ms_turret_drones: 3 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.current.affordanceState).toEqual({ ms_turret_drones: { uses: 3 } });
    const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
    const row = enumerateActions({ combatant: r.value, compendium, budget: { actions: 2, move: 4, actionUses: {} } }).find((d) => d.id === "ms_turret_drones:0");
    expect(row?.usedUp).toBe(true);
    const v = checkGrantedActionLegality({ state, actor: "c1", action: "ms_turret_drones:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already spent");
  });

  // Control for the test above: with fewer than max charges persisted the same row stays open,
  // so `usedUp: true` there is the count talking, not some other wall.
  test("pooled-limited-charge-redeploy: a partially spent pool (ms_turret_drones: 2 of 3) leaves the row open", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_turret_drones"];
    pilot.printedMechs = { m1: { limitedSystemUsed: { ms_turret_drones: 2 } } };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: r.value })).state;
    const row = enumerateActions({ combatant: r.value, compendium, budget: { actions: 2, move: 4, actionUses: {} } }).find((d) => d.id === "ms_turret_drones:0");
    expect(row?.usedUp).toBe(false);
    expect(checkGrantedActionLegality({ state, actor: "c1", action: "ms_turret_drones:0" })).toEqual({ ok: true, value: undefined });
  });

  // `limitedUsed` (weapon instance keys) and `limitedSystemUsed` (pool names, bare item ids)
  // re-seed into ONE flat ledger. A real freeze gives every weapon a namespaced `instanceId`
  // (`0:0`, `integrated:0`), so neither can overwrite the other.
  test("pooled-limited-charge-redeploy: a real spawn's weapon instance keys never equal a Limited pool key — the flat ledger stays collision-free", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.mounts = [{ type: "Main", slots: [{ weaponId: "mw_fuel_rod_gun" }] }];
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_pattern_a_smoke_charges", "ms_turret_drones"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const weapons = r.value.base.weapons ?? [];
    const weaponKeys = weapons.map(weaponInstanceKey);
    const poolKeys = Object.values(frozenPools(r.value.base) ?? {}).flatMap((limited) => (limited.pool ? [limited.pool] : []));
    expect(weapons.some((w) => w.limited !== undefined)).toBe(true);
    expect(weapons.every((w) => w.instanceId !== undefined)).toBe(true);
    expect(new Set(poolKeys)).toEqual(new Set([CORE_POWER_POOL, "ms_pattern_a_smoke_charges", "ms_turret_drones"]));
    expect(weaponKeys.filter((k) => poolKeys.includes(k))).toEqual([]);
  });
});

describe("spawnMech — freezes the pilot's active-effect ids (pilot-combat-effects Phase 1)", () => {
  test("a pilot with no talents / core bonuses freezes NO pilotEffectIds (field omitted)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toBeUndefined();
  });

  test("talent ranks freeze CUMULATIVELY (1..N), not just the top rank; core bonuses ride verbatim", () => {
    const pilot = everestPilot();
    // t_ace at rank 2 → both rank ids should freeze (cumulative — mirrors collectPilotBonuses);
    // cb_overpower_caliber is a real GMS core bonus id, frozen verbatim.
    pilot.talents = { t_ace: 2 };
    pilot.coreBonuses = ["cb_overpower_caliber"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toEqual(["t_ace:1", "t_ace:2", "cb_overpower_caliber"]);
  });

  test("freeze is pure over the stored allocation — one id per stored rank, no compendium needed", () => {
    // The freeze doesn't read the compendium (it only produces ids; the stored rank is already
    // reducer-validated at set_talent time), so a world-pack talent the deploy driver didn't
    // load still freezes its rank ids — a missing overlay entry is an honest no-op at gather.
    const pilot = everestPilot();
    pilot.talents = { t_world_pack_talent: 3 };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toEqual(["t_world_pack_talent:1", "t_world_pack_talent:2", "t_world_pack_talent:3"]);
  });
});

describe("spawnMech — does NOT freeze the pilot's gear-effect ids (`session-one-combat-readiness` Phase 3.1, D2 — moved OFF the mech)", () => {
  // These four tests pin that a `spawnMech`'d mech carries NO `pilotGearEffectIds`, regardless
  // of what gear the piloting pilot took. Freezing them onto the mech inverts the vector: the
  // mech's action bar mints and fires pilot-gear rows, the mech gains Flying from its pilot's
  // Mobility Hardsuit on Boost, and an ejected/dismounted pilot has no gear affordances at all.
  // The paired positive (`spawnPilot`/`spawnDismountedPilot` DO carry it) lives in the two
  // describes below, and the real-spawn `enumerateActions`/fire-site proofs live in
  // `pilotGearVectorMove.test.ts`.
  test("a pilot with no gear freezes NO pilotGearEffectIds on the mech (field omitted, unchanged)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
  });

  test("a pilot WITH gear ALSO freezes NO pilotGearEffectIds on the mech — the inverted assertion", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_mobility_hardsuit", "pg_frag_grenades"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
  });

  test("even a world-pack gear id (no compendium entry) freezes NO pilotGearEffectIds on the mech — mirrors the case above, no compendium-lookup escape hatch", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_world_pack_gear"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
  });

  test("pilotEffectIds and frameEffectIds still freeze on the mech as before — ONLY pilotGearEffectIds moved", () => {
    const pilot = everestPilot();
    pilot.talents = { t_ace: 1 };
    pilot.gear = ["pg_mobility_hardsuit"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toEqual(["t_ace:1"]);
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
    expect(r.value.base.frameEffectIds).toEqual([
      "everest_initiative",
      "everest_replaceable_parts",
      "everest_hyperspec_fuel_injector",
      "everest_hyperspec_fuel_injector_boost",
    ]);
  });
});

describe("spawnPilot — seeds the pilot's carried HP (`pilot-wear`)", () => {
  test("a carried currentHp seeds current HP, clamped to the max; absent seeds full", () => {
    const pilot = everestPilot();
    const full = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    if (!full.ok) throw new Error(full.error);
    expect(full.value.current.hp).toBe(full.value.base.maxHp);
    const hurt = spawnPilot({ combatantId: "c1", pilotData: { ...pilot, currentHp: 5 }, compendium });
    if (!hurt.ok) throw new Error(hurt.error);
    expect(hurt.value.current.hp).toBe(5);
    const over = spawnPilot({ combatantId: "c1", pilotData: { ...pilot, currentHp: 99 }, compendium });
    if (!over.ok) throw new Error(over.error);
    expect(over.value.current.hp).toBe(full.value.base.maxHp);
  });
});

describe("spawnPilot — freezes the pilot's gear-effect ids (`session-one-combat-readiness` Phase 3.1, D2 — moved ONTO the pilot)", () => {
  test("a pilot with no gear freezes NO pilotGearEffectIds (field omitted)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: everestPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toBeUndefined();
  });

  test("taken gear ids freeze VERBATIM (native pg_… compendium ids, no synthesis — unlike a frame trait)", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_mobility_hardsuit", "pg_frag_grenades"];
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toEqual(["pg_mobility_hardsuit", "pg_frag_grenades"]);
  });

  test("freeze is pure over the stored gear list — no compendium needed, a world-pack gear id freezes too", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_world_pack_gear"];
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotGearEffectIds).toEqual(["pg_world_pack_gear"]);
  });

  // No pilotEffectIds/frameEffectIds coexistence test here — `spawnPilot` deliberately freezes
  // NO `pilotEffectIds` at all (RAW: no talents fire on foot, see its own doc comment) and no
  // frame (there is no frame on foot), so `pilotGearEffectIds` freezes alone on this carrier.
});

describe("spawnDismountedPilot — freezes the pilot's gear-effect ids too (`session-one-combat-readiness` Phase 3.1, D2 — carried across the mech↔pilot boundary via FrozenPilotBlock)", () => {
  test("a mech whose pilot carries no gear mints a dismounted pilot with NO pilotGearEffectIds (field omitted)", () => {
    const mechResult = spawnMech({ combatantId: "m1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(mechResult.ok).toBe(true);
    if (!mechResult.ok) return;
    const dismounted = spawnDismountedPilot(mechResult.value, "m1:pilot", { grid: "square", x: 1, y: 0 });
    expect(dismounted.base.pilotGearEffectIds).toBeUndefined();
  });

  test("a mech whose pilot carries gear mints a dismounted pilot carrying the SAME gear-effect ids, verbatim", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_mobility_hardsuit", "pg_frag_grenades"];
    const mechResult = spawnMech({ combatantId: "m1", pilotData: pilot, mechIdx: 0, compendium });
    expect(mechResult.ok).toBe(true);
    if (!mechResult.ok) return;
    expect(mechResult.value.base.pilotGearEffectIds).toBeUndefined(); // still not on the MECH itself.
    expect(mechResult.value.base.pilotBlock?.pilotGearEffectIds).toEqual(["pg_mobility_hardsuit", "pg_frag_grenades"]);
    const dismounted = spawnDismountedPilot(mechResult.value, "m1:pilot", { grid: "square", x: 1, y: 0 });
    expect(dismounted.base.pilotGearEffectIds).toEqual(["pg_mobility_hardsuit", "pg_frag_grenades"]);
  });
});

describe("spawnMech — freezes the frame's trait-effect ids (frame_trait_effect_ids foundation, Phase G.1)", () => {
  test("an Everest mech freezes its two frame traits PLUS its core-system entries as base.frameEffectIds", () => {
    // The Everest (mf_standard_pattern_i_everest) carries exactly two traits.json entries:
    // "Initiative" and "Replaceable parts" — no native id, so the freeze SYNTHESIZES one off
    // the frame + trait display names. This pins the exact convention the Everest
    // demand entries (everest_initiative / everest_replaceable_parts) already assume.
    // PLUS the frame's `core_system` (Hyperspec Fuel Injector / "Power Up") — its own
    // activation id, then its granted Boost active-action id (the trailing "(Hyperspec Fuel
    // Injector)" parenthetical stripped for the slug).
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.frameEffectIds).toEqual([
      "everest_initiative",
      "everest_replaceable_parts",
      "everest_hyperspec_fuel_injector",
      "everest_hyperspec_fuel_injector_boost",
    ]);
  });

  test("frameEffectIds and pilotEffectIds freeze independently and coexist on the same combatant", () => {
    const pilot = everestPilot();
    pilot.talents = { t_ace: 1 };
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toEqual(["t_ace:1"]);
    expect(r.value.base.frameEffectIds).toEqual([
      "everest_initiative",
      "everest_replaceable_parts",
      "everest_hyperspec_fuel_injector",
      "everest_hyperspec_fuel_injector_boost",
    ]);
  });

  test("freezeFrameTraitEffectIds — a frame with no traits[] freezes NO ids (field omitted at the call site)", () => {
    expect(freezeFrameTraitEffectIds(undefined)).toEqual([]);
    expect(freezeFrameTraitEffectIds({ name: "Bare Frame" })).toEqual([]); // no `traits` key at all
    expect(freezeFrameTraitEffectIds({ name: "Bare Frame", traits: [] })).toEqual([]);
    expect(freezeFrameTraitEffectIds({ name: "Bare Frame", traits: "not-an-array" })).toEqual([]);
  });

  test("freezeFrameTraitEffectIds — a frame with no resolvable name freezes NO ids (id needs the frame slug)", () => {
    expect(freezeFrameTraitEffectIds({ traits: [{ name: "Orphan Trait" }] })).toEqual([]);
    expect(freezeFrameTraitEffectIds({ name: 42, traits: [{ name: "Orphan Trait" }] })).toEqual([]);
  });

  test("freezeFrameTraitEffectIds — an unnamed/malformed trait entry is skipped, an honest no-op", () => {
    expect(
      freezeFrameTraitEffectIds({
        name: "Test Frame",
        traits: [{ name: "Real Trait" }, {}, { name: "" }, { name: "   " }, null, "not-an-object"],
      }),
    ).toEqual(["test_frame_real_trait"]);
  });

  test("frameEffectEntries — core_system (`ll0-dsl-primitives-2` Phase G.3): the Everest's Hyperspec Fuel Injector synthesizes its own activation id PLUS its Boost active-action id", () => {
    // Real data: frames.json's Everest `core_system` = { name: "Hyperspec Fuel Injector",
    // active_name: "Power Up", frequency: "1/scene", active_actions: [{ name: "Boost
    // (Hyperspec Fuel Injector)", trigger: "1/turn" }] }. This pins the exact synthesized-id +
    // display-name + frequency convention `everest_hyperspec_fuel_injector`'s sidecar entry
    // and the spawn freezes rely on.
    const frame = compendium.getById("frame", EVEREST)!;
    const entries = frameEffectEntries(frame as unknown as Record<string, unknown>);
    expect(entries).toEqual([
      { id: "everest_initiative", name: "Initiative", description: expect.any(String), frequency: "1/scene" },
      { id: "everest_replaceable_parts", name: "Replaceable parts", description: expect.any(String) },
      {
        id: "everest_hyperspec_fuel_injector",
        name: "Power Up",
        description: expect.any(String),
        frequency: "1/scene",
      },
      {
        id: "everest_hyperspec_fuel_injector_boost",
        name: "Boost (Hyperspec Fuel Injector)",
        description: expect.any(String),
        frequency: "1/turn",
      },
    ]);
  });

  test("frameEffectEntries — core_system: a frame with no core_system contributes no extra entries (frameTraitEffectEntries-only output)", () => {
    expect(frameEffectEntries({ name: "Bare Frame", traits: [{ name: "Only Trait" }] })).toEqual([
      { id: "bare_frame_only_trait", name: "Only Trait" },
    ]);
    expect(frameEffectEntries({ name: "Bare Frame" })).toEqual([]);
  });

  test("frameEffectEntries — core_system: an unnamed/malformed core_system is skipped, an honest no-op", () => {
    expect(frameEffectEntries({ name: "Test Frame", core_system: {} })).toEqual([]);
    expect(frameEffectEntries({ name: "Test Frame", core_system: { name: "" } })).toEqual([]);
    expect(frameEffectEntries({ name: "Test Frame", core_system: "not-an-object" })).toEqual([]);
    expect(frameEffectEntries({ name: "Test Frame" })).toEqual([]);
  });

  test("frameEffectEntries — core_system: falls back to `name` when `active_name` is absent; malformed active_actions entries are skipped", () => {
    expect(
      frameEffectEntries({
        name: "Test Frame",
        core_system: {
          name: "Widget",
          active_actions: [{ name: "Real Action", trigger: "1/turn" }, {}, { name: "" }, { name: "   " }, null, "not-an-object"],
        },
      }),
    ).toEqual([
      { id: "test_frame_widget", name: "Widget" },
      { id: "test_frame_widget_real_action", name: "Real Action", frequency: "1/turn" },
    ]);
  });

  test("frameEffectEntries — core_system: an active-action name with NO trailing parenthetical slugifies unchanged (Blackbeard's real 'Omni-harpoon', no numeric cadence — prose trigger)", () => {
    const blackbeard = compendium.getById("frame", "mf_blackbeard")!;
    const entries = frameEffectEntries(blackbeard as unknown as Record<string, unknown>);
    const omni = entries.find((e) => e.name === "Omni-harpoon" && e.id.endsWith("_omni_harpoon"));
    expect(omni).toBeDefined();
    expect(omni!.id).toBe("blackbeard_assault_grapples_omni_harpoon");
    // The RAW `trigger` string here is prose ("You fire grappling harpoons..."), not a "N/grain"
    // cadence — freezeFrameTraitCaps's parseActionFrequency rejects it, so it still lands
    // on `frequency` (this derivation doesn't validate the shape) but never becomes a cap.
    expect(typeof omni!.frequency).toBe("string");
  });

  test("slugifySnake — lowercase snake_case, non-alphanumeric runs collapse to one underscore, trimmed", () => {
    expect(slugifySnake("Everest")).toBe("everest");
    expect(slugifySnake("Replaceable parts")).toBe("replaceable_parts");
    expect(slugifySnake("  Leading/Trailing!! ")).toBe("leading_trailing");
    expect(slugifySnake("Multi   Space--Dash")).toBe("multi_space_dash");
  });
});

describe("spawnMech — freezes frame trait usage caps (ll0-dsl-primitives-2 Phase G.2, everest_initiative's 1/scene cadence)", () => {
  test("an Everest mech freezes the everest_initiative affordance's cap = {grain: 'scene', max: 1} off the trait's own RAW active_effects[0].frequency", () => {
    // The Everest's "Initiative" trait carries `active_effects: [{ frequency: '1/scene', ... }]`
    // (frames.json) — freezeFrameTraitCaps reads it through the SAME
    // frameTraitEffectEntries derivation freezeFrameTraitEffectIds uses, so the id lines up with
    // base.frameEffectIds[0] exactly.
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(findAffordance(r.value.base.affordances, "everest_initiative")?.cap).toEqual({ grain: "scene", max: 1 });
    // "Replaceable parts" carries no active_effects/frequency (a passive stat trait) — no cap.
    expect(findAffordance(r.value.base.affordances, "everest_replaceable_parts")?.cap).toBeUndefined();
    // The core system's activation spends the mech's 1 Core Power (a Limited-shaped cap that
    // persists until Full Repair, whatever frames.json's `frequency` says), plus its granted Boost
    // active-action's own "1/turn" cap off `core_system.active_actions[0].trigger`.
    expect(findAffordance(r.value.base.affordances, "everest_hyperspec_fuel_injector")?.limited).toEqual(CORE_POWER_LIMITED);
    expect(findAffordance(r.value.base.affordances, "everest_hyperspec_fuel_injector_boost")?.cap).toEqual({ grain: "turn", max: 1 });
  });

  test("merges with (never clobbers) compendium-item-granted action caps in the SAME base.affordances table", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_external_ammo_feed"]; // real 1/round-capped system, per the dedicated describe block below
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(frozenCaps(r.value.base)).toEqual({
      "everest_initiative": { grain: "scene", max: 1 },
      "everest_hyperspec_fuel_injector_boost": { grain: "turn", max: 1 },
      "ms_external_ammo_feed:0": { grain: "round", max: 1 },
    });
    expect(frozenPools(r.value.base)).toEqual({
      "everest_hyperspec_fuel_injector": CORE_POWER_LIMITED,
    });
  });

  test("control — a non-Everest frame carries no frame-trait cap, only its core system's Core Power cap (lancer-data prints no frequency for it)", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard";
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(frozenCaps(r.value.base)).toBeUndefined();
    expect(frozenPools(r.value.base)).toEqual({ blackbeard_assault_grapples: CORE_POWER_LIMITED });
  });
});

describe("spawnMech freezes loadout-granted action ids (unified-action-registry Phase 1, decisions/0048B)", () => {
  test("emits a composite `<itemId>:<actionIndex>` per equipped action-bearing system", () => {
    // Equip Active Camouflage (1 Protocol action → :0) + SEKHMET (2 Protocol actions → :0, :1) on the
    // active loadout's `systems`. The freeze reads each system's `actions[]` off the compendium.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_active_camouflage", "ms_sekhmet_class_nhp"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual([
      "ms_active_camouflage:0",
      "ms_sekhmet_class_nhp:0",
      "ms_sekhmet_class_nhp:1",
    ]);
  });

  test("a mech with no action-bearing gear freezes no GRANTED records (only its frame's effect ones)", () => {
    const r = spawnMech({ combatantId: "c1", pilotData: everestPilot(), mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual([]);
  });

  test("an unloaded-pack system honest-degrades — no id frozen, never a crash", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_active_camouflage", "ms_some_world_pack_system_not_loaded"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_active_camouflage:0"]); // the missing system contributes nothing
  });
});

describe("spawnMech freezes the tech-attack activation of granted actions (`system-granted-tech-attacks` D4)", () => {
  test("Markerlight (real @massif/lancer-data content, attack:'tech'/activation:'Full Tech') freezes techAttackActions", () => {
    // Real GMS system, `loadCoreCompendium()`, equipped via `loadout.systems` (never a
    // `pilotEffectIds` injection — the carrier-reachability discipline this project's rot-check
    // insisted on). `ms_markerlight` ships ONE action, tech-attack-shaped: `attack: "tech"`,
    // `activation: "Full Tech"` in real data — this proves the normalization reads real casing,
    // not an assumed lowercase-with-underscores shape.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_markerlight"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_markerlight:0"]);
    expect(r.value.base.techAttackActions).toEqual({ "ms_markerlight:0": { activation: "full_tech" } });
  });

  test("negative: a system with actions[] but NO attack:'tech' freezes NOTHING — field is ABSENT, not {}", () => {
    // Active Camouflage grants a real Protocol action with no `attack` field at all. The frozen
    // fact must be sparse like `actionRanges`: an untouched map, then omitted
    // entirely by the caller — never a present-but-empty `{}`.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_active_camouflage"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_active_camouflage:0"]);
    expect(r.value.base.techAttackActions).toBeUndefined();
  });

  test("universality: TWO tech-attack actions on ONE item (ms_aggressive_system_sync) both freeze — :0 is NOT special-cased", () => {
    // Real HORUS Minotaur LL2 system (`@massif/lancer-data`): TWO distinct Full Tech actions
    // ("Chains of Prometheus" at index 0, "Excommunicate" at index 1), both `attack: "tech"`.
    // This is the rot-check §7 finding that rules out a bare/first-action-only mint — a correct
    // freeze must address BOTH composite ids independently.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_aggressive_system_sync"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_aggressive_system_sync:0", "ms_aggressive_system_sync:1"]);
    expect(r.value.base.techAttackActions).toEqual({
      "ms_aggressive_system_sync:0": { activation: "full_tech" },
      "ms_aggressive_system_sync:1": { activation: "full_tech" },
    });
  });

  test("Quick Tech activation normalizes distinctly from Full Tech (ms_tracking_bug, real SSC Death's Head content)", () => {
    // Proves the normalization actually reads the RAW `activation` string per-entry rather than
    // hardcoding `full_tech` for every `attack: "tech"` action.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_tracking_bug"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.techAttackActions).toEqual({ "ms_tracking_bug:0": { activation: "quick_tech" } });
  });
});

describe("spawnMech freezes granted-action usage caps (`action-usage-limits` Phase 4, decisions/0072 decision 3)", () => {
  test("a real-content 1/round granted action (ms_external_ammo_feed) freezes {grain: round, max: 1}", () => {
    // Real GMS system, ships in @massif/lancer-data: one Quick action, frequency "1/round" —
    // the round-grain analogue of the real `mw_fuel_rod_gun` (Limited) CLI proof.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_external_ammo_feed"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_external_ammo_feed:0"]);
    // The fixture is an Everest, which ALSO freezes its own `everest_initiative` 1/scene trait
    // cadence PLUS its core-system's two cadences onto the SAME map (see the dedicated describe
    // block above).
    expect(frozenCaps(r.value.base)).toEqual({
      "ms_external_ammo_feed:0": { grain: "round", max: 1 },
      "everest_initiative": { grain: "scene", max: 1 },
      "everest_hyperspec_fuel_injector_boost": { grain: "turn", max: 1 },
    });
    expect(frozenPools(r.value.base)).toEqual({
      "everest_hyperspec_fuel_injector": CORE_POWER_LIMITED,
    });
  });

  test("a real Protocol action (ms_sekhmet_class_nhp) with no authored frequency freezes NO cap — actionIds still freeze both", () => {
    // Real content: SEKHMET-Class NHP grants two Protocol actions, neither carrying a
    // `frequency` in shipped data — the common case (an id absent from this map is
    // unrestricted). Protocol TIMING is a separate, always-on gate that doesn't depend on this
    // map at all.
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_sekhmet_class_nhp"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_sekhmet_class_nhp:0", "ms_sekhmet_class_nhp:1"]);
    // The Everest fixture's own trait + core-system cadences still freeze even when the
    // granted-action side contributes nothing.
    expect(frozenCaps(r.value.base)).toEqual({
      "everest_initiative": { grain: "scene", max: 1 },
      "everest_hyperspec_fuel_injector_boost": { grain: "turn", max: 1 },
    });
    expect(frozenPools(r.value.base)).toEqual({
      "everest_hyperspec_fuel_injector": CORE_POWER_LIMITED,
    });
  });

  test("two actions on ONE system freeze as TWO INDEPENDENT counters (synthetic fixture, distinct grains)", () => {
    // Synthetic system (real data has no single item exercising two DIFFERENT frequency
    // grains at once) — a Compendium built from the loaded core packs plus one synthetic
    // `system` pack entry, mirroring the synthetic-pack pattern used elsewhere in this file
    // (`parsePack({ manifest, items: { npc_feature: [...] } })`).
    const dualCapSystem = {
      id: "ms_test_dual_cap",
      name: "Test Dual-Cap System",
      actions: [
        { name: "Round Action", activation: "Quick", frequency: "1/round" },
        { name: "Scene Action", activation: "Quick", frequency: "1/scene" },
      ],
    };
    const comp = new Compendium([
      ...compendium.packs,
      parsePack({ manifest: { name: "synthetic-dual-cap", author: "test", version: "0.0.1" }, items: { system: [dualCapSystem] } }),
    ]);
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_test_dual_cap"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium: comp });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_test_dual_cap:0", "ms_test_dual_cap:1"]);
    // Plus the Everest fixture's own trait + core-system cadences.
    expect(frozenCaps(r.value.base)).toEqual({
      "ms_test_dual_cap:0": { grain: "round", max: 1 },
      "ms_test_dual_cap:1": { grain: "scene", max: 1 },
      "everest_initiative": { grain: "scene", max: 1 },
      "everest_hyperspec_fuel_injector_boost": { grain: "turn", max: 1 },
    });
    expect(frozenPools(r.value.base)).toEqual({
      "everest_hyperspec_fuel_injector": CORE_POWER_LIMITED,
    });
  });

  test("a granted action with no frequency/Limited tag contributes NO entry (unrestricted, the common case)", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_active_camouflage"]; // 1 Protocol action, no frequency
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_active_camouflage:0"]);
    // The granted action itself contributes no cap (this test's own point), but the Everest
    // fixture's own trait + core-system cadences do.
    expect(frozenCaps(r.value.base)).toEqual({
      "everest_initiative": { grain: "scene", max: 1 },
      "everest_hyperspec_fuel_injector_boost": { grain: "turn", max: 1 },
    });
    expect(frozenPools(r.value.base)).toEqual({
      "everest_hyperspec_fuel_injector": CORE_POWER_LIMITED,
    });
  });

  test("a mech with no granted-action caps freezes only its core system's Core Power cap", () => {
    // Use a NON-Everest frame here — the Everest fixture always contributes its own
    // `everest_initiative` cap; a frame with no capped traits leaves only the core activation,
    // which every frame carries.
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard";
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(frozenCaps(r.value.base)).toBeUndefined();
    expect(frozenPools(r.value.base)).toEqual({ blackbeard_assault_grapples: CORE_POWER_LIMITED });
  });

  // The item-level `tg_limited` fallback, proven REACHABLE off REAL shipped core-rulebook
  // content (not a synthetic fixture): 27 core systems carry `tg_limited` on the ITEM's own
  // `tags`, never on `actions[].tags` and never a `frequency` string — without this fallback,
  // NONE of them would freeze a cap at all. Real `spawnMech` against the REAL
  // `loadCoreCompendium()` is the whole point (a fixture-injected cap would only prove the atom
  // works, not that a real carrier reaches it). Smoke Charges mints BOTH its actions[] id (the
  // grenade) AND its OFFSET deployable id (the mine, `:1` = `actions.length` + 0), and both
  // share the SAME item-level `Limited 3` cap via `pool` — one RAW charge pool, not two
  // independent 3-charge counters.
  test("REAL content, item-level Limited (ms_pattern_a_smoke_charges): freezes a {max:3, pool} Limited pool off the SYSTEM's own tags for BOTH the grenade and offset mine ids", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard"; // no frame-trait caps, only the core system's Core Power
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_pattern_a_smoke_charges"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_pattern_a_smoke_charges:0", "ms_pattern_a_smoke_charges:1"]);
    expect(frozenCaps(r.value.base)).toBeUndefined();
    expect(frozenPools(r.value.base)).toEqual({
      blackbeard_assault_grapples: CORE_POWER_LIMITED,
      "ms_pattern_a_smoke_charges:0": { max: 3, pool: "ms_pattern_a_smoke_charges" },
      "ms_pattern_a_smoke_charges:1": { max: 3, pool: "ms_pattern_a_smoke_charges" },
    });
  });

  // THE TRAP: a deploy-only Limited system (`actions: []`, `deployables: [1]` — Turret Drones,
  // Aegis Shield Generator, Portable Bunker, Restock Drone, Webjaw Snare, Iceout Drone, 6+ of the
  // 27) mints its composite id off `deployables[]`, OFFSET past `actions[]`
  // (`freezeActionIds`' `collectSystem`) — cap logic that only covered the `actions[]` path
  // would leave every one of these silently uncapped. `freezeActionCaps`'s own
  // `collectSystem` must mirror that exact offset/mint branch for the cap to land, `pool`
  // included: the itemCap arm always pools, even for a system whose single id is its only member
  // today — the discriminator is the cap's SOURCE, not a count of affordances.
  test("REAL content, DEPLOY-ONLY Limited system (ms_turret_drones, no actions[] of its own): still freezes a {max:3, pool} Limited pool off the deploy-minted id", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard";
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_turret_drones"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["ms_turret_drones:0"]); // minted off deployables[0], offset 0 (actions.length === 0), per freezeActionIds' collectSystem
    expect(frozenCaps(r.value.base)).toBeUndefined();
    expect(frozenPools(r.value.base)).toEqual({
      blackbeard_assault_grapples: CORE_POWER_LIMITED,
      "ms_turret_drones:0": { max: 3, pool: "ms_turret_drones" },
    });
  });

  // `ms_h0r_os_system_upgrade_iii` is the ONLY item in the base pack whose deploy id is NOT
  // `:1` — it carries `actions: 2` + `deployables: 1`, so its offset deploy id is `:2`
  // (`actions.length` + 0). Every other both-arrays item (smoke, hex, and six others) has
  // exactly 1 action, so `:1` is the ONLY offset every other test in this file (and the smoke/
  // hex fixtures throughout the corpus) ever exercises — an off-by-one in either the MINT
  // (`freezeActionIds`) or the LOOKUP (`lookupDeployable`'s offset subtraction) hides behind
  // every one of those, because `:0`/`:1` degrade the same way whether the offset is exactly
  // right or off by one in the direction that still lands in range. `:2` is the one case where
  // getting the offset wrong resolves to something ELSE that exists (`actions[1]`, "Celestial
  // Shackles") rather than failing to resolve at all — so this is a round-trip proof, not just
  // a mint proof: MINT via a real `spawnMech` (`freezeActionIds`), then LOOK UP via
  // `enumerateActions` (which tries `lookupGranted` first, falls to `lookupDeployable` only on
  // a miss) and assert it resolves the deployable ("Dimensional Emblems"), not the second
  // action ("Celestial Shackles") and not a missing-pack fallback (the bare id).
  test("the `:2` offset (ms_h0r_os_system_upgrade_iii, the ONLY non-`:1` offset in the base pack) mints AND looks up the RIGHT deployable, round-trip", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard";
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_h0r_os_system_upgrade_iii"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // MINT half: two actions[] ids (`:0`/`:1`) PLUS the offset deployables[0] id at `:2` —
    // `actions.length` (2), not a hardcoded/stale offset.
    expect(grantedKeys(r.value.base)).toEqual([
      "ms_h0r_os_system_upgrade_iii:0",
      "ms_h0r_os_system_upgrade_iii:1",
      "ms_h0r_os_system_upgrade_iii:2",
    ]);
    // LOOKUP half: `enumerateActions` on the frozen combatant resolves `:2` to the deployable,
    // not `actions[1]` ("Celestial Shackles" — what a mint/lookup offset drifted by one would
    // silently resolve to instead, since it genuinely exists at that neighboring index) and not
    // a missing-pack degrade (the bare id, `cost: "Granted"`).
    const list = enumerateActions({ combatant: r.value, compendium });
    const row = list.find((d) => d.id === "ms_h0r_os_system_upgrade_iii:2");
    expect(row).toBeDefined();
    expect(row!.name).toBe("Dimensional Emblems");
    expect(row!.name).not.toBe("Celestial Shackles");
    expect(row!.sourceName).toBe("H0R_OS System Upgrade III");
    expect(row!.cost).not.toBe("Granted"); // "Granted" is the missing-pack/lookup-miss fallback cost
  });

  // The charge-pool proof itself, and it is the discriminating one:
  // throw the grenade twice, deploy the mine once, then a fourth use of EITHER row → rejected.
  // This is what tells apart "the pool is shared" from "each cap independently happens to read
  // 3" — two tests that each assert a max of 3 pass identically either way; only exhausting a
  // MIX of both ids and hitting the SAME wall proves the pool is one counter, not two.
  test("CHARGE POOL: Smoke Charges' grenade and mine ids share ONE 3-charge pool, not two independent ones", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.frameId = "mf_blackbeard";
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_pattern_a_smoke_charges"];
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const pools = frozenPools(r.value.base)!;
    const grenadePool = pools["ms_pattern_a_smoke_charges:0"]!;
    const minePool = pools["ms_pattern_a_smoke_charges:1"]!;
    expect(grenadePool.pool).toBe("ms_pattern_a_smoke_charges");
    expect(minePool.pool).toBe("ms_pattern_a_smoke_charges");
    expect(grenadePool.pool).toBe(minePool.pool); // SAME pool key ⇒ one shared counter, the load-bearing equality
  });
});

// ── object/deployable adapter ────────────────────────────────────────────────────────

describe("spawnObject", () => {
  test("RAW defaults: 5 Evasion, 10 HP×SIZE, no heat/structure/stress track, 0 Speed, kind object", () => {
    const r = spawnObject({ combatantId: "wall", name: "Wall", size: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({
      id: "wall",
      kind: "object",
      name: "Wall",
      base: {
        maxHp: 20,
        armor: 0,
        evasion: 5,
        edef: 0,
        speed: 0,
        size: 2,
        // No `save`/`saveBonus`/`saveTarget` at all: RAW objects aren't characters, so they
        // neither roll saves nor force them (`decisions/0163`). The old `save: 0` meant the
        // `+0` floor, which `saveBonusFor` now supplies from the absent axis.
        // An object/deployable at 0 HP is destroyed outright.
        destructionOutcome: "destroyOutright",
        // An object/deployable is always NPC-side.
        allegiance: "npc",
        // An object's frozen core set is `mech:*`.
        coreActionIds: coreActionIdsFor("mech"),
      },
      current: { hp: 20 },
      statuses: [],
      pos: null,
      controllerSlotId: null,
    });
  });

  test("kind defaults to object, but deployable is selectable — behaviorally identical otherwise", () => {
    const r = spawnObject({ combatantId: "d1", name: "Shield Generator", size: 1, kind: "deployable" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("deployable");
  });

  test("armor is authored 0-4 (tough/fortified material) and freezes onto the base", () => {
    const r = spawnObject({ combatantId: "wall", name: "Bunker", size: 1, armor: 4 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.armor).toBe(4);
  });

  test("rejects a non-positive size", () => {
    const r = spawnObject({ combatantId: "wall", name: "Wall", size: 0 });
    expect(r.ok).toBe(false);
  });

  test("rejects armor outside 0-4", () => {
    expect(spawnObject({ combatantId: "wall", name: "Wall", size: 1, armor: 5 }).ok).toBe(false);
    expect(spawnObject({ combatantId: "wall", name: "Wall", size: 1, armor: -1 }).ok).toBe(false);
  });

  test("objectProfile passes through onto the base verbatim when given", () => {
    const r = spawnObject({
      combatantId: "wall",
      name: "Wall",
      size: 1,
      objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
  });

  test("no objectProfile given ⇒ the field is omitted (a cosmetic/inert prop)", () => {
    const r = spawnObject({ combatantId: "wall", name: "Prop", size: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.objectProfile).toBeUndefined();
  });
});

// ── drone adapter ────────────────────────────────────────────────────────────────────

describe("spawnDrone", () => {
  test("RAW defaults: SIZE 1/2, 10 Evasion, 5 HP, 0 Armor, +0 save, 0 Speed, no heat/structure/stress track", () => {
    const r = spawnDrone({ combatantId: "d1", name: "Scout Drone", controllerSlotId: null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({
      id: "d1",
      kind: "drone",
      name: "Scout Drone",
      base: {
        maxHp: 5,
        armor: 0,
        evasion: 10,
        edef: 8,
        speed: 0,
        size: 0.5,
        // `:5777` — "make all mech skill checks and saves at +0". A genuine axis-less FLAT
        // bonus, so it lives on `saveBonus`; the VALUE did not change when the field was
        // renamed out of `base.save` (`decisions/0163`).
        saveBonus: 0,
        // A drone at 0 HP is destroyed outright.
        destructionOutcome: "destroyOutright",
        // `controllerSlotId: null` (GM/NPC-owned) ⇒ npc.
        allegiance: "npc",
        // A drone's frozen core set is `mech:*` (inert in practice — nothing builds drone-acting).
        coreActionIds: coreActionIdsFor("mech"),
      },
      current: { hp: 5 },
      statuses: [],
      pos: null,
      controllerSlotId: null,
    });
  });

  test("is a character but NOT an actor — the D2 split", () => {
    const r = spawnDrone({ combatantId: "d1", name: "Drone", controllerSlotId: null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(isCharacter(r.value)).toBe(true);
    expect(isActor(r.value)).toBe(false);
  });

  test("controllerSlotId is frozen from the deployer and drives sideOf (D3)", () => {
    const owned = spawnDrone({ combatantId: "d1", name: "Drone", controllerSlotId: "slot-1" });
    const unowned = spawnDrone({ combatantId: "d2", name: "Drone", controllerSlotId: null });
    expect(owned.ok && owned.value.controllerSlotId).toBe("slot-1");
    expect(unowned.ok && unowned.value.controllerSlotId).toBe(null);
    expect(owned.ok && sideOf(owned.value)).toBe("pc");
    expect(unowned.ok && sideOf(unowned.value)).toBe("npc");
  });

  test("always succeeds — RAW's own flat defaults, nothing to reject", () => {
    expect(spawnDrone({ combatantId: "d1", name: "Drone", controllerSlotId: null }).ok).toBe(true);
  });
});

// ── mine adapter ─────────────────────────────────────────────────────────────────────

describe("spawnMine", () => {
  test("rides the SIZE-1 deployable object primitive, always concealed, deployedBy arms later", () => {
    const r = spawnMine({
      combatantId: "m1",
      name: "Anti-Personnel Mine",
      burstRadius: 1,
      damage: 10,
      damageType: "kinetic",
      deployedBy: "pilot-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("deployable");
    expect(r.value.base.maxHp).toBe(10); // SIZE 1 object default.
    expect(r.value.base.evasion).toBe(5);
    expect(r.value.concealed).toBe(true);
    expect(r.value.controllerSlotId).toBeNull(); // default: no deploying player slot — GM-only until detected (D6).
    expect(r.value.mineProfile).toEqual({
      armed: false,
      burstRadius: 1,
      damage: 10,
      damageType: "kinetic",
      deployedBy: "pilot-1",
    });
  });

  test("D6: --owner-style controllerSlotId is frozen from the deploying PLAYER, a DIFFERENT namespace than deployedBy", () => {
    const r = spawnMine({
      combatantId: "m1",
      name: "Mine",
      burstRadius: 1,
      damage: 5,
      damageType: "kinetic",
      deployedBy: "deployer-combatant-id",
      controllerSlotId: "slot-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.controllerSlotId).toBe("slot-1");
    expect(r.value.mineProfile?.deployedBy).toBe("deployer-combatant-id");
  });

  test("is NOT a character — rejects tech targeting/forced saves, a device not a Locked-On target", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(isCharacter(r.value)).toBe(false);
  });

  test("D5 edge: no deployedBy (GM setup, no turn in progress) arms IMMEDIATELY", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mineProfile?.armed).toBe(true);
    expect(r.value.mineProfile?.deployedBy).toBeUndefined();
  });

  test("carries a save axis + DC when authored", () => {
    const r = spawnMine({
      combatantId: "m1",
      name: "Mine",
      burstRadius: 2,
      damage: 12,
      damageType: "explosive",
      saveAxis: "agility",
      saveDc: 12,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mineProfile?.saveAxis).toBe("agility");
    expect(r.value.mineProfile?.saveDc).toBe(12);
  });

  test("LL0 Phase 4b: ap + objectDamage are frozen onto mineProfile when authored", () => {
    const r = spawnMine({
      combatantId: "m1",
      name: "Thermite Charge",
      burstRadius: 1,
      damage: 3,
      damageType: "energy",
      saveAxis: "engineering",
      saveDc: 10,
      ap: true,
      objectDamage: 10,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mineProfile?.ap).toBe(true);
    expect(r.value.mineProfile?.objectDamage).toBe(10);
  });

  test("LL0 Phase 4b: ap/objectDamage OMITTED reproduce the pre-Phase-4b default (undefined, not false/0)", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mineProfile?.ap).toBeUndefined();
    expect(r.value.mineProfile?.objectDamage).toBeUndefined();
  });

  test("LL0 Phase 4b: rejects negative objectDamage", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic", objectDamage: -1 });
    expect(r.ok).toBe(false);
  });

  test("rejects a non-positive burstRadius", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 0, damage: 5, damageType: "kinetic" });
    expect(r.ok).toBe(false);
  });

  test("rejects negative damage", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: -1, damageType: "kinetic" });
    expect(r.ok).toBe(false);
  });

  test("rejects saveAxis without saveDc", () => {
    const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic", saveAxis: "hull" });
    expect(r.ok).toBe(false);
  });

  test("rejects burn/heat/variable damageType — v1's simple cascade doesn't route them", () => {
    for (const dtype of ["burn", "heat", "variable"] as const) {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: dtype });
      expect(r.ok).toBe(false);
    }
  });

  // ── a damageless mine shape ──────────────────────────────────────────────────────────
  describe("2.1: `damage` is optional — a genuinely damageless mine", () => {
    test("`damage` omitted is accepted, and `mineProfile.damage` is OMITTED (not undefined-valued)", () => {
      // A damageless mine still needs SOME payload — `objectDamage` supplies it here so
      // this test stays scoped to what it's actually proving (damage's own omission shape).
      const r = spawnMine({ combatantId: "m1", name: "Smoke Mine", burstRadius: 3, damageType: "kinetic", objectDamage: 1 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile).toEqual({
        armed: true, // no deployedBy in this call → arms immediately.
        burstRadius: 3,
        damageType: "kinetic",
        objectDamage: 1,
      });
      expect("damage" in r.value.mineProfile!).toBe(false); // omitted entirely, mirrors ap/objectDamage's own convention.
    });

    test("`damage` omitted skips its validation entirely — no non-negative check to fail", () => {
      // Contrast with the "rejects negative damage" test above: there is simply no `damage`
      // arm to validate when it's absent, so this is NOT the same as `damage: 0`.
      const r = spawnMine({ combatantId: "m1", name: "Smoke Mine", burstRadius: 3, damageType: "kinetic", objectDamage: 1 });
      expect(r.ok).toBe(true);
    });

    test("a damageless mine may still carry objectDamage — the two fields are independent", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damageType: "kinetic", objectDamage: 7 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.damage).toBeUndefined();
      expect(r.value.mineProfile?.objectDamage).toBe(7);
    });
  });

  // ── at least one payload is required ─────────────────────────────────────────────────
  describe("2.3: spawnMine requires at least one of damage/objectDamage/areaGrants", () => {
    test("a mine with NEITHER damage NOR objectDamage NOR areaGrants is REJECTED — a detonation with no observable effect at all is a content mistake, not legal design", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damageType: "kinetic" });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toContain("no payload");
    });

    test("areaGrants ALONE satisfies the guard (the Smoke Mine's exact shape — no damage, no objectDamage, no damageType)", () => {
      // damageType-optionality follow-on: the Smoke Mine's REAL shape has no damageType
      // either — nothing on its detonation path ever reads one.
      const r = spawnMine({ combatantId: "m1", name: "Smoke Mine", burstRadius: 3, areaGrants: "soft_cover" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.areaGrants).toBe("soft_cover");
      expect(r.value.mineProfile?.damage).toBeUndefined();
      expect(r.value.mineProfile?.objectDamage).toBeUndefined();
      expect(r.value.mineProfile?.damageType).toBeUndefined();
      expect("damageType" in r.value.mineProfile!).toBe(false);
    });

    test("a mine may carry BOTH damage and areaGrants — nothing makes them exclusive", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 2, damage: 5, damageType: "kinetic", areaGrants: "soft_cover" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.damage).toBe(5);
      expect(r.value.mineProfile?.areaGrants).toBe("soft_cover");
    });

    test("objectDamage alone (no damage, no areaGrants) still satisfies the guard — the pre-2.3 shape stays legal", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damageType: "kinetic", objectDamage: 7 });
      expect(r.ok).toBe(true);
    });
  });

  // ── damageType-optionality follow-on (2.4's own follow-on) — damageType required exactly
  // when a damage payload (damage or objectDamage) is authored, omittable otherwise ──────
  describe("damageType-optionality: required exactly when damage/objectDamage is authored", () => {
    test("an area-only mine with NO damageType spawns fine (the Smoke Mine's exact shape)", () => {
      const r = spawnMine({ combatantId: "m1", name: "Smoke Mine", burstRadius: 3, areaGrants: "soft_cover" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.damageType).toBeUndefined();
    });

    test("a mine authoring `damage` with NO damageType is REJECTED, with a clear message", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5 });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toContain("damageType");
      expect(r.error).toContain("damage");
    });

    test("a mine authoring `objectDamage` with NO damageType is REJECTED, with a clear message", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, objectDamage: 7 });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toContain("damageType");
      expect(r.error).toContain("objectDamage");
    });

    test("a mine authoring BOTH damage and areaGrants, but no damageType, is still REJECTED — the area payload doesn't excuse the damage payload's missing type", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 2, damage: 5, areaGrants: "soft_cover" });
      expect(r.ok).toBe(false);
    });
  });

  // ── an authorable trigger predicate ──────────────────────────────────────────────────
  describe("2.2: `trigger` — an authorable override of the RAW default trigger predicate", () => {
    test("`trigger` omitted (the default) is not carried onto mineProfile at all", () => {
      const r = spawnMine({ combatantId: "m1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.trigger).toBeUndefined();
      expect("trigger" in r.value.mineProfile!).toBe(false);
    });

    test("`trigger: \"ally\"` is frozen onto mineProfile when authored", () => {
      // 2.3: this mine needs SOME payload — `areaGrants` (the Smoke Mine's own real shape)
      // supplies it, kept orthogonal to what this test is actually proving (the trigger field).
      const r = spawnMine({
        combatantId: "m1",
        name: "Smoke Mine",
        burstRadius: 3,
        damageType: "kinetic",
        trigger: "ally",
        deployedBy: "pilot-1",
        areaGrants: "soft_cover",
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.mineProfile?.trigger).toBe("ally");
    });
  });
});

// ── mine-from-gear adapter ───────────────────────────────────────────────────────────

describe("gearDeployableMineProfile / spawnMineFromGear", () => {
  // A synthetic pilot-gear item with a DIFFERENT burst/damage/save than the real
  // `pg_thermite_charge` (structured `range` INCLUDED, unlike the real item's data gap) —
  // proves the builder genuinely READS these numbers off the item's own data rather than
  // coincidentally matching real thermite's numbers.
  const SYNTHETIC_MINE_GEAR = {
    id: "pg_synthetic_test_mine",
    name: "Synthetic Test Mine",
    type: "Gear",
    deployables: [
      {
        name: "Synthetic Test Mine",
        type: "Mine",
        range: [{ type: "Burst", val: 3 }],
        actions: [
          { name: "Detonate", activation: "Quick", damage: [{ type: "Explosive", val: 7, ap: true, save: "agi" }] },
        ],
      },
    ],
    tags: [{ id: "tg_limited", val: 1 }, { id: "tg_gear" }],
  };
  const syntheticCompendium = new Compendium([
    parsePack({
      manifest: { name: "synthetic-mine-gear", author: "test", version: "0.0.1" },
      items: { pilot_gear: [SYNTHETIC_MINE_GEAR] },
    }),
  ]);

  test("reads burst/damage/damageType/saveAxis/ap off a synthetic item's OWN deployables[0] (not hardcoded)", () => {
    const r = gearDeployableMineProfile("pg_synthetic_test_mine", syntheticCompendium);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The synthetic fixture's ONE action carries `ap: true` too — read straight off the damage
    // entry; it has no sibling object-hit action, so `objectDamage` is absent.
    expect(r.value).toEqual({ burstRadius: 3, damage: 7, damageType: "explosive", saveAxis: "agility", ap: true });
  });

  test("against the REAL pg_thermite_charge (loadCoreCompendium): damage/save/ap/objectDamage read from data, burstRadius falls back to the documented RAW constant (data gap — no structured range on this item)", () => {
    const r = gearDeployableMineProfile("pg_thermite_charge", compendium);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // damage=3, save="eng"→"engineering", ap=true ARE structured on the real item's "Detonate"
    // action (verified against `@massif/lancer-data` — no hand-typed constant needed here,
    // unlike burstRadius below).
    expect(r.value.damage).toBe(3);
    expect(r.value.damageType).toBe("energy");
    expect(r.value.saveAxis).toBe("engineering");
    expect(r.value.ap).toBe(true);
    // The sibling "Detonate (vs. Object)" action — 10 Energy AP, auto-hit — is also structured.
    expect(r.value.objectDamage).toBe(10);
    // burstRadius: no structured `range` on the real item — falls back to the RAW-prose constant.
    expect(r.value.burstRadius).toBe(1);
  });

  test("rejects an unresolved pilot-gear id", () => {
    const r = gearDeployableMineProfile("pg_does_not_exist", syntheticCompendium);
    expect(r.ok).toBe(false);
  });

  test("rejects a non-Mine deployable item (e.g. a plain weapon-typed pilot-gear id)", () => {
    const r = gearDeployableMineProfile("pg_frag_grenades", compendium); // Grenade, not Mine — different deployable/actions shape.
    expect(r.ok).toBe(false);
  });

  test("spawnMineFromGear composes the builder + spawnMine: a real thermite mine deploys from its OWN gear data", () => {
    const r = spawnMineFromGear({
      combatantId: "m1",
      name: "Thermite Charge",
      pilotGearId: "pg_thermite_charge",
      compendium,
      saveDc: 12, // deployer-stat concern — supplied by the caller, not gear data (see the builder's doc).
      deployedBy: "pilot-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.kind).toBe("deployable");
    expect(r.value.mineProfile).toEqual({
      armed: false,
      burstRadius: 1,
      damage: 3,
      damageType: "energy",
      saveAxis: "engineering",
      saveDc: 12,
      ap: true,
      objectDamage: 10,
      deployedBy: "pilot-1",
    });
  });

  test("spawnMineFromGear propagates the builder's rejection for an unresolved gear id", () => {
    const r = spawnMineFromGear({ combatantId: "m1", name: "Mine", pilotGearId: "pg_does_not_exist", compendium: syntheticCompendium });
    expect(r.ok).toBe(false);
  });
});

// ── object group adapter ─────────────────────────────────────────────────────────────

describe("spawnObject — `objectProfile.blocksFlight` coupling (flight-relevant-terrain Phase 4, D1)", () => {
  test("keeps `blocksFlight` alongside `blocksMovement: true` (a full-height wall)", () => {
    const r = unwrap(spawnObject({ combatantId: "w", name: "Wall", size: 1, objectProfile: { blocksMovement: true, blocksSight: true, blocksFlight: true } }));
    expect(r.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, blocksFlight: true });
  });

  test("drops `blocksFlight` without `blocksMovement: true` — a flight-only barrier has no 2D reading", () => {
    const r = unwrap(spawnObject({ combatantId: "w", name: "Haze", size: 1, objectProfile: { cover: "soft", blocksFlight: true } }));
    expect(r.base.objectProfile).toEqual({ cover: "soft" });
  });

  test("spawnObjectGroup inherits the same coupling for every section", () => {
    const sections = unwrap(spawnObjectGroup({ groupId: "g", name: "Haze", sectionCount: 2, objectProfile: { blocksFlight: true, blocksSight: true } }));
    for (const s of sections) expect(s.base.objectProfile).toEqual({ blocksSight: true });
  });
});

describe("spawnObjectGroup", () => {
  test("a SIZE-3 wall mints 3 SIZE-1 sections sharing one objectGroupId", () => {
    const r = spawnObjectGroup({ groupId: "wall-1", name: "Wall", sectionCount: 3, armor: 2, objectProfile: { cover: "hard" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(3);
    for (const section of r.value) {
      expect(section.kind).toBe("object");
      expect(section.base.size).toBe(1);
      expect(section.base.maxHp).toBe(10); // RAW: each SIZE-1 section is independently 10 HP.
      expect(section.base.armor).toBe(2);
      expect(section.base.objectProfile).toEqual({ cover: "hard" });
      expect(section.objectGroupId).toBe("wall-1");
      expect(section.pos).toBeNull(); // unplaced, like spawnObject — the caller places each section.
    }
    expect(r.value.map((s) => s.id)).toEqual(["wall-1:0", "wall-1:1", "wall-1:2"]);
    expect(r.value.map((s) => s.name)).toEqual(["Wall (1/3)", "Wall (2/3)", "Wall (3/3)"]);
  });

  test("a single-section group keeps the plain name (no pointless (1/1) suffix)", () => {
    const r = spawnObjectGroup({ groupId: "boulder-1", name: "Boulder", sectionCount: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(1);
    expect(r.value[0]!.name).toBe("Boulder");
    expect(r.value[0]!.objectGroupId).toBe("boulder-1");
  });

  test("deployable groups are supported the same as object groups", () => {
    const r = spawnObjectGroup({ groupId: "g1", name: "Smoke Screen", sectionCount: 2, kind: "deployable" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.every((s) => s.kind === "deployable")).toBe(true);
  });

  test("rejects a non-positive sectionCount", () => {
    expect(spawnObjectGroup({ groupId: "g1", name: "Wall", sectionCount: 0 }).ok).toBe(false);
    expect(spawnObjectGroup({ groupId: "g1", name: "Wall", sectionCount: -1 }).ok).toBe(false);
  });

  test("propagates a structurally-invalid section (out-of-range armor)", () => {
    const r = spawnObjectGroup({ groupId: "g1", name: "Wall", sectionCount: 2, armor: 9 });
    expect(r.ok).toBe(false);
  });
});

// ── spawnPilot ───────────────────────────────────────────────────────────────────────

/** A level-2 pilot (grit 1) with no mech at all — the direct on-foot deploy case. */
function footPilot(gear: string[] = []): PilotData {
  return {
    id: "p3",
    callsign: "GHOST",
    name: "On-Foot Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear,
    printedMechs: {},
    mechs: [],
    owner: "actor-2",
  };
}

describe("spawnPilot (direct on-foot deploy, no mech)", () => {
  test("kind is pilot, base freezes ComputedPilot.combat verbatim", () => {
    const pilot = footPilot();
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const { pilot: cp } = compute(pilot, compendium);
    const s = cp.combat;
    expect(r.value.kind).toBe("pilot");
    expect(r.value.name).toBe("GHOST");
    expect(r.value.base.maxHp).toBe(s.hp);
    expect(r.value.base.armor).toBe(s.armor);
    expect(r.value.base.evasion).toBe(s.evasion);
    expect(r.value.base.edef).toBe(s.edef);
    expect(r.value.base.speed).toBe(s.speed);
    expect(r.value.base.size).toBe(s.size);
    // The two numbers RAW keeps apart and the old `save` field conflated (`decisions/0163`):
    // `:3970` gives an UNMOUNTED character GRIT on the save ROLL, `:1561-1562` gives GRIT to
    // the save TARGET. So `saveBonus` is grit and `saveTarget` is `10 + grit` — two different
    // numbers, which is exactly what the one old `save` field could not express.
    expect(r.value.base.saveBonus).toBe(cp.grit);
    expect(r.value.base.saveBonus).toBe(1);
    expect(r.value.base.saveTarget).toBe(s.save);
    expect(r.value.base.saveTarget).toBe(11); // 10 + grit(1)
    expect(r.value.base.attackBonus).toBe(cp.grit);
    expect(r.value.base.sensors).toBe(5);
  });

  test("never a heat/structure/stress track — Biological (all ABSENT, not `null` — capabilities-over-kinds Phase 2.1 heat, Phase 2.2 structure/stress)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.maxHeat).toBeUndefined();
    expect("maxHeat" in r.value.base).toBe(false);
    expect(r.value.current.heat).toBeUndefined();
    expect("heat" in r.value.current).toBe(false);
    expect(r.value.base.maxStructure).toBeUndefined();
    expect("maxStructure" in r.value.base).toBe(false);
    expect(r.value.base.maxStress).toBeUndefined();
    expect("maxStress" in r.value.base).toBe(false);
    expect(r.value.current.structure).toBeUndefined();
    expect("structure" in r.value.current).toBe(false);
    expect(r.value.current.stress).toBeUndefined();
    expect("stress" in r.value.current).toBe(false);
  });

  test("D9.2: HASE axes on foot = grit (hull/agility/systems all equal grit, not a mech HASE skill)", () => {
    const pilot = footPilot();
    pilot.level = 6; // grit = 3
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.hull).toBe(3);
    expect(r.value.base.agility).toBe(3);
    expect(r.value.base.systems).toBe(3);
  });

  test("Biological status attached at spawn, until_removed", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(hasStatus(r.value.statuses, BIOLOGICAL_STATUS)).toBe(true);
    expect(r.value.statuses).toEqual([{ name: BIOLOGICAL_STATUS, expiry: { kind: "until_removed" } }]);
  });

  test("no pilotEffectIds — RAW: no talents fire on foot", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toBeUndefined();
  });

  test("a gearless pilot deploys weaponless (honest-degrade, no weapons field)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toBeUndefined();
  });

  test("pilot-gear weapons freeze via freezeWeaponProfile, instance-namespaced pilotgear:${i}; non-weapon gear (armor) is skipped", () => {
    // gear[0] = Light A/C (a weapon), gear[1] = Light Hardsuit (armor, no weapon).
    const r = spawnPilot({
      combatantId: "c1",
      pilotData: footPilot(["pg_light_a_c", "pg_light_hardsuit"]),
      compendium,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toHaveLength(1);
    const w = r.value.base.weapons![0]!;
    expect(w.id).toBe("pg_light_a_c");
    expect(w.instanceId).toBe("pilotgear:0");
    expect(w.damage.type).toBe("kinetic");
    // The same landmine pin on the on-foot spawn path (`spawnPilot`, not `spawnMech`): the
    // gear-kind classifier never leaks as a weapon class.
    expect(w.type).toBeUndefined();
    // Light Hardsuit's stat bonuses (HP+3, evasion/edef/speed replace to 10/10/4)
    // still fold into `combat` via `compute` even though it contributes no weapon
    // itself — the weapon and stat freezes both read the same gear list.
    expect(r.value.base.maxHp).toBe(10); // 6 + grit(1) + 3
    expect(r.value.base.evasion).toBe(10);
  });

  test("an unresolvable gear id is skipped, not a crash", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_does_not_exist"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons).toBeUndefined();
  });

  test("gear actions[] freeze into actionIds as ${gearId}:${index} (pg_frag_grenades: type Gear, no top-level weapon — only its actions[] freezes)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_frag_grenades"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["pg_frag_grenades:0"]);
    // type "Gear", not "Weapon" — freezePilotGearWeapons skips it (the action's own
    // damage/range live inside `actions[0]`, not read by the top-level weapon freeze).
    expect(r.value.base.weapons).toBeUndefined();
  });

  // A Limited pilot-gear item's ITEM-LEVEL `tg_limited` tag (distinct from a granted action's
  // own tags) freezes a Limited pool onto its composite action id — the pilot-gear
  // counterpart to the mech-loadout-only `freezeActionCaps`, the same `limited` field on the
  // frozen record (`decisions/0202`), and no rate.
  test("Limited pilot-gear item freezes a Limited pool keyed by its composite action id (pg_patch: Limited 1)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_patch"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual(["pg_patch:0"]);
    expect(frozenPools(r.value.base)).toEqual({ "pg_patch:0": { max: 1 } });
    expect(frozenCaps(r.value.base)).toBeUndefined();
  });

  test("Limited pilot-gear item's pool matches its own tg_limited val, not a hardcoded 1 (pg_stims: Limited 3)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_stims"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(frozenPools(r.value.base)).toEqual({ "pg_stims:0": { max: 3 } });
  });

  test("a weapon-typed gear entry with no actions[] and a non-Limited/non-gear-action item both contribute no capped affordance", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_light_a_c"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(frozenCaps(r.value.base)).toBeUndefined();
    expect(frozenPools(r.value.base)).toBeUndefined();
  });

  test("a weapon-typed gear entry (pg_light_a_c) carries no actions[] — no granted affordance frozen", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_light_a_c"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(grantedKeys(r.value.base)).toEqual([]);
    expect(r.value.base.weapons).toHaveLength(1);
  });

  // ── a Sidearm gear weapon bumps Fight's allowance ──
  test("a Sidearm-tagged gear weapon (pg_light_a_c carries tg_sidearm) freezes sidearm: true AND bumps base.actionAllowances.fight to 2", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_light_a_c"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons![0]!.sidearm).toBe(true);
    expect(r.value.base.actionAllowances).toEqual({ fight: 2 });
  });

  test("a non-Sidearm gear weapon (pg_medium_a_c) leaves actionAllowances unset — the ordinary once-per-turn default", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_medium_a_c"]), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.weapons![0]!.sidearm).toBeUndefined();
    expect(r.value.base.actionAllowances).toBeUndefined();
  });

  test("a gearless pilot also leaves actionAllowances unset", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.actionAllowances).toBeUndefined();
  });

  test("controllerSlotId is the pilot's owner, captured at spawn", () => {
    const pilot = footPilot();
    pilot.owner = "actor-77";
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.controllerSlotId).toBe("actor-77");
  });

  test("a null owner (solo/offline pilot) deploys GM-owned", () => {
    const pilot = footPilot();
    pilot.owner = null;
    const r = spawnPilot({ combatantId: "c1", pilotData: pilot, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.controllerSlotId).toBeNull();
  });

  test("spawns unplaced (pos: null) — a move_token/place_token deploys it onto the map", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pos).toBeNull();
  });

  test("the shipped entity model already treats a pilot combatant as a PC actor (sideOf/isActor) — no new activation code needed", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(), compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(sideOf(r.value)).toBe("pc");
    expect(isActor(r.value)).toBe(true);
  });
});

// ll1-readiness 1.3: a pilot's thrown gear (Frag Grenades, "within Range 5") freezes its reach on
// the pilot, so `checkActivateSiteRange` gates it. Before, `spawnPilot` froze no `actionRanges`
// and the wall stood down for every pilot-gear action.
describe("pilot-gear action reach freezes onto the on-foot pilot (actionRanges)", () => {
  function placed(c: Combatant): EncounterState {
    const pc = { ...c, pos: { grid: "square" as const, x: 0, y: 0 } };
    return unwrap(applyEncounter(emptyEncounter("e", "E"), { type: "add_combatant", actorId: "gm", combatant: pc })).state;
  }
  const site = (x: number) => ({ grid: "square" as const, x, y: 0 });

  test("spawnPilot freezes Frag Grenades' Range 5, and nothing for a rangeless action (Patch)", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_frag_grenades", "pg_patch"]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.actionRanges).toEqual({ "pg_frag_grenades:0": [{ kind: "range", val: 5 }, { kind: "blast", val: 1 }] });
  });

  test("a Frag Grenade thrown at Range 6 is refused; Range 5 is allowed", () => {
    const r = spawnPilot({ combatantId: "c1", pilotData: footPilot(["pg_frag_grenades"]), compendium });
    if (!r.ok) throw new Error("spawn failed");
    const state = placed(r.value);
    expect(checkActivateSiteRange({ state, actor: "c1", action: "pg_frag_grenades:0", site: site(5) }).ok).toBe(true);
    const far = checkActivateSiteRange({ state, actor: "c1", action: "pg_frag_grenades:0", site: site(6) });
    expect(far.ok).toBe(false);
    if (!far.ok) expect(far.error).toContain("Range 5");
  });

  test("a dismounted pilot carries the same reach across the mech-to-pilot boundary", () => {
    const pilot = everestPilot();
    pilot.gear = ["pg_frag_grenades"];
    const mech = spawnMech({ combatantId: "m1", pilotData: pilot, mechIdx: 0, compendium });
    if (!mech.ok) throw new Error("spawn failed");
    expect(mech.value.base.actionRanges?.["pg_frag_grenades:0"]).toBeUndefined(); // never on the mech itself
    const dismounted = spawnDismountedPilot(mech.value, "m1:pilot", { grid: "square", x: 0, y: 0 });
    const state = placed(dismounted);
    expect(checkActivateSiteRange({ state, actor: "m1:pilot", action: "pg_frag_grenades:0", site: site(6) }).ok).toBe(false);
  });
});

describe("deprecated v3 features are never offered as picks (`npc-gaps` 2.5)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const DEPRECATED: Record<string, string> = {
    npcc_archer: "npcf_moving_target_archer",
    npcc_mirage: "npcf_blip_mirage",
    npcc_sentinel: "npcf_reflexive_blow_sentinel",
    npcc_sniper: "npcf_relocation_sniper",
  };

  for (const [classId, featureId] of Object.entries(DEPRECATED)) {
    test(`${classId}: ${featureId} is in the pack, marked deprecated, and missing from the class's base and optional pools`, () => {
      const feature = v3.getById("npc_feature", featureId) as { deprecated?: boolean; origin?: string } | undefined;
      expect(feature).toMatchObject({ deprecated: true, origin: classId });
      const npcClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === classId)!;
      const pools = resolveOriginFeatures({ originId: classId, explicitBase: npcClass.base_features, explicitOptional: npcClass.optional_features, compendium: v3 });
      expect([...pools.base, ...pools.optional].map((f) => f.id)).not.toContain(featureId);
      // The class still offers picks: the filter took exactly the tombstone.
      expect(pools.optional.length).toBeGreaterThan(0);
    });
  }

  test("a spawn that names a deprecated id as a pick does not carry it", () => {
    const archer = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_archer")!;
    const r = spawnNpc({ combatantId: "a", npcClass: archer, tier: 1, compendium: v3, optionalFeatureIds: ["npcf_moving_target_archer", "npcf_impending_threat_archer"] });
    if (!r.ok) throw new Error(r.error);
    const ids = (r.value.base.npcFeatures ?? []).map((f) => f.id);
    expect(ids).toContain("npcf_impending_threat_archer");
    expect(ids).not.toContain("npcf_moving_target_archer");
  });
});

describe("a template's forceTag tags the unit (`npc-gaps` 2.4)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const assault = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_assault")!;
  const spawn = (templateIds: string[]) => {
    const r = spawnNpc({ combatantId: "a", npcClass: assault, tier: 1, compendium: v3, templateIds });
    if (!r.ok) throw new Error(r.error);
    return r.value.base;
  };

  test("Vehicle freezes npcTag \"vehicle\", Ship \"ship\"; an untemplated or Elite Assault has none", () => {
    expect(spawn(["npct_vehicle"]).npcTag).toBe("vehicle");
    expect(spawn(["npct_ship"]).npcTag).toBe("ship");
    expect(spawn([]).npcTag).toBeUndefined();
    expect(spawn(["npct_elite"]).npcTag).toBeUndefined();
  });
});
