/**
 * **Resistance halves non-attack damage** (`projects/resistance-on-non-attack-damage.md`,
 * `decisions/0171`). Every test drives a real `EncounterRoom` loaded with the SHIPPED core-rulebook
 * sidecar (merged the way `WorldRooms.boot` merges it), so the Resistance grant under test is the
 * real authored clause, not a test-local stand-in:
 *
 *   - `npcf_point_defense_shield_cataphract` on a real `spawnNpc`'d Cataphract — "Resistance to
 *     all damage from the closest hostile character" (Core p.297), attacker-relative.
 *   - the `Argonaut Shield` status — `resistance: "all"`, unconditional.
 *
 * The emitters are the real room paths: a Terraforming rig's `request_move` (the bulldoze run-over,
 * `moveFollowups.bulldozeInto`), a Cataphract's Trampling `request_move` (the `damage` atom,
 * `moveFollowups.trampleInto`), `request_detonate_mine` (`refereeDeployAction`), and the three
 * no-source emitters, which fold in no-attacker mode: a failed dangerous-terrain check
 * (`moveFollowups.tickDangerousTerrainInto`), the end-of-turn burn tick (`refereeCommand`'s
 * `tickBurnInto`) and `request_gm_damage` (`refereeGmDamage`). Each positive
 * case has a control in which the same geometry is unresisted, so the halving is attributable to
 * the grant and not to armor or dice.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { customTerrainCell, emptyEncounter, freshActivation, squareCell, TERRAFORMING_STATUS, type Cell, type Combatant } from "@lancer-vtt/domain";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  bulldozeSweep,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMine,
  spawnNpc,
  type LoadedOverlay,
  type NpcClassBlock,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  send(data: string): void {
    decode<EncounterServerMessage>(data);
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const V3_PACK = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, loadCoreCompendium([V3_PACK]));
const SHIPPED: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

const PDS_ID = "npcf_point_defense_shield_cataphract";

/** A real tier-1 Cataphract, armor pinned to 0 so every halving below is `ceil(n / 2)` with no armor step first. */
function cataphract(id: string, pos: Cell): Combatant {
  const cls = (V3_PACK.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;
  const raw = unwrap(spawnNpc({ combatantId: id, npcClass: cls, tier: 1, compendium: new Compendium([V3_PACK]) }));
  expect(raw.base.equippedSystems?.some((s) => s.id === PDS_ID)).toBe(true);
  expect(SHIPPED[PDS_ID]).toBeDefined();
  return { ...raw, pos, base: { ...raw.base, armor: 0 } };
}

/** A plain player mech, alice's, armor 0. */
function mech(id: string, pos: Cell, extra?: { size?: number; speed?: number; statuses?: Combatant["statuses"] }): Combatant {
  return {
    id,
    kind: "mech",
    name: `Mech ${id}`,
    controllerSlotId: "alice",
    pos,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: extra?.speed ?? 4, size: extra?.size ?? 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 30, heat: 0 },
    statuses: extra?.statuses ?? [],
  };
}

function arena(encounterId: string, dice: number[]) {
  const room = new EncounterRoom({
    encounterId,
    initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), mapRadius: 30 },
    roleOf,
    dice: scriptedDiceSource(dice),
    overlay: SHIPPED,
  });
  const gmId = room.join(new FakeSocket(), "gm");
  const aliceId = room.join(new FakeSocket(), "alice");
  const command = (c: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
  const add = (combatant: Combatant) => command({ type: "add_combatant", combatant });
  return { room, gmId, aliceId, command, add };
}

const hp = (room: EncounterRoom, id: string): number => room.state.combatants[id]!.current.hp;

