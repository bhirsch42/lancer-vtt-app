/**
 * The unified action registry (unified-action-registry, `decisions/0048B`) — the per-combatant
 * enumerator + the Phase-2 vertical slice resolved end-to-end:
 *
 *   1. **Enumeration** — `enumerateActions` returns core ∪ granted descriptors; a granted action shows
 *      on a combatant that equips it (off frozen `base.affordances`) and NOT on one that doesn't; an
 *      authored granted action is `resolvable` (Active Camouflage self, Stasis Generator single-target),
 *      an unauthored one (SEKHMET "Take Back Control") is advisory; a missing-pack id honest-degrades to
 *      its id, no crash.
 *   2. **Resolution** — the two authored bodies resolve through `resolveActivate` by the composite id:
 *      Active Camouflage lands Invisible on self (replay/undo byte-identical), Stasis Generator lands
 *      Stunned on the bound target; the unauthored SEKHMET id throws (no overlay action) — the bar must
 *      gate on `resolvable` and never send it.
 *   3. **Economy** — `intentCost` charges by the authored `activation`: Active Camouflage (Protocol) = 0
 *      action points, Stasis Generator (Quick) = 1 (`decisions/0048B` §4).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadCoreCompendium, parsePack } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, grantedAffordance, type Affordance,
  applyEncounter,
  emptyEncounter,
  hasStatus,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { freeActionUseKey, grantedActionAllowanceKey } from "@lancer-vtt/domain";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { enumerateActions, directedDeployRequirement, type ActionDescriptor } from "./actionRegistry";
import { resolveActivate, diceInputSource, ResolveError, type EffectsConfig, type Resolved } from "./resolve";
import { intentCost } from "./economy";
import { MECH_ACTIONS } from "./mechActions";
import { NPC_ACTIONS } from "./npcActions";
import { PILOT_ACTIONS } from "./pilotActions";
import { coreActionIdsFor } from "./coreActionCatalog";
import { SEED_OVERLAY, parseOverlayEntry } from "./effects";
import type { EffectAtom, OverlayEntry } from "./effects";
import { spawnMech } from "./spawn";

/** Parse a raw (possibly `{VAL}`-templated) overlay entry the way the real authoring
 *  harness does (`schema.ts`'s `parseOverlayEntry`) — never hand-cast a template string into the
 *  strictly-`number`-typed `EffectAtom` shape, since that's precisely the authored/on-disk vs.
 *  bound-runtime gap 1.3c's `directedDeployRequirement` degrade exists to catch. */
function mustParseEntry(raw: unknown): OverlayEntry {
  const r = parseOverlayEntry(raw);
  if (!r.success) throw new Error(`test fixture failed to parse: ${r.error}`);
  return r.data;
}

const compendium = loadCoreCompendium();

/**
 * `ms_active_camouflage` / `ms_stasis_generator` migrated to `packs/core-rulebook`
 * (`sidecar-runtime-loading` Phase 2.3) — these local literals (byte-identical ports,
 * authored under the BARE id, matching the pack's own authoring convention — the
 * composite→bare loader fallback resolves the frozen `:0` instance id) are kept here so
 * this action-registry test stays hermetic (it exercises the ENGINE gather/activate
 * mechanism, not content faithfulness — now the pack's own entry tests' job).
 */
const ACTIVE_CAMOUFLAGE_ENTRY: OverlayEntry = {
  id: "ms_active_camouflage",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      effect: [{ op: "add_status", status: "Invisible", until: { kind: "turn", edge: "end", who: "source" }, target: "self" }],
    },
  ],
};
const STASIS_GENERATOR_ENTRY: OverlayEntry = {
  id: "ms_stasis_generator",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    },
  ],
};
/**
 * `jericho-directed-placement` 1.3c fixtures — a `deploy_object` atom (2-pick, Jericho-SHAPED:
 * the REAL `ms_pattern_a_jericho_deployable_cover.json` wraps `deploy_object` inside an
 * `if object_group_deployed → then recall_object, else deploy_object` toggle, one "activate" row
 * doing double duty as deploy/recall — a flat top-level scan MISSES it, which is exactly the gap
 * `directedDeployRequirement`'s `findDeployObjectAtom` recursion exists to close; caught only by
 * running the Phase 1 Stop-at proof against the real pack overlay, not this synthetic fixture
 * alone, which is why this fixture is authored nested rather than flat), a 1-pick/Size-0.5
 * variant (turret-shaped — the REAL `ms_turret_drones.json` authors `deploy_object` top-level,
 * no wrapper, proving BOTH shapes work and `size` threads independently of `count`), and a
 * `{VAL}`-templated `sectionCount` (the on-disk-only shape `targetingFromOverlay`'s UNBOUND
 * `gatherActions` read can still see — parsed through the real `parseOverlayEntry` gate, not
 * hand-cast, since a literal `DeployObjectAtom` TS value cannot express a template string).
 */
const TEST_DEPLOY_ENTRY = mustParseEntry({
  id: "ms_test_directed_deploy",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "testcover" },
          then: [{ op: "recall_object", groupId: "testcover" }],
          else: [{ op: "deploy_object", name: "Test Cover", sectionCount: 2, kind: "object", groupId: "testcover" }],
        },
      ],
    },
  ],
});
const TEST_TURRET_DEPLOY_ENTRY = mustParseEntry({
  id: "ms_test_turret_deploy",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "deploy_object", name: "Test Drone", sectionCount: 1, size: 0.5, kind: "object", groupId: "testdrone" }],
    },
  ],
});
const TEST_TEMPLATED_DEPLOY_ENTRY = mustParseEntry({
  id: "ms_test_templated_deploy",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "deploy_object", name: "Templated Cover", sectionCount: "{VAL}", kind: "object", groupId: "templated" }],
    },
  ],
});
/**
 * `deployable-mine-affordances` D6/1.8 fixture — a `deploy_mine` atom, top-level (no wrapper;
 * `findDirectedDeployAtom`'s recursion is already proven against a nested shape by
 * `TEST_DEPLOY_ENTRY` above, so this stays flat like the turret's). Unlike `deploy_object`, the
 * atom carries no `sectionCount`/`size` at all — its pick shape is structurally fixed (1 pick,
 * Size 1, RAW's mine footprint), which is exactly what `directedDeployRequirement`'s `deploy_mine`
 * arm asserts below rather than reading off the atom.
 */
const TEST_MINE_DEPLOY_ENTRY = mustParseEntry({
  id: "ms_test_mine_deploy",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [{ op: "deploy_mine", name: "Test Mine", burstRadius: 1, damage: 5, damageType: "kinetic", groupId: "testmine" }],
    },
  ],
});
const EFFECTS: EffectsConfig = {
  overlay: {
    ...SEED_OVERLAY,
    [ACTIVE_CAMOUFLAGE_ENTRY.id]: ACTIVE_CAMOUFLAGE_ENTRY,
    [STASIS_GENERATOR_ENTRY.id]: STASIS_GENERATOR_ENTRY,
    [TEST_DEPLOY_ENTRY.id]: TEST_DEPLOY_ENTRY,
    [TEST_TURRET_DEPLOY_ENTRY.id]: TEST_TURRET_DEPLOY_ENTRY,
    [TEST_TEMPLATED_DEPLOY_ENTRY.id]: TEST_TEMPLATED_DEPLOY_ENTRY,
    [TEST_MINE_DEPLOY_ENTRY.id]: TEST_MINE_DEPLOY_ENTRY,
  },
}; // opt into the loaded seed overlay + the local fixtures above

/**
 * The granted affordances these fixtures freeze — **records first, key strings derived**, never the
 * reverse (`decisions/0176`). `grantedAffordance` is the only thing that spells a key, so a fixture
 * here cannot drift from what the engine writes.
 */
const AFF = {
  camo: grantedAffordance("ms_active_camouflage", 0), // Protocol → Invisible self (authored)
  stasis: grantedAffordance("ms_stasis_generator", 0), // Quick → Stunned target (authored)
  deploy: grantedAffordance("ms_test_directed_deploy", 0), // 2-pick deploy_object (Jericho-shaped)
  turretDeploy: grantedAffordance("ms_test_turret_deploy", 0), // 1-pick, Size 0.5 deploy_object (turret-shaped)
  templatedDeploy: grantedAffordance("ms_test_templated_deploy", 0), // deploy_object with an unresolved `{VAL}` sectionCount
  mineDeploy: grantedAffordance("ms_test_mine_deploy", 0), // fixed 1-pick/Size-1 deploy_mine
  sekhmet: grantedAffordance("ms_sekhmet_class_nhp", 1), // "Take Back Control" — unauthored (advisory)
  missing: grantedAffordance("ms_not_in_any_pack", 0), // no pack carries it — the honest-degrade row
  markerlight: grantedAffordance("ms_markerlight", 0),
} as const;
const CAMO_ITEM = "ms_active_camouflage";
const STASIS_ITEM = "ms_stasis_generator";
const CAMO = AFF.camo.key;
const STASIS = AFF.stasis.key;
const TEST_DEPLOY = AFF.deploy.key;
const TEST_TURRET_DEPLOY = AFF.turretDeploy.key;
const TEST_TEMPLATED_DEPLOY = AFF.templatedDeploy.key;
const TEST_MINE_DEPLOY = AFF.mineDeploy.key;
const SEKHMET_ADVISORY = AFF.sekhmet.key;

function mech(id: string, affordances?: readonly Affordance[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      sensors: 10,
      // `capabilities-over-kinds` Phase 4: the registry reads the combatant's own frozen core set
      // (no `kind` branch), so a hand-built fixture must stamp it exactly as `spawnMech` does.
      coreActionIds: coreActionIdsFor("mech"),
      ...(affordances ? { affordances: [...affordances] } : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** An on-foot pilot combatant (`pilots-on-foot-combat` Phase 1) — Biological, no heat/structure/stress track. */
function pilot(id: string, affordances?: readonly Affordance[]): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 6, armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 0.5,
      saveTarget: 11,
      attackBonus: 1,
      maxStructure: undefined,
      maxStress: undefined,
      sensors: 5,
      coreActionIds: coreActionIdsFor("pilot"), // Phase 4: mirrors `spawnPilot` (PILOT_ACTIONS core set)
      ...(affordances ? { affordances: [...affordances] } : {}),
    },
    current: { hp: 6, heat: 0 },
    statuses: [],
  };
}

