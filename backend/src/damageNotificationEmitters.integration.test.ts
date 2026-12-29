/**
 * **Every non-attack damage emitter fires `on:"damage"`** (`projects/damage-outside-the-reaction-window.md`
 * Phase 2, `decisions/0175`). One `describe` per emitter; the burn tick's own file is
 * `damageNotificationBurnHardsuit.integration.test.ts`, which this one mirrors — read it first.
 *
 * **What each test proves.** A real room applies the emitter's damage, and the entry that follows
 * it inside the same referee plan is a `damage_trigger` entry whose steps remove the carrier's
 * status. The fire runs after the emitter's command commits (`fireDamageTakenInto`), so the
 * removal is never inside the emitter's own steps; each test asserts both.
 *
 * **Two real carriers, both shipped sidecar content.** `pg_stealth_hardsuit` on a real
 * `spawnPilot`'d dismounted pilot (`P`) is the victim wherever a pilot can stand in the damage.
 * Jockey Menu's Damage option can only hit a mech (the jockeyed carrier), so that test uses the
 * `Personal Shield` status entry instead, whose second clause is the same kind of `on:"damage"`
 * self-clear. `P` starts Invisible by fixture, not by its Quick action: the Quick action is
 * `damageNotificationBurnHardsuit`'s setup test, and every test here needs the pilot's own turn
 * for something else (a move, a disarm) or none at all.
 *
 * **Dice.** A level-2 pilot's saves read GRIT (+1), so a scripted `1` fails every save here
 * (2 vs DC 10). Each script ends in `99`s, a tripwire: a draw nobody planned reads 99.
 *
 * **Red witness, measured 2026-09-24.** Each of the seven `fireDamageTakenInto` calls was deleted
 * and restored one at a time. Every deletion took this file to 9 pass / 1 fail, the failing test
 * being that emitter's own, except `refereeDeployAction.ts`'s single call, which serves both
 * Detonate Mine and the botched Disarm and took it to 8 pass / 2 fail.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { customTerrainCell, emptyEncounter, squareCell, TERRAFORMING_STATUS, type Cell, type Combatant, type PilotData, type ResolvedStep } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  jockeyAttachSteps,
  loadSidecarChain,
  MELTDOWN_RESOURCE,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMine,
  spawnPilot,
  type LoadedOverlay,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const STEALTH_HARDSUIT = "pg_stealth_hardsuit";
const PERSONAL_SHIELD = "Personal Shield";

// The shipped sidecar, merged the way `WorldRooms.boot` merges it — `damageNotificationBurnHardsuit`'s identical load.
const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const SHIPPED: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

function pilotData(): PilotData {
  return {
    id: "p-raven",
    callsign: "RAVEN",
    name: "Raven",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [STEALTH_HARDSUIT],
    printedMechs: {},
    mechs: [],
    owner: "actor-1",
  };
}

/** A real `spawnPilot`'d dismounted pilot wearing the hardsuit, bob's, already Invisible. */
function hardsuitPilot(pos: Cell): Combatant {
  const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: pilotData(), compendium }));
  return { ...spawned, controllerSlotId: "bob", pos, statuses: [...spawned.statuses, { name: "Invisible", expiry: { kind: "until_removed" } }] };
}

/** A plain mech with no `on:"damage"` carrier of its own — a mover, a melter, a deployer. */
function mech(id: string, pos: Cell, extra?: { size?: number; speed?: number; statuses?: Combatant["statuses"]; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "mech",
    name: `Mech ${id}`,
    controllerSlotId: "alice",
    pos,
    base: {
      maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: extra?.speed ?? 4, size: extra?.size ?? 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 4, maxStress: 4,
    },
    current: { hp: 30, heat: 0, structure: 4, stress: 4, ...(extra?.resources !== undefined ? { resources: extra.resources } : {}) },
    statuses: extra?.statuses ?? [],
  };
}

function arena(encounterId: string, dice: number[], opts?: { mapRadius?: number }) {
  const room = new EncounterRoom({
    encounterId,
    initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), ...(opts?.mapRadius !== undefined ? { mapRadius: opts.mapRadius } : {}) },
    roleOf,
    dice: scriptedDiceSource(dice),
    overlay: SHIPPED,
  });
  const gmSocket = new FakeSocket();
  const gmId = room.join(gmSocket, "gm");
  const aliceId = room.join(new FakeSocket(), "alice");
  const bobId = room.join(new FakeSocket(), "bob");
  const command = (c: Record<string, unknown>) =>
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...c } as never });
  const add = (combatant: Combatant) => command({ type: "add_combatant", combatant });
  const activate = (combatantId: string) => command({ type: "activate_unit", combatantId });
  return { room, gmId, gmSocket, aliceId, bobId, command, add, activate };
}