describe("bulldoze run-over vs Point-Defense Shield (the landing-zone table case)", () => {
  // A size-4 rig moves (0,0) → (6,0): its band is x 0..9, y 0..3, and it ends with its footprint
  // on x 6..9, y 0..3 — range 2 from the Cataphract at (4,3). The run-over's 2d6 is scripted 3+2.
  const TERRAFORMING = [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" as const } }];
  function sweep(encounterId: string, rival: Cell) {
    const { room, add, command, aliceId } = arena(encounterId, [3, 2, 99, 99]);
    add(mech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: TERRAFORMING }));
    add(mech("rival", rival));
    add(cataphract("prince", squareCell(4, 3)));
    command({ type: "activate_unit", combatantId: "rig" });
    const before = hp(room, "prince");
    // The rig starts inside the Cataphract's threat, so its Overwatch checkpoint asks first; decline it.
    const choices = { "move_checkpoint:overwatch:prince": "decline" };
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0), choices } });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));
    return before - hp(room, "prince");
  }

  test("the rig is the Cataphract's unique closest hostile: the 5 kinetic is halved to 3", () => {
    expect(sweep("res-bulldoze-closest", squareCell(4, 12))).toBe(3);
  });

  test("the emitter itself, handed the room's overlay: bulldozeSweep halves the run-over for the unique closest rig", () => {
    // The same geometry with the rig already at its destination, which is the state
    // `bulldozeInto` hands `bulldozeSweep` after the rig's `move_token` commits.
    const { room, add } = arena("res-bulldoze-emitter", []);
    add(mech("rig", squareCell(6, 0), { size: 4, statuses: TERRAFORMING }));
    add(mech("rival", squareCell(4, 12)));
    add(cataphract("prince", squareCell(4, 3)));
    const path = [0, 1, 2, 3, 4, 5, 6].map((x) => squareCell(x, 0));
    const finalTo = (overlay: LoadedOverlay | undefined) => {
      const result = bulldozeSweep({ state: room.state, moverId: "rig", path, dice: scriptedDiceSource([3, 2]), ...(overlay !== undefined ? { overlay } : {}) })!;
      return result.steps.find((st) => st.op === "hp_delta" && st.target === "prince");
    };
    expect(finalTo(SHIPPED)).toMatchObject({ delta: -3 });
    expect(finalTo(undefined)).toMatchObject({ delta: -5 }); // no overlay: SEED_OVERLAY, no PDS
  });

  test("control: a hostile mech stands closer than the rig, so PDS does not apply and the full 5 lands", () => {
    // (4,4) is outside the band and range 1 from the Cataphract.
    expect(sweep("res-bulldoze-not-closest", squareCell(4, 4))).toBe(5);
  });
});

describe("Trample (the `damage` atom) vs a resisting target", () => {
  // The real Cataphract's shipped `npcf_trample_cataphract`: Trampling at turn start, then
  // `damage { tier: [2,3,4] } kinetic` to each crossed character — 2 at tier 1.
  function trample(encounterId: string, victimStatuses: Combatant["statuses"]) {
    const { room, add, command, gmId } = arena(encounterId, [99, 99]);
    add(cataphract("prince", squareCell(0, 0)));
    add({ ...mech("victim", squareCell(2, 0)), statuses: victimStatuses });
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "prince" });
    expect(room.state.combatants["prince"]!.statuses.some((s) => s.name === "Trampling")).toBe(true);
    const before = hp(room, "victim");
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) } });
    expect(room.state.combatants["prince"]!.pos).toEqual(squareCell(4, 0));
    return before - hp(room, "victim");
  }

  test("a victim under Argonaut Shield takes the tier-1 2 kinetic halved to 1", () => {
    expect(trample("res-trample-shielded", [{ name: "Argonaut Shield", expiry: { kind: "until_removed" } }])).toBe(1);
  });

  test("control: an unshielded victim takes the full 2", () => {
    expect(trample("res-trample-bare", [])).toBe(2);
  });
});

