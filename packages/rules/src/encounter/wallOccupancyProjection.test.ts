/**
 * Closure proof for the silent client/server occupancy divergence — a GM-placed wall that
 * blocks on the server but not on a player's client. The direct re-derivation of the probe:
 *
 * ```
 * SERVER/GM occupancy placements:     ["mech1","wall1"]
 * PLAYER-CLIENT occupancy placements: ["mech1"]        ← the wall is not a blocker
 * ```
 *
 * Lives in `@lancer-vtt/rules`, not `@lancer-vtt/domain`, because it needs the real
 * `spawnObject` adapter (`./spawn.ts`) to genuinely exercise the `allegiance: "npc"` and
 * `disclosureOf` → `"class"` defaults a GM-placed wall inherits — `@lancer-vtt/domain`
 * must never depend on `@lancer-vtt/rules` (see `spawn.ts`'s own header), so a domain-only
 * test could only hand-write the combatant shape, which is exactly the kind of fixture a
 * non-tautology requirement warns against.
 *
 * Non-tautological by construction: this drives `spawnObject` (the real GM authoring path,
 * `frontend/src/routes/home/objectAuthoring.ts`'s `objectPlacementCommand` never overrides
 * `allegiance`), the real `add_combatant` reducer, and the real `projectEncounterFor` — no
 * hand-written combatant shape stands in for any of the three. Proved genuinely load-bearing
 * by temporarily re-introducing `projectEncounterFor`'s `projectCombatantFor` call and watching
 * the third test below go red; the corruption itself never landed.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  applyEncounter,
  contributesToTerrain,
  emptyEncounter,
  objectContributions,
  placements,
  projectEncounterFor,
  squareCell,
  worldFor,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { spawnObject } from "./spawn";

const GM = "gm";
const PLAYER = "p-1";

/** The player's own mech — plainly visible, not the subject of this probe. */
function playerMech(): Combatant {
  return {
    id: "mech1",
    kind: "mech",
    name: "Recon One",
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 2, weapons: [], allegiance: "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: { grid: "square", x: 1, y: 1 },
    controllerSlotId: PLAYER,
  };
}

/**
 * A GM-placed wall through the real spawn adapter — `allegiance` and `objectProfile`
 * supplied the way `objectPlacementCommand` actually calls it (no `allegiance` override,
 * `disclosure` never stamped), so `allegiance: "npc"` and `disclosureOf` → `"class"` are
 * both genuine defaults, not asserted-in fixture values.
 */
function wallCombatant(): Combatant {
  const spawned = unwrap(spawnObject({
    combatantId: "wall1",
    name: "Blast Wall",
    size: 1,
    // All three flags, because Class 2 disarmed TWO consumers, not one: `placements()` reads
    // `blocksMovement`, and `objectContributions()`'s `contributesToTerrain` filter gates
    // `blocksSight`/`cover`. A movement-only profile would prove half the defect closed.
    objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
  }));
  return { ...spawned, pos: squareCell(2, 1) };
}

/**
 * An unrelated concealed, unplaced NPC — its only job is to keep `concealedIds.size > 0`
 * so `projectEncounterFor` cannot take its whole-state identity short-circuit (axis 2,
 * fog-of-war omission, untouched by this project) and must actually walk its per-combatant
 * loop. `pos: null` keeps it out of `placements()` on either side, so it never touches the
 * assertions below — it exists purely to force the loop to run.
 */
function concealedDecoy(): Combatant {
  return {
    id: "decoy1",
    kind: "npc",
    name: "Unrelated Concealed Scout",
    base: {
      maxHp: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 2, weapons: [], allegiance: "npc",
    },
    current: { hp: 6 },
    statuses: [],
    concealed: true,
    pos: null,
    controllerSlotId: null,
  };
}

function arena(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [playerMech(), wallCombatant(), concealedDecoy()]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

describe("Class 2 — a GM-placed wall on a player's wire (masking-display-only)", () => {
  test("the spawned wall genuinely carries the RAW defaults the probe assumed", () => {
    const s = arena();
    const wall = s.combatants.wall1!;
    expect(wall.base.allegiance).toBe("npc");
    expect(wall.base.objectProfile?.blocksMovement).toBe(true);
    // `disclosure` is never stamped by `spawnObject`/`add_combatant` — `disclosureOf`'s
    // "class" fallback is what the projection axis used to key its field-strip on.
    expect(wall.disclosure).toBeUndefined();
  });

  test("the player's wire carries the wall's full base, objectProfile included", () => {
    const s = arena();
    const wire = projectEncounterFor(s, PLAYER, "player");
    const wallOnWire = wire.combatants.wall1;
    expect(wallOnWire).toBeDefined();
    // A masked tier has no `current` and a base without `objectProfile`; the full base is the claim.
    if (!wallOnWire || !("current" in wallOnWire)) throw new Error("wall1 reached the player's wire masked");
    expect(wallOnWire.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
  });

  /**
   * The OTHER half of the divergence, and the coverage inherited from the throwaway carve-out's
   * own (since-deleted) proof.
   * `objectContributions()` filters on `contributesToTerrain`, which reads `objectProfile` — so a
   * stripped profile silently dropped every object out of cover and line-of-sight on the player's
   * client, with no crash and no type error. The demo criterion is "a player is blocked
   * by a wall AND gets cover from a crate"; the test above is the first clause, this is the second.
   */
  test("the player's wire still contributes terrain — cover and sight-blocking survive", () => {
    const s = arena();
    const wire = projectEncounterFor(s, PLAYER, "player") as EncounterState;

    const wallOnWire = wire.combatants.wall1;
    expect(wallOnWire).toBeDefined();
    expect(contributesToTerrain(wallOnWire!)).toBe(true);

    const world = worldFor(wire);
    const contrib = objectContributions(world, wire.combatants);
    const key = world.key(squareCell(2, 1));
    expect(contrib.blocksSightCells.has(key)).toBe(true);
    expect(contrib.hardCoverCells.has(key)).toBe(true);
  });

  test("placements() over the player's wire includes the wall as an occupancy blocker — the direct inverse of the probe", () => {
    const s = arena();
    const wire = projectEncounterFor(s, PLAYER, "player") as EncounterState;

    const serverSidePlacements = placements(s).map((p) => p.id).sort();
    const playerWirePlacements = placements(wire).map((p) => p.id).sort();

    expect(serverSidePlacements).toEqual(["mech1", "wall1"]);
    // Unfixed this reads `["mech1"]` — the wall drops out because the wire's `base` is
    // stripped to `{ size, allegiance }` with `objectProfile` gone, so
    // `c.base.objectProfile?.blocksMovement !== true` (`movement.ts`) falls through to
    // `undefined !== true` and excludes it from occupancy.
    expect(playerWirePlacements).toEqual(["mech1", "wall1"]);
  });
});