function npc(id: string, tier: 1 | 2 | 3 = 1, affordances?: readonly Affordance[]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    tier,
    base: {
      allegiance: "npc",
      maxHp: 10, armor: 0,
      evasion: 8,
      edef: 8,
      speed: 3,
      size: 1,
      // Mirrors `spawnNpc`: the imposed DC is the class's own printed per-tier Save
      // Target — the SAME value as `save` — never the deleted `10 + tier` formula
      // (`decisions/0163`).
      saveTarget: 8,
      attackBonus: 0,
      maxStructure: 1,
      maxStress: 1,
      noCrits: true,
      coreActionIds: coreActionIdsFor("npc"), // Phase 4: mirrors `spawnNpc` (NPC_ACTIONS core set)
      ...(affordances ? { affordances: [...affordances] } : {}),
    },
    current: { hp: 10, heat: 0, structure: 1, stress: 1 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function granted(list: ActionDescriptor[]): ActionDescriptor[] {
  return list.filter((d) => d.source === "granted");
}
function byId(list: ActionDescriptor[], id: string): ActionDescriptor | undefined {
  return list.find((d) => d.id === id);
}
function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("enumerateActions — the per-combatant seam (core ∪ granted)", () => {
  test("always carries the core actions, each tagged with its route", () => {
    const list = enumerateActions({ combatant: mech("A"), compendium });
    const core = list.filter((d) => d.source === "core");
    expect(core.length).toBeGreaterThan(0);
    expect(byId(list, "skirmish")).toMatchObject({ source: "core", route: "attack", resolvable: true });
    expect(byId(list, "brace")).toMatchObject({ source: "core", route: "reaction" });
  });

  test("a granted action shows on a combatant that equips it, and NOT on one that doesn't", () => {
    const equipped = enumerateActions({ combatant: mech("A", [AFF.camo]), compendium });
    const bare = enumerateActions({ combatant: mech("B"), compendium });
    expect(byId(equipped, CAMO)).toBeDefined();
    expect(granted(equipped).map((d) => d.id)).toEqual([CAMO]);
    expect(granted(bare)).toEqual([]); // no actionIds ⇒ no granted descriptors
  });

  test("an authored self granted action is resolvable with self targeting (Active Camouflage)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.camo]), compendium, overlay: EFFECTS.overlay }), CAMO)!;
    expect(d).toMatchObject({ source: "granted", route: "activate", resolvable: true, targeting: "self", cost: "Protocol" });
    expect(d.name).toBe("Active Camouflage");
  });

  test("an authored single-target granted action is resolvable with single targeting (Stasis Generator)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.stasis]), compendium, overlay: EFFECTS.overlay }), STASIS)!;
    expect(d).toMatchObject({ source: "granted", route: "activate", resolvable: true, targeting: "single", cost: "Quick" });
    expect(d.name).toBe("Stasis Generator");
  });

  test("a `deploy_object` granted action classifies as a multi-pick `sites` row, atom-wide (`jericho-directed-placement` D8/1.3c)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.deploy]), compendium, overlay: EFFECTS.overlay }), TEST_DEPLOY)!;
    expect(d).toMatchObject({ source: "granted", route: "activate", resolvable: true, targeting: "sites" });
    // `ActionDescriptor.sites` (Phase 2.2) — the board's arming site reads `count`/`size` off THIS
    // field rather than re-deriving them, so its presence + value are load-bearing, not cosmetic.
    expect(d.sites).toEqual({ count: 2, size: 1 });
  });

  test("a turret-shaped 1-pick `deploy_object` action's `sites` carries the SAME `{count, size}` `directedDeployRequirement` itself returns (Phase 2.2)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.turretDeploy]), compendium, overlay: EFFECTS.overlay }), TEST_TURRET_DEPLOY)!;
    expect(d.targeting).toBe("sites");
    expect(d.sites).toEqual({ count: 1, size: 0.5 });
  });

  test("a `deploy_mine` granted action classifies as a 1-pick `sites` row (`deployable-mine-affordances` D6)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.mineDeploy]), compendium, overlay: EFFECTS.overlay }), TEST_MINE_DEPLOY)!;
    expect(d).toMatchObject({ source: "granted", route: "activate", resolvable: true, targeting: "sites" });
    // `mine: true` is the discriminator the room gate and the legal-cell enumeration both key on
    // to ALSO apply the mine-only adjacency wall — absent on every `deploy_object` row above.
    expect(d.sites).toEqual({ count: 1, size: 1, mine: true });
  });

  test("a `deploy_object` action with a non-literal (unbound `{VAL}` template) `sectionCount` degrades to `advisory` targeting — never a live multi-pick row with no known end", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.templatedDeploy]), compendium, overlay: EFFECTS.overlay }), TEST_TEMPLATED_DEPLOY)!;
    // An authored overlay body DOES exist here — this is NOT `resolvable: false`'s unrelated
    // "no authored body at all" GM-adjudicates advisory (the SEKHMET case just below).
    expect(d.resolvable).toBe(true);
    expect(d.targeting).toBe("advisory");
    // No known pick count ⇒ no `sites` — a caller must never arm a draft off an advisory row.
    expect(d.sites).toBeUndefined();
  });

  test("an UNAUTHORED granted action is advisory (not resolvable) but still displayed (SEKHMET Take Back Control)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.sekhmet]), compendium }), SEKHMET_ADVISORY)!;
    expect(d.source).toBe("granted");
    expect(d.resolvable).toBe(false); // no authored overlay body ⇒ GM adjudicates
    // The row label is the action's OWN name; the source item is carried on `sourceName` (surfaced in the tooltip).
    expect(d.name).toBe("Take Back Control");
    expect(d.sourceName).toBe("SEKHMET-Class NHP");
  });

  test("a missing-pack granted id honest-degrades to its id (no crash)", () => {
    const d = byId(enumerateActions({ combatant: mech("A", [AFF.missing]), compendium }), AFF.missing.key)!;
    expect(d.source).toBe("granted");
    expect(d.name).toBe("ms_not_in_any_pack:0"); // graceful fallback label
    expect(d.resolvable).toBe(false);
  });

  test("`lookupGranted` also resolves an `npc_feature` item (npc-deploy-composition decision 11)", () => {
    // Before this project, a granted id only resolved against `system`/`weapon` — an NPC's
    // frozen granted affordance keys (composite `<featureId>:<index>`) point at `npc_feature` items,
    // which weren't tried at all, so every NPC-granted action fell back to the honest-degrade
    // "unknown id" row even though the pack WAS loaded.
    const npcFeaturePack = parsePack({
      manifest: { name: "npc-feature-actions-test", author: "test", version: "0.0.1" },
      items: {
        npc_feature: [
          {
            id: "npcf_synthetic_action_test",
            name: "Synthetic Feature",
            type: "Trait",
            actions: [{ name: "Synthetic Action", activation: "Quick", detail: "Test detail." }],
          },
        ],
      },
    });
    const comp = new Compendium([npcFeaturePack]);
    const aff = grantedAffordance("npcf_synthetic_action_test", 0);
    const id = aff.key;
    const d = byId(enumerateActions({ combatant: npc("N", 1, [aff]), compendium: comp }), id)!;
    expect(d.source).toBe("granted");
    expect(d.name).toBe("Synthetic Action");
    expect(d.sourceName).toBe("Synthetic Feature");
    expect(d.cost).toBe("Quick");
    expect(d.blurb).toBe("Test detail.");
    expect(d.route).toBe("activate");
  });
});

describe("directedDeployRequirement — the ONE pick-shape derivation 1.3c's row classification and 1.4's room gate both read (`jericho-directed-placement` D8)", () => {
  test("undefined for an action that gathers no `deploy_object` atom at all", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: CAMO, overlay: EFFECTS.overlay! })).toBeUndefined();
  });

  test("the literal pick count + the default footprint size (1) for a 2-section deploy (Jericho-shaped)", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_DEPLOY, overlay: EFFECTS.overlay! })).toEqual({ count: 2, size: 1 });
  });

  test("the literal pick count + an explicit `size` override thread independently (the turret-shaped 1-pick, Size 0.5)", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_TURRET_DEPLOY, overlay: EFFECTS.overlay! })).toEqual({ count: 1, size: 0.5 });
  });

  test('"advisory" for a non-literal (unbound `{VAL}` template) `sectionCount` — never mint/enforce a pick shape with no known end', () => {
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_TEMPLATED_DEPLOY, overlay: EFFECTS.overlay! })).toBe("advisory");
  });

  test("a `deploy_mine` atom's fixed 1-pick/Size-1 shape carries `mine: true`, and NEVER degrades to advisory (`deployable-mine-affordances` D6)", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_MINE_DEPLOY, overlay: EFFECTS.overlay! })).toEqual({ count: 1, size: 1, mine: true });
  });
});

