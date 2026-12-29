/**
 * Unit tests for the shared **deploy** model — the pure seam COMBAT.app's `+ DEPLOY` picker
 * drives. Proves the
 * UI half of "add a combatant" end-to-end *minus the wire*: `deployMech`/`deployNpc` run the
 * **real** `spawnMech`/`spawnNpc` (freezing the base) and, on success, return the `add_combatant`
 * command — which we then apply through the **real** `applyEncounter` reducer (the same authority
 * the server runs), asserting the combatant lands UNPLACED in the encounter. The on-canvas click
 * that places it is not harness-automatable in-bun (no CDP driver) — manual-trace; this covers
 * every pure seam beneath it. Mirrors `scenePreset.test.ts`'s real-reducer discipline (no mocks).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, findAffordance, applyEncounter, canUseSceneAction, emptyEncounter, type PilotData } from "@lancer-vtt/domain";
import { mergeOverlays, parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay, type NpcClassBlock, type NpcTemplateBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import {
  concealedDeploy,
  countPicksIn,
  deployMech,
  deployNpc,
  deployPilot,
  mechDeployHoldReason,
  mechDeployRows,
  npcDeployOptions,
  npcOptionalSections,
  npcTemplateOptions,
  OVERLAY_PENDING_HOLD,
  pilotDeployRows,
  templateProhibitReason,
} from "./deploy";

const compendium = loadCoreCompendium();
const ACTOR = "gm";
const EVEREST = "mf_standard_pattern_i_everest";

/** A level-2 pilot flying an Everest (frame resolves) + a second, frameless mech. */
function pilotWithMechs(): PilotData {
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
      { id: "m1", name: "Everest One", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] },
      { id: "m9", name: "Skeleton", frameId: null, activeLoadoutIndex: 0, loadouts: [] },
    ],
    owner: ACTOR,
  };
}

/**
 * A pilot flying an Everest whose Flex mount (mount 1) holds an illegal Main+Aux pair —
 * the same shape a `set_core_bonus` untake can persist (`core-bonus-untake-invalid-loadout`
 * rot-check §2(a)), hand-built directly (no reducer round-trip needed — this fixture only
 * exercises the READ side: the row-model selector and deploy-stays-legal, not the untake
 * producer itself, which is pinned separately in `packages/domain/src/reducer.test.ts`).
 */
function pilotWithInvalidMech(): PilotData {
  return {
    ...pilotWithMechs(),
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [
          {
            id: "l1",
            name: "Default",
            mounts: [
              { type: "Main", slots: [{ weaponId: null, modId: null }] },
              {
                type: "Flex",
                slots: [
                  { weaponId: "mw_assault_rifle", modId: null }, // Main-sized
                  { weaponId: "mw_missile_rack", modId: null }, // Auxiliary — illegal alongside the Main above
                ],
              },
              { type: "Heavy", slots: [{ weaponId: null, modId: null }] },
            ],
          },
        ],
      },
    ],
  };
}

describe("mechDeployRows (the Mechs picker source)", () => {
  test("flattens the roster to one row per (pilot, mech); a frameless mech stays listed with frameId null", () => {
    const rows = mechDeployRows([pilotWithMechs()], compendium);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ mechIdx: 0, mechId: "m1", mechName: "Everest One", frameId: EVEREST });
    // The frameless mech is NOT dropped — the picker disables its deploy as an affordance.
    expect(rows[1]).toMatchObject({ mechIdx: 1, mechId: "m9", mechName: "Skeleton", frameId: null });
  });

  test("a legal mech's row carries an empty violations list", () => {
    const rows = mechDeployRows([pilotWithMechs()], compendium);
    expect(rows[0]!.violations).toEqual([]);
    // A frameless mech has nothing to violate yet — also empty, not a crash on the
    // empty `loadouts` array.
    expect(rows[1]!.violations).toEqual([]);
  });

  test("an invalid mech's row carries its loadoutViolations (core-bonus-untake-invalid-loadout D1/D3) — the same selector every other surface reads, mirrored here, not re-derived", () => {
    const pilot = pilotWithInvalidMech();
    const rows = mechDeployRows([pilot], compendium);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.violations).toHaveLength(1);
    expect(rows[0]!.violations[0]!.kind).toBe("flex");
  });
});

