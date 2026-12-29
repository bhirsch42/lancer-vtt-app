/**
 * The record facts the COMMS attack card reads (`comms-attack-reaction-cards` Phase 1), stamped by
 * `refereeIntent.ts` onto `ResolutionAbout` and proven here through the real room, because two of
 * them are only meaningful against the room's own sequencing:
 *
 *  - **`about.shot`** (1.1) — which shot of a Barrage or a rider-bearing Skirmish a resolution was.
 *    The card groups a multi-shot action by this key rather than by adjacency, because another
 *    actor's Brace resolves between shots and its durable outcome line lands between the cards.
 *    The Barrage proof therefore drives a real Brace prompt round-trip on shot 2 and reads the
 *    feed bridge's ORDERED output.
 *  - **`about.weapon.melee`** (1.2) — off the resolver's own `isRangedWeaponAttack`, so an
 *    either-mode weapon records the mode each attack resolved in.
 *  - **`about.techOption`** (1.3) — the answered Invade option, on a Quick Tech Invade and on a
 *    Full Tech pick. Its class-tier redaction is proven on both sinks in
 *    `combatFeedBridge.integration.test.ts`, beside `about.weapon`'s.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type ResolutionAbout, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type RequestBarrage } from "@lancer-vtt/shared";
import { EncounterRoom, type EncounterFeedBridge, type RoomSocket } from "./encounterRoom";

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

/** One durable feed append, in the order the room made it. */
type FeedEvent = { kind: "resolution"; about: ResolutionAbout | undefined } | { kind: "decision"; text: string };

/** A feed bridge that records the two DURABLE appends (resolutions, decision outcome lines) in order. */
function recordingFeed(events: FeedEvent[]): EncounterFeedBridge {
  return {
    resolution: (r) => events.push({ kind: "resolution", about: (r as { about?: ResolutionAbout }).about }),
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: (o) => events.push({ kind: "decision", text: o.text }),
  };
}

const RIFLE = (id: string, name: string): WeaponProfile => ({
  id,
  name,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
});

function mech(id: string, x: number, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [], ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A hostile NPC target — NPCs are never offered Brace, so no prompt interrupts a shot at one. */
function npc(id: string, x: number): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function roomWith(args: { dice: number[]; combatants: Combatant[]; activate?: string }) {
  const events: FeedEvent[] = [];
  const room = new EncounterRoom({
    encounterId: "enc-card-facts",
    initial: emptyEncounter("enc-card-facts", "enc-card-facts", "2d-square"),
    dice: scriptedDiceSource(args.dice),
    feed: recordingFeed(events),
  });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  for (const c of args.combatants) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: args.activate ?? "atk" } });
  return { room, a, aid, events };
}

const resolutions = (events: FeedEvent[]) => events.filter((e): e is Extract<FeedEvent, { kind: "resolution" }> => e.kind === "resolution");

