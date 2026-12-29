/**
 * Coverage + two-column gap-report fixtures. Asserts:
 *   - the per-clause tiers + aggregate counts on the **seed overlay** (the real artifact);
 *   - the two gap columns (unmet atoms / unmet steps) on the seed + on synthetic fixtures
 *     that exercise every classifier arm (mechanized / advisory / manual);
 *   - the implemented-vocabulary lists stay in lock-step with the interpreter/evaluator.
 *
 * Coverage is a read-only analysis — these tests never resolve anything, so they assert
 * the *classification*, not behaviour (behaviour is the resolve/round-trip suites).
 */

import { describe, expect, test } from "bun:test";
import type { OverlayEntry } from "./atoms";
import type { Predicate } from "./predicate";
import {
  classifyClause,
  coverageReport,
  renderCoverage,
  IMPLEMENTED_ATOM_OPS,
  IMPLEMENTED_PREDICATE_OPS,
  reachabilityKindOf,
  UNMET_STEP_DEMANDS,
} from "./coverage";
import { SEED_ENTRIES } from "./seedEntries";

/**
 * `mw_concussion_missiles` / `cb_overpower_caliber` / `ms_custom_paint_job` live in
 * `packs/core-rulebook` — these are byte-identical local literals, appended to
 * `SEED_ENTRIES` for THIS coverage-report test only (coverage is a pure, stateless
 * analysis over whatever `OverlayEntry[]` it's handed, so this keeps the "the seed
 * overlay is fully calibrated" assertions meaningful without a pack dependency).
 */