const hasStatus = (room: EncounterRoom, id: string, status: string): boolean =>
  room.state.combatants[id]!.statuses.some((s) => s.name === status);
const removesStatus = (steps: readonly ResolvedStep[], id: string, status: string): boolean =>
  steps.some((s) => s.op === "status_remove" && s.target === id && s.status === status);

/**
 * The shared assertion: the entry of kind `emitterKind` is followed by the ONE `damage_trigger`
 * entry of the plan, which removes `status` from `id`; the emitter's own steps do not. The retained
 * log flattens a `batch`, so an emitter applied as a batch (a mine's `remove_combatant`, an
 * action's `spend_action`) has its siblings between the two — `batchSiblings` names them, and
 * nothing else may sit there.
 */
function expectFireAfter(args: { room: EncounterRoom; logBefore: number; emitterKind: string; id: string; status: string; batchSiblings?: string[] }): void {
  const { room, logBefore, emitterKind, id, status, batchSiblings = [] } = args;
  const entries = room.retainedLog().slice(logBefore);
  const at = entries.findIndex((e) => e.kind === emitterKind);
  expect(at).toBeGreaterThanOrEqual(0);
  expect(entries.slice(at + 1, at + 1 + batchSiblings.length).map((e) => e.kind)).toEqual(batchSiblings);
  const next = entries[at + 1 + batchSiblings.length]!;
  expect(next.kind).toBe("damage_trigger");
  expect(removesStatus(next.steps, id, status)).toBe(true);
  expect(entries.filter((e) => e.kind === "damage_trigger")).toHaveLength(1);
  expect(removesStatus(entries[at]!.steps, id, status)).toBe(false);
  expect(hasStatus(room, id, status)).toBe(false);
}

describe("2.1 dangerous terrain — moveFollowups.tickDangerousTerrainInto", () => {
  const LAVA = squareCell(1, 0);
  function setup(encounterId: string, d20: number) {
    const a = arena(encounterId, [d20, 99, 99]);
    a.add(hardsuitPilot(squareCell(0, 0)));
    a.command({ type: "set_terrain", cell: LAVA, terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) });
    a.activate("P");
    return a;
  }

  test("the pilot walks into lava, fails ENGINEERING, takes the damage, and stops being Invisible", () => {
    const { room, bobId } = setup("dmg-bus-terrain-fail", 1);
    const hpBefore = room.state.combatants["P"]!.current.hp;
    const logBefore = room.retainedLog().length;

    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "P", to: LAVA } });

    expect(room.state.combatants["P"]!.pos).toEqual(LAVA);
    expect(room.state.combatants["P"]!.current.hp).toBeLessThan(hpBefore);
    expectFireAfter({ room, logBefore, emitterKind: "dangerous_terrain", id: "P", status: "Invisible" });
  });

  test("control: a passed check deals nothing and fires nothing", () => {
    const { room, bobId } = setup("dmg-bus-terrain-pass", 20);
    const logBefore = room.retainedLog().length;

    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "P", to: LAVA } });

    expect(room.retainedLog().slice(logBefore).some((e) => e.kind === "dangerous_terrain")).toBe(true);
    expect(room.retainedLog().slice(logBefore).some((e) => e.kind === "damage_trigger")).toBe(false);
    expect(hasStatus(room, "P", "Invisible")).toBe(true);
  });
});

describe("2.2 meltdown blast — refereeCommand.detonateMeltdownInto", () => {
  test("the pilot is caught in a BURST 2 meltdown, fails AGILITY, and stops being Invisible", () => {
    // Draws: P's AGILITY d20, then the 4d6.
    const { room, add, activate, aliceId } = arena("dmg-bus-meltdown", [1, 1, 1, 1, 1, 99, 99]);
    add(mech("M", squareCell(0, 0), { resources: { [MELTDOWN_RESOURCE]: 0 } }));
    add(hardsuitPilot(squareCell(1, 0)));
    activate("M");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    const logBefore = room.retainedLog().length;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "M" } });

    expect(room.state.combatants["P"]!.current.hp).toBe(hpBefore - 4);
    expectFireAfter({ room, logBefore, emitterKind: "meltdown_blast", id: "P", status: "Invisible" });
  });
});