describe("directedDeployRequirement — Sensors placement and the live deploy/recall toggle (ll1-drones 2.1)", () => {
  const SENSORS_ENTRY = mustParseEntry({
    id: "ms_test_sensors_drone",
    effects: [
      {
        kind: "action",
        activation: "quick",
        effect: [{ op: "deploy_object", name: "Test Drone", sectionCount: 1, size: 0.5, kind: "drone", placement: "sensors", groupId: "testsensor" }],
      },
    ],
  });
  const overlay = { ...EFFECTS.overlay!, [SENSORS_ENTRY.id]: SENSORS_ENTRY };

  test("a `placement: \"sensors\"` deploy carries the placement onto the requirement", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: "ms_test_sensors_drone:0", overlay })).toEqual({ count: 1, size: 0.5, placement: "sensors" });
  });

  test("with the live board, a toggle whose group is out asks for no placement; one whose group is home still does", () => {
    const home = emptyEncounter("enc", "Arena");
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_DEPLOY, overlay: EFFECTS.overlay!, state: home })).toEqual({ count: 2, size: 1 });
    const section: Combatant = { ...mech("A:testcover:0"), kind: "object", objectGroupId: "A:testcover" };
    const out = { ...home, combatants: { [section.id]: section } };
    expect(directedDeployRequirement({ ownerId: "A", id: TEST_DEPLOY, overlay: EFFECTS.overlay!, state: out })).toBeUndefined();
    // Another owner's group of the same id leaves A's toggle at "deploy".
    expect(directedDeployRequirement({ ownerId: "B", id: TEST_DEPLOY, overlay: EFFECTS.overlay!, state: out })).toEqual({ count: 2, size: 1 });
  });
});

// ── system-trauma-destruction Phase 2: enumerateActions drops a destroyed system's granted
// actions ────────────────────────────────────────────────────────────────────────────────
describe("enumerateActions excludes a destroyed system's granted actions (`system-trauma-destruction` Phase 2)", () => {
  const CAMO_ITEM_ID = "ms_active_camouflage"; // the compendium id CAMO's composite `<itemId>:<index>` names

  /** `mech("A", [AFF.camo])` with Active Camouflage ALSO frozen as an equipped system, optionally destroyed. */
  function withCamoSystem(destroyed: boolean): Combatant {
    const base = mech("A", [AFF.camo]);
    return {
      ...base,
      base: {
        ...base.base,
        equippedSystems: [{ id: CAMO_ITEM_ID, instanceId: "system:0", name: "Active Camouflage" }],
      },
      current: destroyed ? { ...base.current, resources: { "destroyed:system:0": 1 } } : base.current,
    };
  }

  test("an intact system's granted action still enumerates normally", () => {
    const list = enumerateActions({ combatant: withCamoSystem(false), compendium });
    expect(byId(list, CAMO)).toBeDefined();
    expect(granted(list).map((d) => d.id)).toEqual([CAMO]);
  });

  test("a destroyed system's granted action is dropped from enumeration entirely", () => {
    const list = enumerateActions({ combatant: withCamoSystem(true), compendium });
    expect(byId(list, CAMO)).toBeUndefined();
    expect(granted(list)).toEqual([]);
  });

  test("core actions are unaffected by a destroyed system", () => {
    const list = enumerateActions({ combatant: withCamoSystem(true), compendium });
    expect(byId(list, "skirmish")).toMatchObject({ source: "core" });
  });

  test("a system destroyed by its `instanceId`, not its bare compendium `id`, still resolves the composite prefix match", () => {
    // Two copies of the same system share ONE composite granted-action id (a known, accepted
    // limitation — `actionIds` has no per-instance disambiguation for granted actions today,
    // per `decisions/0078`'s destroyed-set key note) — destroying either copy's `instanceId`
    // drops the shared id for both, since the filter matches on `id`, not `instanceId`.
    const base = mech("A", [AFF.camo]);
    const twoCopies: Combatant = {
      ...base,
      base: {
        ...base.base,
        equippedSystems: [
          { id: CAMO_ITEM_ID, instanceId: "system:0", name: "Active Camouflage" },
          { id: CAMO_ITEM_ID, instanceId: "system:1", name: "Active Camouflage" },
        ],
      },
      current: { ...base.current, resources: { "destroyed:system:1": 1 } }, // only the SECOND copy destroyed
    };
    const list = enumerateActions({ combatant: twoCopies, compendium });
    expect(byId(list, CAMO)).toBeUndefined(); // the shared composite id is gone either way
  });
});

// ── npc-gear-destruction Phase 2: an NPC's destroyed `equippedSystems` entry drops ITS granted
// actions too — the SAME `destroyedSystemItemIds` gate above, exercised on an npc-kind combatant
// rather than a mech (`destroyedSystemItemIds`/the registry's filter never dispatch on `kind` — this
// is the "the moment we freeze an NPC System into `base.equippedSystems` with `id = featureId`,
// destroying it removes its actions for free" claim from the tracker's mechanical pin, proven here
// as the teeth) ─────────────────────────────────────────────────────────────────────────────────
describe("enumerateActions excludes a destroyed NPC System's granted actions (`npc-gear-destruction` Phase 2)", () => {
  const CAMO_ITEM_ID = "ms_active_camouflage"; // reused fixture id — a real content id is not load-bearing here

  /** `npc("A")` with Active Camouflage frozen BOTH as its granted affordance record AND
   * as an equipped System (`equippedSystems`, `id = CAMO_ITEM_ID` — mirrors `spawnNpc`'s real
   * `id = featureId` correlation), optionally destroyed. */
  function npcWithCamoSystem(destroyed: boolean): Combatant {
    const base = npc("A", 1, [AFF.camo]);
    return {
      ...base,
      base: {
        ...base.base,
        equippedSystems: [{ id: CAMO_ITEM_ID, instanceId: "system:0", name: "Active Camouflage" }],
      },
      current: destroyed ? { ...base.current, resources: { "destroyed:system:0": 1 } } : base.current,
    };
  }

  test("an intact NPC System's granted action still enumerates normally", () => {
    const list = enumerateActions({ combatant: npcWithCamoSystem(false), compendium });
    expect(byId(list, CAMO)).toBeDefined();
    expect(granted(list).map((d) => d.id)).toEqual([CAMO]);
  });

  test("a destroyed NPC System's granted action is dropped from enumeration entirely (the Phase 2 teeth)", () => {
    const list = enumerateActions({ combatant: npcWithCamoSystem(true), compendium });
    expect(byId(list, CAMO)).toBeUndefined();
    expect(granted(list)).toEqual([]);
  });

  test("NPC core actions are unaffected by a destroyed system", () => {
    const list = enumerateActions({ combatant: npcWithCamoSystem(true), compendium });
    expect(byId(list, "skirmish")).toMatchObject({ source: "core" });
  });
});

describe("the vertical slice resolves end-to-end through resolveActivate", () => {
  const ACTIVATE = (over: Partial<RequestActivate>): RequestActivate => ({
    type: "request_activate",
    actor: "A",
    action: CAMO,
    ...over,
  });

  test("(a) Active Camouflage — self, resolvable: lands Invisible on self, survives undo + replay byte-identically", () => {
    const state = arena(mech("A", [AFF.camo]), mech("B"));
    const intent = ACTIVATE({ action: CAMO });
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));

    const add = r.steps.find((s) => s.op === "status_add");
    expect(add).toMatchObject({ op: "status_add", target: "A", status: "Invisible", expiry: { kind: "turn", edge: "end", who: "source" } });

    // Apply → Invisible on the activator (self), not on B.
    const applied = unwrap(applyEncounter(state, r.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, "Invisible")).toBe(true);
    expect(hasStatus(applied.state.combatants.B!.statuses, "Invisible")).toBe(false);

    // Undo byte-identical: applying the inverse returns the pre-resolution state exactly.
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);

    // Replay byte-identical: re-resolving the same intent (deterministic, no dice) yields the same steps.
    const again = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));
    expect(JSON.stringify(again.steps)).toBe(JSON.stringify(r.steps));
  });

  test("(b) Stasis Generator — single-target, resolvable: lands Stunned on the bound target, undo byte-identical", () => {
    const state = arena(mech("A", [AFF.stasis]), mech("B"));
    const intent = ACTIVATE({ action: STASIS, target: "B" });
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));

    const add = r.steps.find((s) => s.op === "status_add");
    expect(add).toMatchObject({ op: "status_add", target: "B", status: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } });

    const applied = unwrap(applyEncounter(state, r.command));
    expect(hasStatus(applied.state.combatants.B!.statuses, "Stunned")).toBe(true);
    expect(hasStatus(applied.state.combatants.A!.statuses, "Stunned")).toBe(false); // landed on the target, not self
    const undone = unwrap(applyEncounter(applied.state, applied.inverse));
    expect(undone.state).toEqual(state);
  });

  test("(c) SEKHMET 'Take Back Control' — unauthored: resolveActivate throws (the UI must gate on resolvable)", () => {
    const state = arena(mech("A", [AFF.sekhmet]), mech("B"));
    expect(() =>
      resolveActivate({
        state,
        intent: ACTIVATE({ action: SEKHMET_ADVISORY }),
        input: diceInputSource(scriptedDiceSource([])),
        actorId: "A",
        effects: EFFECTS,
      }),
    ).toThrow(ResolveError);
  });
});

describe("the action economy charges the authored activation cost (decisions/0048B §4)", () => {
  test("Active Camouflage (Protocol) costs 0 action points; Stasis Generator (Quick) costs 1", () => {
    const camo = intentCost({ type: "request_activate", actor: "A", action: CAMO }, EFFECTS.overlay);
    expect(camo).toMatchObject({ points: 0, reaction: false });
    const stasis = intentCost({ type: "request_activate", actor: "A", action: STASIS, target: "B" }, EFFECTS.overlay);
    expect(stasis).toMatchObject({ points: 1, reaction: false });
  });
});