/**
 * The `fictionOnly` field on a picker row.
 *
 * **The overlay here is built by this file and the FIXTURE pins the verdicts; the shipped
 * `packs/core-rulebook` sidecar is never read.** That decoupling is deliberate: any test asserting
 * "real entity X is unmechanized" against the shipped pack is falsified
 * the moment someone authors X, and every genuinely unmechanized entry is a candidate for
 * authoring. Real compendium ids are still used — an entity's RAW content comes from
 * `lancer-data` and no pack write can move it — but which of them *reaches* anything is decided
 * by the two-entry overlay below, so these assertions cannot rot.
 */
describe("mechDeployRows carries the fiction-only systems (D3), and says nothing without an overlay (D6)", () => {
  // `ms_manipulators` has real RAW `effect` text and no vector, so with an EMPTY entry it is a
  // genuine `unmechanized`; `ms_custom_paint_job` gets a non-empty clause here, making it
  // `mechanized` by the overlay-entry rule. One fixture, both directions.
  const GAP = "ms_manipulators";
  const REACHED = "ms_custom_paint_job";
  const overlay = {
    [GAP]: { id: GAP, effects: [] },
    [REACHED]: { id: REACHED, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
  } as unknown as LoadedOverlay;

  /** A one-mech pilot carrying both systems on its active loadout. */
  function pilotWithSystems(): PilotData {
    const p = pilotWithMechs();
    const mech = p.mechs[0]!;
    return { ...p, mechs: [{ ...mech, loadouts: [{ ...mech.loadouts[0]!, systems: [GAP, REACHED] }] }] };
  }

  test("the unmechanized system is reported and the mechanized one is NOT — the discriminating pair, so a row that flagged everything (or nothing) fails here", () => {
    const rows = mechDeployRows([pilotWithSystems()], compendium, overlay);
    expect(rows[0]!.fictionOnly).toEqual([GAP]);
  });

  test("flipping the fixture flips the verdict — proves the overlay is what decides, not the id", () => {
    const inverted = { [GAP]: { id: GAP, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] } } as unknown as LoadedOverlay;
    // `REACHED` is now absent from the overlay entirely, so it becomes the reported gap and the
    // formerly-reported one clears. Both halves move, in opposite directions, from one edit.
    expect(mechDeployRows([pilotWithSystems()], compendium, inverted)[0]!.fictionOnly).toEqual([REACHED]);
  });

  test("NO overlay argument ⇒ an empty list, never a corpus-wide false alarm — the opt-in convention `roster-view.ts` established", () => {
    // The load-bearing half: the alternative default (bare `SEED_OVERLAY`) would classify
    // nearly everything as fiction-only and paint the hazard on every row of the picker.
    expect(mechDeployRows([pilotWithSystems()], compendium).every((r) => r.fictionOnly.length === 0)).toBe(true);
  });

  test("a frameless mech with no loadouts degrades to an empty list rather than throwing", () => {
    expect(mechDeployRows([pilotWithMechs()], compendium, overlay)[1]!.fictionOnly).toEqual([]);
  });
});

