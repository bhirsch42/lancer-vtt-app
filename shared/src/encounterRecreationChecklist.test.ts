/**
 * `scripts/encounter-recreation-checklist.ts` — the read-only tool the developer re-creates the
 * pre-v18 production encounters with (`projects/encounter-migrator-unwired.md`). It lives here,
 * beside `castGate.test.ts`, because `scripts/` is in no test shard.
 *
 * The fixture is a v13 blob in miniature, shaped off the real 2026-09-23 production backup
 * (`hangar-bay` / `qa-fielded`): a mech with a destroyed system, a spent scene charge, overshield
 * and burn; an NPC carrying the deleted `actionIds` map and the pre-v16 `save`; a wreck object;
 * terrain, walls, a sitrep and a mid-turn activation.
 */
import { describe, expect, test } from "bun:test";
import { checklist, verify } from "../../scripts/encounter-recreation-checklist";

type Obj = Record<string, unknown>;

function v13Blob(): Obj {
  return {
    schemaVersion: 13,
    id: "hangar-bay",
    name: "Hangar Bay",
    gridMode: "2d-square",
    mapRadius: 8,
    gridWidth: 24,
    gridHeight: 16,
    terrain: { "3,4": { blocksMovement: true, cover: "hard" }, "5,5": { cover: "soft", moveCost: 2 } },
    edges: { "3,4|4,4": { wall: true } },
    rooms: {},
    annotations: {},
    areaEffects: {},
    sitrep: { type: "holdout", zones: [] },
    order: ["lrb", "picket", "picket:wreck"],
    activation: {
      round: 2,
      activeSide: "pc",
      activated: ["picket"],
      reactionSlot: { lrb: 0, picket: 1 },
      turn: { phase: "acting", actor: "lrb", budget: { actions: 1, move: 2, actionUses: { skirmish: 1 } } },
      heldActions: {},
    },
    combatants: {
      lrb: {
        id: "lrb",
        kind: "mech",
        name: "Little Red Bus",
        sourceRef: "mf_standard_pattern_i_everest",
        pilotId: "pilot-1",
        sourcePrintedMechId: "print-1",
        controllerSlotId: "slot-cass",
        pos: { grid: "square", x: 17, y: 7 },
        base: {
          maxHp: 10,
          maxHeat: 6,
          maxStructure: 4,
          maxStress: 4,
          save: 10,
          saveTarget: 10,
          allegiance: "pc",
          actionUsageCaps: { everest_initiative: { grain: "scene", max: 1 } },
          weapons: [{ id: "mw_shotgun", name: "Shotgun", mount: "Main", instanceId: "0:0" }],
          equippedSystems: [
            { id: "ms_eva_module", name: "EVA Module", instanceId: "system:1" },
            { id: "ms_custom_paint_job", name: "Custom Paint Job", instanceId: "system:3" },
          ],
        },
        current: {
          hp: 1,
          heat: 2,
          structure: 3,
          stress: 4,
          burn: 2,
          resources: { repair_cap: 5, overshield: 3, "destroyed:system:1": 1, "scene_use:everest_initiative": 1, attack_ordinal_this_turn: 1 },
        },
        statuses: [
          { name: "Engaged", expiry: { kind: "until_removed" } },
          { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "picket", appliedTurn: 3 },
        ],
      },
      picket: {
        id: "picket",
        kind: "npc",
        name: "Assault PICKET",
        sourceRef: "npcc_assault",
        tier: 1,
        templateIds: ["npct_grunt"],
        controllerSlotId: null,
        pos: { grid: "square", x: 18, y: 7 },
        base: { maxHp: 15, save: 10, saveTarget: 11, allegiance: "npc", actionIds: ["npcf_hunker_down_assault:0"], npcFeatures: [{ name: "Hunker Down", type: "System" }] },
        current: { hp: 0, structure: 0, stress: 1 },
        statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }],
      },
      "picket:wreck": {
        id: "picket:wreck",
        kind: "object",
        name: "Assault PICKET Wreck",
        pos: { grid: "square", x: 18, y: 7 },
        base: { maxHp: 10, armor: 0, size: 1, save: 0, allegiance: "npc", objectProfile: { cover: "hard" } },
        current: { hp: 10 },
        statuses: [],
        mysteryField: "carried",
      },
    },
  };
}

