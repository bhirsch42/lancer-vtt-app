/**
 * The `teleport` atom (`ll1-features` 6.1, RAW Core p.63): a board pick of a free space within
 * range, landing as a `forced_move` step flagged `teleport`. The carriers' goldens are
 * `packs/core-rulebook/entries/weapons/fold-knife.test.ts` and `entries/systems/blink-charges.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyResolved, emptyEncounter, invertSteps, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, NeedsDecisionSignal, promptingChoices, recordedChoices, teleportPromptId, type EffectContext } from "./interpret";
import type { EffectAtom, OverlayEntry } from "./atoms";
import { SEED_OVERLAY } from "./seed";

const STASIS: OverlayEntry = { id: "Stasis", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }] };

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

/** A at (0,0) walled in by B (1,0), C (0,1) and D (1,1); E far off at (6,0). */
function boxed(): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-square");
  const cs = [unit("A", squareCell(0, 0), "pc"), unit("B", squareCell(1, 0), "npc"), unit("C", squareCell(0, 1), "npc"), unit("D", squareCell(1, 1), "npc"), unit("E", squareCell(6, 0), "npc")];
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const ctx = (s: EncounterState, extra?: Partial<EffectContext>): EffectContext => ({
  state: s,
  actors: { self: "A", target: "E", attacker: "A" },
  dice: scriptedDiceSource([]),
  ...extra,
});

function thrown(fn: () => unknown): NeedsDecisionSignal {
  try {
    fn();
  } catch (e) {
    if (e instanceof NeedsDecisionSignal) return e;
    throw e;
  }
  throw new Error("expected a NeedsDecisionSignal");
}

const TWO: EffectAtom = { op: "teleport", dist: 2 };

describe("teleport — a picked free space within range", () => {
  test("unanswered and interactive, it asks the mover for a cell among the free spaces within 2, past the wall around it", () => {
    const sig = thrown(() => interpretEffect([TWO], ctx(boxed(), { choices: promptingChoices(undefined) })));
    expect(sig.promptId).toBe(teleportPromptId("A"));
    expect(sig.answerKind).toBe("cell");
    expect(sig.who).toBe("A");
    const ids = sig.options.map((o) => o.id).sort();
    // Every space within 2 on the map except A's own and the three occupied ones.
    expect(ids).toEqual(["0,2", "1,2", "2,0", "2,1", "2,2"]);
  });

  test("the answer lands as a teleport-flagged forced_move that playback applies and the inverse undoes", () => {
    const state = boxed();
    const r = interpretEffect([TWO], ctx(state, { choices: promptingChoices({ [teleportPromptId("A")]: "2,1" }) }));
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: squareCell(0, 0), to: squareCell(2, 1), distance: 2, teleport: true }]);
    const applied = applyResolved(state, r.steps);
    expect(applied.combatants.A!.pos).toEqual(squareCell(2, 1));
    expect(applyResolved(applied, invertSteps(r.steps))).toEqual(state);
  });

  test("an occupied or out-of-range answer is not a landing, so it reads as unanswered", () => {
    for (const bad of ["1,0", "3,0"]) {
      const r = interpretEffect([TWO], ctx(boxed(), { choices: recordedChoices({ [teleportPromptId("A")]: bad }) }));
      expect(r.steps).toEqual([]);
      expect(r.warnings).toContain("teleport: no space picked for A — not moved");
    }
  });

  test("optional offers the mover's own space, and picking it stays put", () => {
    const sig = thrown(() => interpretEffect([{ ...TWO, optional: true }], ctx(boxed(), { choices: promptingChoices(undefined) })));
    expect(sig.options[0]).toEqual({ id: "0,0", label: "0,0 (stay)", cell: squareCell(0, 0) });
    const r = interpretEffect([{ ...TWO, optional: true }], ctx(boxed(), { choices: promptingChoices({ [teleportPromptId("A")]: "0,0" }) }));
    expect(r.steps).toEqual([]);
  });

  test("from: site measures from the recorded site, and chooser routes the pick to someone else", () => {
    const atom: EffectAtom = { op: "teleport", dist: 1, who: "target", from: "site", chooser: "self", involuntary: true };
    const sig = thrown(() => interpretEffect([atom], ctx(boxed(), { site: squareCell(4, 4), choices: promptingChoices(undefined) })));
    expect(sig.who).toBe("A");
    expect(sig.prompt).toBe("A: teleport E up to 1 spaces");
    expect(sig.options.map((o) => o.id).sort()).toEqual(["3,3", "3,4", "3,5", "4,3", "4,4", "4,5", "5,3", "5,4", "5,5"]);
  });

  test("an involuntary teleport stops at immunity to involuntary movement; a voluntary one stops at Immobilized", () => {
    const stasis = boxed();
    stasis.combatants.E = { ...stasis.combatants.E!, statuses: [{ name: "Stasis", expiry: { kind: "until_removed" } }] };
    const r1 = interpretEffect([{ op: "teleport", dist: 2, who: "target", involuntary: true }], ctx(stasis, { overlay: { ...SEED_OVERLAY, [STASIS.id]: STASIS }, choices: promptingChoices({ [teleportPromptId("E")]: "5,0" }) }));
    expect(r1.steps).toEqual([]);
    expect(r1.warnings).toContain("E: IMMUNE — can't be moved involuntarily; not teleported.");

    const stuck = boxed();
    stuck.combatants.A = { ...stuck.combatants.A!, statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] };
    const r2 = interpretEffect([TWO], ctx(stuck, { choices: promptingChoices({ [teleportPromptId("A")]: "2,1" }) }));
    expect(r2.steps).toEqual([]);
    expect(r2.warnings[0]).toStartWith("A can't teleport: Immobilized");
  });

  test("unanswered and not interactive, nobody moves", () => {
    const r = interpretEffect([TWO], ctx(boxed()));
    expect(r.steps).toEqual([]);
    expect(r.warnings).toContain("teleport: no space picked for A — not moved");
  });
});

