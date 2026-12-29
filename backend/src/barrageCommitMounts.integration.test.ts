/**
 * **Barrage commits its mounts, fires in any order, and can convert to a Skirmish** —
 * `decisions/0049`'s 2026-09-24 amendment (`token-command-menu` Phase 2.5, ruling R7), end to end
 * through the real `EncounterRoom`.
 *
 * One test per exit in the R7 table (cancel before any shot, Stop Firing after one mount, End
 * Barrage Early after both, auto-close once every fireable weapon fired), plus undo of the
 * conversion, any-order fire, the RAW rider (the Aux is the rider whenever its Main also fires;
 * an Aux fired alone is the primary — `decisions/0049`'s 2026-09-25 amendment), blocked weapons
 * not holding the lock open, and a multi-weapon Skirmish under a `skirmish` lock.
 */
import { describe, expect, test } from "bun:test";
import { activeAttack, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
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

function budget(state: EncounterState) {
  const t = state.activation.turn;
  if (t.phase !== "acting") throw new Error("expected an acting turn");
  return t.budget;
}

const weapon = (id: string, over: Partial<WeaponProfile> = {}): WeaponProfile => ({
  id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
  range: [{ kind: "range", val: 8 }], ...over,
});

/**
 * The attacker. Mount 0 (Main): `m0`. Mount 1 (Main/Aux): `main1` + `aux1`. Mount 2 (Aux/Aux):
 * `auxA` + `auxB`. Mount 3 (Heavy): `sh`, a Superheavy. `loadingMain1` makes `main1` a Loading
 * weapon that starts unloaded (blocked).
 */
function attacker(opts: { loadingMain1?: boolean } = {}): Combatant {
  return {
    id: "atk", kind: "mech", name: "atk", pos: { grid: "square", x: 0, y: 0 },
    base: {
      maxHp: 20, maxHeat: 12, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [
        weapon("m0"),
        weapon("main1", opts.loadingMain1 ? { loading: true } : {}),
        weapon("aux1", { mount: "Auxiliary" }),
        weapon("auxA", { mount: "Auxiliary" }),
        weapon("auxB", { mount: "Auxiliary" }),
        weapon("sh", { mount: "Superheavy" }),
      ],
      mounts: [
        { type: "Main", slots: [{ weaponInstanceId: "m0" }] },
        { type: "Main/Aux", slots: [{ weaponInstanceId: "main1" }, { weaponInstanceId: "aux1" }] },
        { type: "Aux/Aux", slots: [{ weaponInstanceId: "auxA" }, { weaponInstanceId: "auxB" }] },
        { type: "Heavy", slots: [{ weaponInstanceId: "sh" }] },
      ],
    },
    current: { hp: 20, heat: 0, ...(opts.loadingMain1 ? { resources: { "loaded:main1": 0 } } : {}) },
    statuses: [],
  };
}

const npc = (id: string, x: number): Combatant =>
  ({
    id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
    base: { maxHp: 40, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 40, heat: 0 }, statuses: [],
  });

function setup(opts: { loadingMain1?: boolean } = {}) {
  const id = `enc-commit-${Math.random().toString(36).slice(2)}`;
  // Every to-hit rolls 15 (a hit vs Evasion 8), every damage die 4.
  const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 15 : 4))) });
  const sock = new FakeSocket();
  const aid = room.join(sock, "a");
  for (const c of [attacker(opts), npc("d1", 3)]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
  const send = (intent: EncounterIntent) => room.handle(aid, { type: "encounter_intent", intent });
  const shot = (w: string, mounts?: string[]) =>
    send({ type: "request_barrage", attacker: "atk", weapon: w, target: { kind: "unit", id: "d1" }, accuracy: 0, ...(mounts ? { mounts } : {}) });
  const skirmish = (w: string) => send({ type: "request_attack", attacker: "atk", weapon: w, target: { kind: "unit", id: "d1" }, accuracy: 0 });
  const resolutions = () => room.retainedLog().filter((e) => e.tier === "resolution");
  /** The `about` breadcrumb of each resolution broadcast, in order. */
  const abouts = () =>
    sock.received.flatMap((m) => (m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined ? [m.resolution.about] : []));
  const rejectedReason = () => sock.last("encounter_command_rejected")?.reason;
  return { room, aid, send, shot, skirmish, resolutions, abouts, rejectedReason, undo: () => room.handle(aid, { type: "encounter_undo" }) };
}

