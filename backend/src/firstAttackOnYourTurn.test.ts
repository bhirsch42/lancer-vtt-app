/**
 * "On your turn" and "the first … attack" for the fielded first-attack talents, driven through a
 * real `EncounterRoom` with the shipped sidecar entries: Duelist 1 (Little Red Bus) and Exemplar 1
 * (Armiger).
 *
 * - Duelist 1 (Core p.92): "Gain +1 Accuracy on the first melee attack you make with a Main Melee
 *   weapon on your turn."
 * - Exemplar 1: "The first time on your turn that you attack a hostile character within Range 3,
 *   hit or miss, you may give them the Exemplar's Mark as a free action."
 *
 * An Overwatch taken on the NPC's turn is not "on your turn", so it gets neither the Accuracy nor
 * the mark (the PC content sweep saw both land). And "first" counts only the attacks the clause
 * matches (the sweep's default reading, pending developer review): a shotgun blast doesn't use up
 * Duelist's blade bonus, and an HMG shot at range 6 doesn't use up the Exemplar's mark.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import { parseOverlayEntry, SEED_OVERLAY, slugifyEntityId, type LoadedOverlay, type OverlayEntry } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

function shipped(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slugifyEntityId(id)}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, "t_duelist:1": shipped("t_duelist:1"), "t_exemplar:1": shipped("t_exemplar:1") };

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
const kinetic = { count: 1, sides: 6, bonus: 0, type: "kinetic" } as const;
const weapon = (w: Pick<WeaponProfile, "id" | "name" | "type" | "mount" | "range">): WeaponProfile => ({ ...w, damage: kinetic, ap: false, overkill: false, reliable: 0 });

/** Little Red Bus's Charged Blade and a Main CQB shotgun; Armiger's Tactical Melee Weapon and HMG. */
const BLADE = weapon({ id: "charged_blade", name: "Charged Blade", type: "Melee", mount: "Main", range: [{ kind: "threat", val: 1 }] });
const SHOTGUN = weapon({ id: "shotgun", name: "Shotgun", type: "CQB", mount: "Main", range: [{ kind: "range", val: 4 }, { kind: "threat", val: 3 }] });
const TMW = weapon({ id: "tactical_melee_weapon", name: "Tactical Melee Weapon", type: "Melee", mount: "Main", range: [{ kind: "threat", val: 1 }] });
const HMG = weapon({ id: "hmg", name: "Heavy Machine Gun", type: "Cannon", mount: "Heavy", range: [{ kind: "range", val: 8 }, { kind: "threat", val: 3 }] });

function unit(args: { id: string; side: "pc" | "npc"; pos: Cell; weapons?: WeaponProfile[]; pilotEffectIds?: string[]; extraActivations?: number }): Combatant {
  return {
    id: args.id,
    kind: "mech",
    name: args.id,
    pos: args.pos,
    base: {
      maxHp: 40,
      maxHeat: 8,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: args.side,
      weapons: args.weapons ?? [],
      // Two plain attacks in one turn (the fixture's skirmish is otherwise once a turn).
      actionAllowances: { skirmish: 2 },
      ...(args.pilotEffectIds ? { pilotEffectIds: args.pilotEffectIds } : {}),
      ...(args.extraActivations ? { extraActivations: args.extraActivations } : {}),
    },
    current: { hp: 40, heat: 0 },
    statuses: [],
  };
}

function table(pc: Combatant, npcs: Combatant[]) {
  // Every d20 is 15 (hits Evasion 8), every other die 3.
  const dice = { roll: (sides: number) => (sides === 20 ? 15 : 3) };
  const room = new EncounterRoom({ encounterId: "fa", initial: emptyEncounter("fa", "fa", "2d-square"), dice, overlay: OVERLAY });
  const gm = room.join(new FakeSocket(), "gm");
  const cmd = (command: Record<string, unknown>) => room.handle(gm, { type: "encounter_command", seq: 1, command: { actorId: gm, ...command } as never });
  for (const c of [pc, ...npcs]) cmd({ type: "add_combatant", combatant: c });
  const attack = (args: { attacker: string; target: string; weapon: string; reaction?: boolean; optIn?: boolean }) => {
    const before = room.retainedLog().length;
    room.handle(gm, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: args.attacker,
        target: { kind: "unit", id: args.target },
        weapon: args.weapon,
        accuracy: 0,
        ...(args.reaction ? { reaction: true } : {}),
        choices: { [`brace:${args.target}`]: "decline", ...(args.optIn ? { "optIn:exemplar_mark": "true" } : {}) },
      },
    });
    const entry = room.retainedLog().slice(before).find((e) => e.tier === "resolution" && e.steps.some((s) => s.op === "to_hit"));
    if (!entry) throw new Error(`${args.attacker}'s attack with ${args.weapon} did not resolve`);
    return entry.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
  };
  const hasMark = (id: string) => room.state.combatants[id]!.statuses.some((s) => s.name === "Exemplar's Mark");
  return { room, cmd, attack, hasMark };
}