describe("teleport swap — two combatants trade anchors", () => {
  const SWAP: EffectAtom = { op: "teleport", who: "self", swap: "target" };

  test("A and E trade places as two teleport-flagged forced_moves that the inverse undoes", () => {
    const state = boxed();
    const r = interpretEffect([SWAP], ctx(state));
    expect(r.steps).toEqual([
      { op: "forced_move", target: "A", from: squareCell(0, 0), to: squareCell(6, 0), distance: 6, teleport: true },
      { op: "forced_move", target: "E", from: squareCell(6, 0), to: squareCell(0, 0), distance: 6, teleport: true },
    ]);
    const applied = applyResolved(state, r.steps);
    expect(applied.combatants.A!.pos).toEqual(squareCell(6, 0));
    expect(applied.combatants.E!.pos).toEqual(squareCell(0, 0));
    expect(applyResolved(applied, invertSteps(r.steps))).toEqual(state);
  });

  test("a Size 2 E can't land on A's anchor while B, C and D wall it in", () => {
    const state = boxed();
    state.combatants.E = { ...state.combatants.E!, base: { ...state.combatants.E!.base, size: 2 } };
    const r = interpretEffect([SWAP], ctx(state));
    expect(r.steps).toEqual([]);
    expect(r.warnings).toContain("teleport: A and E can't swap — a footprint wouldn't land legally");
  });

  test("immunity on the other refuses it, and so does Immobilized on the initiator", () => {
    const stasis = boxed();
    stasis.combatants.E = { ...stasis.combatants.E!, statuses: [{ name: "Stasis", expiry: { kind: "until_removed" } }] };
    const r1 = interpretEffect([SWAP], ctx(stasis, { overlay: { ...SEED_OVERLAY, [STASIS.id]: STASIS } }));
    expect(r1.steps).toEqual([]);
    expect(r1.warnings).toContain("E: IMMUNE — can't be moved involuntarily; not swapped.");

    const stuck = boxed();
    stuck.combatants.A = { ...stuck.combatants.A!, statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] };
    const r2 = interpretEffect([SWAP], ctx(stuck));
    expect(r2.steps).toEqual([]);
    expect(r2.warnings[0]).toStartWith("A can't teleport: Immobilized");
  });
});
