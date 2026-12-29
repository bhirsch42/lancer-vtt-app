/**
 * **The GM override wrapper** (`gm_force`, `decisions/0209`) through the real room. The worked case
 * is the NPC Sniper's spent Loading rifle: the gameplay `request_attack` is refused, the forced one
 * fires on or off the Sniper's turn and with no actions left, its Loading stays spent, a reaction
 * to it (the defender's Brace) still fires, and the result is marked `forced` on the logged command
 * and on `ResolutionAbout`. A player can't send one, including by wrapping its answer to a gameplay
 * prompt.
 */
import { describe, expect, test } from "bun:test";
import { activeAttack, emptyEncounter, loadedResourceKey, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage, type RequestAttack } from "@lancer-vtt/shared";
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

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

const RIFLE: WeaponProfile = {
  id: "w_antimateriel",
  instanceId: "0:0",
  name: "Anti-Materiel Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  range: [{ kind: "range", val: 20 }],
};

function mech(args: { id: string; x: number; allegiance: "pc" | "npc"; slot?: string; weapons?: WeaponProfile[]; resources?: Record<string, number> }): Combatant {
  const { id, x, allegiance, slot, weapons = [], resources } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 10, saveTarget: 11, allegiance, weapons },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
    ...(slot !== undefined ? { controllerSlotId: slot } : {}),
  };
}

/** A GM-run Sniper whose Loading rifle is spent, bob's mech in its sights, and alice's mech beside it. */
function arena(dice: number[], rifle: WeaponProfile = RIFLE) {
  const room = new EncounterRoom({ encounterId: "gmf", initial: emptyEncounter("gmf", "gmf", "2d-square"), dice: scriptedDiceSource(dice), roleOf });
  const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  room.join(gm, "gm");
  room.join(alice, "alice");
  room.join(bob, "bob");
  const units = [
    mech({ id: "sniper", x: 0, allegiance: "npc", weapons: [rifle], resources: { [loadedResourceKey("0:0")]: 0 } }),
    mech({ id: "bmech", x: 3, allegiance: "pc", slot: "bob" }),
    mech({ id: "amech", x: 6, allegiance: "pc", slot: "alice", weapons: [{ ...RIFLE, id: "w_rifle", loading: false }] }),
  ];
  for (const c of units) room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: c } });
  return { room, gm, alice, bob };
}

const shot = (extra: Partial<RequestAttack> = {}): RequestAttack => ({ type: "request_attack", attacker: "sniper", target: { kind: "unit", id: "bmech" }, weapon: "0:0", accuracy: 0, ...extra });
const forced = (extra: Partial<RequestAttack> = {}): EncounterIntent => ({ type: "gm_force", intent: shot(extra) });
const declineBrace = { "brace:bmech": "decline" };
const resolutions = (room: EncounterRoom) => room.retainedLog().filter((e) => e.tier === "resolution");
const loaded = (room: EncounterRoom) => room.state.combatants["sniper"]!.current.resources?.[loadedResourceKey("0:0")];
const hp = (room: EncounterRoom, id: string) => room.state.combatants[id]!.current.hp;
const activate = (room: EncounterRoom, id: string) => room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: id } });
/** The PC side goes first: alice's mech takes and ends its turn, then the Sniper's turn opens. */
function sniperTurn(room: EncounterRoom): void {
  activate(room, "amech");
  room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: "amech" } });
  activate(room, "sniper");
  const turn = room.state.activation.turn;
  if (turn.phase !== "acting" || turn.actor !== "sniper") throw new Error(`the Sniper's turn did not open: ${JSON.stringify(turn)}`);
}