describe("2.3 mine detonation — all three reaches", () => {
  const MINE_CELL = squareCell(2, 0);
  const mine = (deployedBy?: string) => ({
    ...unwrap(
      spawnMine({
        combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10,
        ...(deployedBy !== undefined ? { deployedBy, controllerSlotId: "alice", allegiance: "pc" as const } : {}),
      }),
    ),
    pos: MINE_CELL,
  });

  test("proximity trigger (moveFollowups.triggerMinesInto): a mech walks up to the mine and its burst catches the pilot", () => {
    // Draws: the burst's 1d6, then saves in sweep order — B (passes, halved), then P (fails).
    const { room, add, activate, aliceId, gmSocket } = arena("dmg-bus-mine-move", [2, 20, 1, 99, 99]);
    add(mech("B", squareCell(0, 0)));
    add(hardsuitPilot(squareCell(3, 0)));
    add(mine());
    activate("B");
    const logBefore = room.retainedLog().length;
    const framesBefore = gmSocket.received.length;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "B", to: squareCell(1, 0) } });

    expect(room.state.combatants["mine1"]).toBeUndefined();
    expectFireAfter({ room, logBefore, emitterKind: "mine_detonation", id: "P", status: "Invisible", batchSiblings: ["remove_combatant"] });
    // The burst reaches the table as a resolution, not a plain change: the client floats its
    // damage on the board and labels the COMMS card only off `kind: "mine_detonation"`
    // (`frontend/src/lib/encounter/presentationDirector.ts`).
    const kinds = gmSocket.received
      .slice(framesBefore)
      .flatMap((m) => (m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined ? [m.resolution.kind] : []));
    expect(kinds).toContain("mine_detonation");
  });

  test("Detonate Mine (refereeDeployAction): the deployer detonates remotely and the burst catches the pilot", () => {
    // Draws: the burst's 1d6, then P's save.
    const { room, add, activate, aliceId } = arena("dmg-bus-mine-detonate", [2, 1, 99, 99]);
    add(mech("D", squareCell(6, 0)));
    add(hardsuitPilot(squareCell(3, 0)));
    add(mine("D"));
    activate("D");
    const logBefore = room.retainedLog().length;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });

    expect(room.state.combatants["mine1"]).toBeUndefined();
    expectFireAfter({ room, logBefore, emitterKind: "mine_detonation", id: "P", status: "Invisible", batchSiblings: ["remove_combatant", "spend_action"] });
  });

  test("a botched Disarm Mine (refereeDeployAction via resolveMineDisarm): the mine goes off on the disarmer", () => {
    // Draws: P's SYSTEMS disarm check (fails), the burst's 1d6, then P's save.
    const { room, add, activate, bobId } = arena("dmg-bus-mine-disarm", [1, 2, 1, 99, 99]);
    add(hardsuitPilot(squareCell(3, 0)));
    add(mine());
    activate("P");
    const logBefore = room.retainedLog().length;

    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_disarm_mine", actor: "P", target: "mine1" } });

    expect(room.state.combatants["mine1"]).toBeUndefined();
    expectFireAfter({ room, logBefore, emitterKind: "disarm_mine", id: "P", status: "Invisible", batchSiblings: ["remove_combatant", "spend_action"] });
  });
});

describe("2.4 bulldoze run-over — moveFollowups.bulldozeInto", () => {
  test("a Terraforming rig drives over the pilot and it stops being Invisible", () => {
    // `bulldozeSystemTraumaRoundtrip`'s geometry: a size-4 rig from (0,0) to (6,0) sweeps (4,1).
    // Draws: the run-over's 2d6, rolled once for the sweep.
    const { room, add, activate, aliceId } = arena("dmg-bus-bulldoze", [1, 1, 99, 99], { mapRadius: 20 });
    add(mech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }] }));
    add(hardsuitPilot(squareCell(4, 1)));
    activate("rig");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    const logBefore = room.retainedLog().length;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });

    expect(room.state.combatants["P"]!.current.hp).toBe(hpBefore - 2);
    expectFireAfter({ room, logBefore, emitterKind: "bulldoze_sweep", id: "P", status: "Invisible" });
  });
});

describe("2.5 Jockey Menu Damage — refereeIdentityAction", () => {
  test("the jockeying pilot's 4 kinetic breaks the carrier's Personal Shield", () => {
    const { room, add, command, activate, aliceId } = arena("dmg-bus-jockey", [99, 99]);
    const rider: Combatant = {
      id: "rider", kind: "pilot", name: "Sparrow", controllerSlotId: "alice", pos: squareCell(0, 0),
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 3, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    };
    add(rider);
    add({ ...mech("carrier", squareCell(1, 0), { statuses: [{ name: PERSONAL_SHIELD, expiry: { kind: "until_removed" } }] }), controllerSlotId: "bob" });
    command({ type: "apply_resolved", steps: jockeyAttachSteps(room.state, "rider", "carrier"), kind: "jockey" });
    activate("rider");
    const logBefore = room.retainedLog().length;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "damage" } });

    // Personal Shield is damage Immunity: the 4 kinetic is nullified, and the hit still disperses it.
    expect(room.state.combatants["carrier"]!.current.hp).toBe(30);
    expectFireAfter({ room, logBefore, emitterKind: "jockey_damage", id: "carrier", status: PERSONAL_SHIELD, batchSiblings: ["spend_action"] });
  });
});

