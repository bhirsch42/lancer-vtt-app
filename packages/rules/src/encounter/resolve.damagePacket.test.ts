/**
 * The damage pipeline (`resolve/damagePacket.ts`, `event-engine-damage` D2): Exposed, Armor once per
 * packet, Resistance, Reduce, Immunity, then Overshield and HP, in RAW's order (Core p.67, p.77,
 * p.105). The three worked packets are the tracker's, D2; the rest pin each step's edges.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, OVERSHIELD_RESOURCE, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import type { DamageInstance, DamagePacketEvent } from "./events/damageEvents";
import { createEventLoop } from "./events/loop";
import { interpretEffect } from "./effects/interpret";
import { applyDamagePacket, dealDamagePacket } from "./resolve/damagePacket";

const ENERGY_RESIST: OverlayEntry = { id: "Test Energy Resistance", effects: [{ kind: "modifier", mod: { resistance: ["energy"] } }] };
const RESIST_ALL: OverlayEntry = { id: "Test Resist All", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
const KINETIC_IMMUNE: OverlayEntry = { id: "Test Kinetic Immunity", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage", types: ["kinetic"] }] } }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENERGY_RESIST.id]: ENERGY_RESIST, [RESIST_ALL.id]: RESIST_ALL, [KINETIC_IMMUNE.id]: KINETIC_IMMUNE };

function target(over: { armor?: number; statuses?: string[]; shield?: number; burn?: number; noHeat?: true } = {}): Combatant {
  return {
    id: "T",
    kind: "mech",
    name: "T",
    base: { maxHp: 20, ...(over.noHeat ? {} : { maxHeat: 6 }), armor: over.armor ?? 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...(over.burn !== undefined ? { burn: over.burn } : {}), ...(over.shield !== undefined ? { resources: { [OVERSHIELD_RESOURCE]: over.shield } } : {}) },
    statuses: (over.statuses ?? []).map((name) => ({ name, expiry: { kind: "until_removed" as const } })),
  };
}

function arena(t: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: t })).state;
}

function packet(instances: DamageInstance[], over: Partial<DamagePacketEvent> = {}): DamagePacketEvent {
  return { kind: "damage_packet", source: null, target: "T", instances, fromAttack: false, ap: false, ...over };
}

/** `T` after the packet lands, and each instance's final. */
function land(t: Combatant, p: DamagePacketEvent) {
  const s = arena(t);
  const r = applyDamagePacket({ packet: p, state: s, dice: scriptedDiceSource([]), overlay: OVERLAY });
  const after = applyResolved(s, r.steps).combatants["T"]!;
  return { hp: after.current.hp, shield: after.current.resources?.[OVERSHIELD_RESOURCE] ?? 0, finals: r.instances.map((i) => i.witness.final), result: r };
}

describe("D2's worked packets", () => {
  test("Core p.67's example: 5 energy on an Exposed, energy-resistant target with Armor 2 lands 4", () => {
    const out = land(target({ armor: 2, statuses: ["Exposed", ENERGY_RESIST.id] }), packet([{ dtype: "energy", amount: 5 }]));
    expect(out.result.instances[0]!.witness).toMatchObject({ preMitigation: 10, armor: 2, resisted: true, final: 4 });
    expect(out.hp).toBe(16);
  });

  test("Armor once per packet: 2 kinetic + 5 explosive on Armor 2 lands 0 + 5", () => {
    const out = land(target({ armor: 2 }), packet([{ dtype: "kinetic", amount: 2 }, { dtype: "explosive", amount: 5 }]));
    expect(out.finals).toEqual([0, 5]);
    expect(out.hp).toBe(15);
  });

  test("Overshield after everything: 10 kinetic, Armor 2, resistant, Reduce 3, Overshield 5 → the shield takes 1", () => {
    const out = land(target({ armor: 2, statuses: [RESIST_ALL.id], shield: 5 }), packet([{ dtype: "kinetic", amount: 10 }], { reduce: 3 }));
    expect(out.finals).toEqual([1]);
    expect({ hp: out.hp, shield: out.shield }).toEqual({ hp: 20, shield: 4 });
  });
});