describe("gm_force — the Sniper fires its spent Loading rifle", () => {
  test("the gameplay attack is refused for Loading; the same shot forced lands, marked forced, Loading still spent", () => {
    const { room, gm } = arena([15, 4]);
    sniperTurn(room);
    room.handle("gm", { type: "encounter_intent", intent: shot({ choices: declineBrace }) });
    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toMatch(/load/i);
    expect(resolutions(room)).toHaveLength(0);
    expect(hp(room, "bmech")).toBe(20);

    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    const logged = resolutions(room);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.forced).toBe(true);
    expect(gm.last("encounter_change")!.resolution!.about!.forced).toBe(true);
    expect(hp(room, "bmech")).toBe(16);
    expect(loaded(room)).toBe(0);
  });

  test("on its own turn it spends the action and stamps the ledger, opens no attack lock, and keeps firing at 0 actions", () => {
    const { room } = arena([15, 1, 15, 1, 15, 1]);
    sniperTurn(room);
    const budget = () => room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget : undefined;
    expect(budget()!.actions).toBe(2);
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    expect(budget()!.actions).toBe(1);
    expect(budget()!.actionUses?.["skirmish"]).toBe(1);
    expect(activeAttack(room.state.activation)).toBeNull();
    // A second Skirmish the ledger would refuse, then a third with no actions left: both land.
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    expect(resolutions(room)).toHaveLength(3);
    expect(budget()!.actions).toBe(0);
    expect(hp(room, "bmech")).toBe(17);
  });

  test("a Superheavy rifle is priced as the Barrage it would take: a forced shot on its own turn spends the Full action and stamps barrage", () => {
    const { room } = arena([15, 4], { ...RIFLE, mount: "Superheavy" });
    sniperTurn(room);
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    expect(resolutions(room)).toHaveLength(1);
    const turn = room.state.activation.turn;
    expect(turn.phase === "acting" ? [turn.budget.actions, turn.budget.actionUses?.["barrage"], turn.budget.actionUses?.["skirmish"]] : turn.phase).toEqual([0, 1, undefined]);
  });

  test("off its turn it fires and spends nothing of the acting unit's budget", () => {
    const { room, gm } = arena([15, 4]);
    activate(room, "amech");
    const before = room.state.activation.turn;
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(resolutions(room)).toHaveLength(1);
    expect(hp(room, "bmech")).toBe(16);
    expect(room.state.activation.turn).toEqual(before);
  });

  test("a forced action never starts a READY unit's turn, even with the browser's startTurn: nothing is spent", () => {
    const { room } = arena([15, 4]);
    activate(room, "amech");
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: "amech" } });
    const before = room.state.activation;
    expect(before.turn.phase).toBe("idle");
    room.handle("gm", { type: "encounter_intent", intent: { ...forced({ choices: declineBrace }), startTurn: true } });
    expect(resolutions(room)[0]!.forced).toBe(true);
    expect(room.state.activation).toEqual(before);
  });

  test("one undo takes the forced shot back", () => {
    const { room } = arena([15, 4]);
    sniperTurn(room);
    const before = room.state;
    room.handle("gm", { type: "encounter_intent", intent: forced({ choices: declineBrace }) });
    expect(hp(room, "bmech")).toBe(16);
    room.handle("gm", { type: "encounter_undo" });
    expect(hp(room, "bmech")).toBe(20);
    expect(loaded(room)).toBe(0);
    expect(room.state.activation).toEqual(before.activation);
  });

  test("a reaction to the forced shot still fires: bob's Brace prompt echoes the wrapper and his answer lands forced", () => {
    const { room, bob } = arena([15, 4, 99, 99]);
    sniperTurn(room);
    room.handle("gm", { type: "encounter_intent", intent: forced() });
    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe("brace:bmech");
    expect(prompt.intent.type).toBe("gm_force");
    expect(resolutions(room)).toHaveLength(0);
    const echoed = prompt.intent;
    if (echoed.type !== "gm_force" || echoed.intent.type !== "request_attack") throw new Error("echo is not a forced attack");
    room.handle("bob", { type: "encounter_intent", intent: { type: "gm_force", intent: { ...echoed.intent, choices: { "brace:bmech": "brace" } } } });
    expect(bob.last("encounter_command_rejected")).toBeUndefined();
    const logged = resolutions(room);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.forced).toBe(true);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(hp(room, "bmech")).toBe(18);
  });
});

