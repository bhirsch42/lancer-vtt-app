/**
 * **Shredded zeroes Armor at the non-attack damage sites** (`projects/shredded-armor-at-non-attack-sites.md`).
 * RAW Core p.78: a SHREDDED character "doesn't benefit from ARMOR or RESISTANCE". The attack spine
 * zeroes Armor through `effectiveTargetArmor`; every non-attack site that applies Armor routes it
 * through `nonAttackArmor` (`effects/nonAttackResistance.ts`).
 *
 * Each site gets a pair on the same geometry and dice: the Shredded victim takes the full amount,
 * and the un-Shredded control has its Armor subtracted, so the difference is attributable to the
 * status and not to dice or Resistance. Every room is loaded with the SHIPPED core-rulebook
 * sidecar, merged the way `WorldRooms.boot` merges it, and driven through the real room paths:
 * `request_gm_damage`, a failed dangerous-terrain `request_move`, `request_detonate_mine`, a
 * Terraforming rig's `request_move` (bulldoze), a Cataphract's Trampling `request_move` (the
 * `damage` atom) and `request_jockey_menu` Damage.
 *
 * **Red witness, measured 2026-09-24.** With `nonAttackArmor` reverted to return `armor`
 * unconditionally, the six Shredded tests fail and the six controls pass.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { customTerrainCell, emptyEncounter, freshActivation, squareCell, TERRAFORMING_STATUS, type Cell, type Combatant } from "@lancer-vtt/domain";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  jockeyAttachSteps,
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

const SHREDDED: Combatant["statuses"] = [{ name: "Shredded", expiry: { kind: "until_removed" } }];
const VICTIM_ARMOR = 2;

/** A plain player mech; `armor` defaults to 0 so only the victim carries Armor. */
function mech(id: string, pos: Cell, extra?: { armor?: number; size?: number; speed?: number; statuses?: Combatant["statuses"] }): Combatant {
  return {
    id,
    kind: "mech",
    name: `Mech ${id}`,
    controllerSlotId: "alice",
    pos,
    base: {
      maxHp: 30, maxHeat: 6, armor: extra?.armor ?? 0, evasion: 8, edef: 8, speed: extra?.speed ?? 4, size: extra?.size ?? 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 4, maxStress: 4,
    },
    current: { hp: 30, heat: 0, structure: 4, stress: 4 },
    statuses: extra?.statuses ?? [],
  };
}

/** The victim under test: Armor 2, Shredded or not. */
const victim = (id: string, pos: Cell, shredded: boolean) => mech(id, pos, { armor: VICTIM_ARMOR, statuses: shredded ? SHREDDED : [] });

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

describe("GM damage (refereeGmDamage)", () => {
  function gmDamage(encounterId: string, shredded: boolean) {
    const { room, add, gmId } = arena(encounterId, [99, 99]);
    add(victim("x", squareCell(0, 0), shredded));
    const before = hp(room, "x");
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "x", amount: 5, damageType: "kinetic" } });
    return before - hp(room, "x");
  }
  test("Shredded: the GM's 5 kinetic lands in full", () => expect(gmDamage("shr-gm", true)).toBe(5));
  test("control: Armor 2 takes it to 3", () => expect(gmDamage("shr-gm-ctl", false)).toBe(3));
});

describe("dangerous terrain (resolve/dangerousTerrain)", () => {
  // A 5-damage kinetic hazard cell; the ENGINEERING check's d20 is scripted 1.
  function lava(encounterId: string, shredded: boolean) {
    const { room, add, command, aliceId } = arena(encounterId, [1, 99, 99]);
    add(victim("walker", squareCell(0, 0), shredded));
    command({ type: "set_terrain", cell: squareCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) });
    command({ type: "activate_unit", combatantId: "walker" });
    const before = hp(room, "walker");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "walker", to: squareCell(1, 0) } });
    expect(room.state.combatants["walker"]!.pos).toEqual(squareCell(1, 0));
    return before - hp(room, "walker");
  }
  test("Shredded: the failed check's 5 kinetic lands in full", () => expect(lava("shr-terrain", true)).toBe(5));
  test("control: Armor 2 takes it to 3", () => expect(lava("shr-terrain-ctl", false)).toBe(3));
});

