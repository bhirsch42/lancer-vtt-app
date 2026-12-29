/**
 * Unit tests for the family/`match` model — {@link evaluateMatch} against hand-built
 * {@link TriggerEvent} payloads, proving the evaluator's correctness in isolation from the
 * trigger bus that drives it.
 */

import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import { evaluateMatch, matchScalar, matchStringField, type AttackMatch, type MoveMatch, type SaveMatch, type StartTurnMatch } from "./family";
import type { ActionEvent, AttackEvent, MoveEvent, RoundEvent, SaveEvent, StatusEvent, TriggerEvent, TurnEvent } from "./predicate";

describe("matchScalar", () => {
  test("a literal number is exact-equal", () => {
    expect(matchScalar(3, 3)).toBe(true);
    expect(matchScalar(4, 3)).toBe(false);
  });
  test("a comparator object compares", () => {
    expect(matchScalar(2, { ">": 1 })).toBe(true);
    expect(matchScalar(1, { ">": 1 })).toBe(false);
    expect(matchScalar(1, { ">=": 1 })).toBe(true);
  });
  test("a comparator object with multiple ops is conjunctive", () => {
    expect(matchScalar(5, { ">": 1, "<": 10 })).toBe(true);
    expect(matchScalar(15, { ">": 1, "<": 10 })).toBe(false);
  });
  test("undefined actual never matches", () => {
    expect(matchScalar(undefined, 3)).toBe(false);
    expect(matchScalar(undefined, { ">": 1 })).toBe(false);
  });
});

describe("matchStringField", () => {
  test("a literal string is exact-equal", () => {
    expect(matchStringField("Rifle", "Rifle")).toBe(true);
    expect(matchStringField("Cannon", "Rifle")).toBe(false);
  });
  test("an array is any-of", () => {
    expect(matchStringField("Rifle", ["Rifle", "Cannon"])).toBe(true);
    expect(matchStringField("Launcher", ["Rifle", "Cannon"])).toBe(false);
  });
  test("undefined actual never matches", () => {
    expect(matchStringField(undefined, "Rifle")).toBe(false);
    expect(matchStringField(undefined, ["Rifle"])).toBe(false);
  });
});