describe("checklist — the re-creation sheet for a pre-v18 blob", () => {
  const sheet = checklist(v13Blob(), "hangar-bay.json");

  test("carries the map, naming the verb for each: grid, scene, sitrep with its zones", () => {
    expect(sheet).toContain("`lvtt encounter resize-grid --width 24 --height 16 --encounter hangar-bay`");
    expect(sheet).toContain("2 cells");
    expect(sheet).toContain("1 edge walls");
    expect(sheet).toContain("`lvtt encounter scene save hangar-bay-pre-v18 --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter sitrep set holdout --encounter hangar-bay`");
  });

  test("turns the turn state into one exact set-activation command", () => {
    expect(sheet).toContain(
      '`lvtt encounter set-activation --side pc --round 2 --activated picket --reactions-spent lrb --activating lrb --actions 1 --move 2 --action-uses skirmish --encounter hangar-bay`',
    );
  });

  test("names each unit's spawn verb: pilot and mech, NPC class, tier and templates, object flags", () => {
    expect(sheet).toContain("`lvtt encounter add --pilot pilot-1 --mech \"<n>\" --combatant-id lrb --name \"Little Red Bus\" --encounter hangar-bay`");
    expect(sheet).toContain("the mech with id \"print-1\"");
    expect(sheet).toContain("`lvtt encounter add --npc npcc_assault --combatant-id picket --name \"Assault PICKET\" --tier 1 --template npct_grunt --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter add --object \"Assault PICKET Wreck\" --combatant-id picket:wreck --size 1 --cover hard --encounter hangar-bay`");
  });

  test("names the verb for side, controller, position and every vital, overshield and burn included", () => {
    expect(sheet).toContain("`lvtt encounter set-controller lrb --slot slot-cass --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter set-controller picket --gm --side npc --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter place --combatant lrb --to 17,7 --encounter hangar-bay`");
    expect(sheet).toContain("HP 1/10, structure 3/4, stress 4/4, heat 2/6, burn 2, overshield 3");
    for (const v of ["set-hp --combatant lrb --hp 1", "set-structure --combatant lrb --structure 3", "set-stress --combatant lrb --stress 4", "set-heat --combatant lrb --heat 2", "set-burn --combatant lrb --burn 2"]) {
      expect(sheet).toContain(`\`lvtt encounter ${v} --encounter hangar-bay\``);
    }
    expect(sheet).toContain("`lvtt encounter overshield lrb --value 3 --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter resource set --combatant lrb --key repair_cap --value 5 --encounter hangar-bay`");
    expect(sheet).toContain("`lvtt encounter resource set --combatant lrb --key destroyed:system:1 --value 1 --encounter hangar-bay`");
  });

  test("names the status verb with expiry and source, and skips the derived ones", () => {
    expect(sheet).toContain("`lvtt encounter status add --combatant lrb --status Impaired --expiry target_next_turn_end --source picket --encounter hangar-bay`");
    expect(sheet).toContain("Engaged: skip (derived from adjacency");
    expect(sheet).not.toContain("--status Engaged");
  });

  test("turns each spent charge into a set-charge command", () => {
    expect(sheet).toContain("`lvtt encounter set-charge --combatant lrb --key everest_initiative --uses 1 --encounter hangar-bay`");
  });

  test("marks the destroyed system in the loadout, and lists spent charges to re-spend", () => {
    expect(sheet).toContain("EVA Module [system:1] **DESTROYED**");
    expect(sheet).toContain("Custom Paint Job [system:3]");
    expect(sheet).not.toContain("Custom Paint Job [system:3] **DESTROYED**");
    expect(sheet).toContain('was `current.resources["scene_use:everest_initiative"]` = 1');
    expect(sheet).toContain("NPC features: Hunker Down (System)");
  });

  test("marks every v18+ field the blob can't supply as fill fresh", () => {
    for (const f of ["`base.affordances`", "`current.affordanceState`", "`base.engineering`", "`base.saveTarget` is re-derived"]) {
      expect(sheet).toContain(`**fill fresh:** ${f}`);
    }
  });

  test("surfaces carried state it has no dedicated line for, rather than dropping it", () => {
    expect(sheet).toContain('`mysteryField` = "carried"');
  });

  test("drops per-turn bookkeeping from the resources to re-apply", () => {
    expect(sheet).not.toContain("attack_ordinal_this_turn");
  });
});

describe("verify — the re-created encounter against its capture", () => {
  test("an identical encounter passes", () => {
    expect(verify(v13Blob(), v13Blob()).ok).toBe(true);
  });

  test("a changed frozen stat is NOT a difference; the re-spawn is meant to change it", () => {
    const next = v13Blob();
    const lrb = (next.combatants as Record<string, Obj>).lrb!;
    lrb.base = { ...(lrb.base as Obj), maxHp: 12, affordances: [] };
    expect(verify(v13Blob(), next).ok).toBe(true);
  });

  test("a wrong HP, a lost status or a missing unit is a DIFF", () => {
    const hp = v13Blob();
    ((hp.combatants as Record<string, Obj>).lrb!.current as Obj).hp = 10;
    const r = verify(v13Blob(), hp);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("DIFF  current.hp: was 1, now 10");

    const status = v13Blob();
    (status.combatants as Record<string, Obj>).lrb!.statuses = [];
    expect(verify(v13Blob(), status).ok).toBe(false);

    const missing = v13Blob();
    delete (missing.combatants as Record<string, Obj>)["picket:wreck"];
    expect(verify(v13Blob(), missing).lines.join("\n")).toContain("missing from the re-created encounter");
  });

  test("a changed terrain cell is a DIFF", () => {
    const next = v13Blob();
    next.terrain = {};
    expect(verify(v13Blob(), next).ok).toBe(false);
  });
});