describe("deployMech (spawn → add_combatant, applied through the real reducer)", () => {
  test("deploys a roster mech UNPLACED — the command applies and the combatant appears in the encounter", () => {
    const r = deployMech({ actorId: ACTOR, pilot: pilotWithMechs(), mechIdx: 0, compendium, combatantId: "c1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.type).toBe("add_combatant");
    expect(r.value.combatant.id).toBe("c1");
    // UNPLACED until a move_token places it; controller captured from pilot.owner (Decision 5).
    expect(r.value.combatant.pos).toBeNull();
    expect(r.value.combatant.controllerSlotId).toBe(ACTOR);

    // Apply through the SAME reducer the server runs.
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.order).toEqual(["c1"]);
    expect(s.combatants["c1"]!.kind).toBe("mech");
    expect(s.combatants["c1"]!.pos).toBeNull();
  });

  test("a frameless mech is a clean rejection (no command) — mirrors spawnMech's frameless gate", () => {
    const r = deployMech({ actorId: ACTOR, pilot: pilotWithMechs(), mechIdx: 1, compendium, combatantId: "c2" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/frame/i);
  });

  test("spawn stays legal for a loadout-invalid mech (D3, core-bonus-untake-invalid-loadout): deploying a flex-invalid mech still succeeds and produces a real add_combatant, flag never block", () => {
    const pilot = pilotWithInvalidMech();
    // The row model flags it (mirrored pin above) — deploy is unaffected by that flag.
    expect(mechDeployRows([pilot], compendium)[0]!.violations).toHaveLength(1);

    const r = deployMech({ actorId: ACTOR, pilot, mechIdx: 0, compendium, combatantId: "c3" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.type).toBe("add_combatant");
    expect(r.value.combatant.id).toBe("c3");
    expect(r.value.combatant.pos).toBeNull();

    // Apply through the SAME reducer the server runs — the encounter genuinely accepts
    // the invalid-loadout combatant, not just a well-formed command.
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.order).toEqual(["c3"]);
    expect(s.combatants["c3"]!.kind).toBe("mech");
  });
});

describe("pilotDeployRows (the Pilots picker source)", () => {
  test("flattens the roster to one row per pilot — no mech dimension, unlike mechDeployRows", () => {
    const rows = pilotDeployRows([pilotWithMechs()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pilotId: "p1", pilotName: "Test Pilot", callsign: "RAVEN" });
  });

  test("falls back to name when a pilot has no callsign", () => {
    const p = { ...pilotWithMechs(), callsign: "" };
    expect(pilotDeployRows([p])[0]!.callsign).toBe("Test Pilot");
  });
});

describe("deployPilot (spawn → add_combatant, applied through the real reducer) — Phase 3.1", () => {
  test("deploys a roster pilot on foot UNPLACED — the command applies and a REAL pilot combatant appears in the encounter", () => {
    const r = deployPilot({ actorId: ACTOR, pilot: pilotWithMechs(), compendium, combatantId: "pc1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.type).toBe("add_combatant");
    expect(r.value.combatant.id).toBe("pc1");
    expect(r.value.combatant.kind).toBe("pilot");
    // UNPLACED until a move_token places it; controller captured from pilot.owner (Decision 5) —
    // mirrors deployMech, not GM-owned like deployNpc.
    expect(r.value.combatant.pos).toBeNull();
    expect(r.value.combatant.controllerSlotId).toBe(ACTOR);

    // Positive witness the spawn genuinely ran `computePilotStats` (not a stub/short-circuit):
    // the level-2 fixture pilot has grit = ceil(2/2) = 1, so HP = 6 + grit = 7 is RAW-exact, not
    // a coincidental default. A mutation that stubbed the compute call out would produce some
    // OTHER hp (most likely 0/undefined), so this assertion is not vacuously true.
    const base = r.value.combatant.base;
    expect(base.maxHp).toBe(7); // 6 + grit(1)
    expect(base.evasion).toBe(10);
    expect(base.edef).toBe(10);
    expect(base.speed).toBe(4);
    expect(base.size).toBe(0.5);
    // capabilities-over-kinds discriminant: a pilot omits every mech-only track (presence-based,
    // never a null sentinel) — this is what makes it a REAL on-foot pilot, not a disguised mech.
    expect(base.maxHeat).toBeUndefined();
    expect(base.maxStructure).toBeUndefined();
    expect(base.maxStress).toBeUndefined();

    // Apply through the SAME reducer the server runs — proves the command is well-formed, not
    // just shaped like one.
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.order).toEqual(["pc1"]);
    expect(s.combatants["pc1"]!.kind).toBe("pilot");
    expect(s.combatants["pc1"]!.pos).toBeNull();
    expect(s.combatants["pc1"]!.base.maxHp).toBe(7);
  });

  test("always succeeds — no frame-resolution dependency, unlike deployMech's frameless rejection", () => {
    // Even the frameless-mech pilot fixture deploys cleanly on foot (mechIdx is irrelevant here —
    // deployPilot never reads pilot.mechs at all).
    const r = deployPilot({ actorId: ACTOR, pilot: pilotWithMechs(), compendium, combatantId: "pc2" });
    expect(r.ok).toBe(true);
  });
});

describe("deployNpc (spawn → add_combatant) + the absence gate", () => {
  /** Synthetic NPC class (free/core data ships none) — tiered + scalar stats. */
  const grunt: NpcClassBlock = {
    id: "npcc_grunt",
    name: "Test Grunt",
    stats: { hp: [6, 10, 14], evasion: [8, 10, 12], edef: 8, armor: 1, speed: 4, size: 1, save: 10 },
  };

  test("deploys an NPC at a tier UNPLACED, GM-owned — applies through the real reducer", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 2, compendium, combatantId: "n1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.combatant.kind).toBe("npc");
    expect(r.value.combatant.base.maxHp).toBe(10); // tier-2
    expect(r.value.combatant.base.maxHeat).toBeUndefined(); // NPCs have no heat track (omitted, not null)
    expect(r.value.combatant.pos).toBeNull();
    expect(r.value.combatant.controllerSlotId).toBeNull(); // GM-owned (Decision 5)

    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.order).toEqual(["n1"]);
    expect(s.combatants["n1"]!.kind).toBe("npc");
  });

  test("a malformed/empty NPC class is a clean rejection (no command)", () => {
    expect(deployNpc({ actorId: ACTOR, npcClass: { id: "x", name: "Empty" }, tier: 1, compendium }).ok).toBe(false);
  });

  test("npc-absent gate: with no NPC pack loaded the core compendium yields zero deploy options", () => {
    // Free/core Lancer data ships no npc_class entries — the picker disables the NPCs section
    // behind the absence banner (Decision 4). A regression here would surface a phantom picker.
    expect(npcDeployOptions(compendium)).toEqual([]);
    expect(compendium.count("npc_class")).toBe(0);
  });
});

describe("concealedDeploy (fog-of-war Decision 9: batch[add_combatant, set_concealed])", () => {
  const grunt: NpcClassBlock = {
    id: "npcc_grunt",
    name: "Test Grunt",
    stats: { hp: [6, 10, 14], evasion: [8, 10, 12], edef: 8, armor: 1, speed: 4, size: 1, save: 10 },
  };

  test("wraps the add into one atomic batch whose second command conceals the SAME minted id", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 1, compendium, combatantId: "n1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const batch = concealedDeploy(r.value);
    expect(batch.type).toBe("batch");
    expect(batch.commands).toHaveLength(2);
    expect(batch.commands[0]).toBe(r.value);
    expect(batch.commands[1]).toEqual({ type: "set_concealed", actorId: ACTOR, combatantId: "n1", concealed: true });

    // ONE apply through the SAME reducer the server runs — the combatant lands already concealed
    // (no add→conceal gap, so a projected broadcast can never flash the unit to a player).
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), batch)).state;
    expect(s.combatants["n1"]!.concealed).toBe(true);
  });
});

