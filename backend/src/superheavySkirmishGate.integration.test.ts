/**
 * A Superheavy weapon fires only as part of a Barrage (Core p.70: "SUPERHEAVY weapons are too
 * cumbersome to use in a SKIRMISH, and can only be fired as part of a BARRAGE"; Overwatch is
 * "SKIRMISH against that character as a reaction", p.71). On a real EncounterRoom:
 *
 *   - a REAL spawned Sniper: its Anti-Materiel Rifle freezes `mount: "Superheavy"` off the v3
 *     `weapon_type: "Superheavy Rifle"`; a Skirmish with it is refused by name with nothing
 *     applied, and the same shot as a Barrage resolves.
 *   - a mech with a Superheavy (the compendium `mount` size): Skirmish and Overwatch refused, a
 *     Main weapon's Skirmish from the same mech still fires (the control).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { mountKeyOf, scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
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

function sniper(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper")!;
  const r = spawnNpc({ combatantId: "sniper", npcClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

const weapon = (id: string, mount: string): WeaponProfile => ({
  id, name: id, mount, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 8 }, { kind: "threat", val: 3 }],
});

function mech(): Combatant {
  return {
    id: "mech", kind: "mech", name: "mech", pos: squareCell(0, 0),
    base: {
      maxHp: 20, maxHeat: 12, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [weapon("main", "Main"), weapon("sh", "Superheavy")],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "main" }] }, { type: "Heavy", slots: [{ weaponInstanceId: "sh" }] }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function hostile(id: string, allegiance: "pc" | "npc", x: number): Combatant {
  return {
    id, kind: "mech", name: id, pos: squareCell(x, 0),
    base: { allegiance, maxHp: 30, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11 },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

function arena(actor: Combatant, target: Combatant, side: "pc" | "npc") {
  const room = new EncounterRoom({ encounterId: "sh-gate", initial: emptyEncounter("sh-gate", "sh-gate"), dice: scriptedDiceSource([15, ...Array.from({ length: 10 }, () => 4)]) });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of [actor, target]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation(side) } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: actor.id } });
  const send = (intent: EncounterIntent) => room.handle(gmId, { type: "encounter_intent", intent });
  const rejected = () => gm.last("encounter_command_rejected")?.reason;
  const resolutions = () => room.retainedLog().filter((e) => e.tier === "resolution").length;
  return { room, send, rejected, resolutions };
}

describe("Superheavy weapons fire only in a Barrage", () => {
  test("the Sniper's AMR freezes its Superheavy size off the NPC weapon_type", () => {
    const amr = sniper().base.weapons!.find((w) => w.id === "npcf_anti_materiel_rifle_sniper");
    expect(amr?.mount).toBe("Superheavy");
  });

  test("an NPC Skirmish with the AMR is refused by name, with nothing applied; the Barrage fires it", () => {
    const s = sniper();
    const key = s.base.weapons![0]!.instanceId!;
    const a = arena(s, hostile("pc", "pc", 5), "npc");
    const target = { kind: "unit", id: "pc" } as const;
    const before = a.room.state;
    a.send({ type: "request_attack", attacker: "sniper", weapon: key, target, accuracy: 0, choices: { "brace:pc": "decline" } });
    expect(a.rejected()).toBe("skirmish: Anti-Materiel Rifle is a Superheavy weapon — it can only be fired as part of a Barrage (Core p.70)");
    expect(a.room.state).toBe(before);

    a.send({ type: "request_barrage", attacker: "sniper", weapon: key, mounts: [mountKeyOf(s.base.mounts, key)], target, accuracy: 0, choices: { "brace:pc": "decline" } });
    expect(a.resolutions()).toBe(1);
    expect(a.room.state.combatants["pc"]!.current.hp).toBeLessThan(30);
  });

  test("a mech's Superheavy is refused as a Skirmish; its Main weapon still Skirmishes (control)", () => {
    const a = arena(mech(), hostile("foe", "npc", 5), "pc");
    a.send({ type: "request_attack", attacker: "mech", weapon: "sh", target: { kind: "unit", id: "foe" }, accuracy: 0 });
    expect(a.rejected()).toBe("skirmish: sh is a Superheavy weapon — it can only be fired as part of a Barrage (Core p.70)");
    expect(a.resolutions()).toBe(0);
    a.send({ type: "request_attack", attacker: "mech", weapon: "main", target: { kind: "unit", id: "foe" }, accuracy: 0, choices: { "brace:foe": "decline" } });
    expect(a.resolutions()).toBe(1);
  });

  test("Overwatch with a Superheavy is refused by name", () => {
    const a = arena(hostile("foe", "npc", 2), mech(), "npc");
    a.send({ type: "request_attack", attacker: "mech", weapon: "sh", target: { kind: "unit", id: "foe" }, accuracy: 0, reaction: true });
    expect(a.rejected()).toBe("overwatch: sh is a Superheavy weapon — it can only be fired as part of a Barrage (Core p.70)");
    expect(a.resolutions()).toBe(0);
  });
});