const CONCUSSION_MISSILES_FIXTURE: OverlayEntry = {
  id: "mw_concussion_missiles",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      effect: [
        {
          op: "force_save",
          stat: "hull",
          actor: "target",
          on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
        },
      ],
    },
  ],
};
const OVERPOWER_CALIBER_FIXTURE: OverlayEntry = {
  id: "cb_overpower_caliber",
  effects: [
    {
      kind: "action",
      activation: "free",
      condition: { op: "resource", who: "self", key: "overpower_caliber", cmp: ">=", value: 1 },
      effect: [
        { op: "add_resource", key: "overpower_caliber", delta: -1, target: "self" },
        { op: "extra_damage", amount: 6, dtype: "kinetic", target: "target" },
      ],
    },
  ],
};
const CUSTOM_PAINT_JOB_FIXTURE: OverlayEntry = {
  id: "ms_custom_paint_job",
  effects: [
    {
      kind: "action",
      activation: "reaction",
      condition: { op: "resource", who: "self", key: "custom_paint_job", cmp: ">=", value: 1 },
      effect: [
        {
          op: "choose",
          prompt: "custom_paint_job",
          options: [
            {
              id: "use",
              label: "Scratch the paint (spend the charge, roll 1d6)",
              effect: [
                { op: "add_resource", key: "custom_paint_job", delta: -1, target: "self" },
                { op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", val: 1, target: "self" }] },
              ],
            },
            { id: "save", label: "Save it", effect: [] },
          ],
        },
      ],
    },
  ],
};
const REPORT_ENTRIES: readonly OverlayEntry[] = [
  ...SEED_ENTRIES,
  CONCUSSION_MISSILES_FIXTURE,
  OVERPOWER_CALIBER_FIXTURE,
  CUSTOM_PAINT_JOB_FIXTURE,
];

describe("coverage — the seed overlay (D10)", () => {
  const report = coverageReport(REPORT_ENTRIES);

  test("counts every entry + clause", () => {
    // The intrinsics + the 3 pack-sourced fixtures above, appended for this
    // coverage-shape test only.
    expect(report.entries).toBe(REPORT_ENTRIES.length);
    const totalClauses = REPORT_ENTRIES.reduce((n, e) => n + e.effects.length, 0);
    expect(report.clauses).toBe(totalClauses);
    expect(report.perClause).toHaveLength(totalClauses);
  });

  test("the tier tally adds up to the clause count", () => {
    const { mechanized, advisory, manual } = report.tierCounts;
    expect(mechanized + advisory + manual).toBe(report.clauses);
  });

  test("the seed has NO manual clauses — v1 is met (every clause runs through the data path)", () => {
    expect(report.tierCounts.manual).toBe(0);
    expect(report.perClause.every((c) => c.tier !== "manual")).toBe(true);
  });

  test("the seed has NO unmet atoms — every authored op is implemented (v1 calibrated the vocabulary)", () => {
    expect(report.unmetAtoms).toEqual([]);
  });

  test("the seed has NO unmet steps — Knockback → forced_move is now MET (the spatial-answerer increment closed the expensive column)", () => {
    expect(report.unmetSteps).toEqual([]);
  });

  test("Knockback is mechanized end to end — the on-hit forced_move clause runs the push, and the tag-rider modifier clause is its recorded provenance", () => {
    const kb = report.perClause.filter((c) => c.entry === "tg_knockback");
    const pushClause = kb.find((c) => c.kind === "triggered");
    const riderClause = kb.find((c) => c.kind === "modifier");
    expect(pushClause?.tier).toBe("mechanized");
    expect(riderClause?.tier).toBe("mechanized");
  });

  test("Concussion Missiles' on-hit save→status clause is fully mechanized", () => {
    const cm = report.perClause.find((c) => c.entry === "mw_concussion_missiles");
    expect(cm?.tier).toBe("mechanized");
  });

  test("the action clauses (Overpower Caliber, Custom Paint Job) are mechanized — the economy prices and gates their activation", () => {
    const opc = report.perClause.find((c) => c.entry === "cb_overpower_caliber");
    const cpj = report.perClause.find((c) => c.entry === "ms_custom_paint_job");
    expect(opc?.tier).toBe("mechanized");
    expect(cpj?.tier).toBe("mechanized");
  });

  test("renders a non-empty human report with both gap columns (both empty now — the seed is fully calibrated)", () => {
    const text = renderCoverage(report);
    expect(text).toContain("UNMET ATOMS");
    expect(text).toContain("UNMET STEPS");
    // The seed's gap columns are both empty: every authored op is implemented and every
    // clause folds into the calibrated step set (forced_move closed the last unmet step).
    expect(text).toContain("(none — every authored op is implemented)");
    expect(text).toContain("(none — every clause folds into the calibrated step set)");
  });

  // The per-op usage tally — the OPPOSITE direction from the unmet-atom column
  // (implemented ops, not unimplemented ones). The oracle here is three IMPLEMENTED ops
  // the seed corpus never exercises: without this tally a zero-carrier op reads
  // identically to a heavily-used one, since neither appears in the gap columns.
  test("opUsage covers the whole implemented vocabulary and self-announces the known zero-use ops", () => {
    expect(report.opUsage).toHaveLength(IMPLEMENTED_ATOM_OPS.length + IMPLEMENTED_PREDICATE_OPS.length);
    const byKey = new Map(report.opUsage.map((u) => [`${u.kind}:${u.op}`, u.count]));
    // `has_capability` — zero carriers anywhere (no overlay entry authors a clause using it).
    expect(byKey.get("predicate:has_capability")).toBe(0);
    // `pause_status_expiry` / `repair_object_group` — zero uses in the seed. (Zero pack
    // uses too, but this hermetic seed-only check is the part provable without a compiled
    // sidecar.)
    expect(byKey.get("atom:pause_status_expiry")).toBe(0);
    expect(byKey.get("atom:repair_object_group")).toBe(0);
    // Sanity: a genuinely well-used op is NOT reported zero (proves the tally isn't just
    // returning zero for everything).
    expect(byKey.get("atom:add_status")).toBeGreaterThan(0);
    expect(byKey.get("predicate:resource")).toBeGreaterThan(0);
  });

  test("renders the per-op usage tally, surfacing the zero-use ops by default (no --verbose needed)", () => {
    const text = renderCoverage(report);
    expect(text).toContain("Per-op usage tally");
    expect(text).toContain("ZERO-USE");
    expect(text).toContain('predicate "has_capability" — 0 uses');
    expect(text).toContain('atom "pause_status_expiry" — 0 uses');
    expect(text).toContain('atom "repair_object_group" — 0 uses');
    // The full per-op tally (every op, not just zero-use) is verbose-gated, same as per-clause.
    expect(text).not.toContain("full tally:");
    const verboseText = renderCoverage(report, { verbose: true });
    expect(verboseText).toContain("full tally:");
    expect(verboseText).toContain('atom "add_status" ×');
  });
});

describe("coverage — per-op usage tally: synthetic demand proof", () => {
  test("a repeated op's count matches its real reference count across entries; an unreferenced op stays 0", () => {
    const entries: OverlayEntry[] = [
      { id: "fixture_a", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] },
      {
        id: "fixture_b",
        effects: [
          { kind: "triggered", on: "attack", effect: [{ op: "add_heat", amount: 1 }] },
          { kind: "triggered", on: "attack", effect: [{ op: "add_heat", amount: 2 }] },
        ],
      },
    ];
    const report = coverageReport(entries);
    const byKey = new Map(report.opUsage.map((u) => [`${u.kind}:${u.op}`, u.count]));
    expect(byKey.get("atom:add_heat")).toBe(2); // referenced by both fixture_b clauses.
    expect(byKey.get("atom:heal")).toBe(0); // never referenced by either fixture.
    // Every implemented op is present even when never referenced — the self-announcing part.
    expect(report.opUsage).toHaveLength(IMPLEMENTED_ATOM_OPS.length + IMPLEMENTED_PREDICATE_OPS.length);
  });
});

