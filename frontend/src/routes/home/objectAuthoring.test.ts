/**
 * Unit coverage for the terrain-window OBJECTS-tool authoring model — the pure geometry
 * ({@link objectLineCells}), the command builder ({@link objectPlacementCommand}), and the
 * placed-groups reader ({@link listObjectGroups}), all proven without a canvas by driving the
 * real reducer (`applyEncounter`) — the same discipline `combatAuthoring.test.ts` uses for tile
 * strokes/wall runs.
 */
import { describe, expect, test } from "bun:test";
import type { EncounterState } from "@lancer-vtt/domain";
import { MAP_ASSET_IDS, MAP_ASSETS, applyEncounter, emptyEncounter, isMapAssetId, squareCell } from "@lancer-vtt/domain";
import { spawnAsset } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import {
  ASSET_PRESET_LIST,
  MAX_ARMOR,
  MAX_SECTIONS,
  MIN_ARMOR,
  MIN_SECTIONS,
  OBJECT_PRESETS,
  OBJECT_PRESET_LIST,
  listObjectGroups,
  objectGroupId,
  objectLineCells,
  objectPlacementCommand,
  pickDefaults,
  pickLabel,
  pickSectionRange,
  placedObjectRemoveCommand,
  presetHasHeight,
  presetObjectProfile,
} from "./objectAuthoring";

const ACTOR = "gm-slot";

function freshState(): EncounterState {
  return emptyEncounter("enc-1", "Test Encounter", "2d-square");
}

/** Place an ordinary mech combatant at `at` (two real commands — add then place — like a deploy). */
function placedMech(state: EncounterState, id: string, at: { x: number; y: number }): EncounterState {
  const added = unwrap(
    applyEncounter(state, {
      type: "add_combatant",
      actorId: ACTOR,
      combatant: {
        id,
        kind: "mech",
        name: id,
        base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
        current: { hp: 10, heat: 0 },
        statuses: [],
        pos: null,
      },
    }),
  ).state;
  return unwrap(
    applyEncounter(added, { type: "place_token", actorId: ACTOR, combatantId: id, to: squareCell(at.x, at.y) }),
  ).state;
}

describe("OBJECT_PRESETS / OBJECT_PRESET_LIST", () => {
  test("the four presets, in wall/boulder/smoke/door order", () => {
    expect(OBJECT_PRESET_LIST).toEqual(["wall", "boulder", "smoke", "door"]);
  });

  test("wall: full-height by default (blocks movement, sight AND flight, hard cover), defaults to 3 sections", () => {
    expect(OBJECT_PRESETS.wall.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true });
    expect(OBJECT_PRESETS.wall.defaultSectionCount).toBe(3);
    expect(OBJECT_PRESETS.wall.kind).toBe("object");
  });

  test("boulder: hard cover + blocks, a single lump", () => {
    expect(OBJECT_PRESETS.boulder.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
    expect(OBJECT_PRESETS.boulder.defaultSectionCount).toBe(1);
  });

  test("smoke: soft cover only, modeled as a deployable", () => {
    expect(OBJECT_PRESETS.smoke.objectProfile).toEqual({ cover: "soft" });
    expect(OBJECT_PRESETS.smoke.kind).toBe("deployable");
    expect(OBJECT_PRESETS.smoke.defaultSectionCount).toBe(1);
  });

  test("door (`doors` Phase 3.1): the wall profile + door:true, a single section, armor 2 default", () => {
    expect(OBJECT_PRESETS.door.objectProfile).toEqual({
      blocksMovement: true,
      blocksSight: true,
      cover: "hard",
      door: true,
    });
    expect(OBJECT_PRESETS.door.kind).toBe("object");
    expect(OBJECT_PRESETS.door.defaultSectionCount).toBe(1);
    expect(OBJECT_PRESETS.door.defaultArmor).toBe(2);
  });

  test("only the door preset carries `door: true`", () => {
    expect(OBJECT_PRESETS.wall.objectProfile.door).toBeUndefined();
    expect(OBJECT_PRESETS.boulder.objectProfile.door).toBeUndefined();
    expect(OBJECT_PRESETS.smoke.objectProfile.door).toBeUndefined();
  });
});