describe("mine detonation vs Point-Defense Shield — the deployer is the source", () => {
  // Deployer D at (6,0) detonates a 1d6 (scripted 5) BURST 1 mine at (2,0) with the Cataphract
  // beside it at (3,0). The mine itself is hostile to the Cataphract and adjacent to it, but a mine
  // is not a character, so it is no rival for "closest hostile character".
  function detonate(encounterId: string, rival?: Cell) {
    const { room, add, command, aliceId } = arena(encounterId, [5, 99, 99]);
    add(mech("D", squareCell(6, 0)));
    if (rival !== undefined) add(mech("rival", rival));
    add(cataphract("prince", squareCell(3, 0)));
    add({
      ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", deployedBy: "D", controllerSlotId: "alice", allegiance: "pc" })),
      pos: squareCell(2, 0),
    });
    command({ type: "activate_unit", combatantId: "D" });
    const before = hp(room, "prince");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    return before - hp(room, "prince");
  }

  test("the deployer is the Cataphract's unique closest hostile character: 5 halved to 3", () => {
    expect(detonate("res-mine-closest")).toBe(3);
  });

  test("control: a hostile mech closer than the deployer — the full 5 lands", () => {
    expect(detonate("res-mine-not-closest", squareCell(3, 2))).toBe(5);
  });
});

const ARGONAUT = [{ name: "Argonaut Shield", expiry: { kind: "until_removed" as const } }];

describe("no-source damage folds unconditional Resistance only (no-attacker mode)", () => {
  // Dangerous terrain: a 5-damage kinetic lava cell; the ENGINEERING check's d20 is scripted 1.
  function lava(encounterId: string, statuses: Combatant["statuses"]) {
    const { room, add, command, aliceId } = arena(encounterId, [1, 99, 99]);
    add(mech("walker", squareCell(0, 0), { statuses }));
    command({ type: "set_terrain", cell: squareCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) });
    command({ type: "activate_unit", combatantId: "walker" });
    const before = hp(room, "walker");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "walker", to: squareCell(1, 0) } });
    expect(room.state.combatants["walker"]!.pos).toEqual(squareCell(1, 0));
    return before - hp(room, "walker");
  }

  test("dangerous terrain: Argonaut Shield halves the failed check's 5 kinetic to 3", () => {
    expect(lava("res-terrain-shielded", ARGONAUT)).toBe(3);
  });

  test("dangerous terrain control: no Resistance, the full 5", () => {
    expect(lava("res-terrain-bare", [])).toBe(5);
  });

  // Burn: 5 marked burn, the end-of-turn ENGINEERING check's d20 scripted 1.
  function burnTick(encounterId: string, statuses: Combatant["statuses"]) {
    const { room, add, command, aliceId } = arena(encounterId, [1, 99, 99]);
    const walker = mech("burner", squareCell(0, 0), { statuses });
    add({ ...walker, current: { ...walker.current, burn: 5 } });
    command({ type: "activate_unit", combatantId: "burner" });
    const before = hp(room, "burner");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "burner" } });
    expect(room.state.combatants["burner"]!.current.burn).toBe(5); // a failed check keeps the mark
    return before - hp(room, "burner");
  }

  test("burn tick: Argonaut Shield halves the 5 burn to 3", () => {
    expect(burnTick("res-burn-shielded", ARGONAUT)).toBe(3);
  });

  test("burn tick control: no Resistance, the full 5", () => {
    expect(burnTick("res-burn-bare", [])).toBe(5);
  });

  function gmDamage(encounterId: string, target: Combatant, others: Combatant[] = []) {
    const { room, add, gmId } = arena(encounterId, [99, 99]);
    for (const o of others) add(o);
    add(target);
    const before = hp(room, target.id);
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: target.id, amount: 5, damageType: "kinetic" } });
    return before - hp(room, target.id);
  }

  test("GM damage: Argonaut Shield halves the GM's 5 kinetic to 3", () => {
    expect(gmDamage("res-gm-shielded", mech("x", squareCell(0, 0), { statuses: ARGONAUT }))).toBe(3);
  });

  test("GM damage control: no Resistance, the full 5", () => {
    expect(gmDamage("res-gm-bare", mech("x", squareCell(0, 0)))).toBe(5);
  });

  test("Point-Defense Shield does not fold with no attacker, even with a unique closest hostile on the field", () => {
    expect(gmDamage("res-gm-pds", cataphract("prince", squareCell(0, 0)), [mech("near", squareCell(1, 0))])).toBe(5);
  });
});

