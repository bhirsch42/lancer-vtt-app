/**
 * A status whose expiry is keyed to its SOURCE's turn ends the moment that source is Destroyed or
 * removed from the encounter (`durationBus.ts`'s header has the ruling). Crush Targeting (Goliath,
 * Core p.300): "+[rules text omitted]
 * " — a destroyed Goliath never takes that turn, so before this
 * the mark lasted to scene end.
 *
 * Driven on a real EncounterRoom with a real spawned Goliath: the destroy lands through
 * `request_gm_damage` (the real damage path → `spawnDestructionConsequences`), the removal through
 * the GM's `remove_combatant` (the `refereeCommand` hook). Undo restores the mark with the kill.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, squareCell, type Combatant } from "@lancer-vtt/domain";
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
const CRUSH_FEATURE = "npcf_crush_targeting_goliath";
const CRUSH_ACTION = `${CRUSH_FEATURE}:0`;
const CRUSH_STATUS = "Crush Targeting Target";

// The shipped entry's shape (its own entry test pins it): the quick tech plants the marker until
// the start of the Goliath's next turn.
const OVERLAY = {
  ...SEED_OVERLAY,
  ...loadOverlay([
    {
      id: CRUSH_FEATURE,
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: CRUSH_STATUS, target: "target", until: { kind: "turn", edge: "start", who: "source" } }] }],
    },
  ]),
};

function goliath(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath")!;
  const r = spawnNpc({ combatantId: "goliath", npcClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

function mech(id: string, x: number, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11 },
    current: { hp: 20, heat: 0 },
    statuses,
    pos: squareCell(x, 0),
  };
}

function markedArena(extra: Combatant[] = []) {
  const room = new EncounterRoom({ encounterId: "src-gone", initial: emptyEncounter("src-gone", "src-gone"), dice: scriptedDiceSource([]), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of [goliath(), mech("mech", 8), ...extra]) {
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  }
  room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "goliath", action: CRUSH_ACTION, target: "mech" } });
  expect(gm.last("encounter_command_rejected")).toBeUndefined();
  return { room, gm, gmId };
}

const statusNames = (room: EncounterRoom, id: string) => room.state.combatants[id]!.statuses.map((s) => s.name);

describe("a source-turn status ends when its source is destroyed or removed (Crush Targeting)", () => {
  test("CONTROL: the mark lands, keyed to the start of the Goliath's next turn", () => {
    const { room } = markedArena();
    const mark = room.state.combatants["mech"]!.statuses.find((s) => s.name === CRUSH_STATUS);
    expect(mark).toMatchObject({ source: "goliath", expiry: { kind: "turn", edge: "start", who: "source" } });
  });

  test("destroying the Goliath ends the mark at once; undo restores both", () => {
    const { room, gm, gmId } = markedArena();
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "goliath", amount: 999, damageType: "kinetic" } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(statusNames(room, "goliath")).toContain("Destroyed");
    expect(statusNames(room, "mech")).not.toContain(CRUSH_STATUS);

    room.handle(gmId, { type: "encounter_undo" });
    expect(statusNames(room, "goliath")).not.toContain("Destroyed");
    expect(statusNames(room, "mech")).toContain(CRUSH_STATUS);
  });

  test("removing the Goliath from the encounter ends the mark at once; undo restores both", () => {
    const { room, gm, gmId } = markedArena();
    room.handle(gmId, { type: "encounter_command", seq: 2, command: { type: "remove_combatant", actorId: gmId, combatantId: "goliath" } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants["goliath"]).toBeUndefined();
    expect(statusNames(room, "mech")).not.toContain(CRUSH_STATUS);

    room.handle(gmId, { type: "encounter_undo" });
    expect(room.state.combatants["goliath"]).toBeDefined();
    expect(statusNames(room, "mech")).toContain(CRUSH_STATUS);
  });

  test("statuses that do not key to the source's turn survive the source's destruction", () => {
    const bystander = mech("bystander", 3, [
      { name: "Lock On", expiry: { kind: "until_removed" }, source: "goliath" },
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "goliath" },
    ]);
    const { room, gmId } = markedArena([bystander]);
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "goliath", amount: 999, damageType: "kinetic" } });
    expect(statusNames(room, "goliath")).toContain("Destroyed");
    expect(statusNames(room, "mech")).not.toContain(CRUSH_STATUS);
    expect(statusNames(room, "bystander")).toEqual(["Lock On", "Impaired"]);
  });
});