/** The PC takes its turn without attacking, then the NPC's turn starts. */
function npcTurn(t: ReturnType<typeof table>, pc: string, npc: string): void {
  t.cmd({ type: "activate_unit", combatantId: pc });
  t.cmd({ type: "end_turn", combatantId: pc });
  t.cmd({ type: "activate_unit", combatantId: npc });
  expect(t.room.state.activation.turn).toMatchObject({ phase: "acting", actor: npc });
}

describe("Duelist 1 — only on your turn", () => {
  test("an Overwatch with the Charged Blade on the NPC's turn gets no +1 Accuracy", () => {
    const t = table(unit({ id: "lrb", side: "pc", pos: sq(5, 5), weapons: [BLADE], pilotEffectIds: ["t_duelist:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    npcTurn(t, "lrb", "npc");
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id, reaction: true }).statusAccuracy?.attacker ?? 0).toBe(0);
  });

  test("control: the same blade on Little Red Bus's own turn gets the +1", () => {
    const t = table(unit({ id: "lrb", side: "pc", pos: sq(5, 5), weapons: [BLADE], pilotEffectIds: ["t_duelist:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker).toBe(1);
  });
});

describe("Exemplar 1 — only on your turn", () => {
  test("an Overwatch with the Tactical Melee Weapon on the NPC's turn places no mark", () => {
    const t = table(unit({ id: "armiger", side: "pc", pos: sq(5, 5), weapons: [TMW], pilotEffectIds: ["t_exemplar:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    npcTurn(t, "armiger", "npc");
    t.attack({ attacker: "armiger", target: "npc", weapon: TMW.id, reaction: true, optIn: true });
    expect(t.hasMark("npc")).toBe(false);
  });

  test("control: the same attack on Armiger's own turn places the mark", () => {
    const t = table(unit({ id: "armiger", side: "pc", pos: sq(5, 5), weapons: [TMW], pilotEffectIds: ["t_exemplar:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    t.cmd({ type: "activate_unit", combatantId: "armiger" });
    t.attack({ attacker: "armiger", target: "npc", weapon: TMW.id, optIn: true });
    expect(t.hasMark("npc")).toBe(true);
  });
});

describe("Duelist 1 — the first Main Melee attack, not the first attack", () => {
  test("Shotgun then Charged Blade: the blade gets +1; next turn, blade then blade: +1 then nothing", () => {
    const t = table(unit({ id: "lrb", side: "pc", pos: sq(5, 5), weapons: [SHOTGUN, BLADE], pilotEffectIds: ["t_duelist:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: SHOTGUN.id }).statusAccuracy?.attacker ?? 0).toBe(0);
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker).toBe(1);

    t.cmd({ type: "end_turn", combatantId: "lrb" });
    t.cmd({ type: "activate_unit", combatantId: "npc" });
    t.cmd({ type: "end_turn", combatantId: "npc" });
    t.cmd({ type: "end_round" });
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker).toBe(1);
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker ?? 0).toBe(0);
  });
});

describe("the once-per-turn ledger refills at the start of each of the carrier's own turns", () => {
  test("a unit with two turns in one round gets Duelist's +1 on each, with no round boundary between", () => {
    const t = table(unit({ id: "lrb", side: "pc", pos: sq(5, 5), weapons: [BLADE], pilotEffectIds: ["t_duelist:1"], extraActivations: 1 }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker).toBe(1);
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    t.cmd({ type: "activate_unit", combatantId: "npc" });
    t.cmd({ type: "end_turn", combatantId: "npc" });
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.room.state.activation.round).toBe(1);
    expect(t.room.state.activation.turn).toMatchObject({ phase: "acting", actor: "lrb" });
    expect(t.attack({ attacker: "lrb", target: "npc", weapon: BLADE.id }).statusAccuracy?.attacker).toBe(1);
  });
});

describe("Exemplar 1 — the first attack on a hostile within Range 3, not the first attack", () => {
  test("HMG at range 6, then the Tactical Melee Weapon adjacent: the adjacent target is marked", () => {
    const t = table(unit({ id: "armiger", side: "pc", pos: sq(5, 5), weapons: [HMG, TMW], pilotEffectIds: ["t_exemplar:1"] }), [
      unit({ id: "near", side: "npc", pos: sq(6, 5) }),
      unit({ id: "far", side: "npc", pos: sq(11, 5) }),
    ]);
    t.cmd({ type: "activate_unit", combatantId: "armiger" });
    t.attack({ attacker: "armiger", target: "far", weapon: HMG.id, optIn: true });
    expect(t.hasMark("far")).toBe(false);
    t.attack({ attacker: "armiger", target: "near", weapon: TMW.id, optIn: true });
    expect(t.hasMark("near")).toBe(true);
  });

  test("declining the mark on the first qualifying attack forfeits it for the turn", () => {
    const t = table(unit({ id: "armiger", side: "pc", pos: sq(5, 5), weapons: [TMW], pilotEffectIds: ["t_exemplar:1"] }), [unit({ id: "npc", side: "npc", pos: sq(6, 5) })]);
    t.cmd({ type: "activate_unit", combatantId: "armiger" });
    t.attack({ attacker: "armiger", target: "npc", weapon: TMW.id });
    t.attack({ attacker: "armiger", target: "npc", weapon: TMW.id, optIn: true });
    expect(t.hasMark("npc")).toBe(false);
  });
});