describe("Siege Armor is Resistance to damage from ATTACKS only — never a mine or a run-over, however far the source", () => {
  // RAW (Goliath p.300, Bombard p.294): "[rules text omitted]
  // ." Each case puts the source 5+ away, where an attack IS halved (the entry
  // tests pin that), and shows the non-attack damage lands in full. The control strips the entry,
  // so a pass is not an overlay that never loaded.
  const WITHOUT_SIEGE = (id: string): LoadedOverlay => Object.fromEntries(Object.entries(SHIPPED).filter(([k]) => k !== id));

  function realNpc(classId: string, id: string, pos: Cell): Combatant {
    const cls = (V3_PACK.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId)!;
    const raw = unwrap(spawnNpc({ combatantId: id, npcClass: cls, tier: 1, compendium: new Compendium([V3_PACK]) }));
    return { ...raw, pos, base: { ...raw.base, armor: 0 } };
  }

  function roomWith(encounterId: string, dice: number[], overlay: LoadedOverlay) {
    const room = new EncounterRoom({ encounterId, initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), mapRadius: 30 }, roleOf, dice: scriptedDiceSource(dice), overlay });
    const gmId = room.join(new FakeSocket(), "gm");
    const aliceId = room.join(new FakeSocket(), "alice");
    const command = (c: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
    return { room, aliceId, command, add: (combatant: Combatant) => command({ type: "add_combatant", combatant }) };
  }

  // Deployer D at (10,0) detonates a 1d6 (scripted 5) BURST 1 mine at (2,0); the NPC's footprint
  // starts at (3,0), so D is 5+ spaces from every cell of it.
  function detonate(encounterId: string, classId: string, overlay: LoadedOverlay): number {
    const { room, add, command, aliceId } = roomWith(encounterId, [5, 99, 99], overlay);
    add(mech("D", squareCell(10, 0)));
    add(realNpc(classId, "npc", squareCell(3, 0)));
    add({
      ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", deployedBy: "D", controllerSlotId: "alice", allegiance: "pc" })),
      pos: squareCell(2, 0),
    });
    command({ type: "activate_unit", combatantId: "D" });
    const before = hp(room, "npc");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    return before - hp(room, "npc");
  }

  // A size-4 Terraforming rig (no smaller than the NPC, so no size immunity) bulldozes (0,0) → (10,0) through the NPC at (3,0); it ends
  // 5+ spaces from the NPC's footprint. The run-over's 2d6 is scripted 3+2.
  function bulldoze(encounterId: string, classId: string, overlay: LoadedOverlay): number {
    const TERRAFORMING = [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" as const } }];
    const { room, add, command, aliceId } = roomWith(encounterId, [3, 2, 99, 99], overlay);
    add(mech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: TERRAFORMING }));
    add(realNpc(classId, "npc", squareCell(3, 0)));
    command({ type: "activate_unit", combatantId: "rig" });
    const before = hp(room, "npc");
    const choices = { "move_checkpoint:overwatch:npc": "decline" };
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(10, 0), choices } });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(10, 0));
    return before - hp(room, "npc");
  }

  for (const [classId, entryId] of [
    ["npcc_goliath", "npcf_siege_armor_goliath"],
    ["npcc_bombard", "npcf_siege_armor_bombard"],
  ] as const) {
    test(`${entryId}: a mine whose deployer is 5+ away lands its full 5 (not halved to 3)`, () => {
      expect(SHIPPED[entryId]).toBeDefined();
      expect(detonate(`siege-mine-${classId}`, classId, SHIPPED)).toBe(5);
      expect(detonate(`siege-mine-ctl-${classId}`, classId, WITHOUT_SIEGE(entryId))).toBe(5);
    });

    test(`${entryId}: a bulldoze run-over whose rig ends 5+ away lands its full 5 (not halved to 3)`, () => {
      expect(bulldoze(`siege-bulldoze-${classId}`, classId, SHIPPED)).toBe(5);
      expect(bulldoze(`siege-bulldoze-ctl-${classId}`, classId, WITHOUT_SIEGE(entryId))).toBe(5);
    });
  }
});
