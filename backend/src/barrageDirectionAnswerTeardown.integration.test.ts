/**
 * A cross-actor direction answer riding a Barrage is recognized, attributed and torn down, through
 * the real `EncounterRoom`. Game night 2026-09-23: the Assault's Barrage missed Starfighter (Ace,
 * Flying), Starfighter took Acrobatics, and "Waiting for Starfighter to react…" never cleared. The
 * room recognized a keyless `reactionToward` answer only on `request_attack` (forced or not), so on
 * a `request_barrage` the direction decision was never torn down (no `game_decision_resolved`, no
 * "→ toward" line) and the Ace player's own answer failed verification.
 *
 * The attacker is a slotless GM-driven NPC, the table's shape, so the player's answer has to pass
 * as a verified reaction answer to be allowed at all.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type EncounterFeedBridge } from "./encounterRoomSeams";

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

function shippedEntry(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${slug}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}
const ACE = shippedEntry("t_ace-1");
const OVERLAY = { ...SEED_OVERLAY, [ACE.id]: ACE };

const RIFLE: WeaponProfile = {
  id: "rifle", name: "Assault Rifle", mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

const assault: Combatant = {
  id: "assault", kind: "npc", name: "Assault", pos: { grid: "square", x: 6, y: 0 },
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE], allegiance: "npc" },
  current: { hp: 20, heat: 0 }, statuses: [],
};
const starfighter: Combatant = {
  id: "starfighter", kind: "mech", name: "Starfighter", pos: { grid: "square", x: 0, y: 0 },
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], pilotEffectIds: [ACE.id], allegiance: "pc" },
  current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: "cass",
};

function table() {
  const resolved: string[] = [];
  const outcomes: string[] = [];
  const feed = {
    resolution: () => {},
    command: () => {},
    decision: () => {},
    decisionResolved: (promptId: string) => void resolved.push(promptId),
    decisionOutcome: (o: { text: string }) => void outcomes.push(o.text),
  } as unknown as EncounterFeedBridge;
  const room = new EncounterRoom({
    encounterId: `barrage-toward-${Math.random().toString(36).slice(2)}`,
    initial: emptyEncounter("lz", "lz", "2d-square"),
    dice: scriptedDiceSource([1, 1, 1, 1]), // every shot misses Evasion 20, so Acrobatics triggers.
    roleOf: (s) => (s === "gm" ? "gm" : "player"),
    overlay: OVERLAY,
    feed,
  });
  const gm = new FakeSocket(), cass = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const cassId = room.join(cass, "cass");
  for (const c of [starfighter, assault]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "starfighter" } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: "starfighter" } });
  // The table's shape: the GM applied Flying by hand, with no duration.
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: gmId, combatantId: "starfighter", status: "Flying" } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "assault" } });
  room.handle(gmId, {
    type: "encounter_intent",
    intent: { type: "request_barrage", attacker: "assault", weapon: "rifle", mounts: ["rifle"], target: { kind: "unit", id: "starfighter" }, accuracy: 0 },
  });
  return { room, gm, cass, gmId, cassId, resolved, outcomes };
}

/** Walk the Acrobatics prompts from `answerer`: "Use", then the direction. Returns the direction prompt. */
function takeAcrobatics(t: ReturnType<typeof table>, answererId: string) {
  const use = t.cass.last("encounter_prompt")!;
  expect(use.prompt.who).toBe("starfighter");
  const useOption = use.prompt.options.find((o) => o.id !== "decline")!.id;
  t.room.handle(answererId, { type: "encounter_intent", intent: { ...use.prompt.intent, choices: { ...("choices" in use.prompt.intent ? use.prompt.intent.choices : {}), [use.prompt.promptId]: useOption } } as never });
  const direction = t.cass.last("encounter_prompt")!;
  expect(direction.prompt.promptId).toBe("move_toward:starfighter");
  expect(direction.prompt.intent.type).toBe("request_barrage");
  t.room.handle(answererId, { type: "encounter_intent", intent: { ...direction.prompt.intent, reactionToward: { grid: "square", x: 0, y: 2 } } as never });
  return direction;
}

describe("a direction answer on a Barrage (Ace Acrobatics vs the Assault) resolves its decision", () => {
  test("Cass answers his own direction prompt: the move lands, the decision is torn down and the outcome line is written", () => {
    const t = table();
    takeAcrobatics(t, t.cassId);
    expect(t.cass.last("encounter_command_rejected")).toBeUndefined();
    expect(t.room.state.combatants["starfighter"]!.pos).toEqual({ grid: "square", x: 0, y: 2 });
    expect(t.resolved).toContain("move_toward:starfighter");
    expect(t.outcomes.some((o) => o.includes("toward (0, 2)"))).toBe(true);
  });

  test("the GM answers it from the backstop: the decision is still torn down", () => {
    const t = table();
    takeAcrobatics(t, t.gmId);
    expect(t.room.state.combatants["starfighter"]!.pos).toEqual({ grid: "square", x: 0, y: 2 });
    expect(t.resolved).toContain("move_toward:starfighter");
  });
});
