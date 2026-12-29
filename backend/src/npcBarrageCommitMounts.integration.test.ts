/**
 * **An NPC Barrage opener carrying `mounts`** (`npc-command-menu` 2.2), through the real
 * `EncounterRoom`, with real classes spawned off the purchased v3 fixture. The command menu's fire
 * card sends each NPC weapon's own mount key (`mountKeyOf` over the spawn's one-weapon `npc`
 * mounts), so the room must take them: two weapons on two mounts, or a Superheavy alone. The mech
 * twin is `barrageCommitMounts.integration.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, emptyEncounter, freshActivation, weaponInstanceKey, type Combatant } from "@lancer-vtt/domain";
import { mountKeyOf, scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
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
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([v3]);

function spawn(id: string, classId: string): Combatant {
  const npcClass = compendium.getById("npc_class", classId) as NpcClassBlock | undefined;
  if (!npcClass) throw new Error(`${classId} not in the v3 fixture`);
  const r = spawnNpc({ combatantId: id, npcClass, tier: 1, compendium });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: { grid: "square", x: 0, y: 0 } };
}

/** A pc-side target at `x`, npc-kind so no Brace halt. */
const target = (x: number): Combatant => ({
  id: "pc",
  kind: "npc",
  name: "pc",
  pos: { grid: "square", x, y: 0 },
  base: { allegiance: "pc", maxHp: 40, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
  current: { hp: 40, heat: 0 },
  statuses: [],
});

/** `unit` acting on the NPC side's pick, with the target at `targetX`. */
function arena(unit: Combatant, targetX: number) {
  const id = `enc-npc-barrage-${Math.random().toString(36).slice(2)}`;
  // Every die a 4: each shot misses Evasion 8, which is all this test needs (the lock, not the hit).
  const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(Array.from({ length: 60 }, () => 4)) });
  const sock = new FakeSocket();
  const gm = room.join(sock, "gm");
  for (const c of [unit, target(targetX)]) room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: c } });
  room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gm, activation: freshActivation("npc") } });
  room.handle(gm, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gm, combatantId: unit.id } });
  const shot = (weapon: string, mounts?: string[]) =>
    room.handle(gm, { type: "encounter_intent", intent: { type: "request_barrage", attacker: unit.id, weapon, target: { kind: "unit", id: "pc" }, accuracy: 0, ...(mounts ? { mounts } : {}) } });
  const keys = (unit.base.weapons ?? []).map((w) => weaponInstanceKey(w));
  const mountOf = (key: string) => mountKeyOf(unit.base.mounts, key);
  return { room, sock, shot, keys, mountOf };
}

describe("an NPC Barrage opener carrying each weapon's own mount key", () => {
  test("the Assault commits its rifle's and knife's mounts, fires both, and the lock closes", () => {
    // Adjacent: the knife reaches Threat 1.
    const t = arena(spawn("as", "npcc_assault"), 1);
    const [rifle, knife] = t.keys as [string, string];
    const mounts = [t.mountOf(rifle), t.mountOf(knife)];
    expect(mounts).toEqual(["mount:0", "mount:1"]);
    t.shot(rifle, mounts);
    expect(t.sock.last("encounter_command_rejected")).toBeUndefined();
    expect(activeAttack(t.room.state.activation)).toMatchObject({ action: "barrage", weapons: [rifle], mounts });
    t.shot(knife);
    expect(t.sock.last("encounter_command_rejected")).toBeUndefined();
    expect(activeAttack(t.room.state.activation)).toBe(null);
  });

  test("the Sniper's Superheavy rifle opens a Barrage alone, on its one mount", () => {
    // Clear of engagement: the rifle is Ordnance.
    const t = arena(spawn("sn", "npcc_sniper"), 5);
    const [rifle] = t.keys as [string];
    t.shot(rifle, [t.mountOf(rifle)]);
    expect(t.sock.last("encounter_command_rejected")).toBeUndefined();
    const turn = t.room.state.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.actionUses?.["barrage"] : undefined).toBe(1);
  });
});