describe("enumerateActions — usedUp (once-per-turn-action-enforcement, decisions/0052)", () => {
  test("every descriptor reads usedUp: false with no budget supplied (no active-turn context)", () => {
    const list = enumerateActions({ combatant: mech("A"), compendium });
    expect(byId(list, "skirmish")).toMatchObject({ usedUp: false });
    expect(byId(list, "boost")).toMatchObject({ usedUp: false });
  });

  test("a core id recorded on the budget reads usedUp: true; an unrecorded sibling id stays false", () => {
    const list = enumerateActions({
      combatant: mech("A"),
      compendium,
      budget: { actions: 1, move: 4, actionUses: { skirmish: 1 } },
    });
    expect(byId(list, "skirmish")).toMatchObject({ usedUp: true });
    expect(byId(list, "boost")).toMatchObject({ usedUp: false }); // a DIFFERENT id — untouched
  });

  test("a synthetic actionAllowances override lifts usedUp back to false within the raised allowance", () => {
    const overridden = mech("A");
    overridden.base = { ...overridden.base, actionAllowances: { boost: 2 } };
    const list = enumerateActions({
      combatant: overridden,
      compendium,
      budget: { actions: 1, move: 4, actionUses: { boost: 1 } },
    });
    expect(byId(list, "boost")).toMatchObject({ usedUp: false }); // 1 of 2 allowed uses spent
  });

  test("a granted action's per-turn ledger entry drives usedUp too (granted-action-usage-limits Phase 2)", () => {
    const list = enumerateActions({
      combatant: mech("A", [AFF.stasis]),
      compendium,
      budget: { actions: 1, move: 4, actionUses: { [STASIS]: 5 } },
    });
    expect(byId(granted(list), STASIS)).toMatchObject({ usedUp: true });
  });

  test("a SCENE-grain cap (Limited N) reads usedUp: true once its current.resources charge count hits max, even on a FRESH per-turn ledger (granted-action-usage-limits Phase 3)", () => {
    // The bug this closes: `actionUses` resets to `{}` every turn, so a per-turn-only read would see
    // "nothing used THIS turn" and report usedUp: false even though every Limited charge is gone for
    // the rest of the scene and the server would hard-reject the activate.
    const depleted = mech("A", [AFF.stasis]);
    depleted.base = { ...depleted.base, affordances: [grantedAffordance(STASIS_ITEM, 0, { limited: { max: 3 } })] };
    depleted.current = { ...depleted.current, affordanceState: { [STASIS]: { uses: 3 } } };
    const budget = { actions: 1, move: 4, actionUses: {} }; // fresh turn — empty per-turn ledger
    const listDepleted = enumerateActions({ combatant: depleted, compendium, budget });
    expect(byId(granted(listDepleted), STASIS)).toMatchObject({ usedUp: true });

    const partial = mech("A", [AFF.stasis]);
    partial.base = { ...partial.base, affordances: [grantedAffordance(STASIS_ITEM, 0, { limited: { max: 3 } })] };
    partial.current = { ...partial.current, affordanceState: { [STASIS]: { uses: 2 } } }; // 1 of 3 left
    const listPartial = enumerateActions({ combatant: partial, compendium, budget });
    expect(byId(granted(listPartial), STASIS)).toMatchObject({ usedUp: false });
  });

  test("a Protocol row reads the protocol-safe ledger: greyed once used this turn, live on a fresh one (`protocol-ledger-raw-gaps` D2)", () => {
    const at = (protocolUses: Record<string, number>) =>
      byId(granted(enumerateActions({ combatant: mech("A", [AFF.camo]), compendium, overlay: EFFECTS.overlay, budget: { actions: 2, move: 4, actionUses: {}, protocolUses } })), CAMO);
    expect(at({ [CAMO]: 1 })).toMatchObject({ usedUp: true });
    expect(at({})).toMatchObject({ usedUp: false });
    // `actionUses` is never a Protocol's ledger: a stray entry there does not grey the row.
    const stray = enumerateActions({ combatant: mech("A", [AFF.camo]), compendium, overlay: EFFECTS.overlay, budget: { actions: 2, move: 4, actionUses: { [CAMO]: 1 } } });
    expect(byId(granted(stray), CAMO)).toMatchObject({ usedUp: false });
  });

  test("a ROUND-grain cap reads usedUp off the supplied roundUses, and omitting roundUses degrades to false (no crash, matches budget's own omit contract)", () => {
    const c = mech("A", [AFF.stasis]);
    c.base = { ...c.base, affordances: [grantedAffordance(STASIS_ITEM, 0, { cap: { grain: "round", max: 1 } })] };
    const budget = { actions: 1, move: 4, actionUses: {} };

    const used = enumerateActions({ combatant: c, compendium, budget, roundUses: { [STASIS]: 1 } });
    expect(byId(granted(used), STASIS)).toMatchObject({ usedUp: true });

    const fresh = enumerateActions({ combatant: c, compendium, budget, roundUses: { [STASIS]: 0 } });
    expect(byId(granted(fresh), STASIS)).toMatchObject({ usedUp: false });

    const omitted = enumerateActions({ combatant: c, compendium, budget }); // roundUses omitted entirely
    expect(byId(granted(omitted), STASIS)).toMatchObject({ usedUp: false });
  });
});

describe("enumerateActions — the frozen coreActionIds core set (capabilities-over-kinds Phase 4, decisions/0076)", () => {
  test("PC (mech) core descriptors are BYTE-IDENTICAL to the pre-Phase-4 shape — a regression pin", () => {
    // Independently reconstructs the transform `enumerateActions` produced for a mech before AND after
    // Phase 4 (a plain `MECH_ACTIONS.map(...)`, no `combatant.kind` read either way — Phase 4 replaced
    // the kind switch with a `mech:*` composite-catalog read that resolves to the SAME MECH_ACTIONS
    // definitions, emitting the SAME bare ids). If the shared `coreDescriptor` helper, the catalog, or
    // the frozen-set read ever drifts a mech's output, this fails — the PC path must stay byte-identical.
    const list = enumerateActions({ combatant: mech("A"), compendium });
    const core = list.filter((d) => d.source === "core");
    const expected: ActionDescriptor[] = MECH_ACTIONS.map((a) => ({
      id: a.id,
      source: "core" as const,
      name: a.name,
      cost: a.cost,
      category: a.category,
      blurb: a.blurb,
      route: a.route,
      resolvable: a.status === "live",
      // A core row carries no authored clause to gate (`authored-action-overrides` 2.3), so this is
      // structurally `false` for every entry — restated here rather than copied off the output, so
      // the pin still fails if a core row ever starts deriving it.
      conditionUnmet: false,
      // Likewise structural: no earmark is held by this pin's plain mech, so no core row's cost was
      // rewritten (`authored-action-overrides` 2.1).
      costEarmarked: false,
      targeting: a.route === "attack" || a.route === "activate" ? "single" : ("self" as const),
      usedUp: false,
      ...(a.value !== undefined ? { value: a.value } : {}),
    }));
    expect(core).toEqual(expected);
  });

  test("an NPC combatant's core descriptors come off NPC_ACTIONS, not MECH_ACTIONS", () => {
    const list = enumerateActions({ combatant: npc("n1"), compendium });
    const core = list.filter((d) => d.source === "core");
    expect(core.map((d) => d.id).sort()).toEqual([...NPC_ACTIONS].map((a) => a.id).sort());
    // A distinctly-NPC-worded row is present with the RAW blurb from NPC_ACTIONS, not MECH_ACTIONS.
    expect(byId(list, "stabilize")).toMatchObject({
      resolvable: true,
      blurb: NPC_ACTIONS.find((a) => a.id === "stabilize")!.blurb,
    });
    // NPCs never carry Overcharge or Brace — the NPC vocabulary simply has no such rows.
    expect(byId(list, "overcharge")).toBeUndefined();
    expect(byId(list, "brace")).toBeUndefined();
  });

  test("EVERY core row is live for an NPC — Prepare was the last engine-pending one (prepare-hold-browser-arming Phase 1.1)", () => {
    const list = enumerateActions({ combatant: npc("n1"), compendium });
    const core = list.filter((d) => d.source === "core");
    const pending = core.filter((d) => !d.resolvable).map((d) => d.id).sort();
    expect(pending).toEqual([]);
    // Paired with the positive read, so an empty `pending` can never pass by the core list itself
    // going empty: Prepare is present AND resolvable, which is what the browser row keys on.
    expect(byId(list, "prepare")).toMatchObject({ source: "core", cost: "Quick", resolvable: true });
  });

  test("an NPC's granted list is empty (no granted affordances frozen at spawn today)", () => {
    const list = enumerateActions({ combatant: npc("n1"), compendium });
    expect(granted(list)).toEqual([]);
  });
});

describe("enumerateActions — the pilot core branch (`pilots-on-foot-combat` Phase 1, 1.5)", () => {
  test("a pilot combatant's core descriptors come off PILOT_ACTIONS, not MECH_ACTIONS/NPC_ACTIONS", () => {
    const list = enumerateActions({ combatant: pilot("p1"), compendium });
    const core = list.filter((d) => d.source === "core");
    expect(core.map((d) => d.id).sort()).toEqual([...PILOT_ACTIONS].map((a) => a.id).sort());
    // The flagship row: Fight, not Skirmish — and it resolves live.
    expect(byId(list, "fight")).toMatchObject({ resolvable: true, cost: "Full", route: "attack" });
    expect(byId(list, "skirmish")).toBeUndefined();
    // No systems at all — no Barrage/Ram/Grapple/Stabilize/Overcharge/tech/reactor-cluster rows.
    for (const id of ["barrage", "ram", "grapple", "improvised_attack", "stabilize", "overcharge", "quick_tech", "full_tech", "shut_down", "boot_up", "self_destruct", "brace"]) {
      expect(byId(list, id)).toBeUndefined();
    }
  });

  test("Boost/Hide/Search/Disengage/Mount/Jockey/Reload resolve live for a pilot — generic engine paths + the Phase-2/4/5 bridge", () => {
    const list = enumerateActions({ combatant: pilot("p1"), compendium });
    for (const id of ["boost", "hide", "search", "disengage", "mount", "jockey", "reload"]) {
      expect(byId(list, id)).toMatchObject({ resolvable: true });
    }
  });

  test("Activate/Skill Check/Prepare/Overwatch stay engine-pending — honest reference rows", () => {
    const list = enumerateActions({ combatant: pilot("p1"), compendium });
    const core = list.filter((d) => d.source === "core");
    const pending = core.filter((d) => !d.resolvable).map((d) => d.id).sort();
    expect(pending).toEqual(["activate", "overwatch", "prepare", "skill_check"]);
  });

  test("a pilot's granted list reads off its frozen affordances exactly like a mech/NPC's", () => {
    const list = enumerateActions({ combatant: pilot("p1", [grantedAffordance("pg_frag_grenades", 0)]), compendium });
    // The core compendium DOES carry pilot_gear (Phase 3.3's `lookupGranted` arm), so the single
    // frozen affordance resolves to the real compendium action — same `lookupGranted` path a
    // mech/NPC's granted ids take, just landing in the `pilot_gear` arm instead of `system`/`weapon`.
    expect(granted(list)).toEqual([
      expect.objectContaining({ id: "pg_frag_grenades:0", source: "granted", name: "Use Frag Grenade", cost: "Quick" }),
    ]);
  });
});

