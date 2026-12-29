/**
 * The **`gm_ruling` predicate round-trip**, driven through the real gated `EncounterRoom`.
 *
 * A status on the attacker carries a ranged-attack accuracy modifier gated on
 * `{ op: "gm_ruling", id: "higher_elevation" }` — a fact the engine does not model, so the GM
 * answers it. The room always resolves interactively, so an unanswered ruling halts the attack
 * and raises a yes/no prompt whose decider is `GM_DECIDER` ("gm"): no combatant controls it, so
 * it routes to the GM slots only. The GM answers by re-sending the echoed intent with the ruling
 * recorded in `choices`, and the re-resolve applies (or withholds) the modifier.
 *
 * Deterministic by construction: `scriptedDiceSource` pins the d20, the accuracy d6 (only drawn
 * when the modifier folds), and the damage d6; trailing 99s are a re-draw tripwire.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { loadOverlay, mergeOverlays, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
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
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const STATUS = "High Ground Watcher";
const PROMPT_ID = `gm_ruling:${STATUS}/higher_elevation`;

const HIGH_GROUND_ENTRY: OverlayEntry = {
  id: STATUS,
  effects: [
    {
      kind: "modifier",
      condition: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} at a higher elevation than {target}?" },
      match: { family: "attack", ranged: true },
      mod: { attackerAccuracy: 1 },
    },
  ],
};
const OVERLAY = mergeOverlays(SEED_OVERLAY, loadOverlay([HIGH_GROUND_ENTRY]));

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

function unit(args: { kind: "mech" | "npc"; id: string; name: string; slot: string | null; statuses: Combatant["statuses"] }): Combatant {
  const { kind, id, name, slot, statuses } = args;
  return {
    id, kind, name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 }, statuses, controllerSlotId: slot,
  };
}

/** GM + alice; alice controls the attacker (carrying the status); the target is a GM-owned NPC, inside the Range-10 Rifle's reach. */
function setup(id: string, dice: number[]) {
  const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const attacker = unit({ kind: "mech", id: "amech", name: "Vantage", slot: "alice", statuses: [{ name: STATUS, expiry: { kind: "until_removed" } }] });
  // An NPC target: NPCs cannot Brace (Core p.73), so no Brace prompt competes with the ruling.
  const target = unit({ kind: "npc", id: "bmech", name: "Lowlander", slot: null, statuses: [] });
  for (const c of [attacker, target]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  // Placed 5 apart: inside the Rifle's Range 10, so the attack is legal and ranged.
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: gmid, combatantId: "amech", to: { grid: "square", x: 0, y: 0 } } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: gmid, combatantId: "bmech", to: { grid: "square", x: 5, y: 0 } } });
  return { room, gm, alice, gmid, aliceId };
}

function fireAttack(room: EncounterRoom, aliceId: string) {
  room.handle(aliceId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
  });
}

/** The echoed intent re-sent with the ruling recorded — the answer shape the client sends. */
function answered(intent: EncounterIntent, answer: "yes" | "no"): EncounterIntent {
  if (intent.type !== "request_attack") throw new Error(`expected an echoed request_attack, got ${intent.type}`);
  return { ...intent, choices: { ...intent.choices, [PROMPT_ID]: answer } };
}

type ToHit = { op: "to_hit"; d20: number; accuracy: number; statusAccuracy?: { attacker: number }; total: number };
function toHitOf(s: FakeSocket): ToHit {
  const change = s.last("encounter_change")!;
  expect(change.resolution).toBeDefined();
  expect(change.resolution!.kind).toBe("attack");
  return (change.resolution!.steps as { op: string }[]).find((x) => x.op === "to_hit") as ToHit;
}

describe("gm_ruling predicate — the GM-routed prompt round-trip", () => {
  test("leg 1: an unanswered ruling prompts the GM only (not the acting player), with names substituted, and changes nothing", () => {
    const { room, gm, alice, aliceId } = setup("gmr-leg1", [10, 4, 3, 99, 99, 99]);
    const changesBefore = { gm: gm.count("encounter_change"), alice: alice.count("encounter_change") };
    const stateBefore = structuredClone(room.state);

    fireAttack(room, aliceId);

    const p = gm.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe(PROMPT_ID);
    expect(p!.prompt.who).toBe("gm");
    expect(p!.prompt.options.map((o) => o.id)).toEqual(["yes", "no"]);
    expect(p!.prompt.prompt).toBe("Is Vantage at a higher elevation than Lowlander?");
    // No combatant controls the "gm" decider, so no decider slots ride the prompt.
    expect(p!.prompt.whoSlotIds).toBeUndefined();
    expect(p!.prompt.intent).toMatchObject({ type: "request_attack", attacker: "amech" });

    // The acting player never sees it — the GM decides.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    // Not a state change: no broadcast, state untouched.
    expect(gm.count("encounter_change")).toBe(changesBefore.gm);
    expect(alice.count("encounter_change")).toBe(changesBefore.alice);
    expect(room.state).toEqual(stateBefore);
  });

  test("leg 2a: the GM answers 'yes' → the attack resolves with the +1 accuracy folded", () => {
    // d20=10, accuracy d6=4 (the +1 draws one die), damage d6=3.
    const { room, gm, alice, gmid, aliceId } = setup("gmr-yes", [10, 4, 3, 99, 99, 99]);
    fireAttack(room, aliceId);
    const p = gm.last("encounter_prompt")!;

    room.handle(gmid, { type: "encounter_intent", intent: answered(p.prompt.intent, "yes") });

    for (const s of [gm, alice]) {
      const toHit = toHitOf(s);
      expect(toHit.d20).toBe(10);
      expect(toHit.accuracy).toBe(4);
      expect(toHit.statusAccuracy?.attacker).toBe(1);
      expect(toHit.total).toBe(14);
    }
    expect(room.state.combatants["bmech"]!.current.hp).toBe(17);
  });

  test("leg 2b: the GM answers 'no' → the attack resolves WITHOUT the +1", () => {
    // d20=10, no accuracy die, damage d6=4.
    const { room, gm, alice, gmid, aliceId } = setup("gmr-no", [10, 4, 99, 99, 99]);
    fireAttack(room, aliceId);
    const p = gm.last("encounter_prompt")!;

    room.handle(gmid, { type: "encounter_intent", intent: answered(p.prompt.intent, "no") });

    for (const s of [gm, alice]) {
      const toHit = toHitOf(s);
      expect(toHit.d20).toBe(10);
      expect(toHit.accuracy).toBe(0);
      expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
      expect(toHit.total).toBe(10);
    }
    expect(room.state.combatants["bmech"]!.current.hp).toBe(16);
  });

  test("a non-GM answer: the attacker's own player can self-answer the ruling (trusted table, decisions/0144)", () => {
    // Observed behavior, pinned so a change is noticed rather than asserted as desirable:
    // `isVerifiedAnswer` is false for alice (she does not control the "gm" decider and is not
    // GM), and `resolutionAttribution` falls back to her own slot — but she controls the
    // attacker, so the ordinary ownership gate admits the re-submit and the resolution reads
    // her recorded `yes`. Nothing binds a `gm_ruling` answer to a GM sender at the room layer;
    // per decisions/0144 (socially-trusted table) that is low priority.
    const { room, gm, alice, aliceId } = setup("gmr-player", [10, 4, 3, 99, 99, 99]);
    fireAttack(room, aliceId);
    const p = gm.last("encounter_prompt")!;

    room.handle(aliceId, { type: "encounter_intent", intent: answered(p.prompt.intent, "yes") });

    const toHit = toHitOf(alice);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(17);
  });
});