describe("gm_force — what it still refuses", () => {
  test("lock bookkeeping and the identity verbs aren't forceable; a forced reaction is refused", () => {
    const { room, gm } = arena([]);
    room.handle("gm", { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "end_attack", attacker: "sniper" } } });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("end_attack can't be forced yet");
    room.handle("gm", { type: "encounter_intent", intent: forced({ reaction: true }) });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("not a reaction");
    expect(resolutions(room)).toHaveLength(0);
  });

  test("structure stays: a weapon the attacker doesn't carry, or a target that isn't there, resolves nothing", () => {
    const { room, gm } = arena([]);
    room.handle("gm", { type: "encounter_intent", intent: forced({ weapon: "w_borrowed" }) });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("carries no weapon");
    room.handle("gm", { type: "encounter_intent", intent: forced({ target: { kind: "unit", id: "ghost" } }) });
    expect(gm.last("encounter_command_rejected")?.reason).toContain(`no combatant "ghost"`);
    expect(resolutions(room)).toHaveLength(0);
  });
});

describe("gm_force — a player can't reach it", () => {
  test("a player's gm_force is denied with no state change; the GM's identical frame lands", () => {
    const { room, alice, gm } = arena([15, 4]);
    activate(room, "amech");
    const alicesShot: EncounterIntent = { type: "gm_force", intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "0:0", accuracy: 0, choices: declineBrace } };
    const before = room.state;
    room.handle("alice", { type: "encounter_intent", intent: alicesShot });
    expect(alice.last("encounter_command_rejected")).toMatchObject({ category: "permission" });
    expect(room.state).toBe(before);
    room.handle("gm", { type: "encounter_intent", intent: alicesShot });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(resolutions(room)).toHaveLength(1);
  });

  test("a player can't alter a forced attack through its pending prompt; its unwrapped answer still resolves forced", () => {
    const { room, bob } = arena([15, 4, 99, 99]);
    sniperTurn(room);
    room.handle("gm", { type: "encounter_intent", intent: forced() });
    const echoed = bob.last("encounter_prompt")!.prompt.intent;
    if (echoed.type !== "gm_force" || echoed.intent.type !== "request_attack") throw new Error("echo is not a forced attack");
    const answer: RequestAttack = { ...echoed.intent, choices: { "brace:bmech": "brace" } };
    // The same answer re-aimed at alice's mech: a different payload than the one parked.
    room.handle("bob", { type: "encounter_intent", intent: { type: "gm_force", intent: { ...answer, target: { kind: "unit", id: "amech" } } } });
    expect(bob.last("encounter_command_rejected")).toMatchObject({ category: "permission", reason: "gm_force denied (GM only)" });
    expect(resolutions(room)).toHaveLength(0);
    // The parked answer, sent unwrapped: the forced bit comes from the parked request.
    room.handle("bob", { type: "encounter_intent", intent: answer });
    expect(resolutions(room)).toHaveLength(1);
    expect(resolutions(room)[0]!.forced).toBe(true);
    expect(hp(room, "amech")).toBe(20);
  });

  test("wrapping an answer to a GAMEPLAY prompt in gm_force is denied; the plain answer lands", () => {
    const { room, alice, bob } = arena([15, 4, 99, 99]);
    activate(room, "amech");
    const attack: RequestAttack = { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "0:0", accuracy: 0 };
    room.handle("alice", { type: "encounter_intent", intent: attack });
    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe("brace:bmech");
    expect(prompt.intent.type).toBe("request_attack");
    const answer = { ...(prompt.intent as RequestAttack), choices: { "brace:bmech": "brace" } };
    room.handle("bob", { type: "encounter_intent", intent: { type: "gm_force", intent: answer } });
    expect(bob.last("encounter_command_rejected")).toMatchObject({ category: "permission", reason: "gm_force denied (GM only)" });
    expect(resolutions(room)).toHaveLength(0);
    room.handle("bob", { type: "encounter_intent", intent: answer });
    expect(resolutions(room)).toHaveLength(1);
    expect(resolutions(room)[0]!.forced).toBeUndefined();
    void alice;
  });
});