describe("Barrage commit-mounts exits (R7)", () => {
  test("cancel before any shot: nothing reached the server, and there is nothing to stop or end", () => {
    const t = setup();
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(budget(t.room.state).actions).toBe(2);
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(t.rejectedReason()).toContain("not mid-Barrage");
    t.send({ type: "end_attack", attacker: "atk" });
    expect(t.rejectedReason()).toContain("not mid-attack");
    expect(budget(t.room.state).actions).toBe(2);
    expect(t.resolutions()).toHaveLength(0);
  });

  test("the opener records the committed mounts; a weapon off them is rejected", () => {
    const t = setup();
    t.shot("m0", ["mount:0", "mount:1"]);
    expect(activeAttack(t.room.state.activation)).toEqual({ action: "barrage", weapons: ["m0"], mounts: ["mount:0", "mount:1"], ordnanceWindow: true });
    expect(budget(t.room.state).actions).toBe(0);
    t.shot("auxA");
    expect(t.rejectedReason()).toContain("not on a committed mount");
    t.shot("main1", ["mount:0", "mount:2"]);
    expect(t.rejectedReason()).toContain("can't change mid-Barrage");
    expect(activeAttack(t.room.state.activation)?.weapons).toEqual(["m0"]);
  });

  test("an opener that isn't on its committed mounts, or commits a blocked mount, is rejected before any dice", () => {
    const t = setup({ loadingMain1: true });
    t.shot("m0", ["mount:1", "mount:2"]);
    expect(t.rejectedReason()).toContain("not on a committed mount");
    t.shot("auxA", ["mount:2", "mount:3"]);
    expect(t.rejectedReason()).toContain("committed alone");
    expect(t.resolutions()).toHaveLength(0);
    expect(budget(t.room.state).actions).toBe(2);
  });

  test("Stop Firing after one mount converts to a Skirmish: one action back, Skirmish marked, Barrage not, lock closed", () => {
    const t = setup();
    t.shot("main1", ["mount:1", "mount:0"]);
    t.shot("aux1");
    expect(activeAttack(t.room.state.activation)?.weapons).toEqual(["main1", "aux1"]); // m0 still fireable
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(budget(t.room.state).actions).toBe(1);
    expect(budget(t.room.state).spent?.actions).toBe(1);
    expect(budget(t.room.state).actionUses).toEqual({ skirmish: 1 });
    expect(t.resolutions()).toHaveLength(2); // the shots stand
  });

  test("undo of the conversion restores the Full spend and reopens the lock; the Barrage then continues", () => {
    const t = setup();
    t.shot("main1", ["mount:1", "mount:0"]);
    const lockBefore = activeAttack(t.room.state.activation);
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    t.undo();
    expect(activeAttack(t.room.state.activation)).toEqual(lockBefore);
    expect(budget(t.room.state).actions).toBe(0);
    expect(budget(t.room.state).actionUses).toEqual({ barrage: 1 });
    t.shot("m0"); // the other committed mount still fires, charge-free
    expect(t.resolutions()).toHaveLength(2);
    expect(activeAttack(t.room.state.activation)?.weapons).toEqual(["main1", "m0"]);
  });

  test("once weapons on both mounts fired, Stop Firing is rejected and End Barrage Early (end_attack) closes it at full price", () => {
    const t = setup();
    t.shot("m0", ["mount:0", "mount:1"]);
    t.shot("main1");
    expect(activeAttack(t.room.state.activation)).not.toBe(null); // aux1 still fireable
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(t.rejectedReason()).toContain("both mounts fired");
    t.send({ type: "end_attack", attacker: "atk" });
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(budget(t.room.state).actions).toBe(0);
    expect(budget(t.room.state).actionUses).toEqual({ barrage: 1 });
  });

  test("auto-close once every fireable weapon on the committed mounts fired — in any order, switching mounts freely", () => {
    const t = setup();
    t.shot("aux1", ["mount:1", "mount:0"]);
    t.shot("m0");
    expect(activeAttack(t.room.state.activation)).not.toBe(null);
    t.shot("main1");
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(t.resolutions()).toHaveLength(3);
    expect(budget(t.room.state).actions).toBe(0); // one Full charge for all three shots
  });

  test("a blocked weapon (Unloaded) doesn't hold the lock open", () => {
    const t = setup({ loadingMain1: true });
    t.shot("m0", ["mount:0", "mount:1"]);
    expect(activeAttack(t.room.state.activation)).not.toBe(null); // aux1 can still fire
    t.shot("main1");
    expect(t.rejectedReason()).toContain("not loaded");
    t.shot("aux1");
    expect(activeAttack(t.room.state.activation)).toBe(null); // main1 is blocked, so nothing is left
  });

  test("a Superheavy commits alone, fires alone and auto-closes; there is nothing to convert", () => {
    const t = setup();
    t.shot("sh", ["mount:3"]);
    expect(activeAttack(t.room.state.activation)).toBe(null);
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(t.rejectedReason()).toContain("not mid-Barrage");
  });

  test("a turn that already Skirmished can't convert its Barrage into a second Skirmish", () => {
    const t = setup();
    t.skirmish("m0"); // a one-weapon mount: no lock
    t.send({ type: "request_overcharge", actor: "atk" }); // +1 Quick: two points left
    expect(budget(t.room.state).actions).toBe(2);
    t.shot("auxA", ["mount:2", "mount:1"]);
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(t.rejectedReason()).toContain("already used Skirmish");
    expect(activeAttack(t.room.state.activation)?.action).toBe("barrage");
  });

  test("an opener that names no mounts is rejected before any dice (mounts are required, token-command-menu 3.2)", () => {
    const t = setup();
    t.shot("m0");
    expect(t.rejectedReason()).toContain("names its committed mounts");
    expect(activeAttack(t.room.state.activation)).toBeNull();
    expect(t.resolutions()).toHaveLength(0);
  });
});

