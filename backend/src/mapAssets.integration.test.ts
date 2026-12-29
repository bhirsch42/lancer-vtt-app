/**
 * **Map assets on the attack path** (`decisions/0193`, `projects/map-assets.md` Phase 2): an attack
 * that destroys a scale tree unplaces it and paints `deadfall` under all nine cells, one undo
 * restores the tree and the prior terrain, and a Knockback hit leaves the rooted tree where it is.
 * Driven through the real `EncounterRoom`, so the referee's destroy-consequence chain and the
 * room's undo grouping are both under test. The rig paths are `packages/rules/src/encounter/mapAssets.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hasStatus, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnAsset } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  warnings(): string[] {
    return this.received.flatMap((m) => (m.type === "encounter_change" ? (m.resolution?.warnings ?? []) : []));
  }
}

const TREE_CELLS = ["4,0", "5,0", "6,0", "4,1", "5,1", "6,1", "4,2", "5,2", "6,2"];

/** Flat damage, no dice: 40 kinetic fells a 30-HP, Armor-1 tree in one hit; 2 leaves it standing. */
const AXE: WeaponProfile = { id: "w_axe", name: "Felling Axe", damage: { count: 0, sides: 0, bonus: 40, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };
const KNOCKBACK_RIFLE: WeaponProfile = { id: "w_kb", name: "Knockback Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }], tags: [{ id: "tg_knockback", val: 2 }] };

function lumberjack(): Combatant {
  return {
    id: "lj",
    kind: "mech",
    name: "Lumberjack",
    pos: squareCell(0, 1),
    base: { maxHp: 30, maxHeat: 8, armor: 0, evasion: 8, edef: 8, speed: 4, size: 3, attackBonus: 0, saveTarget: 10, allegiance: "pc", weapons: [AXE, KNOCKBACK_RIFLE] },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

/** A GM room with mud painted under part of a scale tree (anchored at 5,1: x∈[4,6], y∈[0,2]) and a Size-3 attacker. */
function grove(encounterId: string) {
  const room = new EncounterRoom({ encounterId, initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), mapRadius: 20 }, dice: scriptedDiceSource([20]) });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: gmId, cell: squareCell(5, 1), terrain: { tile: "mud" } } });
  const tree = unwrap(spawnAsset({ actorId: gmId, assetId: "scale-tree", at: squareCell(5, 1), id: "tree" }));
  room.handle(gmId, { type: "encounter_command", seq: 1, command: tree.command });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: lumberjack() } });
  return { room, gm, gmId };
}

function attack(g: ReturnType<typeof grove>, weapon: string): void {
  g.room.handle(g.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "lj", target: { kind: "unit", id: "tree" }, weapon, accuracy: 0 } });
}

describe("a scale tree on the attack path", () => {
  test("an attack that destroys it unplaces it and paints deadfall over all nine cells, over the mud", () => {
    const g = grove("asset-fell");
    expect(g.room.state.combatants.tree!.pos).toEqual(squareCell(5, 1));
    attack(g, "w_axe");
    const tree = g.room.state.combatants.tree!;
    expect(hasStatus(tree.statuses, "Destroyed")).toBe(true);
    expect(tree.pos).toBeNull();
    for (const key of TREE_CELLS) expect(g.room.state.terrain[key]).toEqual({ tile: "deadfall" });
    // No wreck: `wreckConversion` skips objects.
    expect(Object.keys(g.room.state.combatants).sort()).toEqual(["lj", "tree"]);
  });

  test("one undo restores the live tree and the terrain under it", () => {
    const g = grove("asset-undo");
    attack(g, "w_axe");
    g.room.handle(g.gmId, { type: "encounter_undo" });
    const tree = g.room.state.combatants.tree!;
    expect(tree.pos).toEqual(squareCell(5, 1));
    expect(tree.current.hp).toBe(30);
    expect(hasStatus(tree.statuses, "Destroyed")).toBe(false);
    expect(g.room.state.terrain).toEqual({ "5,1": { tile: "mud" } });
  });

  test("a Knockback 2 hit damages it but leaves it in place, and says why", () => {
    const g = grove("asset-knockback");
    attack(g, "w_kb");
    const tree = g.room.state.combatants.tree!;
    expect(tree.current.hp).toBe(29);
    expect(tree.pos).toEqual(squareCell(5, 1));
    expect(g.gm.warnings()).toContain("Tree: rooted — can't be moved; forced move not applied.");
  });
});
