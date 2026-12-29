/**
 * The event loop's contract (`events/loop.ts`, `decisions/0212` items 1, 3, 6, 7) and the staged
 * wiring: `fireTrigger` raises its family's event, and a resolution's fires land in the loop its
 * caller threads on `EffectsConfig.loop`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { fireTrigger, SEED_OVERLAY, staticHandlers, type LoadedOverlay } from "../effects";
import { diceInputSource, resolve } from "../resolve";
import { createEventLoop, type FamilyEvent, type KernelEvent } from "./loop";

const turnStart: FamilyEvent = { kind: "family", family: "start_turn", subject: "A" };
const noDice = () => scriptedDiceSource([]);
const family = (e: KernelEvent): string => (e.kind === "family" ? e.family : e.kind);

describe("raise: propose → replace → happen → trigger", () => {
  test("an event gets an id, lands in the log, and its trigger's return is raise's", () => {
    const loop = createEventLoop({ dice: noDice() });
    const order: string[] = [];
    const out = loop.raise(turnStart, { happen: () => order.push("happen"), trigger: (h) => (order.push("trigger"), h.id) });
    expect(out).toBe("e0");
    expect(order).toEqual(["happen", "trigger"]);
    expect(loop.log).toEqual([{ id: "e0", event: turnStart, cause: null }]);
  });

  test("a replacement rewrites the event before it happens; one returning null cancels it", () => {
    const loop = createEventLoop({ dice: noDice() });
    const toEnd = { id: "r1", replace: (e: KernelEvent): KernelEvent => (e.kind === "family" ? { ...e, family: "end_turn" } : e) };
    const seen: KernelEvent[] = [];
    loop.raise(turnStart, { replacements: [toEnd], trigger: (h) => seen.push(h.event) });
    expect(seen.map((e) => (e.kind === "family" ? e.family : e.kind))).toEqual(["end_turn"]);
    const cancelled = loop.raise(turnStart, { replacements: [{ id: "r2", replace: () => null }], happen: () => seen.push(turnStart), trigger: () => "fired" });
    expect(cancelled).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(loop.log).toHaveLength(1);
  });

  test("a consequence raised inside a trigger lands depth-first, caused by the event whose trigger raised it", () => {
    const loop = createEventLoop({ dice: noDice() });
    loop.raise(turnStart, {
      trigger: () => {
        loop.raise({ kind: "family", family: "status", subject: "A" }, { trigger: () => loop.raise({ kind: "family", family: "heat", subject: "A" }, { trigger: () => undefined }) });
        loop.raise({ kind: "family", family: "move", subject: "A" }, { trigger: () => undefined });
      },
    });
    expect(loop.log.map((h) => [h.id, family(h.event), h.cause])).toEqual([
      ["e0", "start_turn", null],
      ["e1", "status", { event: "e0" }],
      ["e2", "heat", { event: "e1" }],
      ["e3", "move", { event: "e0" }],
    ]);
    loop.raise(turnStart, { trigger: () => undefined });
    expect(loop.log[4]!.cause).toBeNull();
  });

  test("a trigger that throws still leaves the stack: once the throw is caught, a root raise has cause null", () => {
    const loop = createEventLoop({ dice: noDice() });
    expect(() => loop.raise(turnStart, { trigger: () => { throw new Error("halt"); } })).toThrow("halt");
    loop.raise(turnStart, { trigger: () => undefined });
    expect(loop.log.map((h) => h.cause)).toEqual([null, null]);
  });

  test("a replacement's follow-ups land right after the event it rewrote, before its triggers, caused by that event and the replacement", () => {
    const loop = createEventLoop({ dice: noDice() });
    const order: string[] = [];
    const flight: FamilyEvent = { kind: "family", family: "move", subject: "A" };
    const roll = { id: "barrel_roll", replace: (e: KernelEvent) => ({ event: e, then: [{ event: flight, stage: { happen: () => order.push("flight"), trigger: () => undefined } }] }) };
    loop.raise(turnStart, { replacements: [roll], happen: () => order.push("happen"), trigger: () => order.push("trigger") });
    expect(order).toEqual(["happen", "flight", "trigger"]);
    expect(loop.log.map((h) => [h.id, family(h.event), h.cause])).toEqual([
      ["e0", "start_turn", null],
      ["e1", "move", { event: "e0", listener: "barrel_roll" }],
    ]);
  });

  test("an explicit cause wins over the running event", () => {
    const loop = createEventLoop({ dice: noDice() });
    loop.raise(turnStart, { trigger: () => loop.raise(turnStart, { trigger: () => undefined }, { event: "elsewhere", listener: "l" }) });
    expect(loop.log[1]!.cause).toEqual({ event: "elsewhere", listener: "l" });
  });
});

describe("the action queue: new actions wait, first in first out", () => {
  test("queued actions come back in queue order, then the queue is empty", () => {
    const loop = createEventLoop({ dice: noDice() });
    const fa = (attacker: string) => ({ kind: "forced_attack" as const, request: { attacker, target: "T", weapon: "w" } });
    loop.queueAction(fa("X"));
    loop.queueAction(fa("Y"));
    expect(loop.nextAction()?.request.attacker).toBe("X");
    loop.queueAction(fa("Z"));
    expect([loop.nextAction()?.request.attacker, loop.nextAction()?.request.attacker, loop.nextAction()]).toEqual(["Y", "Z", undefined]);
  });
});

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(0, 0),
  };
}

describe("fireTrigger raises its family's event", () => {
  test("into the loop it is handed, carrying the payload, subject and actor; the result is unchanged", () => {
    const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: mech("A") })).state;
    const loop = createEventLoop({ dice: noDice() });
    const handler = { source: "A", effect: { kind: "triggered" as const, on: "start_turn" as const, effect: [{ op: "add_status" as const, status: "Marked", target: "self" as const }] } };
    const fire = { state, primaryTarget: "A", dice: noDice(), event: { family: "start_turn" as const } };
    const viaLoop = fireTrigger("start_turn", staticHandlers([handler]), { ...fire, loop });
    expect(viaLoop).toEqual(fireTrigger("start_turn", staticHandlers([handler]), fire));
    expect(loop.log).toEqual([{ id: "e0", event: { kind: "family", family: "start_turn", payload: { family: "start_turn" }, subject: "A" }, cause: null }]);
  });

  test("a resolution's fires land in the loop on EffectsConfig.loop: declared, then resolved", () => {
    const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const RIDER = { id: "loop_rider", effects: [{ kind: "triggered" as const, on: "attack" as const, effect: [] }] };
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [RIDER.id]: RIDER };
    let state: EncounterState = emptyEncounter("enc", "Arena");
    for (const c of [mech("A", { weapons: [GUN], pilotEffectIds: [RIDER.id] }), { ...mech("B"), pos: squareCell(2, 0) }]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    const loop = createEventLoop({ dice: scriptedDiceSource([10, 3]) });
    const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0 }, input: diceInputSource(loop.dice), effects: { overlay, loop } });
    expect(r.kind).toBe("resolved");
    expect(loop.log.map(({ event: e }) => (e.kind === "family" ? [e.family, e.payload?.family === "attack" ? e.payload.phase : undefined, e.subject, e.actor] : [e.kind]))).toEqual([
      ["attack", "declared", "B", "A"],
      ["attack_attempt"],
      ["roll"],
      ["attack_outcome"],
      ["roll"],
      ["damage_packet"],
      ["attack", "resolved", "B", "A"],
    ]);
  });
});