describe("each step's edges", () => {
  test("Exposed doubles physical instances only: burn is not doubled", () => {
    const out = land(target({ statuses: ["Exposed"] }), packet([{ dtype: "kinetic", amount: 3 }, { dtype: "burn", amount: 2 }]));
    expect(out.result.instances.map((i) => i.witness.preMitigation)).toEqual([6, 2]);
  });

  test("Armor spills: a smaller first instance leaves the rest of the rating for the next", () => {
    const out = land(target({ armor: 4 }), packet([{ dtype: "kinetic", amount: 1 }, { dtype: "energy", amount: 5 }]));
    expect(out.finals).toEqual([0, 2]);
  });

  test("burn uses no Armor, so the next instance pays all of it", () => {
    const out = land(target({ armor: 2 }), packet([{ dtype: "burn", amount: 3 }, { dtype: "kinetic", amount: 3 }]));
    expect(out.finals).toEqual([3, 1]);
  });

  test("AP ignores Armor across the whole packet", () => {
    const out = land(target({ armor: 2 }), packet([{ dtype: "kinetic", amount: 3 }], { ap: true }));
    expect(out.finals).toEqual([3]);
  });

  test("Shredded zeroes Armor and denies Resistance", () => {
    const out = land(target({ armor: 2, statuses: ["Shredded", RESIST_ALL.id] }), packet([{ dtype: "kinetic", amount: 6 }]));
    expect(out.result.instances[0]!.witness).toMatchObject({ armor: 0, resisted: false, final: 6 });
  });

  test("Reduce spills across instances after Resistance", () => {
    const out = land(target(), packet([{ dtype: "kinetic", amount: 2 }, { dtype: "energy", amount: 4 }], { reduce: 3 }));
    expect(out.finals).toEqual([0, 3]);
  });

  test("Immunity lands a flagged witness and nothing else, and reports 0", () => {
    const out = land(target({ statuses: [KINETIC_IMMUNE.id], shield: 5 }), packet([{ dtype: "kinetic", amount: 6 }, { dtype: "energy", amount: 2 }]));
    expect(out.result.instances[0]).toEqual({ witness: expect.objectContaining({ immune: true, target: "T" }), landing: [] });
    expect({ hp: out.hp, shield: out.shield }).toEqual({ hp: 20, shield: 3 });
    expect(out.result.report).toEqual({ id: "T", final: 2, dtype: "kinetic" });
  });

  test("irreducible damage skips Armor, Resistance and Immunity, and the shield still takes it first", () => {
    const out = land(target({ armor: 2, statuses: [RESIST_ALL.id, KINETIC_IMMUNE.id], shield: 5 }), packet([{ dtype: "kinetic", amount: 6 }], { irreducible: true }));
    expect(out.finals).toEqual([6]);
    expect({ hp: out.hp, shield: out.shield }).toEqual({ hp: 19, shield: 0 });
  });

  test("the shield drains across instances, and HP takes what passes it", () => {
    const out = land(target({ shield: 5 }), packet([{ dtype: "kinetic", amount: 3 }, { dtype: "explosive", amount: 4 }]));
    expect({ hp: out.hp, shield: out.shield }).toEqual({ hp: 18, shield: 0 });
  });

  test("heat goes to the heat track, never the shield, and is not Exposed-doubled", () => {
    const out = land(target({ shield: 5, statuses: ["Exposed"] }), packet([{ dtype: "heat", amount: 3 }]));
    const after = applyResolved(arena(target({ shield: 5, statuses: ["Exposed"] })), out.result.steps).combatants["T"]!;
    expect({ heat: after.current.heat, shield: out.shield, hp: out.hp }).toEqual({ heat: 3, shield: 5, hp: 20 });
  });

  test("burn lands and marks", () => {
    const s = arena(target({ burn: 1 }));
    const r = applyDamagePacket({ packet: packet([{ dtype: "burn", amount: 2 }]), state: s, dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(applyResolved(s, r.steps).combatants["T"]!.current).toMatchObject({ hp: 18, burn: 3 });
  });

  test("the witness keeps its dice and bonus", () => {
    const out = land(target(), packet([{ dtype: "kinetic", amount: 9, dice: [4, 5], sides: 6 }]));
    expect(out.result.instances[0]!.witness).toEqual({ op: "damage", dtype: "kinetic", dice: [4, 5], sides: 6, bonus: 0, preMitigation: 9, ap: false, armor: 0, resisted: false, final: 9, crit: false, target: "T" });
  });
});

describe("dealDamagePacket", () => {
  test("raises the packet into the loop, which logs it with its cause", () => {
    const s = arena(target());
    const loop = createEventLoop({ dice: scriptedDiceSource([]) });
    const r = dealDamagePacket({ packet: packet([{ dtype: "kinetic", amount: 4 }]), state: s, dice: loop.dice, overlay: OVERLAY, loop });
    expect(r.report).toEqual({ id: "T", final: 4, dtype: "kinetic" });
    expect(loop.log.map((h) => h.event.kind)).toEqual(["damage_packet"]);
  });

  test("with no loop, lands the same steps", () => {
    const s = arena(target({ armor: 1 }));
    const p = packet([{ dtype: "kinetic", amount: 4 }]);
    const direct = applyDamagePacket({ packet: p, state: s, dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(dealDamagePacket({ packet: p, state: s, dice: scriptedDiceSource([]), overlay: OVERLAY, loop: undefined }).steps).toEqual(direct.steps);
  });
});

describe("the extra_damage rider lands through the packet's core (2.4)", () => {
  test("a heat rider goes to the heat track, not HP (BC-073)", () => {
    const s = arena(target({ shield: 5 }));
    const withA = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...target(), id: "A", name: "A", base: { ...target().base, allegiance: "pc" } } })).state;
    const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "heat", target: "target" }], { state: withA, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
    const after = applyResolved(withA, r.steps).combatants["T"]!;
    expect({ heat: after.current.heat, hp: after.current.hp, shield: after.current.resources?.[OVERSHIELD_RESOURCE] }).toEqual({ heat: 3, hp: 20, shield: 5 });
  });
});