describe("deployNpc — an NPC born owned (unit-control-assignment Phase E.2)", () => {
  const grunt: NpcClassBlock = {
    id: "npcc_grunt",
    name: "Test Grunt",
    stats: { hp: [6, 10, 14], evasion: [8, 10, 12], edef: 8, armor: 1, speed: 4, size: 1, save: 10 },
  };

  test("omitting owner + side is GM-owned, NPC-side — the same command as before Phase E", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 1, compendium, combatantId: "n1" });
    const explicit = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 1, compendium, combatantId: "n1", controllerSlotId: null, allegiance: "npc" });
    expect(r.ok && explicit.ok).toBe(true);
    if (!r.ok || !explicit.ok) return;
    expect(JSON.stringify(r.value)).toBe(JSON.stringify(explicit.value));
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.combatants["n1"]!.controllerSlotId).toBeNull();
    expect(s.combatants["n1"]!.base.allegiance).toBe("npc");
  });

  test("a player owner + PC side land on authoritative state through the real reducer", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 1, compendium, combatantId: "n1", controllerSlotId: "alice", allegiance: "pc" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    expect(s.combatants["n1"]!.controllerSlotId).toBe("alice");
    expect(s.combatants["n1"]!.base.allegiance).toBe("pc");
  });

  test("the owner + side survive the deploy-concealed batch", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: grunt, tier: 1, compendium, combatantId: "n1", controllerSlotId: "alice", allegiance: "pc" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), concealedDeploy(r.value))).state;
    expect(s.combatants["n1"]!.concealed).toBe(true);
    expect(s.combatants["n1"]!.controllerSlotId).toBe("alice");
    expect(s.combatants["n1"]!.base.allegiance).toBe("pc");
  });
});

