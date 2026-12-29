/**
 * `choose_random` and `forced_attack` at the interpreter (`npc-features-fielded-roster` Phase
 * 13.2). The pick is one die from the resolution's stream, over the enumerated set minus `self`,
 * in id order; the body runs once against it. `forced_attack` only queues onto
 * `EffectContext.forcedAttacks`, and says so loudly where nothing will resolve it.
 * The real-spawn, real-room proof is `backend/src/npcForcedAttack.integration.test.ts`.
 */
import { resolutionNote } from "@lancer-vtt/shared";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hexCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, type DiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { ChooseRandomAtom, ForcedAttackRequest } from "./atoms";

function unit(id: string, pos: Cell, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    base: { allegiance, maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

/** B at the origin; two adjacent characters (A1 ally, H1 hostile) and one far away (FAR). */
const state = (): EncounterState =>
  arena(unit("B", hexCell(0, 0, 0), "npc"), unit("A1", hexCell(1, 0, -1), "npc"), unit("H1", hexCell(0, 1, -1), "pc"), unit("FAR", hexCell(5, 0, -5), "pc"));

function ctx(s: EncounterState, dice: number[], extra?: Partial<EffectContext>): EffectContext {
  return { state: s, actors: { self: "B", target: "B", attacker: "H1" }, dice: scriptedDiceSource(dice), ...extra };
}

const PICK_AND_ATTACK: ChooseRandomAtom = {
  op: "choose_random",
  in: { shape: "disk", size: 1, origin: "self", select: "character" },
  as: "target",
  effect: [{ op: "forced_attack", weapon: "npcf_chain_axe_berserker" }],
};

describe("choose_random — one die over the adjacent set, self excluded, id order", () => {
  test("face 1 picks A1 (the ally), face 2 picks H1 (the hostile) — the set is [A1, H1], B itself never a candidate", () => {
    for (const [face, expected] of [
      [1, "A1"],
      [2, "H1"],
    ] as const) {
      const sink: ForcedAttackRequest[] = [];
      const r = interpretEffect([PICK_AND_ATTACK], ctx(state(), [face], { forcedAttacks: sink }));
      // The pick rides the queued attack (the referee records it on the attack's `link` step), so
      // it leaves no prose warning of its own.
      expect(sink).toEqual([{ attacker: "B", target: expected, weapon: "npcf_chain_axe_berserker", pick: { from: ["A1", "H1"], roll: face } }]);
      expect(r.warnings).toEqual([]);
      expect(r.steps).toEqual([]);
    }
  });

  test("the body runs against the pick — a status lands on the picked id only", () => {
    const atom: ChooseRandomAtom = { ...PICK_AND_ATTACK, effect: [{ op: "add_status", status: "Marked", target: "target" }] };
    const r = interpretEffect([atom], ctx(state(), [2]));
    expect(r.steps.map((s) => (s.op === "status_add" ? s.target : s.op))).toEqual(["H1"]);
  });

  test("one candidate draws NO die (an unscripted stream would throw)", () => {
    const s = arena(unit("B", hexCell(0, 0, 0), "npc"), unit("H1", hexCell(0, 1, -1), "pc"));
    const sink: ForcedAttackRequest[] = [];
    const r = interpretEffect([PICK_AND_ATTACK], ctx(s, [], { forcedAttacks: sink }));
    expect(sink.map((f) => f.target)).toEqual(["H1"]);
    expect(sink[0]!.pick).toEqual({ from: ["H1"] });
    expect(r.warnings).toEqual([]);
  });

  test("a pick whose body queues no forced attack keeps its prose line, since nothing else records it", () => {
    const atom: ChooseRandomAtom = { ...PICK_AND_ATTACK, effect: [{ op: "add_status", status: "Marked", target: "target" }] };
    const r = interpretEffect([atom], ctx(state(), [2], { forcedAttacks: [] }));
    expect(r.warnings).toEqual(["random pick: H1 (d2 = 2, from A1, H1)"]);
  });

  test("the queued attack carries the firing clause, for the link step's feature", () => {
    const sink: ForcedAttackRequest[] = [];
    interpretEffect([PICK_AND_ATTACK], ctx(state(), [1], { forcedAttacks: sink, firing: { name: "npcf_aggression_berserker", carrier: "B" } }));
    expect(sink[0]!.feature).toEqual({ name: "npcf_aggression_berserker", carrier: "B" });
  });

  test("an empty set is a no-op with an advisory — the body never runs, no die is drawn", () => {
    const s = arena(unit("B", hexCell(0, 0, 0), "npc"), unit("FAR", hexCell(5, 0, -5), "pc"));
    const sink: ForcedAttackRequest[] = [];
    const r = interpretEffect([PICK_AND_ATTACK], ctx(s, [], { forcedAttacks: sink, firing: { name: "npcf_aggression_berserker", carrier: "B" } }));
    expect(sink).toEqual([]);
    // Named from the resolution: the firing clause's carrier and its display name.
    expect(r.warnings).toEqual([resolutionNote("B · Aggression: no one adjacent, no attack")]);
  });

  test("a die face outside the set throws loudly rather than picking nobody", () => {
    // A hand-written source that ignores `sides`, so choose_random's own guard is what fires
    // (scriptedDiceSource would reject a 3 on the d2 first).
    const brokenDie: DiceSource = { roll: () => 3 };
    expect(() => interpretEffect([PICK_AND_ATTACK], ctx(state(), [], { dice: brokenDie }))).toThrow("choose_random: die face 3 is outside [1, 2]");
  });
});

describe("forced_attack — queues, never resolves", () => {
  test("with no sink it degrades to an advisory naming the attack", () => {
    const r = interpretEffect([PICK_AND_ATTACK], ctx(state(), [1]));
    expect(r.warnings.some((w) => w.includes("B must attack A1 with npcf_chain_axe_berserker — not resolved at this site"))).toBe(true);
  });

  test("an explicit target ref is honored (the Phase 11 shape: a named actor, no pick)", () => {
    const sink: ForcedAttackRequest[] = [];
    interpretEffect([{ op: "forced_attack", weapon: "w", target: "attacker" }], ctx(state(), [], { forcedAttacks: sink }));
    expect(sink).toEqual([{ attacker: "B", target: "H1", weapon: "w" }]);
  });

  const REFLECT = { op: "forced_attack", weapon: "triggering", attacker: "attacker", target: "attacker", reactions: false, consume: false } as const;

  test("the repeat form queues the triggering attack, by and against the attacker, with its switches (Phase 11.1)", () => {
    const sink: ForcedAttackRequest[] = [];
    const triggeringAttack = { type: "request_attack", attacker: "H1", target: { kind: "unit", id: "B" }, weapon: "rifle#0", accuracy: 1 } as const;
    interpretEffect([REFLECT], ctx(state(), [], { forcedAttacks: sink, triggeringAttack }));
    expect(sink).toEqual([{ attacker: "H1", target: "H1", weapon: "rifle#0", repeat: triggeringAttack, reactions: false, consume: false }]);
  });

  test("the repeat form with no triggering attack at the site is an advisory, not a queued attack", () => {
    const sink: ForcedAttackRequest[] = [];
    const r = interpretEffect([REFLECT], ctx(state(), [], { forcedAttacks: sink }));
    expect(sink).toEqual([]);
    expect(r.warnings).toContain("forced attack: H1 must repeat the triggering attack against H1 — no triggering attack at this site, resolve it by hand");
  });
});