describe("the Aux is the rider when its Main also fires (Core p.70/p.71, decisions/0049 2026-09-25)", () => {
  test("Aux first on a Main/Aux mount, then its Main: the Aux is the rider, named on the Main's resolution", () => {
    const t = setup();
    t.shot("aux1", ["mount:1", "mount:0"]);
    t.shot("main1");
    const [auxShot, mainShot] = t.resolutions();
    // The Aux's entry is recorded before the pairing is known, so it carries no marker itself.
    expect(auxShot!.noBonus).toBeUndefined();
    expect(mainShot!.noBonus).toBeUndefined();
    const [auxAbout, mainAbout] = t.abouts();
    expect(auxAbout!.auxRider).toBeUndefined();
    expect(mainAbout!.noBonus).toBeUndefined();
    expect(mainAbout!.auxRider).toEqual({ weapon: { name: "aux1", id: "aux1" } });
  });

  test("a Barrage Aux fired first, then converted to a Skirmish with the Main unfired, keeps its bonus damage (Core p.70)", () => {
    const t = setup();
    t.shot("aux1", ["mount:1", "mount:0"]);
    t.send({ type: "stop_barrage_as_skirmish", attacker: "atk" });
    expect(activeAttack(t.room.state.activation)).toBeNull();
    expect(t.resolutions()).toHaveLength(1);
    expect(t.resolutions()[0]!.noBonus).toBeUndefined();
  });

  test("Main first, then its Aux: the Aux is the rider", () => {
    const t = setup();
    t.shot("main1", ["mount:1", "mount:0"]);
    t.shot("aux1");
    const [mainShot, auxShot] = t.resolutions();
    expect(mainShot!.noBonus).toBeUndefined();
    expect(auxShot!.noBonus).toBe(true);
    expect(t.abouts().map((a) => a!.auxRider)).toEqual([undefined, undefined]);
  });

  test("on a two-Aux mount the first fired is the primary", () => {
    const t = setup();
    t.shot("auxB", ["mount:2", "mount:0"]);
    t.shot("auxA");
    const [first, second] = t.resolutions();
    expect(first!.noBonus).toBeUndefined();
    expect(second!.noBonus).toBe(true);
  });

  test("an Aux whose Main is blocked fires as the primary", () => {
    const t = setup({ loadingMain1: true });
    t.shot("aux1", ["mount:1", "mount:0"]);
    expect(t.resolutions()[0]!.noBonus).toBeUndefined();
  });
});

