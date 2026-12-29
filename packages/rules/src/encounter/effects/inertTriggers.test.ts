/**
 * Fixtures for the INERT bucket (`inertTriggers.ts`): an authored `triggered` clause bound to a
 * trigger point NOT in `firedTriggerPoints` is inert (loads, validates, never runs) — distinct
 * from `coverage.ts`'s tier classification, which only asks whether the clause's *ops* are
 * implemented, not whether its *trigger* ever fires.
 */

import { describe, expect, test } from "bun:test";
import type { OverlayEntry } from "./atoms";
import { inertTriggeredClauses, renderInertTriggers } from "./inertTriggers";
import { SEED_ENTRIES } from "./seedEntries";
import { classifyClause, coverageReport } from "./coverage";
import { FIRED_TRIGGER_POINTS } from "../resolve";
import { REGISTRY_CONSUMED_TRIGGER_POINTS } from "../reactionRegistry";

// Imported (not hand-duplicated) so this test can't silently drift from the real pinned
// list — `firedTriggerPoints.pin.test.ts` keeps `FIRED_TRIGGER_POINTS` itself honest.
const FIRED = FIRED_TRIGGER_POINTS;

describe("inertTriggeredClauses — synthetic fixtures", () => {
  test("a triggered clause bound to a never-firing trigger point is reported inert", () => {
    // The `heat` family has no fire site of any kind, so it is a valid "never fires" example.
    // (This used `damage` until `decisions/0175` put `damage` on the bus.)
    const entry: OverlayEntry = {
      id: "fixture_inert",
      effects: [
        { kind: "triggered", on: "destruction", effect: [{ op: "add_status", status: "Impaired", target: "self" }] },
      ],
    };
    expect(inertTriggeredClauses([entry], FIRED)).toEqual([{ entry: "fixture_inert", clause: 0, trigger: "destruction" }]);
  });

  test("a triggered clause bound to a firing trigger point is NOT inert", () => {
    const entry: OverlayEntry = {
      id: "fixture_live",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Impaired", target: "target" }] }],
    };
    expect(inertTriggeredClauses([entry], FIRED)).toEqual([]);
  });

  test("modifier/action/select clauses are never inert — the check only applies to `triggered`", () => {
    const entry: OverlayEntry = {
      id: "fixture_modifier",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }],
    };
    expect(inertTriggeredClauses([entry], FIRED)).toEqual([]);
  });

  test("a clause can be mechanized-by-vocabulary AND inert-by-trigger at once — the dishonesty this closes", () => {
    const entry: OverlayEntry = {
      id: "fixture_mechanized_but_inert",
      effects: [
        { kind: "triggered", on: "destruction", effect: [{ op: "add_status", status: "Impaired", target: "self" }] },
      ],
    };
    const cov = classifyClause(entry.id, 0, entry.effects[0]!);
    expect(cov.tier).toBe("mechanized"); // every op it uses is implemented...
    expect(inertTriggeredClauses([entry], FIRED)).toHaveLength(1); // ...but it never runs.
  });

  test("renderInertTriggers: empty bucket vs a populated one", () => {
    expect(renderInertTriggers([])).toContain("(none)");
    const text = renderInertTriggers([{ entry: "fixture_inert", clause: 0, trigger: "destruction" }]);
    expect(text).toContain("INERT");
    expect(text).toContain('fixture_inert#0 trigger="destruction"');
  });
});