describe("evaluateMatch — attack family", () => {
  const declared: AttackEvent = { family: "attack", phase: "declared", ranged: true, tech: false, weaponType: "Rifle", mount: "Main", firstAttackThisTurn: true };
  const resolvedHit: AttackEvent = { family: "attack", phase: "resolved", hit: true, crit: false, rawD20: 15, natural20: false, ranged: true, tech: false, weaponType: "Rifle", mount: "Main", firstAttackThisTurn: true };
  const resolvedCrit: AttackEvent = { family: "attack", phase: "resolved", hit: true, crit: true, rawD20: 20, natural20: true, ranged: false, tech: false, weaponType: "Melee", mount: "Main", firstAttackThisTurn: false };
  const resolvedMiss: AttackEvent = { family: "attack", phase: "resolved", hit: false, rawD20: 3, natural20: false, ranged: true, tech: false, weaponType: "Rifle", mount: "Main", firstAttackThisTurn: true };

  test("phase:'declared' matches only the declared fire", () => {
    const m: AttackMatch = { family: "attack", phase: "declared" };
    expect(evaluateMatch(m, declared)).toBe(true);
    expect(evaluateMatch(m, resolvedHit)).toBe(false);
  });

  test("hit:true matches the resolved hit, not the declared fire (double-fire avoidance)", () => {
    const m: AttackMatch = { family: "attack", hit: true };
    expect(evaluateMatch(m, resolvedHit)).toBe(true);
    expect(evaluateMatch(m, resolvedCrit)).toBe(true); // crit ⇒ hit
    expect(evaluateMatch(m, resolvedMiss)).toBe(false);
    // The load-bearing case: `hit` is `undefined` pre-roll — a resolved-only clause's
    // `hit: true` match must NOT spuriously match the declared fire (strict equality,
    // not an absent-means-false convention).
    expect(evaluateMatch(m, declared)).toBe(false);
  });

  test("hit:false ('on miss') matches only a real miss, never the undecided declared fire", () => {
    const m: AttackMatch = { family: "attack", hit: false };
    expect(evaluateMatch(m, resolvedMiss)).toBe(true);
    expect(evaluateMatch(m, resolvedHit)).toBe(false);
    expect(evaluateMatch(m, declared)).toBe(false); // undefined !== false
  });

  test("crit:true is the on_crit replacement — a hit-but-not-crit never matches", () => {
    const m: AttackMatch = { family: "attack", crit: true };
    expect(evaluateMatch(m, resolvedCrit)).toBe(true);
    expect(evaluateMatch(m, resolvedHit)).toBe(false);
  });

  test("weaponType any-of + ranged/tech/mount/firstAttackThisTurn fields compose conjunctively", () => {
    const m: AttackMatch = { family: "attack", ranged: true, weaponType: ["Rifle", "Cannon"], mount: "Main", firstAttackThisTurn: true };
    expect(evaluateMatch(m, resolvedHit)).toBe(true);
    expect(evaluateMatch(m, resolvedCrit)).toBe(false); // melee, not ranged
  });

  test("rawD20 comparator (natural_20-style gate) reads the raw roll", () => {
    const m: AttackMatch = { family: "attack", rawD20: { ">=": 20 } };
    expect(evaluateMatch(m, resolvedCrit)).toBe(true);
    expect(evaluateMatch(m, resolvedHit)).toBe(false);
  });

  test("an empty match ({family} only) matches any event of that family (vacuous conjunction)", () => {
    const m: AttackMatch = { family: "attack" };
    expect(evaluateMatch(m, declared)).toBe(true);
    expect(evaluateMatch(m, resolvedHit)).toBe(true);
  });

  test("family mismatch never matches", () => {
    const m: AttackMatch = { family: "attack", hit: true };
    const turnEvent: TurnEvent = { family: "start_turn" };
    expect(evaluateMatch(m, turnEvent)).toBe(false);
  });

  test("undefined event never matches", () => {
    const m: AttackMatch = { family: "attack" };
    expect(evaluateMatch(m, undefined)).toBe(false);
  });

  // `AttackMatch.actionId` — a system-carried on-hit clause's guard against firing on the
  // carrier's OTHER attacks (the measured over-grant: an equipped Markerlight system's clause
  // applying heat on the carrier's ORDINARY weapon attack, not just the Markerlight tech attack
  // itself). COMPOSITE, not bare — the discriminating case is proving `:0` vs `:1` on the SAME
  // item id, which a bare id structurally cannot express.
  describe("actionId (D8, `attack_action_id_match`)", () => {
    const markerlightHit: AttackEvent = { family: "attack", phase: "resolved", hit: true, tech: true, actionId: "ms_markerlight:0" };
    const otherIndexHit: AttackEvent = { family: "attack", phase: "resolved", hit: true, tech: true, actionId: "ms_markerlight:1" };
    const noActionIdHit: AttackEvent = { family: "attack", phase: "resolved", hit: true, tech: false }; // an ordinary weapon attack — no actionId set

    test("matches the exact composite id", () => {
      const m: AttackMatch = { family: "attack", hit: true, actionId: "ms_markerlight:0" };
      expect(evaluateMatch(m, markerlightHit)).toBe(true);
    });

    test("does NOT match a DIFFERENT action-array index on the SAME item — proves composite addressing discriminates where bare structurally can't (D1's reason for D8 too)", () => {
      const m: AttackMatch = { family: "attack", hit: true, actionId: "ms_markerlight:0" };
      expect(evaluateMatch(m, otherIndexHit)).toBe(false);
    });

    test("does NOT match a bare id — a bare pattern never matches a composite actual, and vice versa (exact string equality, no implicit stripping)", () => {
      const bareM: AttackMatch = { family: "attack", hit: true, actionId: "ms_markerlight" };
      expect(evaluateMatch(bareM, markerlightHit)).toBe(false);
      const compositeM: AttackMatch = { family: "attack", hit: true, actionId: "ms_markerlight:0" };
      // and the reverse direction: an event whose actionId happens to be bare never matches a
      // composite pattern.
      const bareActualHit: AttackEvent = { family: "attack", phase: "resolved", hit: true, actionId: "ms_markerlight" };
      expect(evaluateMatch(compositeM, bareActualHit)).toBe(false);
    });

    test("any-of array matches either listed composite id (ms_aggressive_system_sync's two tech-attack actions, rot-check §7)", () => {
      const m: AttackMatch = { family: "attack", hit: true, actionId: ["ms_aggressive_system_sync:0", "ms_aggressive_system_sync:1"] };
      const e0: AttackEvent = { family: "attack", phase: "resolved", hit: true, actionId: "ms_aggressive_system_sync:0" };
      const e1: AttackEvent = { family: "attack", phase: "resolved", hit: true, actionId: "ms_aggressive_system_sync:1" };
      const eOther: AttackEvent = { family: "attack", phase: "resolved", hit: true, actionId: "ms_markerlight:0" };
      expect(evaluateMatch(m, e0)).toBe(true);
      expect(evaluateMatch(m, e1)).toBe(true);
      expect(evaluateMatch(m, eOther)).toBe(false);
    });

    test("the carrier's OTHER (non-tech, no actionId) attack never matches — the over-grant this demand exists to close (rot-check §1's measured 2-heat-on-an-ordinary-attack case)", () => {
      const m: AttackMatch = { family: "attack", hit: true, actionId: "ms_markerlight:0" };
      expect(evaluateMatch(m, noActionIdHit)).toBe(false);
    });

    test("absent actionId on the pattern is a vacuous conjunct (doesn't narrow) — a clause with no actionId still matches whether or not the event carries one", () => {
      const m: AttackMatch = { family: "attack", hit: true };
      expect(evaluateMatch(m, markerlightHit)).toBe(true);
      expect(evaluateMatch(m, noActionIdHit)).toBe(true);
    });
  });
});

