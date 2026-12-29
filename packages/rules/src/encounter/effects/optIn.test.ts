/**
 * The `requiresOptIn` gate in `fireTrigger` (`triggerBus.ts`), tested at the **triggerBus
 * level** — the highest boundary that can observe cap-vs-fire ordering directly. It asserts on
 * `FireResult.consumedCaps` itself (not on a folded/persisted resource, several layers up),
 * which is the only place the ordering claim is actually visible: a `requiresOptIn` clause
 * paired with `consumeResourceOnApply` must leave `consumedCaps` completely untouched on a
 * decline, proving the gate runs BEFORE `fireTrigger` pushes onto it rather than declining from
 * inside the effect (which would still have paid the cap).
 *
 * Mirrors `resourceCap.test.ts`'s `fireTrigger` describe block's fixture shape exactly (same
 * `mech`/`arena` helpers, same direct `fireTrigger(family, staticHandlers([...]), fireCtx)` call
 * shape) — this file is that one's sibling for the opt-in gate, not a replacement.
 *
 * End-to-end application through a real `resolve()` attack (weapon-carried, not this file's bare
 * synthetic handler) lives in `../resolve.optIn.test.ts`, kept SEPARATE deliberately: a
 * projection that enumerates a rider correctly while this gate ignores the key, or vice versa,
 * must not be able to pass as one green.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { fireTrigger, staticHandlers, recordedChoices, type Handler } from "./index";

function mech(id: string, resources?: Record<string, number>): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** A `requiresOptIn` clause paired with a 1/round cap — `t_walking_armory:1`'s real shape ("you MAY EXPEND ONE CHARGE to apply one of the following"). */
function optInHandler(): Handler {
  return {
    source: "X",
    effect: {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", crit: true },
      requiresOptIn: true,
      name: "test_optin_rider",
      consumeResourceOnApply: { key: "test_optin_cap", max: 1 },
      effect: [{ op: "add_status", status: "Prone", target: "target" }],
    },
  };
}

describe("fireTrigger — requiresOptIn gate (optional-effect-prompts Phase 1, decisions/0127)", () => {
  test("declined (no recorded answer): the clause does NOT fire AND the cap is NOT consumed — the D2 ordering proof", () => {
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([optInHandler()]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      // No `choices` at all — the faithful "nothing recorded" default.
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]); // <- the load-bearing assertion: NOT just "no steps"
  });

  test("declined (answer recorded but not affirmative): same as unanswered — still no fire, no consume", () => {
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([optInHandler()]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      choices: recordedChoices({ "optIn:test_optin_rider": "false" }),
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]);
  });

  test("accepted (\"true\" recorded under optIn:<name>): the clause fires AND the cap IS consumed", () => {
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([optInHandler()]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      choices: recordedChoices({ "optIn:test_optin_rider": "true" }),
    });
    expect(r.steps).toEqual([{ op: "status_add", target: "Y", status: "Prone", source: "X" }]);
    expect(r.consumedCaps).toEqual([{ carrier: "X", key: "test_optin_cap" }]);
  });

  test("accepted, but ALREADY at cap: refused by the cap check, same as any other capped clause — proves the gate composes with, doesn't replace, the existing cap enforcement", () => {
    const s = arena(mech("X", { [resourceCapKey("test_optin_cap")]: 1 }), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([optInHandler()]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      choices: recordedChoices({ "optIn:test_optin_rider": "true" }),
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]);
  });

  test("a requiresOptIn clause missing its own `name` ALWAYS declines, even with an accepted-shaped choices map — D5's fail-closed default for the lint-should-have-caught-this case", () => {
    const unnamed: Handler = {
      source: "X",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", crit: true },
        requiresOptIn: true,
        // `name` deliberately omitted — the lint rule (lint.ts's `requires-optin-needs-name`)
        // would catch this at authoring time; this test proves the ENGINE's own behavior when it
        // reaches here anyway.
        consumeResourceOnApply: { key: "test_optin_cap", max: 1 },
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    };
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([unnamed]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      // Deliberately shaped as if some caller tried "optIn:undefined" or similar — irrelevant,
      // since with no `name` there is no correct key to even look up.
      choices: recordedChoices({ "optIn:undefined": "true" }),
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]);
  });

  test("optInDefault: true governs the UI pre-fill ONLY — with no recorded answer the clause still does NOT fire and the cap is NOT consumed (Phase 2a's load-bearing layer-separation proof)", () => {
    const defaultOnHandler: Handler = {
      source: "X",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", crit: true },
        requiresOptIn: true,
        // The authored default is "checkbox starts ticked" — but that governs the UI's
        // pre-fill, never the engine's assumption. Collapsing the two layers here would
        // silently reintroduce exactly the auto-application this project removes.
        optInDefault: true,
        name: "test_optin_default_rider",
        consumeResourceOnApply: { key: "test_optin_default_cap", max: 1 },
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    };
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([defaultOnHandler]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
      // No `choices` at all — the same "nothing recorded" shape as the very first test in
      // this file, deliberately paired with `optInDefault: true` this time.
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]);
  });

  test("a handler with no requiresOptIn facet is completely unaffected (the common case, pre-Phase-1) — fires with no choices at all, exactly like resourceCap.test.ts's own baseline", () => {
    const handler: Handler = {
      source: "X",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", crit: true },
        consumeResourceOnApply: { key: "test_no_optin_cap", max: 1 },
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    };
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([handler]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
    });
    expect(r.steps).toEqual([{ op: "status_add", target: "Y", status: "Prone", source: "X" }]);
    expect(r.consumedCaps).toEqual([{ carrier: "X", key: "test_no_optin_cap" }]);
  });
});
