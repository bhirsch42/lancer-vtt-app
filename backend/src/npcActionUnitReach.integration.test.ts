/**
 * `npc-features-fielded-roster` Phase 16.1 — a spawned NPC's granted action now has a frozen reach,
 * and an activation aimed at a UNIT is walled on it: distance, then line of sight (RAW Core p.65:
 * "[rules text omitted] must be within RANGE,
 * SENSORS, or THREAT ... and within the attacker's line of sight").
 *
 * Both carriers are REAL, spawned off the purchased v3 fixture at tier 1, and driven through a real
 * `EncounterRoom`:
 *
 *   - the **Sniper's** Sniper's Mark ("a character within line of sight and range 25"). Its reach
 *     comes from the action's own `range: [{type:"Range", val:25}]`.
 *   - the **Goliath's** Crush Targeting ("a character within line of sight and Sensors"). v3 gives
 *     this Quick Tech action no `range` at all, so its reach is the Goliath's Sensors (10 at tier 1).
 *
 * The overlay entries are test-local (`resolveActivate` throws without one). The Sniper's is the
 * shipped entry's `add_status` half; Crush Targeting has no entry yet (Phase 17.2).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { customTerrainCell, emptyEncounter, squareCell, type Combatant } from "@lancer-vtt/domain";
import { SEED_OVERLAY, loadOverlay, scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const MARK_FEATURE = "npcf_snipers_mark_sniper";
const MARK_ACTION = `${MARK_FEATURE}:0`;
const MARK_STATUS = "Sniper's Mark";
const CRUSH_FEATURE = "npcf_crush_targeting_goliath";
const CRUSH_ACTION = `${CRUSH_FEATURE}:0`;
const CRUSH_STATUS = "Crush Targeting Target";

const OVERLAY = {
  ...SEED_OVERLAY,
  ...loadOverlay([
    { id: MARK_FEATURE, effects: [{ kind: "action", activation: "full", effect: [{ op: "add_status", status: MARK_STATUS, target: "target", until: { kind: "until_removed" } }] }] },
    { id: CRUSH_FEATURE, effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: CRUSH_STATUS, target: "target", until: { kind: "until_removed" } }] }] },
  ]),
};

function spawnReal(classId: string, combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId);
  if (!npcClass) throw new Error(`${classId} not found in the v3 fixture`);
  const r = spawnNpc({ combatantId, npcClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed for ${classId}: ${r.error}`);
  return r.value;
}

/** A plain PC mech target, Size 1. */
function target(id: string, x: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

type Arena = { room: EncounterRoom; gm: FakeSocket; gmId: string };

function arena(actor: Combatant, victim: Combatant): Arena {
  const room = new EncounterRoom({ encounterId: "unit-reach", initial: emptyEncounter("unit-reach", "unit-reach"), dice: scriptedDiceSource([]), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of [actor, victim]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  return { room, gm, gmId };
}

function activate(a: Arena, intent: { actor: string; action: string; target: string }) {
  a.room.handle(a.gmId, { type: "encounter_intent", intent: { type: "request_activate", ...intent } });
  return a.gm.last("encounter_command_rejected");
}

function blockSight(a: Arena, x: number): void {
  a.room.handle(a.gmId, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: a.gmId, cell: squareCell(x, 0), terrain: customTerrainCell({ blocksSight: true }) } });
}

const hasStatus = (a: Arena, id: string, status: string) => a.room.state.combatants[id]!.statuses.some((s) => s.name === status);

describe("the Sniper's Mark reach: Range 25 and line of sight, on a real Sniper", () => {
  const sniper = () => ({ ...spawnReal("npcc_sniper", "sniper"), pos: squareCell(0, 0) });

  test("non-vacuity: the spawn freezes Range 25 off the action's own RAW range", () => {
    expect(sniper().base.actionRanges?.[MARK_ACTION]).toEqual([{ kind: "range", val: 25 }]);
  });

  test("a target at 25 with a clear line is marked", () => {
    const a = arena(sniper(), target("mech", 25));
    expect(activate(a, { actor: "sniper", action: MARK_ACTION, target: "mech" })).toBeUndefined();
    expect(hasStatus(a, "mech", MARK_STATUS)).toBe(true);
  });

  test("a target at 26 is refused by distance, before any status lands", () => {
    const a = arena(sniper(), target("mech", 26));
    expect(activate(a, { actor: "sniper", action: MARK_ACTION, target: "mech" })).toMatchObject({
      category: "illegal",
      reason: `${MARK_ACTION}: mech is 26 away — outside Sniper's reach (Range 25)`,
    });
    expect(hasStatus(a, "mech", MARK_STATUS)).toBe(false);
  });

  test("a target in range behind sight-blocking terrain is refused by line of sight", () => {
    const a = arena(sniper(), target("mech", 10));
    blockSight(a, 5);
    expect(activate(a, { actor: "sniper", action: MARK_ACTION, target: "mech" })).toMatchObject({
      category: "illegal",
      reason: `${MARK_ACTION}: Sniper has no line of sight to mech`,
    });
    expect(hasStatus(a, "mech", MARK_STATUS)).toBe(false);
  });
});

describe("Crush Targeting's reach: the Goliath's Sensors and line of sight, on a real Goliath", () => {
  // Size 3 anchored at (0,0) reads footprint distance x - 1 to a Size-1 target at (x,0) (measured).
  const goliath = () => ({ ...spawnReal("npcc_goliath", "goliath"), pos: squareCell(0, 0) });

  test("non-vacuity: no RAW range on the Quick Tech action, so the spawn freezes the Goliath's Sensors (10)", () => {
    const g = goliath();
    expect(g.base.size).toBe(3);
    expect(g.base.sensors).toBe(10);
    expect(g.base.actionRanges?.[CRUSH_ACTION]).toEqual([{ kind: "range", val: 10 }]);
  });

  test("a target at Sensors 10 with a clear line gains the status", () => {
    const a = arena(goliath(), target("mech", 11));
    expect(activate(a, { actor: "goliath", action: CRUSH_ACTION, target: "mech" })).toBeUndefined();
    expect(hasStatus(a, "mech", CRUSH_STATUS)).toBe(true);
  });

  test("a target at 11, beyond Sensors 10, is refused by distance", () => {
    const a = arena(goliath(), target("mech", 12));
    expect(activate(a, { actor: "goliath", action: CRUSH_ACTION, target: "mech" })).toMatchObject({
      category: "illegal",
      reason: `${CRUSH_ACTION}: mech is 11 away — outside Goliath's reach (Range 10)`,
    });
    expect(hasStatus(a, "mech", CRUSH_STATUS)).toBe(false);
  });

  test("a target within Sensors behind sight-blocking terrain is refused by line of sight", () => {
    const a = arena(goliath(), target("mech", 8));
    blockSight(a, 5);
    expect(activate(a, { actor: "goliath", action: CRUSH_ACTION, target: "mech" })).toMatchObject({
      category: "illegal",
      reason: `${CRUSH_ACTION}: Goliath has no line of sight to mech`,
    });
    expect(hasStatus(a, "mech", CRUSH_STATUS)).toBe(false);
  });
});