describe("evaluateMatch — the four lifecycle families", () => {
  test("a turn family matches only its own edge", () => {
    const e: TurnEvent = { family: "start_turn" };
    expect(evaluateMatch({ family: "start_turn" }, e)).toBe(true);
    expect(evaluateMatch({ family: "end_turn" }, e)).toBe(false);
  });

  test("a round family matches only its own edge", () => {
    const e: RoundEvent = { family: "end_round" };
    expect(evaluateMatch({ family: "end_round" }, e)).toBe(true);
    expect(evaluateMatch({ family: "start_round" }, e)).toBe(false);
  });

  test("cross-family: a turn match never matches a round event", () => {
    const e: RoundEvent = { family: "start_round" };
    const m: StartTurnMatch = { family: "start_turn" };
    expect(evaluateMatch(m, e)).toBe(false);
  });
});

describe("evaluateMatch — action/move families", () => {
  test("action any-of match", () => {
    const e: ActionEvent = { family: "action", actionId: "ram" };
    expect(evaluateMatch({ family: "action", actionId: "ram" }, e)).toBe(true);
    expect(evaluateMatch({ family: "action", actionId: ["boost", "ram"] }, e)).toBe(true);
    expect(evaluateMatch({ family: "action", actionId: "boost" }, e)).toBe(false);
  });

  test("action verb: a Lock On and a Scan share the quick_tech ledger id, and only the verb tells them apart", () => {
    const lockOn: ActionEvent = { family: "action", actionId: "quick_tech", verb: "lock_on" };
    const scan: ActionEvent = { family: "action", actionId: "quick_tech", verb: "scan" };
    const unverbed: ActionEvent = { family: "action", actionId: "quick_tech" };
    expect(evaluateMatch({ family: "action", verb: "lock_on" }, lockOn)).toBe(true);
    expect(evaluateMatch({ family: "action", verb: "lock_on" }, scan)).toBe(false);
    expect(evaluateMatch({ family: "action", verb: "lock_on" }, unverbed)).toBe(false);
    expect(evaluateMatch({ family: "action", actionId: "quick_tech" }, scan)).toBe(true);
  });

  test("move distance comparator (t_heavy_gunner:1's 'moves more than 1 space')", () => {
    const e: MoveEvent = { family: "move", distance: 3, from: squareCell(0, 0), to: squareCell(3, 0), voluntary: true };
    const m: MoveMatch = { family: "move", distance: { ">": 1 } };
    expect(evaluateMatch(m, e)).toBe(true);
    const short: MoveEvent = { family: "move", distance: 1, from: squareCell(0, 0), to: squareCell(1, 0), voluntary: true };
    expect(evaluateMatch(m, short)).toBe(false);
    // `voluntary` (`ll1-invade-options` 5.3, Banish): a walk the mover didn't choose doesn't match.
    expect(evaluateMatch({ family: "move", voluntary: true }, e)).toBe(true);
    expect(evaluateMatch({ family: "move", voluntary: true }, { ...e, voluntary: false })).toBe(false);
  });
});

