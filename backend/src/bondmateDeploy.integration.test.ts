/**
 * **Deploy plants the roster's Bondmate pair** (Bonded, Core p.90: "choose another pilot ... to be
 * your BONDMATE"). The landing zone's pair: Beakman and Little Red Bus, both Bonded, each naming
 * the other on the roster (`PilotData.bondmate`). Deployed through a real `EncounterRoom`, the
 * first deploy plants nothing (its Bondmate isn't fielded yet); the second plants `Bondmate` on
 * both, each partnered to the other's mech, in the same undo step as that deploy.
 *
 * **Red witness (measured).** Dropping the room's `add_combatant` hook arm (so the deploy takes
 * the plain apply path) leaves both mechs with no Bondmate.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyEncounter, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnMech } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const compendium = loadCoreCompendium();

function pilot(id: string, callsign: string, opts: { talents?: Record<string, number>; bondmate?: string } = {}): PilotData {
  const { talents = {}, bondmate } = opts;
  return {
    id,
    callsign,
    name: callsign,
    level: 1,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents,
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: `${callsign} Mech`, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: null,
    ...(bondmate !== undefined ? { bondmate } : {}),
  };
}

function spawn(p: PilotData, combatantId: string): Combatant {
  const r = spawnMech({ combatantId, pilotData: p, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return r.value;
}

const bondmateOf = (room: EncounterRoom, id: string) => room.state.combatants[id]?.statuses.find((s) => s.name === "Bondmate");

describe("deploying both halves of a roster Bondmate pair plants Bondmate", () => {
  const beakman = pilot("p-beak", "Beakman", { talents: { t_bonded: 1 }, bondmate: "p-lrb" });
  const lrb = pilot("p-lrb", "Little Red Bus", { talents: { t_bonded: 1 }, bondmate: "p-beak" });

  function room() {
    const r = new EncounterRoom({ encounterId: `enc-bond-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-bond", "enc-bond"), dice: scriptedDiceSource([]), overlay: SEED_OVERLAY });
    const sock = new FakeSocket();
    return { r, gm: r.join(sock, "gm") };
  }

  test("the first deploy plants nothing; the second plants both, each partnered to the other", () => {
    const { r, gm } = room();
    r.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: spawn(beakman, "beakman") } });
    expect(bondmateOf(r, "beakman")).toBeUndefined();
    r.handle(gm, { type: "encounter_command", seq: 2, command: { type: "add_combatant", actorId: gm, combatant: spawn(lrb, "lrb") } });
    expect(bondmateOf(r, "beakman")?.partner).toBe("lrb");
    expect(bondmateOf(r, "lrb")?.partner).toBe("beakman");
  });

  test("one undo takes the second deploy and both Bondmates back", () => {
    const { r, gm } = room();
    r.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: spawn(beakman, "beakman") } });
    r.handle(gm, { type: "encounter_command", seq: 2, command: { type: "add_combatant", actorId: gm, combatant: spawn(lrb, "lrb") } });
    r.handle(gm, { type: "encounter_undo" });
    expect(r.state.combatants["lrb"]).toBeUndefined();
    expect(bondmateOf(r, "beakman")).toBeUndefined();
  });

  test("controls: a pilot without Bonded gets no Bondmate, and neither does a pair the roster didn't name", () => {
    const { r, gm } = room();
    const plain = pilot("p-plain", "Plain", { bondmate: "p-beak" });
    const loner = pilot("p-lone", "Loner", { talents: { t_bonded: 1 } });
    r.handle(gm, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gm, combatant: spawn(plain, "plain") } });
    r.handle(gm, { type: "encounter_command", seq: 2, command: { type: "add_combatant", actorId: gm, combatant: spawn(loner, "loner") } });
    r.handle(gm, { type: "encounter_command", seq: 3, command: { type: "add_combatant", actorId: gm, combatant: spawn(beakman, "beakman") } });
    expect(bondmateOf(r, "plain")).toBeUndefined();
    expect(bondmateOf(r, "loner")).toBeUndefined();
    expect(bondmateOf(r, "beakman")).toBeUndefined();
  });
});