describe("enumerateActions — a new acting-kind costs only its spawn adapter (capabilities-over-kinds Phase 4.3 payoff, decisions/0076)", () => {
  // THE HEADLINE PROOF of the whole project's thesis. We hand-freeze a combatant with a BESPOKE core
  // vocabulary assembled from existing catalog composites ACROSS tables — exactly as a brand-new
  // acting-kind's spawn adapter would — and show `enumerateActions` produces its action set with ZERO
  // edits to the registry: no `kind` branch, no new table, no new catalog entry. The registry reads
  // whatever ids are frozen on the combatant; a new kind is purely a spawn-adapter concern.
  function actingKind(coreActionIds: string[]): Combatant {
    const c = mech("ACTOR");
    return { ...c, kind: "drone", base: { ...c.base, coreActionIds } };
  }

  test("a hypothetical acting-kind with a CROSS-TABLE custom core set enumerates exactly that set — no registry edit", () => {
    // A set drawn from THREE different provenance tables at once — impossible to express as a single
    // kind-keyed table, trivial as a frozen composite id list read against the shared catalog.
    const custom = actingKind(["mech:boost", "pilot:fight", "npc:overwatch"]);
    const core = enumerateActions({ combatant: custom, compendium }).filter((d) => d.source === "core");
    expect(core.map((d) => d.id)).toEqual(["boost", "fight", "overwatch"]); // bare ids, in frozen order
  });

  test("the composite catalog keeps colliding bare ids DISTINCT — `npc:overwatch` ≠ `mech:overwatch`", () => {
    // `overwatch` is the functionally-divergent collision (decisions/0076): the NPC row is live+attack,
    // the mech/pilot rows are engine-pending+reaction. The composite key is what keeps all three apart —
    // a flat bare-id catalog would have shadowed two of them.
    const npcOw = byId(enumerateActions({ combatant: actingKind(["npc:overwatch"]), compendium }), "overwatch")!;
    expect(npcOw).toMatchObject({ resolvable: true, route: "attack" });
    const mechOw = byId(enumerateActions({ combatant: actingKind(["mech:overwatch"]), compendium }), "overwatch")!;
    expect(mechOw).toMatchObject({ resolvable: false, route: "reaction" });
  });

  test("the unique-bare-id invariant throws when one combatant resolves two composites to the same bare id", () => {
    // Freezing BOTH `mech:overwatch` and `npc:overwatch` would conflate the outward bare `overwatch` for
    // the budget-ledger / reaction-tracking / aim-mode consumers — the guard (decisions/0076) catches it
    // at the one site where bare ids are materialized.
    const bad = actingKind(["mech:overwatch", "npc:overwatch"]);
    expect(() => enumerateActions({ combatant: bad, compendium })).toThrow(/unique bare ids/);
  });

  test("an unknown/off-shape composite honest-degrades to no core descriptor (never a crash)", () => {
    const c = actingKind(["mech:boost", "bogus:not_a_real_action", "mech:skirmish"]);
    const core = enumerateActions({ combatant: c, compendium }).filter((d) => d.source === "core");
    expect(core.map((d) => d.id)).toEqual(["boost", "skirmish"]); // the unknown composite contributes nothing
  });
});

// ── action-usage-limits Phase 4 (decisions/0072): Active Camouflage is a REAL, LIVE, authored
// Protocol-activation granted action (`ms_active_camouflage:0`, above) — contrary to decision
// 0072/the tracker's "no live Protocol action exists today" framing (true only of the raw
// compendium `frequency` field; the OVERLAY body Phase 4's gate actually reads has shipped
// since the vertical slice). So Protocol timing enforcement is provable against REAL content,
// not only the hand-built synthetic fixture `economy.test.ts`'s guardian tests use.
import { checkGrantedActionLegality, isTurnVirgin, checkOrdnance, actionIdForIntent } from "./economy";
import type { WeaponProfile } from "@lancer-vtt/domain";