describe("evaluateMatch — save/status families", () => {
  test("save phase + stat + dc", () => {
    const declared: SaveEvent = { family: "save", phase: "declared", stat: "hull", dc: 11 };
    const m: SaveMatch = { family: "save", phase: "declared", stat: "hull" };
    expect(evaluateMatch(m, declared)).toBe(true);
    expect(evaluateMatch({ family: "save", phase: "resolved" }, declared)).toBe(false);
    expect(evaluateMatch({ family: "save", dc: { ">=": 10 } }, declared)).toBe(true);
  });

  test("save cause any-of (free string, mirrors ForceSaveAtom.cause)", () => {
    const caused: SaveEvent = { family: "save", phase: "declared", stat: "agility", dc: 10, cause: "knockback" };
    expect(evaluateMatch({ family: "save", cause: "knockback" }, caused)).toBe(true);
    expect(evaluateMatch({ family: "save", cause: ["prone", "knockback"] }, caused)).toBe(true);
    expect(evaluateMatch({ family: "save", cause: "prone" }, caused)).toBe(false);
  });

  test("status change + name", () => {
    const lost: StatusEvent = { family: "status", change: "lost", status: "Skirmisher's Cover" };
    expect(evaluateMatch({ family: "status", change: "lost" }, lost)).toBe(true);
    expect(evaluateMatch({ family: "status", change: "gained" }, lost)).toBe(false);
    expect(evaluateMatch({ family: "status", status: "Skirmisher's Cover" }, lost)).toBe(true);
    expect(evaluateMatch({ family: "status", status: "Bolster" }, lost)).toBe(false);
  });

  test("status loss reason (event-engine-lifecycle D5): a reason match needs that reason", () => {
    const expired: StatusEvent = { family: "status", change: "lost", status: "Pause Engine Shield", reason: "expired" };
    const removed: StatusEvent = { ...expired, reason: "removed" };
    expect(evaluateMatch({ family: "status", change: "lost", reason: "expired" }, expired)).toBe(true);
    expect(evaluateMatch({ family: "status", change: "lost", reason: "expired" }, removed)).toBe(false);
    expect(evaluateMatch({ family: "status", change: "lost" }, removed)).toBe(true);
  });
});

describe("evaluateMatch — honestly-INERT families (no TriggerEvent payload yet)", () => {
  test("heat/track_damage/destruction always read false — nothing to match against", () => {
    // No TriggerEvent variant exists for these families, so there is no event fixture to
    // construct; the point is that the evaluator degrades to `false` rather than throwing
    // or silently matching, for family-completeness callers exercising the full union.
    expect(evaluateMatch({ family: "heat" }, undefined)).toBe(false);
    expect(evaluateMatch({ family: "track_damage" }, undefined)).toBe(false);
    expect(evaluateMatch({ family: "destruction" }, undefined)).toBe(false);
  });

  test("damage still reads false with no event — the family gained ONE real fact (Phase 7.2), not a general payload", () => {
    expect(evaluateMatch({ family: "damage" }, undefined)).toBe(false);
    // A DIFFERENT family's event never matches either (the `event?.family === match.family` guard).
    expect(evaluateMatch({ family: "damage", ranged: true }, { family: "attack", ranged: true })).toBe(false);
  });
});

