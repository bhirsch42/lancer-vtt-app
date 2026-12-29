/**
 * An Overwatch shot reads as Overwatch in the log. Game night 2026-09-23: players saw an NPC take
 * Overwatch and found no Overwatch entry in the log. The world's feed showed why: a taken
 * Overwatch (the Elite Cataphract's, that night) was recorded as a plain `kind: "attack"` with
 * nothing on it naming the reaction, so both the COMMS card and the feed line read "attack".
 *
 * Fired here from Kit's granted slot on the GM's Goliath, the path the table used (the
 * `unit-control-assignment` grant), so the test also shows a granted slot can take the shot.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant, type ResolvedStep, type ResolutionAbout, type WeaponProfile } from "@lancer-vtt/domain";
import { moveCheckpointPromptId, narrateResolution, OVERWATCH_CHECKPOINT_ID, scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type EncounterFeedBridge } from "./encounterRoomSeams";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  resolutions() {
    return this.received.flatMap((m) => (m.type === "encounter_change" && m.resolution ? [m.resolution] : []));
  }
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

const DRUM_SHOTGUN: WeaponProfile = {
  id: "drum_shotgun",
  name: "Drum Shotgun",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};

function unit(args: { id: string; name: string; side: "pc" | "npc"; pos: Cell; slot?: string }): Combatant {
  return {
    id: args.id,
    kind: "mech",
    name: args.name,
    pos: args.pos,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: args.side, weapons: [DRUM_SHOTGUN] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    ...(args.slot !== undefined ? { controllerSlotId: args.slot } : {}),
  };
}

type FeedResolution = { kind?: string; text: string; about?: ResolutionAbout; steps: ResolvedStep[] };

function table() {
  const feedLines: FeedResolution[] = [];
  const feed = {
    resolution: (r: FeedResolution) => void feedLines.push(r),
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: () => {},
  } as unknown as EncounterFeedBridge;
  // d20 15 hits Evasion 5; 1d6 damage 4.
  const room = new EncounterRoom({ encounterId: "lz", initial: emptyEncounter("lz", "Landing Zone", "2d-square"), roleOf: (s) => (s === "gm" ? "gm" : "player"), dice: scriptedDiceSource([15, 4, 15, 4]), feed });
  const gm = new FakeSocket(), brin = new FakeSocket(), kit = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const brinId = room.join(brin, "brin");
  const kitId = room.join(kit, "kit");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  cmd({ type: "add_combatant", combatant: unit({ id: "lrb", name: "Little Red Bus", side: "pc", pos: sq(8, 2), slot: "brin" }) });
  cmd({ type: "add_combatant", combatant: unit({ id: "goliath", name: "Goliath", side: "npc", pos: sq(10, 5) }) });
  cmd({ type: "set_controller", combatantId: "goliath", controllerSlotId: null, coControllerSlotIds: ["kit"] });
  cmd({ type: "activate_unit", combatantId: "lrb" });
  return { room, gm, kit, brinId, kitId, feedLines };
}

describe("a taken Overwatch is labelled Overwatch on the record, the feed line and the narrated card", () => {
  test("Kit takes the Goliath's Overwatch on Little Red Bus: about.reaction, feed text and the OVERWATCH receipt row", () => {
    const t = table();
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to: sq(8, 1) } });
    const offer = t.kit.received.find((m) => m.type === "encounter_prompt");
    expect(offer?.type === "encounter_prompt" && offer.prompt.promptId).toBe(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "goliath"));

    t.room.handle(t.kitId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "goliath", target: { kind: "unit", id: "lrb" }, weapon: "drum_shotgun", accuracy: 0, reaction: true, choices: { "brace:lrb": "decline" } } });
    expect(t.room.state.activation.reactionUses["goliath"]?.["overwatch"]).toBe(1);

    const wire = t.kit.resolutions().at(-1)!;
    expect(wire.actorId).toBe("kit");
    expect(wire.about?.actor).toBe("goliath");
    expect(wire.about?.reaction).toBe("overwatch");

    const line = t.feedLines.at(-1)!;
    expect(line.text).toBe("combat resolution — overwatch");
    expect(line.about?.reaction).toBe("overwatch");

    const narrated = narrateResolution({ steps: line.steps, kind: line.kind, about: line.about });
    expect(narrated?.receipt[0]).toEqual({ label: "OVERWATCH", text: "reaction" });
  });

  test("control: an ordinary attack carries no reaction label", () => {
    const t = table();
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "lrb", target: { kind: "unit", id: "goliath" }, weapon: "drum_shotgun", accuracy: 0, choices: { "brace:goliath": "decline" } } });
    const line = t.feedLines.at(-1)!;
    expect(line.about?.actor).toBe("lrb");
    expect(line.about?.reaction).toBeUndefined();
    expect(line.text).toBe("combat resolution — attack");
  });
});