describe("objectLineCells", () => {
  test("horizontal: extends along +x from the anchor", () => {
    expect(objectLineCells(squareCell(2, 3), "horizontal", 3)).toEqual([
      squareCell(2, 3),
      squareCell(3, 3),
      squareCell(4, 3),
    ]);
  });

  test("vertical: extends along +y from the anchor", () => {
    expect(objectLineCells(squareCell(2, 3), "vertical", 3)).toEqual([
      squareCell(2, 3),
      squareCell(2, 4),
      squareCell(2, 5),
    ]);
  });

  test("count 1 (or non-positive, clamped up): just the anchor", () => {
    expect(objectLineCells(squareCell(0, 0), "horizontal", 1)).toEqual([squareCell(0, 0)]);
    expect(objectLineCells(squareCell(0, 0), "horizontal", 0)).toEqual([squareCell(0, 0)]);
    expect(objectLineCells(squareCell(0, 0), "horizontal", -2)).toEqual([squareCell(0, 0)]);
  });
});

describe("objectPlacementCommand + applyEncounter (the real path, not a mock)", () => {
  test("a SIZE-3 wall places 3 sections sharing one objectGroupId, at the 3 line cells", () => {
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "wall",
        sectionCount: 3,
        armor: 1,
        orientation: "horizontal",
        anchor: squareCell(2, 2),
        groupId: "wall-1",
      }),
    );
    expect(cmd.type).toBe("batch");
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    const sections = Object.values(state.combatants).filter((c) => c.objectGroupId === "wall-1");
    expect(sections.length).toBe(3);
    expect(sections.map((c) => c.pos)).toEqual(
      expect.arrayContaining([squareCell(2, 2), squareCell(3, 2), squareCell(4, 2)]),
    );
    for (const s of sections) {
      expect(s.kind).toBe("object");
      expect(s.base.armor).toBe(1);
      expect(s.base.maxHp).toBe(10); // SIZE-1 per section, RAW 10 HP/SIZE
      expect(s.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true });
    }
    // Section naming: "Wall (i/3)" per spawnObjectGroup, suffix stripped by listObjectGroups below.
    expect(sections.map((c) => c.name).sort()).toEqual(["Wall (1/3)", "Wall (2/3)", "Wall (3/3)"]);
  });

  test("no catalogue asset id shadows a preset: a pick is one or the other", () => {
    for (const preset of OBJECT_PRESET_LIST) expect({ preset, asset: isMapAssetId(preset) }).toEqual({ preset, asset: false });
  });

  test("a SIZE-1 boulder places a single combatant, no name suffix", () => {
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "boulder",
        sectionCount: 1,
        armor: 2,
        orientation: "horizontal",
        anchor: squareCell(0, 0),
        groupId: "boulder-1",
      }),
    );
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    const members = Object.values(state.combatants).filter((c) => c.objectGroupId === "boulder-1");
    expect(members.length).toBe(1);
    expect(members[0]!.name).toBe("Boulder");
    expect(members[0]!.base.armor).toBe(2);
  });

  test("smoke places a deployable with soft cover only", () => {
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "smoke",
        sectionCount: 1,
        armor: 0,
        orientation: "horizontal",
        anchor: squareCell(1, 1),
        groupId: "smoke-1",
      }),
    );
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    const member = Object.values(state.combatants).find((c) => c.objectGroupId === "smoke-1")!;
    expect(member.kind).toBe("deployable");
    expect(member.base.objectProfile).toEqual({ cover: "soft" });
  });

  test("a section landing on an occupied cell rejects the WHOLE batch atomically — nothing spawns", () => {
    const withMech = placedMech(freshState(), "atk", { x: 3, y: 2 });
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "wall",
        sectionCount: 3,
        armor: 0,
        orientation: "horizontal",
        anchor: squareCell(2, 2), // line covers (2,2),(3,2),(4,2) — (3,2) is occupied by "atk"
        groupId: "wall-blocked",
      }),
    );
    const r = applyEncounter(withMech, cmd);
    expect(r.ok).toBe(false);
    // Nothing beyond the pre-existing mech exists — no partial spawn from the aborted batch.
    expect(Object.keys(withMech.combatants)).toEqual(["atk"]);
  });

  test("default groupId is minted per call (two placements never collide)", () => {
    const first = objectGroupId();
    const second = objectGroupId();
    expect(first).not.toBe(second);
  });

  test("a door places carrying `objectProfile.door`, no status (spawns SHUT), the picked armor", () => {
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "door",
        sectionCount: 2,
        armor: OBJECT_PRESETS.door.defaultArmor,
        orientation: "horizontal",
        anchor: squareCell(0, 0),
        groupId: "door-1",
      }),
    );
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    const sections = Object.values(state.combatants).filter((c) => c.objectGroupId === "door-1");
    expect(sections.length).toBe(2);
    for (const s of sections) {
      expect(s.kind).toBe("object");
      expect(s.base.armor).toBe(2);
      expect(s.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", door: true });
      // Authored SHUT: a fresh spawn carries no status at all — "shut" is the absence of "Open".
      expect(s.statuses).toEqual([]);
    }
  });
});