describe("multi-weapon Skirmish: mount first, any order, under a skirmish lock", () => {
  test("Aux first opens a skirmish lock on its mount; the Main then fires free as the primary, making the Aux the rider, and closes it", () => {
    const t = setup();
    t.skirmish("aux1");
    expect(activeAttack(t.room.state.activation)).toEqual({ action: "skirmish", weapons: ["aux1"], mounts: ["mount:1"], ordnanceWindow: true });
    expect(budget(t.room.state).actions).toBe(1);
    t.skirmish("m0"); // another mount: a second Skirmish, not a continuation — rejected
    expect(t.rejectedReason()).toBeDefined();
    expect(activeAttack(t.room.state.activation)?.weapons).toEqual(["aux1"]);
    t.skirmish("main1");
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(budget(t.room.state).actions).toBe(1); // no second charge
    const [auxShot, mainShot] = t.resolutions();
    expect(auxShot!.noBonus).toBeUndefined();
    expect(mainShot!.noBonus).toBeUndefined();
    expect(t.abouts()[1]!.auxRider).toEqual({ weapon: { name: "aux1", id: "aux1" } });
  });

  test("a Skirmish with an Aux on a Main/Aux mount, ended before the Main fires, is the primary with bonus damage (Core p.70)", () => {
    const t = setup();
    t.skirmish("aux1");
    t.send({ type: "end_attack", attacker: "atk" });
    expect(activeAttack(t.room.state.activation)).toBeNull();
    expect(t.resolutions()).toHaveLength(1);
    expect(t.resolutions()[0]!.noBonus).toBeUndefined();
    expect(t.abouts()[0]!.auxRider).toBeUndefined();
  });

  test("Stop Firing after the first weapon is end_attack; the Skirmish keeps its Quick price", () => {
    const t = setup();
    t.skirmish("auxA");
    expect(activeAttack(t.room.state.activation)?.mounts).toEqual(["mount:2"]);
    t.send({ type: "end_attack", attacker: "atk" });
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(budget(t.room.state).actions).toBe(1);
    expect(budget(t.room.state).actionUses).toEqual({ skirmish: 1 });
  });

  test("the rider cap stays one: a Skirmish lock closes after the mount's second weapon", () => {
    const t = setup();
    t.skirmish("auxA");
    t.skirmish("auxB");
    expect(activeAttack(t.room.state.activation)).toBe(null);
    expect(t.resolutions()[1]!.noBonus).toBe(true);
  });
});

describe("a Barrage can't open inside another attack lock", () => {
  test("with the points to pay for it, a request_barrage during an open Skirmish lock hits the mid-lock gate: no dice, no spend, lock unchanged", () => {
    const t = setup();
    t.send({ type: "request_overcharge", actor: "atk" }); // +1 Quick: three points, so the budget gate passes
    t.skirmish("aux1"); // opens a skirmish lock on mount 1; two points left
    const lock = activeAttack(t.room.state.activation);
    expect(lock?.action).toBe("skirmish");
    const actions = budget(t.room.state).actions;
    const hp = t.room.state.combatants["d1"]!.current.hp;
    const resolutionsBefore = t.resolutions().length;
    t.shot("main1"); // the Skirmish mount's other weapon, as a weapon-first Barrage shot
    expect(t.rejectedReason()).toContain("must finish or end the attack");
    expect(t.resolutions()).toHaveLength(resolutionsBefore);
    expect(budget(t.room.state).actions).toBe(actions);
    expect(t.room.state.combatants["d1"]!.current.hp).toBe(hp);
    expect(activeAttack(t.room.state.activation)).toEqual(lock);
  });

  test("a request_barrage during an open Full Tech lock is charged as an opener and rejected (over budget), not fired free", () => {
    const t = setup();
    t.send({ type: "request_full_tech", actor: "atk", option: "scan", target: "d1" });
    const lock = activeAttack(t.room.state.activation);
    expect(lock?.action).toBe("full_tech");
    const resolutionsBefore = t.resolutions().length;
    t.shot("m0"); // weapon-first: no mounts to trip the commitment check
    expect(t.rejectedReason()).toContain("over budget");
    expect(t.resolutions()).toHaveLength(resolutionsBefore);
    expect(activeAttack(t.room.state.activation)).toEqual(lock);
  });
});