describe("coverage — classifier arms (synthetic fixtures)", () => {
  test("an unimplemented atom op → manual (the cheap gap column)", () => {
    const entry: OverlayEntry = {
      id: "fixture_unmet_atom",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          // `levitate` is not in IMPLEMENTED_ATOM_OPS — a fictional op for the test.
          effect: [{ op: "levitate" } as unknown as { op: "builtin"; id: string }],
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
    expect(cov.reasons.some((r) => r.includes("unmet atom op"))).toBe(true);

    const report = coverageReport([entry]);
    expect(report.tierCounts.manual).toBe(1);
    expect(report.unmetAtoms).toEqual([
      { kind: "atom", op: "levitate", count: 1, entries: ["fixture_unmet_atom"] },
    ]);
  });

  test("an unimplemented predicate op → manual", () => {
    const entry: OverlayEntry = {
      id: "fixture_unmet_pred",
      effects: [
        {
          kind: "modifier",
          // `weather` is not in IMPLEMENTED_PREDICATE_OPS — fictional.
          condition: { op: "weather" } as unknown as Predicate,
          mod: { attackerAccuracy: 1 },
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
    expect(cov.reasons.some((r) => r.includes("unmet predicate op"))).toBe(true);
    const report = coverageReport([entry]);
    expect(report.unmetAtoms).toEqual([
      { kind: "predicate", op: "weather", count: 1, entries: ["fixture_unmet_pred"] },
    ]);
  });

  test("a gm_ruling-conditioned modifier → advisory (a GM ruling is in the loop)", () => {
    const entry: OverlayEntry = {
      id: "fixture_gm_ruling",
      effects: [
        {
          kind: "modifier",
          condition: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} higher than {target}?" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("advisory");
    expect(cov.reasons.some((r) => r.includes("a GM ruling is in the loop (gm_ruling:"))).toBe(true);
    // gm_ruling is an IMPLEMENTED op (reads the GM's recorded answer) — NOT an unmet atom.
    expect(coverageReport([entry]).unmetAtoms).toEqual([]);
  });

  test("a gm_ruling predicate nested in an `if` atom → advisory", () => {
    const entry: OverlayEntry = {
      id: "fixture_gm_ruling_if",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          effect: [
            {
              op: "if",
              cond: { op: "gm_ruling", id: "in_arc", prompt: "Is {target} in the arc?" },
              then: [{ op: "add_status", status: "Impaired", target: "target" }],
            },
          ],
        },
      ],
    };
    expect(classifyClause(entry.id, 0, entry.effects[0]!).tier).toBe("advisory");
  });

  test("a geometry-conditioned modifier (adjacent_to) → mechanized, not advisory (the map answers it)", () => {
    const entry: OverlayEntry = {
      id: "fixture_adjacent_to",
      effects: [
        {
          kind: "modifier",
          condition: { op: "adjacent_to", who: "self", relativeTo: "target" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
    expect(cov.reasons.some((r) => r.includes("gm_ruling"))).toBe(false);
  });

  test("the builtin hatch → advisory (registry empty, surfaced)", () => {
    const entry: OverlayEntry = {
      id: "fixture_builtin",
      effects: [
        { kind: "triggered", on: "attack", effect: [{ op: "builtin", id: "weird_thing" }] },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("advisory");
    expect(cov.reasons.some((r) => r.includes("builtin"))).toBe(true);
  });

  // `economy/cost.ts` prices a `request_activate` off the clause's `activation` and gates it
  // (points, the reaction slot, the Protocol window), so the cost alone never makes a clause advisory.
  test("an action clause whose ops are all implemented → mechanized, for every activation", () => {
    for (const activation of ["free", "protocol", "quick", "full", "reaction"] as const) {
      const entry: OverlayEntry = {
        id: "fixture_action",
        effects: [{ kind: "action", activation, effect: [{ op: "add_resource", key: "charge", delta: -1, target: "self" }] }],
      };
      const cov = classifyClause(entry.id, 0, entry.effects[0]!);
      expect(cov.tier).toBe("mechanized");
      expect(cov.reasons.some((r) => r.includes("activation cost"))).toBe(false);
    }
  });

  test("an action clause still inherits its content's tier (a gm_ruling condition → advisory)", () => {
    const entry: OverlayEntry = {
      id: "fixture_action_gm",
      effects: [
        {
          kind: "action",
          activation: "quick",
          condition: { op: "gm_ruling", id: "in_sight", prompt: "Can {self} see {target}?" },
          effect: [{ op: "add_status", status: "Impaired", target: "target" }],
        },
      ],
    };
    expect(classifyClause(entry.id, 0, entry.effects[0]!).tier).toBe("advisory");
  });

  test("an `advisory` atom anywhere in the effect tree → advisory, and the reason names the note", () => {
    const nested: OverlayEntry = {
      id: "fixture_advisory_nested",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          effect: [
            {
              op: "if",
              cond: { op: "has_status", who: "target", status: "Lock On" },
              then: [{ op: "choose", prompt: "p", options: [{ id: "a", label: "A", effect: [{ op: "advisory", message: "GM places the wall" }] }] }],
            },
          ],
        },
      ],
    };
    const action: OverlayEntry = {
      id: "fixture_advisory_action",
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "advisory", message: "only one target may be impaled at a time" }] }],
    };
    const n = classifyClause(nested.id, 0, nested.effects[0]!);
    expect(n.tier).toBe("advisory");
    expect(n.reasons.some((r) => r.includes("GM places the wall"))).toBe(true);
    const a = classifyClause(action.id, 0, action.effects[0]!);
    expect(a.tier).toBe("advisory");
    expect(a.reasons.some((r) => r.includes("only one target may be impaled"))).toBe(true);
  });

  test("a recorded tag rider → mechanized (its mechanism reads the frozen weapon profile)", () => {
    for (const name of ["ap", "overkill", "reliable", "limited", "knockback", "loading", "smart", "selfHeat", "ordnance", "thrown"]) {
      const entry: OverlayEntry = { id: "fixture_tag_rider", effects: [{ kind: "modifier", mod: { tag: { name, val: 1 } } }] };
      const cov = classifyClause(entry.id, 0, entry.effects[0]!);
      expect(cov.tier).toBe("mechanized");
      expect(cov.reasons.some((r) => r.includes(`tag rider "${name}"`))).toBe(true);
    }
  });

  test("a recorded tag rider whose clause carries an advisory note → advisory (the GM enforces the remainder, e.g. Thrown's retrieval)", () => {
    const entry: OverlayEntry = {
      id: "fixture_tag_rider_note",
      effects: [{ kind: "modifier", mod: { tag: { name: "thrown", val: 3 }, advisory: "retrieval is GM-enforced" } }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("advisory");
    expect(cov.reasons.some((r) => r.includes("GM-enforced remainder"))).toBe(true);
  });

  test("a tag rider named in UNMET_STEP_DEMANDS stays advisory and lands in the unmet-step column", () => {
    UNMET_STEP_DEMANDS["knockback"] = { step: "fixture_step", why: "fixture" };
    try {
      const entry: OverlayEntry = { id: "fixture_unmet_tag", effects: [{ kind: "modifier", mod: { tag: { name: "knockback", val: 1 } } }] };
      const cov = classifyClause(entry.id, 0, entry.effects[0]!);
      expect(cov.tier).toBe("advisory");
      expect(cov.reasons.some((r) => r.includes('defers the "fixture_step" grounded step'))).toBe(true);
      expect(coverageReport([entry]).unmetSteps.map((s) => s.facet)).toEqual(["knockback"]);
    } finally {
      delete UNMET_STEP_DEMANDS["knockback"];
    }
  });

  test("a plain unconditional modifier → mechanized", () => {
    const entry: OverlayEntry = {
      id: "fixture_plain_mod",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }],
    };
    expect(classifyClause(entry.id, 0, entry.effects[0]!).tier).toBe("mechanized");
  });

  // `confer` lives on the modifier CLAUSE, never inside `mod`, so `classifyClause` never
  // inspects it. Pinning this so a future coverage.ts change doesn't accidentally route an
  // ally-exclusive confer'd clause into an "unknown atom" bucket (there is no such bucket
  // today; this proves it stays that way for this facet, for BOTH `confer` values).
  test("a confer'd modifier with confer:\"adjacent_allies_only\" → still mechanized (confer is invisible to classification, for every value)", () => {
    const entry: OverlayEntry = {
      id: "fixture_confer_only",
      effects: [
        {
          kind: "modifier",
          confer: "adjacent_allies_only",
          condition: { op: "has_status", who: "target", status: "Lock On" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
  });

  // `scene_environment` proved with a SYNTHETIC overlay fixture rather than a pack entry.
  // The fixture is the shape ms_eva_module takes: a triggered clause gated on "zero-g OR
  // underwater" granting Flying (the RAW-correct condition half `scene_environment` closes).
  test("a triggered clause gated on scene_environment (ms_eva_module's shape) → mechanized", () => {
    const entry: OverlayEntry = {
      id: "fixture_scene_environment",
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          condition: {
            op: "or",
            preds: [{ op: "scene_environment", value: "zero_g" }, { op: "scene_environment", value: "underwater" }],
          },
          effect: [{ op: "add_status", status: "Flying", target: "self" }],
        },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
    const report = coverageReport([entry]);
    expect(report.tierCounts.mechanized).toBe(1);
    expect(report.unmetAtoms).toEqual([]);
  });
});

describe("coverage — vocabulary stays in lock-step with the interpreter/evaluator", () => {
  // These are deliberately the SAME lists the interpreter/evaluator switch on. If a new
  // atom/predicate `case` lands, add it to IMPLEMENTED_* (and a clause using it becomes
  // mechanized); this guards the gap report from going stale silently.
  test("implemented atom ops cover the EffectAtom union", () => {
    const expected: string[] = [
      "add_status",
      "reserve_followup",
      "remove_status",
      "remove_status_from_source",
      "pause_status_expiry",
      "add_resource",
      "set_resource",
      "grant_action_allowance",
      "grant_free_action_use",
      "extra_damage",
      "add_heat",
      "set_hp",
      "grant_move",
      "reveal",
      "heal",
      "damage",
      "reduce_pending_damage",
      "split_pending_damage",
      "redirect_pending_damage",
      "resist_pending_damage",
      "forced_move",
      "move_self_toward_target",
      "move_up_to",
      "deploy_object",
      "deploy_mine",
      "recall_object",
      "redeploy_object",
      "despawn",
      "reload",
      "repair_object_group",
      "create_area",
      "force_save",
      "skill_check",
      "roll",
      "if",
      "choose",
      "for_each",
      "choose_random",
      "choose_from_area",
      "place_adjacent",
      "teleport",
      "move_spaces",
      "destroy_system",
      "forced_attack",
      "contested_roll",
      "cause_miss",
      "builtin",
      "advisory",
      "overshield",
      "clear_burn",
      "begin_rodeo",
      "end_rodeo",
      "expend_charges",
      "use_cap",
    ];
    const actual: string[] = [...IMPLEMENTED_ATOM_OPS];
    expect(actual.sort()).toEqual(expected.sort());
  });
});

// ── reachability hardening ─────────────────────────────────────────────────────────

describe("coverage reachability — reachabilityKindOf (the id-prefix inference)", () => {
  test("classifies system/weapon/tag/talent/core_bonus/pilot_gear ids by the pack's naming convention", () => {
    expect(reachabilityKindOf("ms_type_i_flight_system")).toBe("system");
    expect(reachabilityKindOf("mw_concussion_missiles")).toBe("weapon");
    expect(reachabilityKindOf("tg_knockback")).toBe("tag");
    expect(reachabilityKindOf("t_ace:1")).toBe("talent");
    expect(reachabilityKindOf("cb_overpower_caliber")).toBe("core_bonus");
    // `pg_*` (pilot gear) is classified — without the pilot-gear gather vector this prefix
    // falls through to `undefined` alongside genuinely unclassifiable shapes, which is
    // exactly the false clear this check exists to catch.
    expect(reachabilityKindOf("pg_mobility_hardsuit")).toBe("pilot_gear");
    expect(reachabilityKindOf("pg_frag_grenades")).toBe("pilot_gear");
  });

  test("leaves a bare status/action/frame-effect id UNCLASSIFIED (undefined), never guessed", () => {
    expect(reachabilityKindOf("Lock On")).toBeUndefined();
    expect(reachabilityKindOf("Argonaut Shield")).toBeUndefined();
    expect(reachabilityKindOf("act_invade")).toBeUndefined();
    expect(reachabilityKindOf("everest_initiative")).toBeUndefined();
  });
});

describe("coverage reachability — classifyClause demotes an unreachable triggered clause to manual (LL0 DSL Primitives IV, P1(c))", () => {
  test("a SYSTEM-kind entry's on_trample triggered clause is UNREACHABLE (only the npc_feature vector reaches trample) — manual, not mechanized", () => {
    const entry: OverlayEntry = {
      id: "ms_test_unreachable_system",
      effects: [{ kind: "triggered", on: "trample", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
    expect(cov.reasons.some((r) => r.includes("reachability gap"))).toBe(true);
  });

  test("a SYSTEM-kind entry's on_damage_taken clause IS reachable (resolveDamageTrigger's system gather, decisions/0175) — mechanized", () => {
    const entry: OverlayEntry = {
      id: "ms_test_damage_system",
      effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    expect(classifyClause(entry.id, 0, entry.effects[0]!).tier).toBe("mechanized");
  });

  test("the SAME system-kind entry's turn_end clause IS reachable (P1(a)'s gatherSystemHandlers wiring) — mechanized", () => {
    const entry: OverlayEntry = {
      id: "ms_test_reachable_system",
      effects: [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
  });

  test("a WEAPON-kind entry's turn_end triggered clause is UNREACHABLE (weapon handlers only gather at attack-shaped points) — manual", () => {
    const entry: OverlayEntry = {
      id: "mw_test_unreachable_weapon",
      effects: [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
  });

  test("a WEAPON-kind entry's OWN modifier clause is UNREACHABLE (gatherWeaponModifiers walks the weapon's tags, never overlay[weapon.id]) — manual", () => {
    const entry: OverlayEntry = {
      id: "mw_test_own_modifier",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, advisory: "never folds" } }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
    expect(cov.reasons.some((r) => r.includes("reachability gap"))).toBe(true);
  });

  test("a TALENT-kind entry's on_hit clause IS reachable (gatherPilotHandlers) — mechanized", () => {
    const entry: OverlayEntry = {
      id: "t_test_talent:1",
      effects: [{ kind: "triggered", on: "attack", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
  });

  test("a PILOT_GEAR-kind entry's on_action_taken clause IS reachable (gatherPilotHandlers, ll0-dsl-primitives-6 P2) — mechanized", () => {
    const entry: OverlayEntry = {
      id: "pg_test_mobility_hardsuit",
      effects: [{ kind: "triggered", on: "action", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
  });

  test("the SAME pilot-gear-kind entry's on_trample clause is UNREACHABLE (no pilot-gear trample carrier is wired) — manual", () => {
    const entry: OverlayEntry = {
      id: "pg_test_unreachable_gear",
      effects: [{ kind: "triggered", on: "trample", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("manual");
    expect(cov.reasons.some((r) => r.includes("reachability gap"))).toBe(true);
  });

  test("a PILOT_GEAR-kind entry's on_damage_taken clause IS reachable (Stealth Hardsuit's shape — decisions/0166 at the attack window, decisions/0175 on the bus) — mechanized", () => {
    const entry: OverlayEntry = {
      id: "pg_test_damage_gear",
      effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    expect(classifyClause(entry.id, 0, entry.effects[0]!).tier).toBe("mechanized");
  });

  test("an UNCLASSIFIED (status-shaped) entry's triggered clause is left alone regardless of point — never falsely demoted", () => {
    const entry: OverlayEntry = {
      id: "Test Status Name",
      effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_heat", amount: 1 }] }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
  });

  test("a MODIFIER clause (not triggered) is never touched by the reachability check, regardless of kind", () => {
    const entry: OverlayEntry = {
      id: "ms_test_modifier_only",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized");
    expect(cov.reasons.some((r) => r.includes("reachability gap"))).toBe(false);
  });
});