describe("action-usage-limits Phase 4 — Protocol timing against REAL content (ms_active_camouflage:0)", () => {
  /** `A` activated, with Active Camouflage granted (and, optionally, an Ordnance weapon). */
  function activatedCamo(weapons?: WeaponProfile[]): EncounterState {
    const a = weapons ? { ...mech("A", [AFF.camo]), base: { ...mech("A", [AFF.camo]).base, weapons } } : mech("A", [AFF.camo]);
    let s = arena(a, mech("B"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    return s;
  }

  test("legal to activate on a fresh (virgin) turn", () => {
    const s = activatedCamo();
    expect(checkGrantedActionLegality({ state: s, actor: "A", action: CAMO, overlay: EFFECTS.overlay })).toEqual({ ok: true, value: undefined });
  });

  test("rejected after ANY point-costing action this turn (a Skirmish)", () => {
    let s = activatedCamo();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const v = checkGrantedActionLegality({ state: s, actor: "A", action: CAMO, overlay: EFFECTS.overlay });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Protocol");
  });

  test("actionIdForIntent derives NO once-per-turn id for it — the Protocol carve-out (decision 6), read off the REAL overlay — activating folds no actionUses stamp", () => {
    // `granted-action-usage-limits` Phase 2 widened `actionIdForIntent` to return a non-null
    // ledger id for EVERY non-Protocol granted `request_activate` (not only a rare turn-grain-
    // capped one), so the Protocol carve-out now rides ENTIRELY on `isProtocolAction`'s overlay
    // lookup actually finding this entry — omitting `overlay` here (falling back to the small
    // engine-test `SEED_OVERLAY`, which has never heard of `ms_active_camouflage`) would
    // misjudge it as non-Protocol and derive the composite id instead of `null`, exactly the
    // production bug the Phase 2 fix threads `this.overlay`/`overlay` through the room/referee
    // call sites to avoid.
    const s = activatedCamo();
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: CAMO };
    expect(actionIdForIntent(intent, { state: s, overlay: EFFECTS.overlay })).toBeNull();
  });

  test("real-content Protocol-then-Ordnance: resolving Active Camouflage, then firing an Ordnance weapon as the first point-costing action, is still legal", () => {
    const RAILGUN: WeaponProfile = {
      id: "mw_railgun",
      name: "Railgun",
      damage: { count: 1, sides: 6, bonus: 4, type: "kinetic" },
      ap: true,
      overkill: false,
      reliable: 0,
      ordnance: true,
      instanceId: "m:0",
    };
    let s = activatedCamo([RAILGUN]);
    expect(checkGrantedActionLegality({ state: s, actor: "A", action: CAMO, overlay: EFFECTS.overlay })).toEqual({ ok: true, value: undefined });
    // Actually RESOLVE it (real content, real overlay body) — lands Invisible, no dice.
    const r = resolved(resolveActivate({ state: s, intent: { type: "request_activate", actor: "A", action: CAMO }, input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));
    s = unwrap(applyEncounter(s, r.command)).state;
    expect(hasStatus(s.combatants.A!.statuses, "Invisible")).toBe(true);
    // The turn stays virgin (the real overlay's `activation: "protocol"` never ledgers into
    // actionUses) — an Ordnance weapon still fires legally as the turn's first action.
    expect(isTurnVirgin(s, "A")).toBe(true);
    expect(checkOrdnance({ state: s, attacker: "A", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });
});

// ── ll0-dsl-primitives-2 Phase 0: enumerateActions unions base.pilotEffectIds ──────────────
describe("enumerateActions — pilot effects (`ll0-dsl-primitives-2` Phase 0, base.pilotEffectIds)", () => {
  // Local port of the `t_crack_shot:1` entry as authored (`git show 4a83ea50:packs/core-rulebook/entries/
  // talents/t_crack_shot:1/candidate.json`) — kept here (not read off disk) for the SAME
  // hermeticity reason `ACTIVE_CAMOUFLAGE_ENTRY`/`STASIS_GENERATOR_ENTRY` are local literals above:
  // this exercises the ENGINE gather/enumerate mechanism, content faithfulness is the pack entry test's
  // job (`talents/crack-shot.1.test.ts` — its own header doc points back here for this proof).
  const CRACK_SHOT_ENTRY: OverlayEntry = {
    id: "t_crack_shot:1",
    effects: [
      {
        kind: "action",
        activation: "protocol",
        effect: [{ op: "add_status", status: "Immobilized", until: { kind: "turn", edge: "start", who: "source" }, target: "self" }],
      },
    ],
  };
  const CRACK_SHOT_OVERLAY = { ...SEED_OVERLAY, [CRACK_SHOT_ENTRY.id]: CRACK_SHOT_ENTRY };

  /** A mech carrying `pilotEffectIds` (talent-rank / core-bonus bare ids) — `mech()` above has no such option. */
  function mechWithPilotEffects(id: string, pilotEffectIds: string[]): Combatant {
    const base = mech(id);
    return { ...base, base: { ...base.base, pilotEffectIds } };
  }

  test("a talent-rank protocol off pilotEffectIds enumerates, labelled off the REAL talent compendium data — never the raw id", () => {
    const A = mechWithPilotEffects("A", ["t_crack_shot:1"]);
    const list = enumerateActions({ combatant: A, compendium, overlay: CRACK_SHOT_OVERLAY });
    const d = byId(list, "t_crack_shot:1");
    expect(d).toBeDefined();
    // The label check: the row `name` is the rank's OWN name
    // (`compendium.getById("talent", "t_crack_shot").ranks[0].name` is "Stable, Steady"), with the
    // talent carried on `sourceName` (surfaced in the tooltip) — NEVER the raw composite/bare id.
    expect(d!.name).toBe("Stable, Steady");
    expect(d!.sourceName).toBe("Crack Shot");
    expect(d!.name).not.toBe("t_crack_shot:1");
    expect(d).toMatchObject({ source: "granted", resolvable: true, targeting: "self", cost: "Protocol", route: "activate" });
  });

  test("named action clauses enumerate one row each, `<id>#<name>`, titled by the clause under the rank, and the bare id is gone", () => {
    const blademaster: OverlayEntry = {
      id: "t_duelist:2",
      effects: [
        { kind: "action", activation: "free", name: "Feint", effect: [{ op: "add_status", status: "Feinting", target: "self", partner: "target" }] },
        { kind: "action", activation: "quick", name: "Trip", effect: [{ op: "add_status", status: "Prone", target: "target" }] },
      ],
    };
    const list = enumerateActions({ combatant: mechWithPilotEffects("A", ["t_duelist:2"]), compendium, overlay: { ...SEED_OVERLAY, [blademaster.id]: blademaster } });
    expect(byId(list, "t_duelist:2")).toBeUndefined();
    expect(byId(list, "t_duelist:2#Feint")).toMatchObject({ name: "Feint", sourceName: "Blademaster", cost: "Free", targeting: "single", route: "activate" });
    expect(byId(list, "t_duelist:2#Trip")).toMatchObject({ name: "Trip", sourceName: "Blademaster", cost: "Quick", targeting: "single" });
  });

  describe("site-origin selectors (`npc-features-fielded-roster` 13.3a): a cell pick unless a move sets the site first", () => {
    const PICK = { op: "forced_attack", weapon: "w" } as const;
    const DISK_AT_SITE = { shape: "disk", size: 1, origin: "site", select: "character" } as const;
    const MOVE = { op: "move_self_toward_target", dist: 4, toward: "chosen", upTo: true } as const;
    function targetingOf(effect: EffectAtom[]): ActionDescriptor["targeting"] {
      const entry: OverlayEntry = { id: "t_crack_shot:1", effects: [{ kind: "action", activation: "quick", effect }] };
      const list = enumerateActions({ combatant: mechWithPilotEffects("A", ["t_crack_shot:1"]), compendium, overlay: { ...SEED_OVERLAY, [entry.id]: entry } });
      return byId(list, "t_crack_shot:1")!.targeting;
    }

    test("a `choose_random` or `choose_from_area` at the site, with no move ahead of it, is a cell pick — like `for_each`", () => {
      expect(targetingOf([{ op: "choose_random", in: DISK_AT_SITE, as: "target", effect: [PICK] }])).toBe("cell");
      expect(targetingOf([{ op: "choose_from_area", prompt: "p", in: DISK_AT_SITE, as: "target", effect: [PICK] }])).toBe("cell");
      expect(targetingOf([{ op: "for_each", in: DISK_AT_SITE, as: "target", effect: [PICK] }])).toBe("cell");
    });

    test("after a `move_self_toward_target` the site is the move's endpoint, so the row is direction-first `self` (Avalanche Charge, Impale)", () => {
      expect(targetingOf([MOVE, { op: "choose_random", in: DISK_AT_SITE, as: "target", effect: [PICK] }])).toBe("self");
      expect(targetingOf([MOVE, { op: "choose_from_area", prompt: "p", in: { ...DISK_AT_SITE, passed_through: true }, as: "target", effect: [PICK] }])).toBe("self");
      expect(targetingOf([MOVE, { op: "for_each", in: DISK_AT_SITE, as: "target", effect: [PICK] }])).toBe("self");
    });

    test("control: a self-origin `choose_random` (Aggression's shape) never asks for a cell", () => {
      expect(targetingOf([{ op: "choose_random", in: { ...DISK_AT_SITE, origin: "self" }, as: "target", effect: [PICK] }])).toBe("self");
    });
  });

  test("the destroyed-system/composite filters do NOT misfire on a bare pilotEffectIds key, even under an adversarial id collision", () => {
    // A "system" whose compendium id happens to collide with the talent's bare prefix
    // ("t_crack_shot") is equipped and DESTROYED — proving the destroyed-system filter (which
    // matches a GRANTED id's `<itemId>:<index>` composite prefix) never reaches into the
    // pilotEffectIds loop, which is deliberately NOT run through `parseGrantedId`/that filter.
    const base = mechWithPilotEffects("A", ["t_crack_shot:1"]);
    const A: Combatant = {
      ...base,
      base: {
        ...base.base,
        equippedSystems: [{ id: "t_crack_shot", instanceId: "collision-probe:0", name: "Homebrew collision-probe system" }],
      },
      current: { ...base.current, resources: { "destroyed:collision-probe:0": 1 } },
    };
    const list = enumerateActions({ combatant: A, compendium, overlay: CRACK_SHOT_OVERLAY });
    expect(byId(list, "t_crack_shot:1")).toBeDefined();
  });

  test("a pilotEffectIds id with NO action-kind overlay effect (a passive-only talent rank) contributes nothing — no advisory row", () => {
    // Unlike the granted loop (which shows an advisory "GM adjudicates" row for an unauthored
    // composite id), a pilotEffectIds id that gathers zero action-kind effects is silently
    // dropped — most talent ranks are passives, and flooding the bar with an advisory row per
    // passive talent rank would be noise, not signal.
    const A = mechWithPilotEffects("A", ["t_some_passive_talent:1"]);
    const list = enumerateActions({ combatant: A, compendium, overlay: SEED_OVERLAY });
    expect(byId(list, "t_some_passive_talent:1")).toBeUndefined();
  });

  test("core ∪ granted ∪ pilot-effect descriptors all coexist with no cross-contamination", () => {
    const base = mechWithPilotEffects("A", ["t_crack_shot:1"]);
    const A: Combatant = { ...base, base: { ...base.base, affordances: [grantedAffordance(CAMO_ITEM, 0)] } };
    const list = enumerateActions({ combatant: A, compendium, overlay: { ...CRACK_SHOT_OVERLAY, ...EFFECTS.overlay } });
    expect(byId(list, "skirmish")).toMatchObject({ source: "core" });
    expect(byId(list, CAMO)).toMatchObject({ source: "granted" });
    expect(byId(list, "t_crack_shot:1")).toMatchObject({ source: "granted" });
  });

  test("an NPC feature's bare id off npcFeatureEffectIds is labelled with the feature's name, never the raw id", () => {
    const featurePack = parsePack({
      manifest: { name: "npc-feature-effect-label-test", author: "test", version: "0.0.1" },
      items: { npc_feature: [{ id: "npcf_label_probe", name: "Label Probe", type: "Trait" }] },
    });
    const entry: OverlayEntry = {
      id: "npcf_label_probe",
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Immobilized", until: { kind: "turn", edge: "start", who: "source" }, target: "self" }] }],
    };
    const base = npc("N");
    const N: Combatant = { ...base, base: { ...base.base, npcFeatureEffectIds: ["npcf_label_probe"] } };
    const list = enumerateActions({ combatant: N, compendium: new Compendium([featurePack]), overlay: { ...SEED_OVERLAY, [entry.id]: entry } });
    expect(byId(list, "npcf_label_probe")?.name).toBe("Label Probe");
  });
});

describe("enumerateActions — frame effects (`ll0-dsl-primitives-2` Phase G.2, base.frameEffectIds — the frame-trait counterpart to Phase 0's pilotEffectIds union)", () => {
  // Local port of the `everest_initiative` entry as authored (`git show 4a83ea50:packs/core-rulebook/entries/
  // frames/everest_initiative/candidate.json`) — the pack entry test's own header doc points
  // back here for this proof (mirrors the CRACK_SHOT_ENTRY precedent just above).
  const INITIATIVE_ENTRY: OverlayEntry = {
    id: "everest_initiative",
    effects: [
      {
        kind: "action",
        activation: "free",
        effect: [{ op: "set_resource", key: "everest_initiative_used", val: 1, target: "self" }],
      },
    ],
  };
  const INITIATIVE_OVERLAY = { ...SEED_OVERLAY, [INITIATIVE_ENTRY.id]: INITIATIVE_ENTRY };

  /** A mech carrying `frameEffectIds` (frame-trait synthesized ids) — `mech()` above has no such option. */
  function mechWithFrameEffects(id: string, frameEffectIds: string[]): Combatant {
    const base = mech(id);
    return { ...base, base: { ...base.base, frameEffectIds } };
  }

  test("a frame-trait FREE action off frameEffectIds enumerates, labelled off the REAL frame compendium data — never the raw id", () => {
    const A = mechWithFrameEffects("A", ["everest_initiative"]);
    const list = enumerateActions({ combatant: A, compendium, overlay: INITIATIVE_OVERLAY });
    const d = byId(list, "everest_initiative");
    expect(d).toBeDefined();
    // The label check: the row `name` is the trait's OWN name, with the frame carried on `sourceName`
    // (surfaced in the tooltip), NEVER the raw synthesized id leaking to the UI.
    expect(d!.name).toBe("Initiative");
    expect(d!.sourceName).toBe("Everest");
    expect(d!.name).not.toBe("everest_initiative");
    expect(d!.blurb).toBe("1/scene the Everest may take any quick action as a free action.");
    expect(d).toMatchObject({ source: "granted", resolvable: true, targeting: "self", cost: "Free", route: "activate" });
  });

  test("the destroyed-system/composite filters do NOT misfire on a bare frameEffectIds key, even under an adversarial id collision", () => {
    const base = mechWithFrameEffects("A", ["everest_initiative"]);
    const A: Combatant = {
      ...base,
      base: {
        ...base.base,
        equippedSystems: [{ id: "everest", instanceId: "collision-probe:0", name: "Homebrew collision-probe system" }],
      },
      current: { ...base.current, resources: { "destroyed:collision-probe:0": 1 } },
    };
    const list = enumerateActions({ combatant: A, compendium, overlay: INITIATIVE_OVERLAY });
    expect(byId(list, "everest_initiative")).toBeDefined();
  });

  test("a frameEffectIds id with NO action-kind overlay effect (a passive trait like Replaceable Parts) contributes nothing — no advisory row", () => {
    const A = mechWithFrameEffects("A", ["everest_replaceable_parts"]);
    const list = enumerateActions({ combatant: A, compendium, overlay: SEED_OVERLAY });
    expect(byId(list, "everest_replaceable_parts")).toBeUndefined();
  });

  test("an id present in NEITHER frame's compendium data honest-degrades to the bare id (a missing/stale frame)", () => {
    const A = mechWithFrameEffects("A", ["not_a_real_frame_trait"]);
    const overlay = { ...SEED_OVERLAY, not_a_real_frame_trait: { id: "not_a_real_frame_trait", effects: INITIATIVE_ENTRY.effects } };
    const d = byId(enumerateActions({ combatant: A, compendium, overlay }), "not_a_real_frame_trait");
    expect(d?.name).toBe("not_a_real_frame_trait");
  });

  test("core ∪ granted ∪ frame-effect descriptors all coexist with no cross-contamination", () => {
    const base = mechWithFrameEffects("A", ["everest_initiative"]);
    const A: Combatant = { ...base, base: { ...base.base, affordances: [grantedAffordance(CAMO_ITEM, 0)] } };
    const overlay = { ...INITIATIVE_OVERLAY, ...EFFECTS.overlay };
    const list = enumerateActions({ combatant: A, compendium, overlay });
    expect(byId(list, "skirmish")).toMatchObject({ source: "core" });
    expect(byId(list, CAMO)).toMatchObject({ source: "granted" });
    expect(byId(list, "everest_initiative")).toMatchObject({ source: "granted" });
  });
});

/**
 * **The clause KIND decides whether an id becomes a bar row** — the mechanism
 * `authored-action-overrides` Phase 2.2 used to retire the Everest's duplicate "Boost (Hyperspec
 * Fuel Injector)" affordance, proven here on a test-local overlay so no future re-authoring can
 * move it. `enumerateActions`' pilot/frame-effect branch enumerates an id only when
 * `gatherActions` finds at least one `kind:"action"` clause on it; an id whose entry carries only
 * a `triggered` clause is fully live at its trigger point and contributes no affordance.
 *
 * The pair is what makes it non-circular: "the triggered-only id mints no row" alone would pass
 * against a branch that enumerated nothing at all, so the SAME id with the SAME atoms behind an
 * `action` clause is asserted to mint one.
 */
describe("enumerateActions — a frame-effect id mints a row only for an `action`-kind clause (`authored-action-overrides` Phase 2.2)", () => {
  const ID = "everest_initiative"; // any real frame-trait id; the clause kind is what is under test
  const ATOMS = [{ op: "set_resource", key: "probe", val: 1, target: "self" }] as const;

  function mechWithFrameEffects(id: string, frameEffectIds: string[]): Combatant {
    const base = mech(id);
    return { ...base, base: { ...base.base, frameEffectIds } };
  }

  test("an `action`-kind clause mints the row", () => {
    const overlay = { ...SEED_OVERLAY, [ID]: mustParseEntry({ id: ID, effects: [{ kind: "action", activation: "free", effect: ATOMS }] }) };
    const list = enumerateActions({ combatant: mechWithFrameEffects("A", [ID]), compendium, overlay });
    expect(byId(list, ID)).toBeDefined();
  });

  test("the SAME id and the SAME atoms behind a `triggered` clause mint NO row", () => {
    const overlay = {
      ...SEED_OVERLAY,
      [ID]: mustParseEntry({ id: ID, effects: [{ kind: "triggered", on: "start_turn", effect: ATOMS }] }),
    };
    const list = enumerateActions({ combatant: mechWithFrameEffects("A", [ID]), compendium, overlay });
    expect(byId(list, ID)).toBeUndefined();
  });
});

/**
 * **`ActionDescriptor.conditionUnmet`** (`authored-action-overrides` Phase 2.3) — a row whose
 * every authored clause is gated out right now resolves to ZERO steps, which is a fully accepted
 * `request_activate` with no rejection and no state change: the click looks like it worked. The
 * descriptor carries that verdict so the bar can grey the row instead of offering it.
 *
 * Proven on a test-local overlay rather than shipped content. It used to be proven on the
 * Everest's `has_status "Power Up"`-gated Boost row, which Phase 2.2 retired; the rule is general
 * to any conditioned clause, and `pack-authoring.md`'s own guidance is that a mechanism test wants
 * a fixture no authoring pass can move.
 *
 * Three arms, and the third is the load-bearing one. `evaluatePredicate` reads an unbound
 * `target`/`attacker`/`spatial`/`chose` as plain `false`, not "unknown", so grading an undecidable
 * condition while enumerating a bar produces a CONFIDENTLY WRONG answer and the row goes dark
 * forever. `selfDecidablePredicate` therefore fails OPEN.
 */
describe("enumerateActions — conditionUnmet (`authored-action-overrides` Phase 2.3)", () => {
  const ID = "everest_initiative";
  const GATED = mustParseEntry({
    id: ID,
    effects: [
      {
        kind: "action",
        activation: "free",
        condition: { op: "has_status", who: "self", status: "Power Up" },
        effect: [{ op: "set_resource", key: "probe", val: 1, target: "self" }],
      },
    ],
  });
  const TARGET_GATED = mustParseEntry({
    id: ID,
    effects: [
      {
        kind: "action",
        activation: "free",
        // `pg_corrective`'s shape: undecidable while enumerating, because no target is bound.
        condition: { op: "has_status", who: "target", status: "Power Up" },
        effect: [{ op: "set_resource", key: "probe", val: 1, target: "self" }],
      },
    ],
  });

  function everest(statuses: Combatant["statuses"] = []): Combatant {
    const base = mech("A");
    return { ...base, base: { ...base.base, frameEffectIds: [ID] }, statuses };
  }

  test("condition UNMET: the row is present and authored, but flagged unavailable", () => {
    const state = arena(everest());
    const list = enumerateActions({ combatant: state.combatants["A"]!, compendium, overlay: { ...SEED_OVERLAY, [ID]: GATED }, state });
    // Still `resolvable` — there IS an authored engine body, so this is emphatically not the "GM
    // adjudicates" advisory row, which renders a `GM` chip and no cost. That would be a different lie.
    expect(byId(list, ID)).toMatchObject({ resolvable: true, conditionUnmet: true });
  });

  test("condition MET: the same row goes available", () => {
    const state = arena(everest([{ name: "Power Up", expiry: { kind: "scene" } }]));
    const list = enumerateActions({ combatant: state.combatants["A"]!, compendium, overlay: { ...SEED_OVERLAY, [ID]: GATED }, state });
    expect(byId(list, ID)).toMatchObject({ resolvable: true, conditionUnmet: false });
  });

  test("an UNDECIDABLE condition (`who: \"target\"`) fails OPEN — never a falsely-blocked row", () => {
    const state = arena(everest());
    const list = enumerateActions({ combatant: state.combatants["A"]!, compendium, overlay: { ...SEED_OVERLAY, [ID]: TARGET_GATED }, state });
    expect(byId(list, ID)).toMatchObject({ conditionUnmet: false });
  });

  test("with no `state` supplied the gate degrades OPEN too — a pure catalog read cannot answer the question", () => {
    const list = enumerateActions({ combatant: everest(), compendium, overlay: { ...SEED_OVERLAY, [ID]: GATED } });
    expect(byId(list, ID)).toMatchObject({ conditionUnmet: false });
  });
});

/**
 * D7 — the bar route for a RAW **tech-attack** granted action (`system-granted-tech-attacks`
 * P2 session 2). `enumerateActions` must route `ms_markerlight:0` (and any real
 * `action.attack === "tech"` entry) `"attack"`, not `"activate"` — read off the LIVE
 * COMPENDIUM this branch already resolves, never `base.techAttackActions` (the frozen wall
 * fact answers a DIFFERENT question — see the tracker's D7). `resolvable` is route-specific:
 * it asks whether the carrier's BARE overlay entry authors a `triggered, on:"attack"` clause,
 * not whether it authors a `kind:"action"` clause — so an unauthored tech attack (Markerlight
 * ships `{"effects": []}` as of this session) correctly stays advisory (`resolvable: false`),
 * the D7 degrade this project's whole rail depends on.
 */
describe("enumerateActions — D7 tech-attack bar route (`system-granted-tech-attacks` P2 session 2)", () => {
  const EVEREST_FRAME = "mf_standard_pattern_i_everest";

  /** A real pilot/mech, spawned through the REAL `spawnMech` mint — never a hand-injected
   *  `pilotEffectIds`/`actionIds` fixture (the carrier-reachability discipline the tracker's
   *  rot-check insists on for this project: prove the MINT reaches the enumerator, not just
   *  that the enumerator's own compendium lookup works on an id nothing produces). */
  function everestPilotWithSystems(systems: string[]): PilotData {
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
      gear: [],
      printedMechs: {},
      mechs: [
        {
          id: "m1",
          name: "Test Mech",
          frameId: EVEREST_FRAME,
          activeLoadoutIndex: 0,
          loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
        },
      ],
      owner: "actor-1",
    };
  }

  test("Markerlight (real spawnMech + real @massif/lancer-data content) routes 'attack'/targeting 'single', and reads resolvable:false — unauthored today (`ms_markerlight` ships `{effects:[]}`), which IS the correct D7 advisory-degrade result, not a bug", () => {
    const pilot = everestPilotWithSystems(["ms_markerlight"]);
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The mint itself, sanity-checked: this is what proves the row we're about to enumerate is
    // reachable from the REAL frozen carrier, not asserted against a hand-built id.
    expect(grantedAffordanceKeys(r.value.base.affordances)).toEqual(["ms_markerlight:0"]);
    const list = enumerateActions({ combatant: r.value, compendium });
    const d = byId(list, "ms_markerlight:0");
    expect(d).toBeDefined();
    expect(d).toMatchObject({ source: "granted", route: "attack", targeting: "single", resolvable: false });
  });

  test("negative control (D7): a non-tech granted action off the SAME real spawn path still routes 'activate' — proves this session did NOT blanket-flip every granted row", () => {
    const pilot = everestPilotWithSystems(["ms_active_camouflage"]);
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const list = enumerateActions({ combatant: r.value, compendium, overlay: EFFECTS.overlay });
    const d = byId(list, "ms_active_camouflage:0");
    expect(d).toBeDefined();
    expect(d).toMatchObject({ route: "activate", resolvable: true, targeting: "self" });
  });

  test("resolvable FLIPS true the day the carrier's BARE overlay entry authors a triggered on:'attack' clause — proves the derivation isn't permanently pinned false, and that it reads the BARE entry (not the composite id)", () => {
    const pilot = everestPilotWithSystems(["ms_markerlight"]);
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const authoredOverlay = {
      ...SEED_OVERLAY,
      ms_markerlight: {
        id: "ms_markerlight",
        effects: [{ kind: "triggered", on: "attack", effect: [{ op: "add_heat", amount: 2 }] }],
      },
    } satisfies Record<string, OverlayEntry>;
    const list = enumerateActions({ combatant: r.value, compendium, overlay: authoredOverlay });
    const d = byId(list, "ms_markerlight:0");
    expect(d).toMatchObject({ route: "attack", resolvable: true, targeting: "single" });
  });

  test("resolvable stays false when the bare entry authors only a kind:'action' clause (the WRONG-question derivation this branch deliberately does NOT use)", () => {
    // A synthetic adversarial fixture: an `action`-kind clause on the bare entry, no
    // `triggered, on:'attack'` clause at all. If this branch still read `gatherActions`'
    // action-kind lookup (the pre-D7 derivation), this would read resolvable:true — wrongly,
    // since nothing here actually fires when the tech attack resolves.
    const pilot = everestPilotWithSystems(["ms_markerlight"]);
    const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const actionOnlyOverlay = {
      ...SEED_OVERLAY,
      ms_markerlight: {
        id: "ms_markerlight",
        effects: [{ kind: "action", activation: "protocol", effect: [{ op: "add_heat", amount: 2 }] }],
      },
    } satisfies Record<string, OverlayEntry>;
    const list = enumerateActions({ combatant: r.value, compendium, overlay: actionOnlyOverlay });
    const d = byId(list, "ms_markerlight:0");
    expect(d).toMatchObject({ route: "attack", resolvable: false });
  });
});

/**
 * The browser-reachability assertion — a `route:"attack"` granted row REACHES the action bar. All
 * three granted-row filter sites (mech body, NPC body, pilot body) must admit `route === "attack"`
 * alongside `route === "activate"`; this pins that by reading the window modules' real source text,
 * so a future narrowing on even one site — or a fourth site added narrow — reddens it.
 */
describe("combat window bar filter — the widened invariant", () => {
  test("admits a route:\"attack\" granted row at every filter site", () => {
    // Every module under `combatWindows/` is scanned, not one named file, so the count below stays
    // honest if a body moves between modules — only a site that stops reading the widened predicate
    // can change it. `.ts` as well as `.tsx`: the filter lives in `useUnitActionModel.ts`, which
    // serves mechs, NPCs and pilots (`token-command-menu` 1.1, `npc-command-menu` 1.1,
    // `pilot-command-menu` 1.1). Test files are skipped.
    const dir = join(import.meta.dir, "..", "..", "..", "..", "frontend/src/lib/encounter/combatWindows");
    const src = readdirSync(dir)
      .filter((f) => (f.endsWith(".tsx") || f.endsWith(".ts")) && !/\.test\.tsx?$/.test(f))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");
    // The granted-row filter site (the unit action model) reads this exact widened
    // predicate — `route === "activate"` OR `route === "attack"` — so a route:"attack" row reaches
    // all of them.
    const grantedFilterSites = [
      ...src.matchAll(/\.filter\(\(d: ActionDescriptor\) => d\.source === "granted" && \(d\.route === "activate" \|\| d\.route === "attack"\)\)/g),
    ];
    // Exact count, not `>= 1`: the one granted-row filter site (the unit action model; the pilot
    // body's own copy left with its grid in `pilot-command-menu` Phase 3) must read this widened
    // predicate. Pinning the exact count means a narrowing, or a second filter site added narrow,
    // reddens this test.
    expect(grantedFilterSites.length).toBe(1);
    // Run that SAME predicate — pinned above against the file's real source text, so it can't
    // silently drift from what `CombatWindows.tsx` actually filters — over a REAL `enumerateActions`
    // descriptor for the Markerlight row (real `spawnMech` + real compendium, never a hand-typed
    // `{source, route}` literal). This is the non-circularity discipline the old gap pin's own
    // comment named: sourcing the id/route from the registry proves the bar's OWN row now passes,
    // not that a resolver works on an id nothing produces.
    // (`CombatWindows.tsx`'s filter predicate itself can't be imported directly — it's inlined
    // inside component-body `.filter(...)` calls in a `.tsx` file, not a standalone exported
    // function, and importing the component would drag in React for no benefit; the regex pin
    // above is what keeps this test's restated predicate honest instead.)
    const pilot: PilotData = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      skills: {},
      talents: {},
      licenses: [],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [
        {
          id: "m1",
          name: "Test Mech",
          frameId: "mf_standard_pattern_i_everest",
          activeLoadoutIndex: 0,
          loadouts: [{ id: "l1", name: "Default", mounts: [], systems: ["ms_markerlight"] }],
        },
      ],
      owner: "actor-1",
    };
    const spawned = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;
    const list = enumerateActions({ combatant: spawned.value, compendium });
    const grantedTechRow = byId(list, "ms_markerlight:0");
    expect(grantedTechRow).toBeDefined();
    if (!grantedTechRow) return;
    const passesTodaysFilter =
      grantedTechRow.source === "granted" &&
      ((grantedTechRow.route as string) === "activate" || (grantedTechRow.route as string) === "attack");
    expect(passesTodaysFilter).toBe(true);
  });
});

/**
 * **The core row reflects a held cost earmark** (`authored-action-overrides` Phase 2.1,
 * `decisions/0119` D4). The override rewrites the CORE row's cost rather than minting a second
 * "free" row beside it — that is what makes the Everest end up with one BOOST affordance whose
 * cost tracks the trait, instead of the duplicate the developer reported.
 *
 * **This proves the DESCRIPTOR, never the pixels.** `granted-action-usage-limits` Phase 3 found a
 * correctly-derived `usedUp` that no render site read at all, so a green test here is necessary
 * and not sufficient; the render sites are checked separately and the browser pass is owed.
 */
describe("enumerateActions — core rows reflect a held cost earmark (decisions/0119)", () => {
  const withEarmark = (c: Combatant, verb: string, n = 1): Combatant => ({
    ...c,
    current: { ...c.current, resources: { ...c.current.resources, [freeActionUseKey(verb as never)]: n } },
  });
  const rowFor = (c: Combatant, id: string, budget?: { actions: number; move: number; actionUses?: Record<string, number> }) =>
    enumerateActions({ combatant: c, compendium, ...(budget ? { budget } : {}) }).find((r) => r.id === id);

  test("BOOST reads Quick with no earmark, and Free while one is held", () => {
    const plain = mech("m");
    expect(rowFor(plain, "boost")?.cost).toBe("Quick");
    expect(rowFor(withEarmark(plain, "boost"), "boost")?.cost).toBe("Free");
  });

  test("the earmark rewrites ONLY its own verb's row — every other core row is untouched", () => {
    // The refusal beside the grant: a boost earmark must not make the whole bar read Free.
    const rows = enumerateActions({ combatant: withEarmark(mech("m"), "boost"), compendium });
    const free = rows.filter((r) => r.cost === "Free").map((r) => r.id);
    expect(free).toContain("boost");
    // Any OTHER row reading Free must be one the catalog already prices Free, not a spillover.
    const catalogFree = new Set(MECH_ACTIONS.filter((a) => a.cost === "Free").map((a) => a.id));
    for (const id of free) if (id !== "boost") expect(catalogFree.has(id)).toBe(true);
    expect(rows.find((r) => r.id === "skirmish")?.cost).toBe("Quick");
  });

  test("a RUNTIME-granted bonus use un-greys the row — the bar tracks the reducer's real wall", () => {
    // `usedUp` previously read only the SPAWN-FROZEN `actionAllowances`, so a triggered
    // `grant_action_allowance` (Everest's free Boost) left the bar greyed on a row the server
    // would still accept. Boost is the verb where that drift bites, since it self-enforces in
    // the reducer rather than going through `checkActionUseLegality`.
    const spent = { actions: 1, move: 4, actionUses: { boost: 1 } };
    expect(rowFor(mech("m"), "boost", spent)?.usedUp).toBe(true); // no grant: correctly used up
    const granted: Combatant = {
      ...mech("m"),
      current: { ...mech("m").current, resources: { [grantedActionAllowanceKey("boost")]: 1 } },
    };
    expect(rowFor(granted, "boost", spent)?.usedUp).toBe(false); // the bonus use is visible
  });
});
