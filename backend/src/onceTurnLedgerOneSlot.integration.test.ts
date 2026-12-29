/**
 * **One granted action, one once-per-turn slot** — `projects/once-per-turn-wall-bare-composite-slots.md`.
 * RAW (Core p.61): "The same action cannot be taken more than once per turn." `request_activate`
 * accepts a granted action's bare entry id (`synth_item`) as well as its composite affordance key
 * (`synth_item:0`); both name the SAME action, so both must stamp, and both must read, the same
 * `actionUses` key. Proven at the referee boundary through the real `EncounterRoom.handle`,
 * because the write happens in the economy sibling fold and the observable is room state after
 * apply.
 *
 * Both fold arms are exercised: the costed branch (a Quick granted action, `spend_action` with an
 * `actionId` from `actionIdForIntent`) and the free branch (a 0-point granted action,
 * `spend_action { points: 0 }`). Neither synthetic record carries a `cap` or a Recharge tag, so
 * the once-per-turn wall is the only thing that can refuse the second fire. Each clause emits a
 * non-idempotent `add_resource` delta so a legal repeat can never short-circuit as a zero-step
 * no-op and pass for the wall.
 *
 * Every refusal pairs with an acceptance from the same fixture: the first fire of each order, and
 * the fresh turn after it.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, grantedAffordance, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections() {
    return this.received.filter((m) => m.type === "encounter_command_rejected");
  }
}

const QUICK_ID = "synth_quick_item";
const FREE_ID = "synth_free_item";
const PROTOCOL_ID = "synth_protocol_item";
const counter = (id: string) => `${id}_fired`;
const entry = (id: string, activation: "quick" | "free" | "protocol"): OverlayEntry => ({
  id,
  effects: [{ kind: "action", activation, effect: [{ op: "add_resource", key: counter(id), delta: 1, target: "self" }] }],
});
const overlay = { ...SEED_OVERLAY, [QUICK_ID]: entry(QUICK_ID, "quick"), [FREE_ID]: entry(FREE_ID, "free"), [PROTOCOL_ID]: entry(PROTOCOL_ID, "protocol") };

function carrier(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      affordances: [grantedAffordance(QUICK_ID, 0), grantedAffordance(FREE_ID, 0), grantedAffordance(PROTOCOL_ID, 0)],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** An NPC on the other side, so turns alternate and a round can end. */
function foe(): Combatant {
  return { id: "foe", kind: "npc", name: "foe", base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, allegiance: "npc" }, current: { hp: 10, heat: 0 }, statuses: [] };
}

function seed() {
  const room = new EncounterRoom({ encounterId: `one-slot-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc", "enc"), dice: scriptedDiceSource([]), overlay });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  for (const combatant of [carrier("atk"), foe()]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  }
  const command = (c: Record<string, unknown>) => room.handle(gmid, { type: "encounter_command", seq: 1, command: { actorId: gmid, ...c } as never });
  const startTurn = () => command({ type: "activate_unit", combatantId: "atk" });
  // The carrier's next turn: the foe takes its turn, the round ends, the carrier activates again.
  const nextTurn = () => {
    command({ type: "end_turn", combatantId: "atk" });
    command({ type: "activate_unit", combatantId: "foe" });
    command({ type: "end_turn", combatantId: "foe" });
    command({ type: "end_round" });
    startTurn();
  };
  const activate = (action: string) => room.handle(gmid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action } });
  return { room, gm, startTurn, nextTurn, activate };
}

function budget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}
const fired = (room: EncounterRoom, id: string) => room.state.combatants["atk"]!.current.resources?.[counter(id)] ?? 0;

describe("the once-per-turn wall gives a bare and a composite fire of one granted action ONE slot", () => {
  const orders = [
    { name: "bare, then composite", first: (id: string) => id, second: (id: string) => `${id}:0` },
    { name: "composite, then bare", first: (id: string) => `${id}:0`, second: (id: string) => id },
  ];
  const arms = [
    { arm: "costed (Quick)", id: QUICK_ID, points: 1 },
    { arm: "free", id: FREE_ID, points: 0 },
  ];

  for (const { arm, id, points } of arms) {
    for (const { name, first, second } of orders) {
      test(`${arm} granted action, ${name}: the first fire lands, the second is refused, the next turn lands again`, () => {
        const { room, gm, startTurn, nextTurn, activate } = seed();
        startTurn();

        activate(first(id));
        expect(gm.rejections()).toHaveLength(0);
        expect(fired(room, id)).toBe(1);
        expect(budget(room.state).actions).toBe(2 - points);
        expect(budget(room.state).actionUses).toEqual({ [`${id}:0`]: 1 });

        activate(second(id));
        const rejections = gm.rejections();
        expect(rejections).toHaveLength(1);
        expect(rejections[0]!.type === "encounter_command_rejected" && rejections[0]!.reason).toContain("already used this action this turn");
        expect(fired(room, id)).toBe(1);
        expect(budget(room.state).actions).toBe(2 - points);
        expect(budget(room.state).actionUses).toEqual({ [`${id}:0`]: 1 });

        nextTurn();
        activate(second(id));
        expect(gm.rejections()).toHaveLength(1);
        expect(fired(room, id)).toBe(2);
        expect(budget(room.state).actionUses).toEqual({ [`${id}:0`]: 1 });
      });
    }
  }

  test("a Protocol fired bare then composite touches actionUses on neither fire, and bills ONE protocolUses slot", () => {
    const { room, gm, startTurn, activate } = seed();
    startTurn();

    activate(PROTOCOL_ID);
    expect(gm.rejections()).toHaveLength(0);
    expect(fired(room, PROTOCOL_ID)).toBe(1);
    expect(budget(room.state).actionUses ?? {}).toEqual({});
    expect(budget(room.state).protocolUses).toEqual({ [`${PROTOCOL_ID}:0`]: 1 });

    // RAW Core p.62: once per turn, and the composite is the same Protocol.
    activate(`${PROTOCOL_ID}:0`);
    expect(gm.rejections()).toHaveLength(1);
    expect(fired(room, PROTOCOL_ID)).toBe(1);
    expect(budget(room.state).actionUses ?? {}).toEqual({});
  });
});
