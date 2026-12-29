/**
 * The `gm_ruling` predicate — a yes/no fact the GM rules on (`decisions/0183`). Covers: the
 * load-time scoping of its `id` to `<entryId>/<id>` (`loadOverlay`), the prompt text's actor
 * substitution (`gmRulingPrompt`), and the evaluator reading the answer off the resolution's
 * `ChoiceSource` under `gm_ruling:<id>` — recorded yes/no, missing-and-recorded reads `false`,
 * missing-and-interactive halts asking the GM.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { OverlayEntry } from "./atoms";
import { NeedsDecisionSignal, promptingChoices, recordedChoices } from "./choices";
import { loadOverlay } from "./loader";
import { evaluatePredicate, gmRulingPrompt, type GmRulingPredicate, type PredicateContext } from "./predicate";

function mech(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const HIGHER: GmRulingPredicate = { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} higher than {target}?" };

function gmRulingEntry(id: string, rulingId: string): OverlayEntry {
  return {
    id,
    effects: [{ kind: "modifier", condition: { op: "gm_ruling", id: rulingId, prompt: "Higher?" }, mod: { attackerAccuracy: 1 } }],
  };
}

function conditionOf(entry: OverlayEntry | undefined): unknown {
  const clause = entry?.effects[0];
  return clause?.kind === "modifier" ? clause.condition : undefined;
}

describe("loadOverlay scopes gm_ruling ids per entry", () => {
  test("a gm_ruling id is prefixed with its entry id, so two entries authoring the same id record separate answers", () => {
    const loaded = loadOverlay([gmRulingEntry("t_a", "higher_elevation"), gmRulingEntry("t_b", "higher_elevation")]);
    expect(conditionOf(loaded.t_a)).toEqual({ op: "gm_ruling", id: "t_a/higher_elevation", prompt: "Higher?" });
    expect(conditionOf(loaded.t_b)).toEqual({ op: "gm_ruling", id: "t_b/higher_elevation", prompt: "Higher?" });
  });

  test("idempotent: loading an already-loaded entry doesn't prefix twice", () => {
    const once = loadOverlay([gmRulingEntry("t_a", "higher_elevation")]).t_a!;
    const twice = loadOverlay([once]).t_a;
    expect(conditionOf(twice)).toEqual({ op: "gm_ruling", id: "t_a/higher_elevation", prompt: "Higher?" });
  });

  test("an entry with no gm_ruling loads as the same object", () => {
    const plain: OverlayEntry = { id: "t_plain", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] };
    expect(loadOverlay([plain]).t_plain).toBe(plain);
  });
});

describe("gmRulingPrompt", () => {
  const state = arena(mech("a", "Rook"), mech("b", "Vex"));

  test("substitutes {self}/{target}/{attacker} with combatant names", () => {
    const text = gmRulingPrompt("{attacker} fires; is {self} above {target}?", { state, actors: { self: "a", target: "b", attacker: "b" } });
    expect(text).toBe("Vex fires; is Rook above Vex?");
  });

  test("leaves an unbound token as written", () => {
    expect(gmRulingPrompt("Is {self} higher than {target}?", { state, actors: { self: "a" } })).toBe("Is Rook higher than {target}?");
  });
});

describe("evaluatePredicate on gm_ruling reads the answer off the ChoiceSource", () => {
  const state = arena(mech("a", "Rook"), mech("b", "Vex"));
  const ctx = (rulings: PredicateContext["rulings"]): PredicateContext => ({ state, actors: { self: "a", target: "b" }, rulings });

  test("a recorded yes reads true, a recorded no reads false", () => {
    expect(evaluatePredicate(HIGHER, ctx(recordedChoices({ "gm_ruling:higher_elevation": "yes" })))).toBe(true);
    expect(evaluatePredicate(HIGHER, ctx(recordedChoices({ "gm_ruling:higher_elevation": "no" })))).toBe(false);
  });

  test("a recorded source with no answer for this ruling reads false (replay never halts)", () => {
    expect(evaluatePredicate(HIGHER, ctx(recordedChoices({ "gm_ruling:something_else": "yes" })))).toBe(false);
  });

  test("an interactive source with no answer halts, asking the GM yes/no", () => {
    let thrown: unknown;
    try {
      evaluatePredicate(HIGHER, ctx(promptingChoices({})));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.promptId).toBe("gm_ruling:higher_elevation");
    expect(sig.who).toBe("gm");
    expect(sig.prompt).toBe("Is Rook higher than Vex?");
    expect(sig.options.map((o) => o.id)).toEqual(["yes", "no"]);
  });
});