// ── The INERT false-positive fix ───────────────────────────────────────────────────────
//
// The check must know about points consumed OUTSIDE the production trigger bus
// (`reactionRegistry.ts`'s `gatherReaction` interception window,
// `REGISTRY_CONSUMED_TRIGGER_POINTS`), not just `FIRED_TRIGGER_POINTS`.
describe("inertTriggeredClauses — registryConsumedPoints (Phase 4.2 false-positive fix)", () => {
  // Since `decisions/0175` every registry-consumed family is ALSO bus-fired, so no real family
  // reproduces the pre-fix false positive any more. The two tests below keep the union mechanism
  // pinned against a fired list that omits `damage` — the shape of the world before that change.
  const FIRED_WITHOUT_DAMAGE = FIRED.filter((f) => f !== "damage");

  test("a registry-consumed clause is reported inert against a fired list alone (the pre-fix false positive)", () => {
    const entry: OverlayEntry = {
      id: "fixture_reaction_content",
      effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_status", status: "Impaired", target: "self" }] }],
    };
    // 2-arg call (registryConsumedPoints defaults to []) — reproduces the false positive:
    // judged against the bus alone, live reaction content reads as dead.
    expect(inertTriggeredClauses([entry], FIRED_WITHOUT_DAMAGE)).toEqual([
      { entry: "fixture_reaction_content", clause: 0, trigger: "damage" },
    ]);
  });

  test("the SAME clause is NOT inert once REGISTRY_CONSUMED_TRIGGER_POINTS is threaded in (the fix)", () => {
    const entry: OverlayEntry = {
      id: "fixture_reaction_content",
      effects: [{ kind: "triggered", on: "damage", effect: [{ op: "add_status", status: "Impaired", target: "self" }] }],
    };
    expect(inertTriggeredClauses([entry], FIRED_WITHOUT_DAMAGE, REGISTRY_CONSUMED_TRIGGER_POINTS)).toEqual([]);
  });

  test("REGISTRY_CONSUMED_TRIGGER_POINTS names damage (gatherReaction) and attack (the outcome's replacements and reactions, third-party-reactions Phase 1) — the two families a reaction gather consumes (both also bus-fired today)", () => {
    expect(REGISTRY_CONSUMED_TRIGGER_POINTS).toEqual(["damage", "attack"]);
  });

  test("the check is NOT neutered by the fix — a genuinely never-consumed family (neither FIRED nor registry-consumed) is still reported inert", () => {
    // INERT keys at FAMILY granularity: a `where`/`match` can't be inert, only a family can,
    // and a family is wholly inert or wholly not. So a damage-dealt-vs-damage-taken split is
    // not expressible — both collapse into the SAME `"damage"` family. `"destruction"` is the
    // genuinely-dead family instead: zero authored content, no fire site, no registry
    // consumer, so it stays honestly INERT until something consumes it.
    expect(FIRED).not.toContain("destruction");
    expect(REGISTRY_CONSUMED_TRIGGER_POINTS).not.toContain("destruction");
    const entry: OverlayEntry = {
      id: "fixture_still_dead",
      effects: [{ kind: "triggered", on: "destruction", effect: [{ op: "add_status", status: "Impaired", target: "self" }] }],
    };
    expect(inertTriggeredClauses([entry], FIRED, REGISTRY_CONSUMED_TRIGGER_POINTS)).toEqual([
      { entry: "fixture_still_dead", clause: 0, trigger: "destruction" },
    ]);
  });

  test("a mixed overlay: the damage-family clause clears, the heat-family one stays inert — proves the union, not an all-or-nothing widening", () => {
    const entry: OverlayEntry = {
      id: "fixture_mixed",
      effects: [
        { kind: "triggered", on: "damage", effect: [{ op: "add_status", status: "Impaired", target: "self" }] },
        { kind: "triggered", on: "destruction", effect: [{ op: "add_status", status: "Impaired", target: "self" }] },
      ],
    };
    expect(inertTriggeredClauses([entry], FIRED, REGISTRY_CONSUMED_TRIGGER_POINTS)).toEqual([
      { entry: "fixture_mixed", clause: 1, trigger: "destruction" },
    ]);
  });
});

describe("inertTriggeredClauses — the real seed overlay (SEED_ENTRIES)", () => {
  // `SEED_ENTRIES` is intrinsics-only: Leadership Die's reduce offer, Argonaut Shield's
  // automatic split, and Bondmate's Intercede offer live in `packs/core-rulebook`, where their
  // faithfulness/inert-status proof sits with the pack's own entry tests.
  //
  // `turn_start` fires for real through `fireTrigger` (see `resolve.ts`'s
  // `resolveLifecycleTrigger` + the room's `applyActivation`/`applyEndTurn`/`applyEndRound` hook
  // chains), so `fx_turn_start_demo` (`seedEntries.ts`) is correctly absent from this report. The
  // fixture STAYS in `SEED_ENTRIES` (its own header: "do not migrate it and do not delete it")
  // because no equipment/status/pilot-effect id references it — a harmless no-op in play even
  // with its trigger point live. The POSITIVE half — an authored `turn_start` clause a real
  // combatant DOES carry actually firing — lives in `backend/src/lifecycleTriggers.test.ts`'s
  // "lifecycle trigger firing" suites; this file is about the INERT ledger, not about proving
  // the bus itself works.
  test("zero inert clauses remain in SEED_ENTRIES (fx_turn_start_demo's trigger now fires)", () => {
    const inert = inertTriggeredClauses(SEED_ENTRIES, FIRED);
    expect(inert).toEqual([]);
  });

  test("a real on_hit clause (Concussion Missiles, migrated to the pack) is NOT inert — landing where it always did", () => {
    // Local literal, appended for this ONE assertion only — the content itself lives in
    // packs/core-rulebook/entries/weapons/concussion-missiles.ts .
    const concussionMissiles: OverlayEntry = {
      id: "mw_concussion_missiles",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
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
    const entries = [...SEED_ENTRIES, concussionMissiles];
    const inert = inertTriggeredClauses(entries, FIRED);
    expect(inert.some((t) => t.entry === "mw_concussion_missiles")).toBe(false);
    // And confirm it's still mechanized in the ordinary coverage report, unaffected by this check.
    const report = coverageReport(entries);
    const cm = report.perClause.find((c) => c.entry === "mw_concussion_missiles");
    expect(cm?.tier).toBe("mechanized");
  });
});