describe("listObjectGroups", () => {
  test("groups by objectGroupId, strips the ' (i/N)' section suffix, ignores non-object combatants", () => {
    let state = freshState();
    const wall = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "wall",
        sectionCount: 2,
        armor: 0,
        orientation: "vertical",
        anchor: squareCell(0, 0),
        groupId: "wall-1",
      }),
    );
    state = unwrap(applyEncounter(state, wall)).state;
    state = placedMech(state, "unrelated-mech", { x: 5, y: 5 });

    const groups = listObjectGroups(state);
    expect(groups.length).toBe(1);
    expect(groups[0]).toEqual({
      groupId: "wall-1",
      name: "Wall",
      kind: "object",
      memberIds: ["wall-1:0", "wall-1:1"],
    });
  });

  test("no groups placed ⇒ empty list", () => {
    expect(listObjectGroups(freshState())).toEqual([]);
  });
});

describe("stepper bounds", () => {
  test("sections/armor ranges are sane (min <= a preset default <= max)", () => {
    for (const p of OBJECT_PRESET_LIST) {
      expect(MIN_SECTIONS).toBeLessThanOrEqual(OBJECT_PRESETS[p].defaultSectionCount);
      expect(OBJECT_PRESETS[p].defaultSectionCount).toBeLessThanOrEqual(MAX_SECTIONS);
      expect(MIN_ARMOR).toBeLessThanOrEqual(OBJECT_PRESETS[p].defaultArmor);
      expect(OBJECT_PRESETS[p].defaultArmor).toBeLessThanOrEqual(MAX_ARMOR);
    }
    expect(MIN_ARMOR).toBe(0);
    expect(MAX_ARMOR).toBe(4);
  });
});

describe("Wall height — full | low (flight-relevant-terrain Phase 4, mirroring the wall tool's toggle)", () => {
  test("only the wall preset offers a height choice", () => {
    expect(OBJECT_PRESET_LIST.filter(presetHasHeight)).toEqual(["wall"]);
  });

  test("full = blocks movement + sight + flight, hard cover; low = blocks ground movement only, soft cover (RAW p.66 low walls), flyable", () => {
    expect(presetObjectProfile("wall", "full")).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true });
    expect(presetObjectProfile("wall", "low")).toEqual({ blocksMovement: true, cover: "soft" });
  });

  test("a preset without a height choice ignores the height", () => {
    expect(presetObjectProfile("boulder", "low")).toEqual(OBJECT_PRESETS.boulder.objectProfile);
    expect(presetObjectProfile("boulder", "full")).toEqual(OBJECT_PRESETS.boulder.objectProfile);
  });

  test("a LOW wall placement spawns sections carrying the low profile, through the real reducer", () => {
    const cmd = unwrap(
      objectPlacementCommand({
        actorId: ACTOR,
        preset: "wall",
        height: "low",
        sectionCount: 2,
        armor: 0,
        orientation: "horizontal",
        anchor: squareCell(1, 1),
        groupId: "low-wall",
      }),
    );
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    const sections = Object.values(state.combatants).filter((c) => c.objectGroupId === "low-wall");
    expect(sections.length).toBe(2);
    for (const s of sections) expect(s.base.objectProfile).toEqual({ blocksMovement: true, cover: "soft" });
  });

  test("an omitted height places the full-height wall (the default, as with the wall tool)", () => {
    const cmd = unwrap(
      objectPlacementCommand({ actorId: ACTOR, preset: "wall", sectionCount: 1, armor: 0, orientation: "horizontal", anchor: squareCell(1, 1), groupId: "w" }),
    );
    const state = unwrap(applyEncounter(freshState(), cmd)).state;
    expect(Object.values(state.combatants)[0]!.base.objectProfile?.blocksFlight).toBe(true);
  });
});

