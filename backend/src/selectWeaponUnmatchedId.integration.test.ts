/**
 * `select-weapon-unmatched-id`: a NAMED weapon id that matches nothing on the attacker's loadout is
 * an error, never "the first weapon". `selectWeapon` used to fall back to `weapons[0]` for it, which
 * is how tech attacks inherited the first weapon's tags. Proven through the real room, where the
 * two leftover consumers of that fallback live: a GM `gm_force` (skips the pre-dice gates, so
 * only the resolver can refuse it) and `prepare`, whose Ordnance/Loading gate read a readied
 * Invade's `act_invade` as the first weapon.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, loadedResourceKey, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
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

/** A Loading rifle — the attacker's only (so first) weapon. */
const LOADING_RIFLE: WeaponProfile = {
  id: "w_loading_rifle",
  instanceId: "0:0",
  name: "Loading Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  range: [{ kind: "range", val: 10 }],
};

function unit(args: { id: string; x: number; allegiance: "pc" | "npc"; weapons?: WeaponProfile[]; resources?: Record<string, number> }): Combatant {
  const { id, x, allegiance, weapons = [], resources } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 10, allegiance, weapons },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
  };
}

function setup(dice: number[] = [], rifleSpent = false) {
  const room = new EncounterRoom({ encounterId: "enc-unmatched", initial: emptyEncounter("enc-unmatched", "enc-unmatched", "2d-square"), dice: scriptedDiceSource(dice) });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  for (const c of [unit({ id: "atk", x: 0, allegiance: "pc", weapons: [LOADING_RIFLE], ...(rifleSpent ? { resources: { [loadedResourceKey("0:0")]: 0 } } : {}) }), unit({ id: "def", x: 3, allegiance: "npc" })]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  return { room, gm, gmid };
}

const resolutions = (room: EncounterRoom) => room.retainedLog().filter((e) => e.tier === "resolution");

describe("a named weapon id that matches nothing is rejected, not fired as the first weapon", () => {
  test("gm_force naming an unknown key is rejected as unresolvable; the first weapon does not fire", () => {
    const { room, gm, gmid } = setup([15, 4]);
    room.handle(gmid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_no_such_gun", accuracy: 0 } } });
    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("unresolvable");
    expect(rej?.reason).toContain("w_no_such_gun");
    expect(resolutions(room)).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
  });

  test("control: the same gm_force naming the rifle's instance key resolves", () => {
    const { room, gmid } = setup([15, 4]);
    room.handle(gmid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "0:0", accuracy: 0 } } });
    expect(resolutions(room)).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16);
  });

  test("a readied Invade is not blocked by the first weapon's spent Loading", () => {
    const { room, gm, gmid } = setup([], true);
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.current.resources?.[loadedResourceKey("0:0")]).toBe(0);
    const held = { readiedActionId: "quick_tech", weapon: "act_invade", triggerText: "when def moves, invade it" };
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "atk", held } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.activation.heldActions["atk"]).toEqual(held);
  });

  test("control: a readied Skirmish with that spent rifle is still refused by its Loading", () => {
    const { room, gm, gmid } = setup([], true);
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    const held = { readiedActionId: "skirmish", weapon: "0:0", triggerText: "when def moves, shoot it" };
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "atk", held } });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("prepare:");
    expect(room.state.activation.heldActions["atk"]).toBeUndefined();
  });

  test("a readied Skirmish naming an unknown key is rejected at prepare, not thrown", () => {
    const { room, gm, gmid } = setup();
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    const held = { readiedActionId: "skirmish", weapon: "w_no_such_gun", triggerText: "when def moves, shoot it" };
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "atk", held } });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("w_no_such_gun");
    expect(room.state.activation.heldActions["atk"]).toBeUndefined();
  });
});

/** A second, intact weapon with a different damage type: what the destroyed key used to fall back to. */
const PLASMA: WeaponProfile = { id: "w_plasma", instanceId: "1:0", name: "Plasma", damage: { count: 1, sides: 6, bonus: 0, type: "energy" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };

function setupDestroyed(dice: number[] = []) {
  const room = new EncounterRoom({ encounterId: "enc-destroyed", initial: emptyEncounter("enc-destroyed", "enc-destroyed", "2d-square"), dice: scriptedDiceSource(dice) });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const atk = unit({ id: "atk", x: 0, allegiance: "pc", weapons: [{ ...LOADING_RIFLE, loading: false }, PLASMA], resources: { "destroyed:0:0": 1 } });
  for (const c of [atk, unit({ id: "def", x: 3, allegiance: "npc" })]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  return { room, gm, gmid };
}

describe("a named DESTROYED weapon is rejected, not swapped for another live weapon (System Trauma)", () => {
  test("gm_force naming the destroyed key is rejected as unresolvable; the live sibling does not fire", () => {
    const { room, gm, gmid } = setupDestroyed([15, 4]);
    room.handle(gmid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "0:0", accuracy: 0 } } });
    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("unresolvable");
    expect(rej?.reason).toContain("destroyed");
    expect(resolutions(room)).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
  });

  test("control: gm_force naming the live sibling resolves", () => {
    const { room, gmid } = setupDestroyed([15, 4]);
    room.handle(gmid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "1:0", accuracy: 0 } } });
    expect(resolutions(room)).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16);
  });

  test("a readied Skirmish naming the destroyed key is rejected at prepare, not thrown", () => {
    const { room, gm, gmid } = setupDestroyed();
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    const held = { readiedActionId: "skirmish", weapon: "0:0", triggerText: "when def moves, shoot it" };
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "atk", held } });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("destroyed");
    expect(room.state.activation.heldActions["atk"]).toBeUndefined();
  });
});