describe("mine detonation (mine.ts)", () => {
  // Deployer D detonates a 1d6 (scripted 5) BURST 1 kinetic mine at (2,0); the victim is beside it.
  function detonate(encounterId: string, shredded: boolean) {
    const { room, add, command, aliceId } = arena(encounterId, [5, 99, 99]);
    add(mech("D", squareCell(6, 0)));
    add(victim("v", squareCell(3, 0), shredded));
    add({
      ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", deployedBy: "D", controllerSlotId: "alice", allegiance: "pc" })),
      pos: squareCell(2, 0),
    });
    command({ type: "activate_unit", combatantId: "D" });
    const before = hp(room, "v");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    return before - hp(room, "v");
  }
  test("Shredded: the mine's 5 kinetic lands in full", () => expect(detonate("shr-mine", true)).toBe(5));
  test("control: Armor 2 takes it to 3", () => expect(detonate("shr-mine-ctl", false)).toBe(3));
});

describe("bulldoze run-over (bulldoze.ts)", () => {
  // A size-4 rig moves (0,0) → (6,0), sweeping x 0..9, y 0..3; the victim at (4,1) is in the band.
  // The run-over's 2d6 is scripted 3+2.
  const TERRAFORMING = [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" as const } }];
  function sweep(encounterId: string, shredded: boolean) {
    const { room, add, command, aliceId } = arena(encounterId, [3, 2, 99, 99]);
    add(mech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: TERRAFORMING }));
    add(victim("v", squareCell(4, 1), shredded));
    command({ type: "activate_unit", combatantId: "rig" });
    const before = hp(room, "v");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));
    return before - hp(room, "v");
  }
  test("Shredded: the run-over's 5 kinetic lands in full", () => expect(sweep("shr-bulldoze", true)).toBe(5));
  test("control: Armor 2 takes it to 3", () => expect(sweep("shr-bulldoze-ctl", false)).toBe(3));
});

describe("Trample (the `damage` atom, effects/interpret.ts)", () => {
  // The real Cataphract's shipped `npcf_trample_cataphract`: `damage { tier: [2,3,4] } kinetic` to
  // each crossed character — 2 at tier 1. The victim's Armor is 1 here so the control is not 0.
  function cataphract(id: string, pos: Cell): Combatant {
    const cls = (V3_PACK.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract")!;
    const raw = unwrap(spawnNpc({ combatantId: id, npcClass: cls, tier: 1, compendium: new Compendium([V3_PACK]) }));
    return { ...raw, pos };
  }
  function trample(encounterId: string, shredded: boolean) {
    const { room, add, command, gmId } = arena(encounterId, [99, 99]);
    add(cataphract("prince", squareCell(0, 0)));
    add(mech("v", squareCell(2, 0), { armor: 1, statuses: shredded ? SHREDDED : [] }));
    command({ type: "set_activation", activation: freshActivation("npc") });
    command({ type: "activate_unit", combatantId: "prince" });
    expect(room.state.combatants["prince"]!.statuses.some((s) => s.name === "Trampling")).toBe(true);
    const before = hp(room, "v");
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) } });
    expect(room.state.combatants["prince"]!.pos).toEqual(squareCell(4, 0));
    return before - hp(room, "v");
  }
  test("Shredded: the tier-1 2 kinetic lands in full", () => expect(trample("shr-trample", true)).toBe(2));
  test("control: Armor 1 takes it to 1", () => expect(trample("shr-trample-ctl", false)).toBe(1));
});

describe("Jockey Menu Damage (referee/refereeIdentityAction)", () => {
  function jockey(encounterId: string, shredded: boolean) {
    const { room, add, command, aliceId } = arena(encounterId, [99, 99]);
    add({
      id: "rider", kind: "pilot", name: "Sparrow", controllerSlotId: "alice", pos: squareCell(0, 0),
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 3, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    });
    add({ ...victim("carrier", squareCell(1, 0), shredded), controllerSlotId: "bob" });
    command({ type: "apply_resolved", steps: jockeyAttachSteps(room.state, "rider", "carrier"), kind: "jockey" });
    command({ type: "activate_unit", combatantId: "rider" });
    const before = hp(room, "carrier");
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "damage" } });
    return before - hp(room, "carrier");
  }
  test("Shredded: the 4 kinetic lands in full", () => expect(jockey("shr-jockey", true)).toBe(4));
  test("control: Armor 2 takes it to 2", () => expect(jockey("shr-jockey-ctl", false)).toBe(2));
});