describe("about.shot — the multi-shot group key (comms-attack-reaction-cards 1.1)", () => {
  test("a two-shot Barrage records barrage 1 and barrage 2, with a Brace outcome resolving between them", () => {
    // The Brace is on SHOT 2: its outcome line is appended when the answer lands, BEFORE the
    // answered shot's own resolution, so a Brace on shot 2 is the one whose line sits between the
    // two cards. Dice: shot 1 d20 15 (hits Evasion 8), d6 4; shot 2 d20 15, d6 5 — then the
    // Brace prompt, and the answered re-submit replays [15, 5] off the echoed intent.
    const { room, a, aid, events } = roomWith({
      dice: [15, 4, 15, 5],
      combatants: [mech("atk", 0, { weapons: [RIFLE("w1", "Rifle A"), RIFLE("w2", "Rifle B")] }), npc("d1", 3), mech("d2", 4, { allegiance: "npc" })],
    });
    const shot = (weapon: string, target: string) =>
      ({ type: "request_barrage" as const, attacker: "atk", weapon, target: { kind: "unit" as const, id: target }, accuracy: 0, mounts: ["w1", "w2"] }) satisfies RequestBarrage;

    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") });
    const prompt = a.last("encounter_prompt");
    expect(prompt?.prompt.promptId).toBe("brace:d2");
    const answered: RequestBarrage = { ...(prompt!.prompt.intent as RequestBarrage), choices: { "brace:d2": "brace" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });
    expect(room.state.combatants["d2"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // The durable order: shot 1, the Brace outcome line, shot 2. Grouping by adjacency would
    // split this Barrage; the recorded key keeps it one group.
    expect(events.map((e) => (e.kind === "resolution" ? { shot: e.about?.shot } : { decision: true }))).toEqual([
      { shot: { action: "barrage", index: 1 } },
      { decision: true },
      { shot: { action: "barrage", index: 2 } },
    ]);
    // `barrage: true` is unchanged beside it (the narrator and CLI read it).
    expect(resolutions(events).map((r) => r.about?.barrage)).toEqual([true, true]);
  });

  test("a Skirmish plus its Auxiliary rider records skirmish 1 and skirmish 2; a Skirmish with no possible rider records no shot", () => {
    const aux = (id: string, name: string): WeaponProfile => ({ ...RIFLE(id, name), mount: "Auxiliary" });
    const atk = mech("atk", 0, {
      weapons: [RIFLE("w1", "Rifle"), aux("aux1", "Aux One"), aux("aux2", "Aux Two")],
      mounts: [
        { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
        { type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] },
      ],
    });
    const skirmish = (weapon: string, target: string) => ({ type: "request_attack", attacker: "atk", weapon, target: { kind: "unit", id: target }, accuracy: 0 }) as const;

    const rider = roomWith({ dice: [15, 4, 15, 5], combatants: [atk, npc("d1", 3), npc("d2", 4)] });
    rider.room.handle(rider.aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") });
    rider.room.handle(rider.aid, { type: "encounter_intent", intent: skirmish("aux2", "d2") });
    expect(resolutions(rider.events).map((r) => ({ shot: r.about?.shot, noBonus: r.about?.noBonus }))).toEqual([
      { shot: { action: "skirmish", index: 1 }, noBonus: undefined },
      { shot: { action: "skirmish", index: 2 }, noBonus: true },
    ]);

    // Mount 0 holds no second weapon, so this Skirmish opens no lock and is a single card.
    const plain = roomWith({ dice: [15, 4], combatants: [atk, npc("d1", 3)] });
    plain.room.handle(plain.aid, { type: "encounter_intent", intent: skirmish("w1", "d1") });
    expect(resolutions(plain.events)).toHaveLength(1);
    expect(resolutions(plain.events)[0]!.about?.shot).toBeUndefined();
  });
});

describe("about.weapon.melee (comms-attack-reaction-cards 1.2)", () => {
  const attack = (weapon: string) => ({ type: "request_attack", attacker: "atk", weapon, target: { kind: "unit", id: "d1" }, accuracy: 0 }) as const;

  test("a threat-range weapon records melee; a ranged weapon records no melee key", () => {
    const sword: WeaponProfile = { ...RIFLE("w_sword", "Sword"), range: [{ kind: "threat", val: 1 }] };
    const melee = roomWith({ dice: [15, 4], combatants: [mech("atk", 0, { weapons: [sword] }), npc("d1", 1)] });
    melee.room.handle(melee.aid, { type: "encounter_intent", intent: attack("w_sword") });
    expect(resolutions(melee.events)[0]!.about?.weapon).toEqual({ name: "Sword", id: "w_sword", melee: true });

    const ranged = roomWith({ dice: [15, 4], combatants: [mech("atk", 0, { weapons: [RIFLE("w_rifle", "Rifle")] }), npc("d1", 3)] });
    ranged.room.handle(ranged.aid, { type: "encounter_intent", intent: attack("w_rifle") });
    expect(resolutions(ranged.events)[0]!.about?.weapon).toEqual({ name: "Rifle", id: "w_rifle" });
  });

  test("an either-mode weapon (Ram Cannon shape) records the mode THIS attack resolved in", () => {
    const ramCannon: WeaponProfile = { ...RIFLE("w_ram", "Ram Cannon"), eitherMode: true, range: [{ kind: "range", val: 5 }, { kind: "threat", val: 2 }] };
    const adjacent = roomWith({ dice: [15, 4], combatants: [mech("atk", 0, { weapons: [ramCannon] }), npc("d1", 1)] });
    adjacent.room.handle(adjacent.aid, { type: "encounter_intent", intent: attack("w_ram") });
    expect(resolutions(adjacent.events)[0]!.about?.weapon?.melee).toBe(true);

    const far = roomWith({ dice: [15, 4], combatants: [mech("atk", 0, { weapons: [ramCannon] }), npc("d1", 4)] });
    far.room.handle(far.aid, { type: "encounter_intent", intent: attack("w_ram") });
    expect(resolutions(far.events)[0]!.about?.weapon?.melee).toBeUndefined();
  });
});

describe("about.techOption (comms-attack-reaction-cards 1.3)", () => {
  test("a Quick Tech Invade records the answered option and the action's RAW name; a miss records none", () => {
    const invade = { type: "request_attack", attacker: "atk", weapon: "act_invade", target: { kind: "unit", id: "d1" }, accuracy: 0, tech: true, choices: { invade_option: "fragment_signal" } } as const;
    const hit = roomWith({ dice: [15], combatants: [mech("atk", 0), npc("d1", 2)] });
    hit.room.handle(hit.aid, { type: "encounter_intent", intent: invade });
    expect(resolutions(hit.events)[0]!.about?.techOption).toEqual({ id: "fragment_signal", name: "Fragment Signal", action: "Invade" });

    // d20 2 vs E-Def 8 misses — the menu never ran, so the pre-answered choice names nothing.
    const miss = roomWith({ dice: [2], combatants: [mech("atk", 0), npc("d1", 2)] });
    miss.room.handle(miss.aid, { type: "encounter_intent", intent: invade });
    expect(resolutions(miss.events)).toHaveLength(1);
    expect(resolutions(miss.events)[0]!.about?.techOption).toBeUndefined();
  });

  test("a Full Tech Invade pick records the same option", () => {
    const { room, aid, events } = roomWith({ dice: [15], combatants: [mech("atk", 0), npc("d1", 2)] });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_full_tech", actor: "atk", option: "invade", target: "d1", choices: { invade_option: "fragment_signal" } } });
    expect(resolutions(events)[0]!.about?.techOption).toEqual({ id: "fragment_signal", name: "Fragment Signal", action: "Invade" });
  });
});