describe("2.6 GM-adjudicated damage — refereeGmDamage", () => {
  test("the GM's 2 kinetic on the pilot stops it being Invisible", () => {
    const { room, add, gmId } = arena("dmg-bus-gm", [99, 99]);
    add(hardsuitPilot(squareCell(0, 0)));
    const hpBefore = room.state.combatants["P"]!.current.hp;
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "P", amount: 2, damageType: "kinetic" } });

    expect(room.state.combatants["P"]!.current.hp).toBe(hpBefore - 2);
    expectFireAfter({ room, logBefore, emitterKind: "gm_damage", id: "P", status: "Invisible" });
  });

  test("control: a GM heat adjudication is not damage, and a Personal Shield mech keeps its shield", () => {
    const { room, add, gmId } = arena("dmg-bus-gm-heat", [99, 99]);
    add(mech("X", squareCell(0, 0), { statuses: [{ name: PERSONAL_SHIELD, expiry: { kind: "until_removed" } }] }));
    const logBefore = room.retainedLog().length;

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "X", amount: 2, damageType: "heat" } });

    expect(room.state.combatants["X"]!.current.heat).toBe(2);
    expect(room.retainedLog().slice(logBefore).some((e) => e.kind === "damage_trigger")).toBe(false);
    expect(hasStatus(room, "X", PERSONAL_SHIELD)).toBe(true);
  });
});

/**
 * **Personal Shield nullifies non-attack damage too** (`projects/pack-entry-rules-fixes.md` 2.C1).
 * RAW (`t_black_thumb` rank 1): "The next time your pilot would take damage, reduce that damage to
 * 0, then the shield disperses." Each emitter reads `nonAttackImmune`, deals 0, and still reports
 * the hit, so the shield's `on:"damage"` clause disperses it.
 */
describe("Personal Shield — every non-attack emitter deals 0 and disperses it", () => {
  const shieldedPilot = (pos: Cell): Combatant => {
    const p = hardsuitPilot(pos);
    return { ...p, statuses: [...p.statuses, { name: PERSONAL_SHIELD, expiry: { kind: "until_removed" } }] };
  };
  const expectNullifiedAndDispersed = (room: EncounterRoom, hpBefore: number) => {
    expect(room.state.combatants["P"]!.current.hp).toBe(hpBefore);
    expect(hasStatus(room, "P", PERSONAL_SHIELD)).toBe(false);
  };

  test("dangerous terrain", () => {
    const { room, add, command, activate, bobId } = arena("shield-terrain", [1, 99, 99]);
    add(shieldedPilot(squareCell(0, 0)));
    command({ type: "set_terrain", cell: squareCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) });
    activate("P");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    room.handle(bobId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "P", to: squareCell(1, 0) } });
    expect(room.state.combatants["P"]!.pos).toEqual(squareCell(1, 0));
    expectNullifiedAndDispersed(room, hpBefore);
  });

  test("meltdown blast", () => {
    const { room, add, activate, aliceId } = arena("shield-meltdown", [1, 1, 1, 1, 1, 99, 99]);
    add(mech("M", squareCell(0, 0), { resources: { [MELTDOWN_RESOURCE]: 0 } }));
    add(shieldedPilot(squareCell(1, 0)));
    activate("M");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "M" } });
    expectNullifiedAndDispersed(room, hpBefore);
  });

  test("mine detonation", () => {
    const { room, add, activate, aliceId } = arena("shield-mine", [2, 1, 99, 99]);
    add(mech("D", squareCell(6, 0)));
    add(shieldedPilot(squareCell(3, 0)));
    add({
      ...unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 1, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10, deployedBy: "D", controllerSlotId: "alice", allegiance: "pc" })),
      pos: squareCell(2, 0),
    });
    activate("D");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    expectNullifiedAndDispersed(room, hpBefore);
  });

  test("bulldoze run-over (the knockback still lands; only the damage is nullified)", () => {
    const { room, add, activate, aliceId } = arena("shield-bulldoze", [1, 1, 99, 99], { mapRadius: 20 });
    add(mech("rig", squareCell(0, 0), { size: 4, speed: 12, statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }] }));
    add(shieldedPilot(squareCell(4, 1)));
    activate("rig");
    const hpBefore = room.state.combatants["P"]!.current.hp;
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });
    expect(room.state.combatants["P"]!.pos).not.toEqual(squareCell(4, 1));
    expectNullifiedAndDispersed(room, hpBefore);
  });

  test("GM-adjudicated damage", () => {
    const { room, add, gmId } = arena("shield-gm", [99, 99]);
    add(shieldedPilot(squareCell(0, 0)));
    const hpBefore = room.state.combatants["P"]!.current.hp;
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "P", amount: 2, damageType: "kinetic" } });
    expectNullifiedAndDispersed(room, hpBefore);
  });
});