describe("map-asset presets (map-assets Phase 4)", () => {
  test("the asset presets are the whole MAP_ASSETS catalogue, in catalogue order", () => {
    expect(ASSET_PRESET_LIST).toEqual(MAP_ASSET_IDS);
    expect(ASSET_PRESET_LIST).toContain("scale-tree");
  });

  test("an asset pick is labelled with its catalogue name and offers no height choice", () => {
    expect(pickLabel("scale-tree")).toBe(MAP_ASSETS["scale-tree"].name);
    expect(pickLabel("wall")).toBe("Wall");
    for (const id of ASSET_PRESET_LIST) expect(presetHasHeight(id)).toBe(false);
  });

  test("sections: the trunk steps over its catalogue range, a single-footprint asset has none, a plain preset keeps 1-8", () => {
    expect(pickSectionRange("fallen-trunk")).toEqual({ min: 3, max: 6 });
    expect(pickSectionRange("scale-tree")).toBeNull();
    expect(pickSectionRange("wall")).toEqual({ min: MIN_SECTIONS, max: MAX_SECTIONS });
  });

  test("a fresh asset pick pre-fills the entry's minimum sections and its catalogue armor", () => {
    expect(pickDefaults("fallen-trunk")).toEqual({ sectionCount: 3, armor: 0 });
    expect(pickDefaults("scale-tree")).toEqual({ sectionCount: 1, armor: 1 });
    expect(pickDefaults("door")).toEqual({ sectionCount: 1, armor: 2 });
  });

  /**
   * The browser and the CLI must build the identical command. The CLI's `add --asset` calls
   * `spawnAsset({ assetId, id, axis, sections?, actorId, at })` (`cli/src/encounter-roster-verbs.ts`,
   * `vAddAsset`), passing `sections` only when given; this is that call, side by side with the
   * Objects tool's.
   */
  test("the Objects tool's placement is exactly the command `lvtt encounter add --asset` dispatches", () => {
    const at = squareCell(5, 5);
    const cases = [
      { assetId: "scale-tree", cli: { axis: "h" as const }, browser: { sectionCount: 1, orientation: "horizontal" as const } },
      { assetId: "seal-tree", cli: { axis: "h" as const }, browser: { sectionCount: 1, orientation: "vertical" as const } },
      { assetId: "horsetail-stand", cli: { axis: "h" as const }, browser: { sectionCount: 1, orientation: "horizontal" as const } },
      { assetId: "hauler-wreck", cli: { axis: "h" as const }, browser: { sectionCount: 1, orientation: "horizontal" as const } },
      { assetId: "fallen-trunk", cli: { axis: "v" as const, sections: 4 }, browser: { sectionCount: 4, orientation: "vertical" as const } },
      { assetId: "fallen-trunk", cli: { axis: "h" as const, sections: 3 }, browser: { sectionCount: 3, orientation: "horizontal" as const } },
    ];
    for (const c of cases) {
      const cli = unwrap(spawnAsset({ assetId: c.assetId, id: "tree-1", ...c.cli, actorId: ACTOR, at })).command;
      const browser = unwrap(
        objectPlacementCommand({ actorId: ACTOR, preset: c.assetId as (typeof ASSET_PRESET_LIST)[number], armor: 0, anchor: at, groupId: "tree-1", ...c.browser }),
      );
      expect(browser).toEqual(cli);
    }
  });

  test("placing a scale tree from the preset spawns the 30 HP rooted tree, centred on the clicked cell", () => {
    const cmd = unwrap(
      objectPlacementCommand({ actorId: ACTOR, preset: "scale-tree", sectionCount: 1, armor: 0, orientation: "horizontal", anchor: squareCell(5, 5), groupId: "tree" }),
    );
    const tree = unwrap(applyEncounter(freshState(), cmd)).state.combatants["tree"]!;
    expect(tree.assetId).toBe("scale-tree");
    expect(tree.current.hp).toBe(30);
    expect(tree.base.armor).toBe(1);
    expect(tree.base.objectProfile?.rooted).toBe(true);
    expect(tree.pos).toEqual(squareCell(5, 5));
  });

  test("a lone asset is listed among the placed objects, and its delete removes it", () => {
    const placed = unwrap(
      applyEncounter(
        freshState(),
        unwrap(objectPlacementCommand({ actorId: ACTOR, preset: "seal-tree", sectionCount: 1, armor: 0, orientation: "horizontal", anchor: squareCell(2, 2), groupId: "pillar" })),
      ),
    ).state;
    const listed = listObjectGroups(placed);
    expect(listed).toEqual([{ groupId: "pillar", name: MAP_ASSETS["seal-tree"].label, kind: "object", memberIds: ["pillar"] }]);
    const removed = unwrap(applyEncounter(placed, placedObjectRemoveCommand(ACTOR, listed[0]!))).state;
    expect(removed.combatants["pillar"]).toBeUndefined();
  });
});