describe("evaluateMatch — damage family: ranged (npc-features-fielded-roster Phase 7.2)", () => {
  test("ranged matches ranged, non-ranged matches non-ranged", () => {
    expect(evaluateMatch({ family: "damage", ranged: true }, { family: "damage", ranged: true })).toBe(true);
    expect(evaluateMatch({ family: "damage", ranged: false }, { family: "damage", ranged: false })).toBe(true);
  });

  test("a mismatched ranged fact does not match", () => {
    expect(evaluateMatch({ family: "damage", ranged: true }, { family: "damage", ranged: false })).toBe(false);
    expect(evaluateMatch({ family: "damage", ranged: false }, { family: "damage", ranged: true })).toBe(false);
  });

  test("an omitted match.ranged is vacuously true against any real event (family-only match)", () => {
    expect(evaluateMatch({ family: "damage" }, { family: "damage", ranged: true })).toBe(true);
    expect(evaluateMatch({ family: "damage" }, { family: "damage", ranged: false })).toBe(true);
  });
});

describe("evaluateMatch — damage family: dtype (npc-gaps 2.6)", () => {
  test("a dtype match holds when the event's types include it, mixed types included", () => {
    expect(evaluateMatch({ family: "damage", dtype: "energy" }, { family: "damage", dtypes: ["energy"] })).toBe(true);
    expect(evaluateMatch({ family: "damage", dtype: "energy" }, { family: "damage", dtypes: ["kinetic", "energy"] })).toBe(true);
  });

  test("another type, no types, or no dtypes field at all does not match", () => {
    expect(evaluateMatch({ family: "damage", dtype: "energy" }, { family: "damage", dtypes: ["kinetic"] })).toBe(false);
    expect(evaluateMatch({ family: "damage", dtype: "energy" }, { family: "damage", dtypes: [] })).toBe(false);
    expect(evaluateMatch({ family: "damage", dtype: "energy" }, { family: "damage" })).toBe(false);
  });

  test("an omitted match.dtype matches any type", () => {
    expect(evaluateMatch({ family: "damage" }, { family: "damage", dtypes: ["burn"] })).toBe(true);
  });
});

describe("TriggerEvent exhaustiveness sanity", () => {
  test("every TriggerEvent variant matches its own family's empty (vacuous) match", () => {
    const attack: TriggerEvent = { family: "attack", phase: "declared" };
    const turn: TriggerEvent = { family: "start_turn" };
    const round: TriggerEvent = { family: "end_round" };
    const action: TriggerEvent = { family: "action", actionId: "boost" };
    const move: TriggerEvent = { family: "move", distance: 2, from: squareCell(0, 0), to: squareCell(2, 0), voluntary: true };
    const save: TriggerEvent = { family: "save", phase: "resolved", stat: "hull", dc: 10 };
    const status: TriggerEvent = { family: "status", change: "lost", status: "Bolster" };
    const damage: TriggerEvent = { family: "damage", ranged: true };
    expect(evaluateMatch({ family: "attack" }, attack)).toBe(true);
    expect(evaluateMatch({ family: "start_turn" }, turn)).toBe(true);
    expect(evaluateMatch({ family: "end_round" }, round)).toBe(true);
    expect(evaluateMatch({ family: "action" }, action)).toBe(true);
    expect(evaluateMatch({ family: "move" }, move)).toBe(true);
    expect(evaluateMatch({ family: "save" }, save)).toBe(true);
    expect(evaluateMatch({ family: "status" }, status)).toBe(true);
    expect(evaluateMatch({ family: "damage" }, damage)).toBe(true);
  });
});
