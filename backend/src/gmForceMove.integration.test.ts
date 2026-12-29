/**
 * **The GM override's move** (`decisions/0209`, `gm-override-mode` 2.4) through the real room: a
 * `gm_force` of `request_move` walks the unit past every move rule as a `walk_token`, inside the
 * same checkpoint gather and post-move chain a gameplay move runs.
 *
 * Off its turn it moves and spends nothing; on its turn past its Speed it arrives and the budget
 * floors at 0; Immobilized doesn't stop it; a hostile watcher's Overwatch is still offered and the
 * move waits on it; structure stays (an occupied destination, no route).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Cell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnMine } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterIntent, type EncounterServerMessage, type RequestMove } from "@lancer-vtt/shared";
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

const RIFLE = { id: "mw_watcher_plain", name: "Watcher Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 };

function mech(id: string, at: Cell, extra: Partial<Combatant> & { allegiance?: "pc" | "npc"; armed?: boolean } = {}): Combatant {
  const { allegiance = "pc", armed = false, ...rest } = extra;
  return {
    id,
    kind: "mech",
    name: id,
    pos: at,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10, allegiance, ...(armed ? { weapons: [RIFLE] } : {}) },
    current: { hp: 20, heat: 0 },
    statuses: [],
    ...rest,
  };
}

function room(...units: Combatant[]) {
  const r = new EncounterRoom({ encounterId: "move", initial: emptyEncounter("move", "move", "2d-square"), dice: scriptedDiceSource([50, 50]), overlay: SEED_OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  for (const c of units) r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  const send = (intent: EncounterIntent) => r.handle(gmId, { type: "encounter_intent", intent });
  const move = (id: string, to: Cell): RequestMove => ({ type: "request_move", combatantId: id, to });
  const force = (m: RequestMove) => send({ type: "gm_force", intent: m });
  const activate = (id: string) => r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: id } });
  const walks = () => r.retainedLog().filter((e) => e.kind === "walk_token");
  return { r, gm, send, move, force, activate, walks };
}

describe("gm_force of request_move — a walk past every move rule", () => {
  test("off its turn: the gameplay move is refused; forced, it walks 7 spaces (past its Speed 4) and the acting unit's budget is untouched", () => {
    const { r, gm, send, move, force, activate, walks } = room(mech("m", squareCell(0, 0)), mech("acting", squareCell(9, 9)));
    activate("acting");
    const turn = r.state.activation.turn;
    send(move("m", squareCell(0, 3)));
    expect(gm.last("encounter_command_rejected")?.reason).toContain("cannot move while it is acting's turn");
    force(move("m", squareCell(0, 7)));
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 7));
    expect(walks()).toHaveLength(1);
    expect(r.state.activation.turn).toEqual(turn);
  });

  test("on its own turn past its Speed: it arrives and the move budget floors at 0", () => {
    const { r, force, activate } = room(mech("m", squareCell(0, 0)));
    activate("m");
    force({ type: "request_move", combatantId: "m", to: squareCell(0, 7) });
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 7));
    const turn = r.state.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.move : -1).toBe(0);
  });

  test("Immobilized: refused on its own turn; forced, it moves", () => {
    const { r, gm, send, move, force, activate } = room(mech("m", squareCell(0, 0), { statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] }));
    activate("m");
    send(move("m", squareCell(0, 2)));
    expect(gm.last("encounter_command_rejected")?.reason).toContain("cannot voluntarily move");
    force(move("m", squareCell(0, 2)));
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 2));
  });

  test("a hostile watcher's Overwatch is still offered off the mover's turn: the forced move waits on it, and the declined answer walks it", () => {
    const { r, gm, send, force, move, walks, activate } = room(
      mech("m", squareCell(0, 0)),
      mech("watcher", squareCell(1, 0), { allegiance: "npc", armed: true }),
      mech("acting", squareCell(9, 9)),
    );
    activate("acting");
    force(move("m", squareCell(0, 5)));
    const prompt = gm.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe("move_checkpoint:overwatch:watcher");
    expect(prompt.intent.type).toBe("gm_force");
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 0));
    const echoed = prompt.intent;
    if (echoed.type !== "gm_force" || echoed.intent.type !== "request_move") throw new Error("echo is not a forced move");
    send({ type: "gm_force", intent: { ...echoed.intent, choices: { [prompt.promptId]: "decline" } } });
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 5));
    expect(walks()).toHaveLength(1);
  });

  test("the post-move chain runs: a forced walk that ends beside an armed mine sets it off", () => {
    const mine = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 3, damageType: "kinetic" }));
    const { r, force, move, activate } = room(mech("m", squareCell(0, 0)), { ...mine, pos: squareCell(0, 2) }, mech("acting", squareCell(9, 9)));
    activate("acting");
    force(move("m", squareCell(0, 3)));
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 3));
    expect(r.state.combatants.mine1).toBeUndefined();
    expect(r.state.combatants.m!.current.hp).toBe(17);
  });

  test("structure stays: an occupied destination and an unplaced mover are refused", () => {
    const unplaced: Combatant = { ...mech("ghost", squareCell(0, 0)), pos: null };
    const { r, gm, force, move } = room(mech("m", squareCell(0, 0)), mech("block", squareCell(0, 3)), unplaced);
    force(move("m", squareCell(0, 3)));
    expect(gm.last("encounter_command_rejected")?.reason).toContain("cannot stop");
    expect(r.state.combatants.m!.pos).toEqual(squareCell(0, 0));
    force(move("ghost", squareCell(5, 5)));
    expect(gm.last("encounter_command_rejected")?.reason).toContain("not on the map");
  });
});