// ── the picker's template/optional-feature seams ───────────────────────────────────────────────

const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures");
const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
const aceClass = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_ace")!;

describe("deployNpc threads templateIds/optionalFeatureIds straight through to spawnNpc (Phase 3)", () => {
  test("a templated + optional-feature-picked NPC freezes templateIds AND the merged feature set", () => {
    const r = deployNpc({
      actorId: ACTOR,
      npcClass: aceClass,
      tier: 1,
      compendium: v3,
      templateIds: ["npct_veteran"],
      optionalFeatureIds: ["npcf_parting_gift_veteran"],
      combatantId: "n1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // decision 10: only the templates that actually resolved freeze onto Combatant.templateIds.
    expect(r.value.combatant.templateIds).toEqual(["npct_veteran"]);
    // decision 11: the picked optional's actions[] freezes a composite granted id.
    expect(grantedAffordanceKeys(r.value.combatant.base.affordances)).toContain("npcf_parting_gift_veteran:0");
    // Reinforced (Veteran's base Trait) stacks its structure/stress bonus onto Ace's base 1.
    expect(r.value.combatant.base.maxStructure).toBe(2);
  });

  test("omitting templateIds/optionalFeatureIds is byte-identical to the pre-Phase-3 call shape", () => {
    const r = deployNpc({ actorId: ACTOR, npcClass: aceClass, tier: 1, compendium: v3, combatantId: "n1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.combatant.templateIds).toBeUndefined();
  });
});

describe("npcTemplateOptions (the picker's template multi-select source)", () => {
  test("lists the v3 fixture's templates, sorted by name", () => {
    const options = npcTemplateOptions(v3);
    expect(options.length).toBeGreaterThan(0);
    const names = options.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(options.some((o) => o.id === "npct_veteran")).toBe(true);
  });

  test("empty for a compendium with no npc_template entries (a class-only pack)", () => {
    expect(npcTemplateOptions(loadCoreCompendium())).toEqual([]);
  });
});

describe("templateProhibitReason (decision 9 — advisory greyed/annotated, NEVER a hard block)", () => {
  const options = npcTemplateOptions(v3);
  const grunt = options.find((o) => o.id === "npct_grunt")!;
  const veteran = options.find((o) => o.id === "npct_veteran")!;
  const elite = options.find((o) => o.id === "npct_elite")!;

  test("real v3 mutual prohibit (Grunt ↔ Veteran) surfaces a reason in either direction", () => {
    expect(templateProhibitReason(veteran, [grunt])).toMatch(/incompatible/i);
    expect(templateProhibitReason(grunt, [veteran])).toMatch(/incompatible/i);
  });

  test("no conflict between unrelated templates (Veteran + Elite stack cleanly, per the Phase 1 stacking test)", () => {
    expect(templateProhibitReason(elite, [veteran])).toBeNull();
  });

  test("a template never conflicts with itself (already-selected, not a NEW pick)", () => {
    expect(templateProhibitReason(grunt, [grunt])).toBeNull();
  });
});

describe("npcOptionalSections + countPicksIn (the picker's per-source optional-feature list + budget chips)", () => {
  test("Ace (no templates) offers only the class's own optional section at its default budget (max 2)", () => {
    const sections = npcOptionalSections({ npcClass: aceClass, templates: [], tier: 1, compendium: v3 });
    expect(sections).toHaveLength(1);
    expect(sections[0]!.sourceId).toBe("npcc_ace");
    expect(sections[0]!.budget).toEqual({ sourceId: "npcc_ace", min: 0, max: 2 });
    // The Ace class's 5-feature optional pool.
    expect(sections[0]!.pool.map((f) => f.id).sort()).toEqual(
      [
        "npcf_bombing_bay_ace",
        "npcf_chaff_launchers_ace",
        "npcf_missile_swarm_ace",
        "npcf_rapid_response_ace",
        "npcf_strafe_ace",
      ].sort(),
    );
  });

  test("applying Veteran adds a second section — its OWN tier-scaled budget ([1,1] at tier 1, optionalPerTier:1)", () => {
    const veteranTemplate = (v3.list("npc_template") as NpcTemplateBlock[]).find((t) => t.id === "npct_veteran")!;
    const sections = npcOptionalSections({ npcClass: aceClass, templates: [veteranTemplate], tier: 1, compendium: v3 });
    expect(sections).toHaveLength(2);
    expect(sections[1]!.sourceId).toBe("npct_veteran");
    expect(sections[1]!.budget.min).toBe(1);
    expect(sections[1]!.budget.max).toBe(1);
  });

  test("countPicksIn attributes a pick to its own source's pool only", () => {
    const sections = npcOptionalSections({ npcClass: aceClass, templates: [], tier: 1, compendium: v3 });
    const classPool = sections[0]!.pool;
    expect(countPicksIn(classPool, ["npcf_bombing_bay_ace", "npcf_parting_gift_veteran"])).toBe(1);
    expect(countPicksIn(classPool, [])).toBe(0);
  });
});

/**
 * **The overlay thread through `deployMech`** (`projects/track-damage-event-family.md` Phase 2
 * step 8). `deployMech` used to call `spawnMech` with no overlay, so no
 * Full-Repair-grain affordance record was ever frozen on a browser-deployed mech and the
 * structure-loss interception was unreachable in the real app — its eligibility reads that frozen
 * cap. These assertions go through `deployMech` and the real reducer, never a direct `spawnMech`
 * call, because a direct call is exactly what the engine tier already proves
 * (`packages/rules/src/encounter/overlayMintedLimitedUses.test.ts`) and exactly what could not
 * distinguish a threaded arg from an unthreaded one.
 *
 * The overlay is hand-authored through the REAL `parseOverlayEntry` gate rather than read off
 * `packs/`, matching `overlayMintedLimitedUses.test.ts`: only the authoring is synthetic, never the
 * path, and the shipped clause's own reachability is the entry test's job.
 */
describe("deployMech threads the overlay into spawnMech (Phase 2 step 8 — the frozen charge)", () => {
  const PAINT_JOB = "ms_custom_paint_job";
  const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;

  /** Force a hand-authored entry through the REAL schema gate — a fixture that can't pass it is a broken fixture, not a passing test. */
  function gated(raw: unknown) {
    const r = parseOverlayEntry(raw);
    if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
    return r.data;
  }

  /** The clause shape the shipped `ms_custom_paint_job` overlay carries: an `action` with `limitedUses`. */
  const capOverlay: LoadedOverlay = mergeOverlays(SEED_OVERLAY, {
    [PAINT_JOB]: gated({
      id: PAINT_JOB,
      effects: [{ kind: "action", activation: "reaction", limitedUses: { max: 1 }, effect: [{ op: "set_hp", target: "self", val: 1 }] }],
    }),
  });

  /** The same clause WITHOUT the facet — the non-vacuity control for "the facet is what caps it". */
  const uncapOverlay: LoadedOverlay = mergeOverlays(SEED_OVERLAY, {
    [PAINT_JOB]: gated({
      id: PAINT_JOB,
      effects: [{ kind: "action", activation: "reaction", effect: [{ op: "set_hp", target: "self", val: 1 }] }],
    }),
  });

  /** A pilot flying an Everest that EQUIPS Custom Paint Job — a real carrier, never a `pilotEffectIds` injection. */
  function paintJobPilot(): PilotData {
    const p = pilotWithMechs();
    const m = p.mechs[0]!;
    return { ...p, mechs: [{ ...m, loadouts: [{ ...m.loadouts[0]!, systems: [PAINT_JOB] }] }] };
  }

  /** Deploy through the real `deployMech` and fold the command through the real reducer — the combatant the SERVER would hold. */
  function deployed(overlay?: LoadedOverlay) {
    const r = deployMech({ actorId: ACTOR, pilot: paintJobPilot(), mechIdx: 0, compendium, combatantId: "fh", ...(overlay ? { overlay } : {}) });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error(r.error);
    const s = unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), r.value)).state;
    return s.combatants["fh"]!;
  }

  test("WITH an overlay, the browser deploy path freezes the Full-Repair-grain cap — the read the structure-loss interception's eligibility performs", () => {
    const c = deployed(capOverlay);
    // Non-vacuity: the system really is equipped, so a missing cap below would mean the thread
    // failed, not that the fixture forgot to carry the carrier.
    expect((c.base.equippedSystems ?? []).some((s) => s.id === PAINT_JOB)).toBe(true);
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
    // And the charge reads as available through the SAME door `gatherStructureIntercept` uses.
    expect(canUseSceneAction(c.current.affordanceState, PAINT_JOB_ACTION, 1)).toBe(true);
  });

  test("WITHOUT an overlay the cap is absent — the pre-thread behaviour, and the state a mech deployed during the loading window would be stuck in for its whole life", () => {
    const c = deployed();
    expect((c.base.equippedSystems ?? []).some((s) => s.id === PAINT_JOB)).toBe(true);
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.cap).toBeUndefined();
  });

  test("the FACET is what caps it, not the id: the same clause without `limitedUses` freezes nothing even though the overlay is present", () => {
    expect(findAffordance(deployed(uncapOverlay).base.affordances, PAINT_JOB_ACTION)?.cap).toBeUndefined();
  });
});

/**
 * **The guard's pure half** (`projects/track-damage-event-family.md` Phase 2 step 8). The rendered
 * half — the disabled rows and the on-screen banner — is
 * `frontend/src/lib/encounter/deployPickerOverlayHold.render.test.tsx`.
 */
describe("mechDeployHoldReason (the overlay-pending deploy hold)", () => {
  test("holds while the overlay is still loading, and clears once it has settled", () => {
    expect(mechDeployHoldReason(true)).toBe(OVERLAY_PENDING_HOLD);
    expect(mechDeployHoldReason(false)).toBeNull();
  });

  test("the reason names the consequence, not just the condition — a GM reading it learns why waiting matters", () => {
    expect(OVERLAY_PENDING_HOLD).toMatch(/charge/i);
    expect(OVERLAY_PENDING_HOLD).toMatch(/repair/i);
  });
});
