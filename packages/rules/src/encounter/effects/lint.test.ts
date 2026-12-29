/**
 * The v1 authoring-lint local rules — one firing + one non-firing case per rule.
 * `ms_stable_structure`'s real shipped
 * clauses ship as an explicit regression fixture (rule 9's own doc explains why: a future
 * builder must not be able to simplify the allowlist into the over-firing shape).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { OverlayEntry, EffectEntry } from "./atoms";
import { lintEntryLocal, lintCorpusLocal, lintCorpusGlobal, type LintFinding } from "./lint";

function entry(id: string, effects: EffectEntry[]): OverlayEntry {
  return { id, effects };
}

function rules(findings: LintFinding[]): string[] {
  return findings.map((f) => f.rule);
}

describe("lintEntryLocal — rule 1: attacker ref on a family/action that doesn't bind it", () => {
  test("FIRES: attacker on a turn-family triggered clause → error (post-D1, no self fallback)", () => {
    const e = entry("t_fixture_attacker_turn", [
      {
        kind: "triggered",
        on: "start_turn",
        condition: { op: "has_status", who: "attacker", status: "Prone" },
        effect: [],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "attacker-unbound");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.locator).toBe("condition.who");
  });

  test("FIRES: attacker as in_area's source on a turn-family clause", () => {
    const e = entry("t_fixture_attacker_in_area", [
      { kind: "triggered", on: "start_turn", condition: { op: "in_area", who: "self", source: "attacker" }, effect: [] },
    ]);
    expect(lintEntryLocal(e).filter((f) => f.rule === "attacker-unbound").map((f) => f.locator)).toEqual(["condition.source"]);
  });

  test("does not fire: attacker on an attack-family clause (genuinely bound)", () => {
    const e = entry("t_fixture_attacker_attack", [
      {
        kind: "triggered",
        on: "attack",
        condition: { op: "has_status", who: "attacker", status: "Prone" },
        effect: [],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("attacker-unbound");
  });

  test("FIRES (warn, not error): attacker on an action clause → aliased to the activator", () => {
    const e = entry("t_fixture_attacker_action", [
      {
        kind: "action",
        activation: "quick",
        condition: { op: "has_status", who: "attacker", status: "Prone" },
        effect: [],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "attacker-aliased");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("warn");
  });
});

describe("lintEntryLocal — rule 2: target ref at a lifecycle family", () => {
  test("FIRES: target on a move-family clause → warn (aliased to the carrier)", () => {
    const e = entry("t_fixture_target_move", [
      {
        kind: "triggered",
        on: "move",
        effect: [{ op: "add_status", status: "Impaired", target: "target" }],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "target-aliased");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("warn");
    expect(found[0]!.locator).toBe("effect[0].target");
  });

  test("does not fire: target on a SAVE-family clause — 0116's own corrected shape (genuinely bound, NOT lifecycle-aliased)", () => {
    const e = entry("t_fixture_target_save", [
      {
        kind: "triggered",
        on: "save",
        effect: [{ op: "add_status", status: "Impaired", target: "target" }],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("target-aliased");
  });

  test("does not fire: target on an action clause — ambiguous, flagging would be a false positive on caller-supplied binding", () => {
    const e = entry("t_fixture_target_action", [
      {
        kind: "action",
        activation: "quick",
        effect: [{ op: "add_status", status: "Impaired", target: "target" }],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("target-aliased");
  });

  test("does not fire inside an area atom's body or where: there `target` is the enumerated member (Panopticon's turn-end pick)", () => {
    const e = entry("t_fixture_target_area", [
      {
        kind: "triggered",
        on: "end_turn",
        effect: [
          {
            op: "choose_from_area",
            prompt: "pick",
            in: { shape: "disk", size: 5, origin: "self", select: "character", where: { op: "line_of_sight", who: "self", relativeTo: "target" } },
            as: "target",
            effect: [{ op: "add_status", status: "Lock On", target: "target" }],
          },
          { op: "add_status", status: "Impaired", target: "target" },
        ],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "target-aliased");
    expect(found.map((f) => f.locator)).toEqual(["effect[1].target"]);
  });
});

describe("lintEntryLocal — rule 3: partner ref on a non-modifier clause", () => {
  test("FIRES: partner on a triggered clause's atom field → error", () => {
    const e = entry("t_fixture_partner_triggered", [
      {
        kind: "triggered",
        on: "attack",
        effect: [{ op: "add_status", status: "Marked", target: "target", partner: "partner" }],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "partner-unbound");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.locator).toBe("effect[0].partner");
  });

  test("does not fire: partner in a modifier's condition (PredicateContext.actors CAN carry partner there)", () => {
    const e = entry("t_fixture_partner_modifier", [
      {
        kind: "modifier",
        condition: { op: "attacker_is", who: "partner" },
        mod: { targetAccuracy: 1 },
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("partner-unbound");
  });
});

describe("lintEntryLocal — rule 4: has_status source:carrier outside a carrierSource-threading path", () => {
  test("FIRES: has_status source:carrier on a plain on_hit (attack) triggered clause → error", () => {
    const e = entry("t_fixture_hsfs_attack", [
      {
        kind: "triggered",
        on: "attack",
        condition: { op: "has_status", who: "target", status: "Mark", source: "carrier" },
        effect: [],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "carrier-source-unreachable");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
  });

  test("does not fire: has_status source:carrier on the REAL Covering Fire Watcher shape (on:damage, automatic, non-protector — compileAutomaticOutcome threads carrierSource)", () => {
    const e = entry("Covering Fire Watcher", [
      {
        kind: "triggered",
        on: "damage",
        condition: { op: "has_status", who: "attacker", status: "Covering Fire Mark", source: "carrier" },
        effect: [
          { op: "remove_status_from_source", status: "Covering Fire Mark" },
          { op: "remove_status_from_source", status: "Covering Fire Watcher" },
        ],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("carrier-source-unreachable");
  });

  test("FIRES: has_status source:carrier on an on:damage OPTIONAL (offer) clause is still dead — compileAuthoredOffers does NOT thread carrierSource despite the tracker's broader prose", () => {
    const e = entry("t_fixture_hsfs_damage_optional", [
      {
        kind: "triggered",
        on: "damage",
        optional: true,
        condition: { op: "has_status", who: "attacker", status: "Mark", source: "carrier" },
        effect: [],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "carrier-source-unreachable");
    expect(found.length).toBe(1);
  });

  test("does not fire: has_status source:carrier on an on:move optional clause (compileAuthoredMoveReactionOffers threads carrierSource)", () => {
    const e = entry("t_fixture_hsfs_move", [
      {
        kind: "triggered",
        on: "move",
        optional: true,
        condition: { op: "has_status", who: "attacker", status: "Mark", source: "carrier" },
        effect: [],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("carrier-source-unreachable");
  });
});

describe("lintEntryLocal — rule 5: match.ranged === false complement encoding", () => {
  test("FIRES: match: { ranged: false } on an attack clause → warn", () => {
    const e = entry("t_fixture_ranged_false", [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", ranged: false },
        effect: [],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "ranged-false-complement");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("warn");
  });

  test("does not fire: match: { weaponType: 'Melee' } — the honest positive fact", () => {
    const e = entry("t_fixture_weapon_type_melee", [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", weaponType: "Melee" },
        effect: [],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("ranged-false-complement");
  });

  test("does not fire: match: { ranged: false, tech: false } — the tech complement is closed", () => {
    const e = entry("t_fixture_ranged_false_tech_false", [{ kind: "modifier", match: { family: "attack", ranged: false, tech: false }, mod: { attackerAccuracy: 1 } }]);
    expect(rules(lintEntryLocal(e))).not.toContain("ranged-false-complement");
  });
});

describe("lintEntryLocal — rule 6: split_pending_damage / redirect_pending_damage outside a damage clause", () => {
  test("FIRES: split_pending_damage on a status-family (lifecycle) clause → error", () => {
    const e = entry("t_fixture_split_wrong_family", [
      { kind: "triggered", on: "status", effect: [{ op: "split_pending_damage" }] },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "pending-damage-atom-outside-damage");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
  });

  test("does not fire: redirect_pending_damage on an on:damage clause", () => {
    const e = entry("t_fixture_redirect_damage", [
      { kind: "triggered", on: "damage", optional: true, protector: true, effect: [{ op: "redirect_pending_damage" }] },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("pending-damage-atom-outside-damage");
  });
});

describe("lintEntryLocal — rule 6: the declared window reads resist_pending_damage", () => {
  const declared = (effect: { op: "resist_pending_damage" | "split_pending_damage" }[], over: Record<string, unknown> = {}) =>
    lintEntryLocal(entry("ms_fixture_blink", [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, optional: true, bystander: true, effect, ...over }])).filter(
      (f) => f.rule === "pending-damage-atom-outside-damage",
    );

  test("does not fire: resist_pending_damage on a declared-phase bystander offer", () => {
    expect(declared([{ op: "resist_pending_damage" }])).toEqual([]);
  });

  test("FIRES: split_pending_damage there, and resist_pending_damage on a resolved-phase bystander offer", () => {
    expect(declared([{ op: "split_pending_damage" }]).map((f) => f.locator)).toEqual(["effect[0]"]);
    expect(declared([{ op: "resist_pending_damage" }], { match: { family: "attack" } }).map((f) => f.severity)).toEqual(["error"]);
  });
});

describe("lintEntryLocal — rule 6's extension: a pending-damage atom on an automatic on:damage clause (decisions/0175)", () => {
  test("FIRES: split_pending_damage on an automatic on:damage clause (Argonaut Shield's shape) → warn, not error", () => {
    const e = entry("t_fixture_split_bus", [{ kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] }]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "pending-damage-atom-at-damage-bus");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("warn");
    expect(rules(lintEntryLocal(e))).not.toContain("pending-damage-atom-outside-damage");
  });

  test("does not fire: an optional or protector on:damage clause never reaches the bus", () => {
    const offer = entry("t_fixture_reduce_offer", [{ kind: "triggered", on: "damage", optional: true, effect: [{ op: "reduce_pending_damage", dice: { count: 1, sides: 6 } }] }]);
    const protector = entry("t_fixture_redirect_protector", [{ kind: "triggered", on: "damage", optional: true, protector: true, effect: [{ op: "redirect_pending_damage" }] }]);
    expect(rules(lintEntryLocal(offer))).not.toContain("pending-damage-atom-at-damage-bus");
    expect(rules(lintEntryLocal(protector))).not.toContain("pending-damage-atom-at-damage-bus");
  });

  test("does not fire: an automatic on:damage clause with no pending-damage atom (Stealth Hardsuit's shape)", () => {
    const e = entry("t_fixture_clear_on_damage", [{ kind: "triggered", on: "damage", effect: [{ op: "remove_status", status: "Invisible", target: "self" }] }]);
    expect(rules(lintEntryLocal(e))).not.toContain("pending-damage-atom-at-damage-bus");
  });
});

describe("lintEntryLocal — rule 8: a {VAL} placeholder on a non-tg_ entry", () => {
  test("FIRES: {VAL} on a system (ms_) entry's modifier field → warn", () => {
    const e = entry("ms_fixture_val_on_system", [
      {
        kind: "modifier",
        // deliberately loose: {VAL} is authored where the strict type says `number`
        // (the on-disk shape is a superset — schema.ts's own doc).
        mod: { attackerAccuracy: "{VAL}" as unknown as number },
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "val-placeholder-non-tag");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("warn");
  });

  test("does not fire: {VAL} on a tg_ tag entry (the designed binding site)", () => {
    const e = entry("tg_fixture_val_on_tag", [
      { kind: "modifier", mod: { tag: { name: "knockback", val: "{VAL}" as unknown as number } } },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("val-placeholder-non-tag");
  });
});

describe("lintEntryLocal — rule 9: a modifier clause on a system carrier feeding the attack fold (defect C)", () => {
  // `resolve/attackModifiers.ts`'s `atkMods`/`tgtMods` gather `seedSystemModifiers` too, so `attackerAccuracy`
  // on a system carrier IS reachable — see the "does NOT fire" case just below, which pins it.
  test("FIRES: ignoreDifficulty on a system (ms_) modifier clause → error — the to-hit reads it only off the firing weapon's own entry", () => {
    const e = entry("ms_fixture_attack_fold", [{ kind: "modifier", mod: { ignoreDifficulty: true } }]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "system-modifier-attack-fold-unreachable");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
  });

  test("does NOT fire: attackerAccuracy on a system (ms_) modifier clause — D5 wired seedSystemModifiers into resolve/attackModifiers.ts's atkMods, so this is now genuinely reachable", () => {
    const e = entry("ms_fixture_attack_fold_reachable", [{ kind: "modifier", mod: { attackerAccuracy: 1 } }]);
    expect(rules(lintEntryLocal(e))).not.toContain("system-modifier-attack-fold-unreachable");
  });

  test("does not fire: attackerAccuracy on a NON-system (talent) modifier clause — the attacker/target fold DOES gather pilot effects", () => {
    const e = entry("t_fixture_attack_fold:1", [{ kind: "modifier", mod: { attackerAccuracy: 1 } }]);
    expect(rules(lintEntryLocal(e))).not.toContain("system-modifier-attack-fold-unreachable");
  });

  test("REGRESSION FIXTURE: ms_stable_structure's real shipped clauses (saveCheckBonus + saveScope only) — must NOT be flagged", () => {
    const e = entry("ms_stable_structure", [
      { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "prone" } } },
      { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "knockback" } } },
    ]);
    expect(lintEntryLocal(e)).toEqual([]);
  });
});

describe("lintEntryLocal — rule 10: a requiresOptIn clause missing its name (Phase 1, D4) or its authored default (Phase 2, D9)", () => {
  test("FIRES: requiresOptIn: true with no name → error — the checkbox answer has no key to record under", () => {
    const e = entry("t_fixture_optin_unnamed", [
      { kind: "triggered", on: "attack", requiresOptIn: true, optInDefault: true, effect: [{ op: "add_status", status: "Prone", target: "target" }] },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "requires-optin-needs-name");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.locator).toBe("name");
  });

  test("FIRES: requiresOptIn: true with no optInDefault → error — the UI pre-fill would be an unstated fallback, not an authored judgment", () => {
    const e = entry("t_fixture_optin_undefaulted", [
      {
        kind: "triggered",
        on: "attack",
        requiresOptIn: true,
        name: "prone_rider",
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    ]);
    const found = lintEntryLocal(e).filter((f) => f.rule === "requires-optin-needs-default");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.locator).toBe("optInDefault");
  });

  test("FIRES BOTH: a bare requiresOptIn owes both fields, and each is reported separately so an author fixing one still sees the other", () => {
    const e = entry("t_fixture_optin_bare", [
      { kind: "triggered", on: "attack", requiresOptIn: true, effect: [{ op: "add_status", status: "Prone", target: "target" }] },
    ]);
    expect(rules(lintEntryLocal(e)).filter((r) => r.startsWith("requires-optin-")).sort()).toEqual([
      "requires-optin-needs-default",
      "requires-optin-needs-name",
    ]);
  });

  test("does not fire: requiresOptIn: true with a name AND optInDefault: true — the servable shape", () => {
    const e = entry("t_fixture_optin_named", [
      {
        kind: "triggered",
        on: "attack",
        requiresOptIn: true,
        name: "prone_rider",
        optInDefault: true,
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    ]);
    expect(rules(lintEntryLocal(e)).filter((r) => r.startsWith("requires-optin-"))).toEqual([]);
  });

  // The load-bearing negative case for the `optInDefault` requirement. `optInDefault: false` is
  // a REAL authored judgment
  // ("this rider is situational — start unticked"), and it is falsy, so a rule written as
  // `if (!clause.optInDefault)` would reject exactly the deliberate default-off authoring the
  // requirement exists to elicit. This test is what distinguishes "the author stated false"
  // from "the author stated nothing".
  test("does not fire: optInDefault: FALSE is an authored judgment, not a missing one — falsy but present", () => {
    const e = entry("t_fixture_optin_default_off", [
      {
        kind: "triggered",
        on: "attack",
        requiresOptIn: true,
        name: "situational_rider",
        optInDefault: false,
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    ]);
    expect(rules(lintEntryLocal(e))).not.toContain("requires-optin-needs-default");
  });

  test("does not fire: no requiresOptIn at all (the overwhelming common case — an ordinary named reaction)", () => {
    const e = entry("t_fixture_no_optin", [
      { kind: "triggered", on: "damage", protector: true, name: "intercede", effect: [] },
    ]);
    expect(rules(lintEntryLocal(e)).filter((r) => r.startsWith("requires-optin-"))).toEqual([]);
  });

  // Every fire site in `resolve/triggers.ts` except `resolveActionTakenTrigger` threads no
  // `ChoiceSource`, so a fully servable opt-in clause on its family declines forever
  // (`regenerator-monstrosity.test.ts` pins the lifecycle engine half; the source pin below keeps
  // this list honest against the fire sites themselves).
  for (const on of ["status", "move", "trample", "damage", "start_turn", "end_turn", "start_round", "end_round"] as const) {
    test(`FIRES: a servable requiresOptIn clause on "${on}" → error — its fire site records no answer, so it never fires`, () => {
      const e = entry(`t_fixture_optin_${on}`, [
        { kind: "triggered", on, requiresOptIn: true, name: "heal_rider", optInDefault: true, effect: [{ op: "heal", amount: 5, target: "self" }] },
      ]);
      const found = lintEntryLocal(e).filter((f) => f.rule.startsWith("requires-optin-"));
      expect(found.map((f) => [f.rule, f.severity, f.locator])).toEqual([["requires-optin-unanswerable-family", "error", "requiresOptIn"]]);
    });
  }

  // The families whose fire sites DO thread recorded answers stay clean.
  for (const on of ["attack", "action", "save"] as const) {
    test(`does not fire: a servable requiresOptIn clause on "${on}" — its fire site threads the recorded answer`, () => {
      const e = entry(`t_fixture_optin_ok_${on}`, [
        { kind: "triggered", on, requiresOptIn: true, name: "heal_rider", optInDefault: true, effect: [{ op: "heal", amount: 5, target: "self" }] },
      ]);
      expect(rules(lintEntryLocal(e)).filter((r) => r.startsWith("requires-optin-"))).toEqual([]);
    });
  }

  // The source half: each fire site the finding names really passes no `choices` to its
  // `fireTrigger` call, and the one `resolve/triggers.ts` site that does is not named. If a fire
  // site starts threading answers, this fails until its family leaves the lint table.
  test("pin: the fire sites the finding names pass no choices; resolveActionTakenTrigger does", () => {
    const src = readFileSync(new URL("../resolve/triggers.ts", import.meta.url), "utf8");
    const body = (fn: string): string => {
      const start = src.indexOf(`export function ${fn}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = src.indexOf("\nexport ", start + 1);
      return src.slice(start, next === -1 ? undefined : next);
    };
    const named = new Set<string>();
    for (const on of ["status", "move", "trample", "damage", "start_turn", "end_turn", "start_round", "end_round"] as const) {
      const e = entry(`t_fixture_pin_${on}`, [{ kind: "triggered", on, requiresOptIn: true, name: "r", optInDefault: true, effect: [] }]);
      const msg = lintEntryLocal(e).find((f) => f.rule === "requires-optin-unanswerable-family")?.message ?? "";
      const fn = /`(resolve\w+)`/.exec(msg)?.[1];
      expect(fn).toBeDefined();
      named.add(fn!);
    }
    expect(named.has("resolveActionTakenTrigger")).toBe(false);
    for (const fn of named) {
      expect(body(fn)).toContain("fireTrigger(");
      // `resolveLifecycleTrigger` threads the end-turn intent's prompt answers (Panopticon's free
      // Lock On), but no surface records an `optIn:` answer on `request_end_turn`, so an opt-in
      // clause there still never fires.
      if (fn !== "resolveLifecycleTrigger") expect(body(fn)).not.toMatch(/\bchoices\b/);
    }
    expect(body("resolveActionTakenTrigger")).toMatch(/fireTrigger\("action"[\s\S]*choices:/);
  });

  test("does not fire: requiresOptIn on a non-triggered clause is not applicable (the schema doesn't even allow it, but the rule stays defensive)", () => {
    const e = entry("t_fixture_optin_modifier", [{ kind: "modifier", mod: { attackerAccuracy: 1 } }]);
    expect(rules(lintEntryLocal(e)).filter((r) => r.startsWith("requires-optin-"))).toEqual([]);
  });
});

describe("lintCorpusLocal", () => {
  test("flattens findings across multiple entries", () => {
    const clean = entry("t_clean:1", [{ kind: "modifier", mod: { attackerAccuracy: 1 } }]);
    // `ignoreDifficulty` (not `attackerAccuracy`, which IS reachable for a system carrier) is
    // the "dirty" example: structurally unreachable (see rule 9's own describe block above).
    const dirty = entry("ms_dirty", [{ kind: "modifier", mod: { ignoreDifficulty: true } }]);
    const findings = lintCorpusLocal([clean, dirty]);
    expect(findings.length).toBe(1);
    expect(findings[0]!.entry).toBe("ms_dirty");
  });
});

describe("lintCorpusGlobal — the dead-status-read global rule (Phase 2, D5 — needs the whole corpus)", () => {
  test("FIRES: a has_status read on a status that is not intrinsic, not entry-defined, never add_status'd, and not hardcoded-engine-applied → error", () => {
    const reader = entry("t_fixture_dead_status_read:1", [
      { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Totally Made Up Status" }, effect: [] },
    ]);
    const found = lintCorpusGlobal([reader]).filter((f) => f.rule === "dead-status-read");
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.entry).toBe("t_fixture_dead_status_read:1");
    expect(found[0]!.locator).toBe("condition.status");
  });

  test("FIRES: a remove_status atom on a dead status name → error", () => {
    const reader = entry("t_fixture_dead_status_remove:1", [
      { kind: "triggered", on: "start_turn", effect: [{ op: "remove_status", status: "Also Made Up", target: "self" }] },
    ]);
    const found = lintCorpusGlobal([reader]).filter((f) => f.rule === "dead-status-read");
    expect(found.length).toBe(1);
    expect(found[0]!.locator).toBe("effect[0].status");
  });

  test("does not fire: an intrinsic status (source 1)", () => {
    const reader = entry("t_fixture_intrinsic_read:1", [
      { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Prone" }, effect: [] },
    ]);
    expect(lintCorpusGlobal([reader])).toEqual([]);
  });

  test("does not fire: a status defined by its own entry elsewhere in the corpus (source 2)", () => {
    const definer = entry("Lock On", [{ kind: "modifier", mod: { targetAccuracy: 1 } }]);
    const reader = entry("t_fixture_entry_defined_read:1", [
      { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Lock On" }, effect: [] },
    ]);
    expect(lintCorpusGlobal([definer, reader])).toEqual([]);
  });

  test("does not fire: a status add_status'd by another entry in the corpus, even with no defining entry of its own (source: add_status'd anywhere)", () => {
    const minter = entry("t_fixture_minter:1", [
      { kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Freshly Minted Marker", target: "self" }] },
    ]);
    const reader = entry("t_fixture_minted_read:1", [
      { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Freshly Minted Marker" }, effect: [] },
    ]);
    expect(lintCorpusGlobal([minter, reader])).toEqual([]);
  });

  test("does not fire: a hardcoded-engine-applied status (source 3, defect B) — Destroyed, read by no entry and add_status'd by none", () => {
    const reader = entry("t_fixture_hardcoded_read:1", [
      { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Destroyed" }, effect: [] },
    ]);
    expect(lintCorpusGlobal([reader])).toEqual([]);
  });

  /**
   * **The load-bearing regression fixtures** (`pack-content-validation-lint.md`'s "the most
   * load-bearing measurement in the plan"). The NAIVE dead-status rule ("a status is
   * `add_status`'d but no entry defines its mechanics") produces four false positives on the
   * real corpus. This rule must score ZERO on all four — each is `add_status`'d somewhere,
   * which alone clears source (c), independent of whether a defining entry exists. Shipped as
   * explicit named fixtures so a future builder can't quietly simplify this rule back into the
   * naive, false-positive-producing shape.
   */
  describe("the four legitimate self-minted markers — mandatory regression fixtures, must NOT be flagged", () => {
    test("Soft Cover (ms_pattern_a_smoke_charges) — add_status'd, no defining entry, still clean", () => {
      const minter = entry("ms_pattern_a_smoke_charges", [
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Soft Cover", target: "target" }] },
      ]);
      const reader = entry("t_fixture_soft_cover_read:1", [
        { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "target", status: "Soft Cover" }, effect: [] },
      ]);
      expect(lintCorpusGlobal([minter, reader])).toEqual([]);
    });

    test("Prowling (t_infiltrator:1) — add_status'd, no defining entry, still clean", () => {
      const minter = entry("t_infiltrator:1", [
        { kind: "triggered", on: "move", effect: [{ op: "add_status", status: "Prowling", target: "self" }] },
      ]);
      const reader = entry("t_fixture_prowling_read:1", [
        { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Prowling" }, effect: [] },
      ]);
      expect(lintCorpusGlobal([minter, reader])).toEqual([]);
    });

    test("Juggernaut Charged (t_juggernaut:1) — add_status'd, no defining entry, still clean", () => {
      const minter = entry("t_juggernaut:1", [
        { kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Juggernaut Charged", target: "self" }] },
      ]);
      const reader = entry("t_fixture_juggernaut_read:1", [
        { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Juggernaut Charged" }, effect: [] },
      ]);
      expect(lintCorpusGlobal([minter, reader])).toEqual([]);
    });

    test("Skirmisher's Cover (t_skirmisher:1) — add_status'd, no defining entry, still clean", () => {
      const minter = entry("t_skirmisher:1", [
        { kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Skirmisher's Cover", target: "self" }] },
      ]);
      const reader = entry("t_fixture_skirmisher_read:1", [
        { kind: "triggered", on: "start_turn", condition: { op: "has_status", who: "self", status: "Skirmisher's Cover" }, effect: [] },
      ]);
      expect(lintCorpusGlobal([minter, reader])).toEqual([]);
    });

    test("the NAIVE variant (add_status'd-but-no-defining-entry) would flag all four — proving this rule's shape is doing real work, not accidentally coincidental", () => {
      // A minimal re-implementation of the REJECTED naive rule, inline, to prove by construction
      // that these four markers are exactly the case it over-fires on — this is not asserted
      // against production code (there is none — it was never shipped), just documentation-by-proof.
      const entriesById = new Map<string, OverlayEntry>();
      const markers = [
        entry("ms_pattern_a_smoke_charges", [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Soft Cover", target: "target" }] }]),
        entry("t_infiltrator:1", [{ kind: "triggered", on: "move", effect: [{ op: "add_status", status: "Prowling", target: "self" }] }]),
        entry("t_juggernaut:1", [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Juggernaut Charged", target: "self" }] }]),
        entry("t_skirmisher:1", [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Skirmisher's Cover", target: "self" }] }]),
      ];
      for (const m of markers) entriesById.set(m.id, m);
      const addedNames = new Set<string>();
      for (const e of markers) for (const c of e.effects) for (const a of "effect" in c ? c.effect : []) if (a.op === "add_status") addedNames.add(a.status);
      const naiveFlags = [...addedNames].filter((name) => !entriesById.has(name));
      expect(naiveFlags.sort()).toEqual(["Juggernaut Charged", "Prowling", "Skirmisher's Cover", "Soft Cover"]);
      // ...and the REAL rule flags none of them (proven individually above).
      expect(lintCorpusGlobal(markers)).toEqual([]);
    });
  });
});

/**
 * `source-override-misread` — `AddStatusAtom.sourceOverride` stamps an ITEM id into
 * `StatusInstance.source`, which four runtime consumers read as a combatant id. One firing case
 * per consumer, plus the one shipped shape (Type-I Flight) that must stay clean.
 */
describe("lintCorpusGlobal — source-override-misread (sourceOverride vs the combatant-reading consumers)", () => {
  const ITEM = "ms_fixture_item";
  const grant = (extra: Record<string, unknown> = {}): OverlayEntry =>
    entry(ITEM, [
      { kind: "action", activation: "free", effect: [{ op: "add_status", status: "Fixture Mark", target: "self", sourceOverride: ITEM, ...extra }] },
    ]);
  const misreads = (entries: OverlayEntry[]): LintFinding[] => lintCorpusGlobal(entries).filter((f) => f.rule === "source-override-misread");

  test("FIRES: the grant's own `until` is a who:\"source\" turn expiry (durationBus.ts would never match the item id)", () => {
    const found = misreads([grant({ until: { kind: "turn", edge: "end", who: "source" } })]);
    expect(found.length).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.entry).toBe(ITEM);
    expect(found[0]!.locator).toBe("effect[0].until.who");
  });

  test("FIRES: another entry removes the same status with remove_status_from_source (case-insensitive name)", () => {
    const remover = entry("t_fixture_remover:1", [{ kind: "triggered", on: "start_turn", effect: [{ op: "remove_status_from_source", status: "fixture mark" }] }]);
    const found = misreads([grant(), remover]);
    expect(found.map((f) => [f.entry, f.clause, f.locator])).toEqual([
      [ITEM, 0, "effect[0].sourceOverride"],
      // ...and on the consumer, so a pack adding the remover against a seed override still fails its own build
      ["t_fixture_remover:1", 0, "effect[0]"],
    ]);
  });

  test("FIRES: the status's own entry carries a triggered clause (gatherStatusHandlers threads source as carrierSource)", () => {
    const definer = entry("Fixture Mark", [{ kind: "triggered", on: "move", optional: true, effect: [] }]);
    const found = misreads([grant(), definer]);
    expect(found.map((f) => [f.entry, f.clause, f.locator])).toEqual([
      [ITEM, 0, "effect[0].sourceOverride"],
      ["Fixture Mark", 0, "on"],
    ]);
  });

  test("FIRES: another entry reads the status with has_status source { actor } (predicate.ts resolves a combatant id)", () => {
    const reader = entry("t_fixture_reader:1", [
      {
        kind: "modifier",
        condition: { op: "and", preds: [{ op: "has_status", who: "target", status: "Fixture Mark", source: { actor: "attacker" } }] },
        mod: { immunity: [{ kind: "status", name: "Prone" }] },
      },
    ]);
    const found = misreads([grant(), reader]);
    expect(found.map((f) => [f.entry, f.clause, f.locator])).toEqual([
      [ITEM, 0, "effect[0].sourceOverride"],
      ["t_fixture_reader:1", 0, "condition.preds[0].source"],
    ]);
  });

  test("FIRES: a has_status source \"carrier\" reader inside an `if` cond", () => {
    const reader = entry("t_fixture_reader:1", [
      { kind: "action", activation: "free", effect: [{ op: "if", cond: { op: "has_status", who: "self", status: "Fixture Mark", source: "carrier" }, then: [] }] },
    ]);
    expect(misreads([grant(), reader]).map((f) => f.locator)).toEqual(["effect[0].sourceOverride", "effect[0].cond.source"]);
  });

  test("does not fire: a has_status source { id } reader (the intended pairing) or a source-less reader", () => {
    const reader = entry("t_fixture_reader:1", [
      { kind: "modifier", condition: { op: "has_status", who: "target", status: "Fixture Mark", source: { id: ITEM } }, mod: { immunity: [{ kind: "status", name: "Prone" }] } },
      { kind: "modifier", condition: { op: "has_status", who: "target", status: "Fixture Mark" }, mod: { immunity: [{ kind: "status", name: "Prone" }] } },
    ]);
    expect(misreads([grant(), reader])).toEqual([]);
  });

  test("FIRES inside nested control flow (an `if` body)", () => {
    const nested = entry(ITEM, [
      {
        kind: "action",
        activation: "free",
        effect: [{ op: "if", cond: { op: "has_status", who: "self", status: "Prone" }, then: [{ op: "add_status", status: "Fixture Mark", target: "self", sourceOverride: ITEM, until: { kind: "turn", edge: "start", who: "source" } }] }],
      },
    ]);
    expect(misreads([nested]).map((f) => f.locator)).toEqual(["effect[0].then[0].until.who"]);
  });

  test("does not fire: the Type-I Flight shape — modifier-only status entry, target-keyed expiry, no source-scoped remover", () => {
    const definer = entry("Flying", [{ kind: "modifier", mod: { immunity: [{ kind: "status", name: "Prone" }] } }]);
    const typeI = entry("ms_type_i_flight_system", [
      { kind: "action", activation: "free", effect: [{ op: "add_status", status: "Flying", target: "self", sourceOverride: "ms_type_i_flight_system", until: { kind: "turn", edge: "end", who: "target" } }] },
    ]);
    expect(misreads([definer, typeI])).toEqual([]);
  });

  test("does not fire: the same risky shapes WITHOUT sourceOverride (the auto-stamped source is a real combatant)", () => {
    const plain = entry("t_fixture_plain:1", [
      { kind: "action", activation: "free", effect: [{ op: "add_status", status: "Fixture Mark", target: "self", until: { kind: "turn", edge: "end", who: "source" } }] },
    ]);
    const remover = entry("t_fixture_remover:1", [{ kind: "triggered", on: "start_turn", effect: [{ op: "remove_status_from_source", status: "Fixture Mark" }] }]);
    const definer = entry("Fixture Mark", [{ kind: "triggered", on: "move", optional: true, effect: [] }]);
    const reader = entry("t_fixture_reader:1", [
      { kind: "modifier", condition: { op: "has_status", who: "target", status: "Fixture Mark", source: { actor: "attacker" } }, mod: { immunity: [{ kind: "status", name: "Prone" }] } },
    ]);
    expect(misreads([plain, remover, definer, reader])).toEqual([]);
  });
});

describe("lintEntryLocal — rule 11: frequency on a clause nothing reads it from", () => {
  const parry = { kind: "triggered" as const, on: "damage" as const, frequency: "unlimited" as const, effect: [{ op: "resist_pending_damage" as const }] };

  test("does not fire: an optional damage-window offer", () => {
    expect(rules(lintEntryLocal(entry("t_fixture_freq_ok", [{ ...parry, optional: true }])))).not.toContain("frequency-unread");
  });

  test("FIRES: an automatic damage clause, a protector clause, and an attack clause", () => {
    for (const clause of [parry, { ...parry, optional: true, protector: true }, { ...parry, on: "attack" as const, optional: true }]) {
      const found = lintEntryLocal(entry("t_fixture_freq_bad", [clause])).filter((f) => f.rule === "frequency-unread");
      expect(found.map((f) => f.severity)).toEqual(["error"]);
    }
  });

  test("does not fire: a bystander offer", () => {
    expect(rules(lintEntryLocal(entry("t_fixture_freq_by", [{ ...parry, on: "attack", optional: true, bystander: true }])))).not.toContain("frequency-unread");
  });
});

describe("lintEntryLocal — rule 13: bystander fields on a clause the bystander compiler never reads", () => {
  const punish = { kind: "triggered" as const, on: "attack" as const, optional: true, bystander: true as const, alsoSpends: ["overwatch"], effect: [] };
  const found = (clause: Record<string, unknown>) => lintEntryLocal(entry("t_fixture_by", [{ ...punish, ...clause }])).filter((f) => f.rule === "bystander-unread");

  test("does not fire: an optional attack clause marked bystander", () => {
    expect(found({})).toEqual([]);
  });

  test("does not fire: an optional move clause marked bystander (the observed-move window)", () => {
    expect(found({ on: "move" })).toEqual([]);
  });

  test("an observed-move clause binds `target` to the mover, so it is not reported as aliasing the carrier", () => {
    const watch = { kind: "triggered" as const, on: "move" as const, optional: true, bystander: true as const, condition: { op: "hostile_to" as const, who: "self" as const, relativeTo: "target" as const }, effect: [] };
    expect(rules(lintEntryLocal(entry("npcf_fixture_watch", [watch])))).not.toContain("target-aliased");
    expect(rules(lintEntryLocal(entry("npcf_fixture_watch", [{ ...watch, bystander: undefined }])))).toContain("target-aliased");
  });

  test("FIRES on each field: a non-optional clause, a damage clause, and alsoSpends without bystander", () => {
    expect(found({ optional: undefined }).map((f) => f.locator)).toEqual(["bystander", "alsoSpends"]);
    expect(found({ on: "damage" }).map((f) => f.locator)).toEqual(["bystander", "alsoSpends"]);
    expect(found({ bystander: undefined }).map((f) => [f.locator, f.severity])).toEqual([["alsoSpends", "error"]]);
  });
});

describe("lintEntryLocal — rule 14: cause_miss outside the declared window", () => {
  const interdict = { kind: "triggered" as const, on: "attack" as const, match: { family: "attack" as const, phase: "declared" as const }, optional: true, bystander: true as const, effect: [{ op: "contested_roll" as const, vs: "attacker", kind: "ranged_attack" as const, on_win: [{ op: "cause_miss" as const }] }] };
  const found = (clause: Record<string, unknown>) => lintEntryLocal(entry("ms_fixture_cm", [{ ...interdict, ...clause }])).filter((f) => f.rule === "cause-miss-unread");

  test("does not fire: a declared-phase bystander offer", () => {
    expect(found({})).toEqual([]);
  });

  test("FIRES at the nested atom on a resolved-phase clause, a non-bystander clause, and an action", () => {
    expect(found({ match: { family: "attack" } }).map((f) => [f.locator, f.severity])).toEqual([["effect[0].on_win[0]", "error"]]);
    expect(found({ bystander: undefined }).map((f) => f.locator)).toEqual(["effect[0].on_win[0]"]);
    expect(lintEntryLocal(entry("ms_fixture_cm", [{ kind: "action", activation: "quick", effect: [{ op: "cause_miss" }] }])).map((f) => f.rule)).toContain("cause-miss-unread");
  });
});

describe("lintEntryLocal — rule 15: hostileActions outside the declared window", () => {
  const clause = { kind: "triggered" as const, on: "attack" as const, match: { family: "attack" as const, phase: "declared" as const, hostileActions: true as const }, optional: true, bystander: true as const, effect: [] };
  const found = (over: Record<string, unknown>) => lintEntryLocal(entry("ms_fixture_ha", [{ ...clause, ...over }])).filter((f) => f.rule === "hostile-actions-unread");

  test("does not fire: a declared-phase bystander offer", () => {
    expect(found({})).toEqual([]);
  });

  test("FIRES: a resolved-phase clause, and a non-bystander clause", () => {
    expect(found({ match: { family: "attack", hostileActions: true } }).map((f) => [f.locator, f.severity])).toEqual([["match.hostileActions", "error"]]);
    expect(found({ bystander: undefined }).map((f) => f.rule)).toEqual(["hostile-actions-unread"]);
  });
});

describe("lintEntryLocal — rule 12: action clause names, all or none", () => {
  const act = (name?: string) => ({ kind: "action" as const, activation: "quick" as const, ...(name !== undefined ? { name } : {}), effect: [] });
  const found = (clauses: ReturnType<typeof act>[]) => lintEntryLocal(entry("t_fixture_names:1", clauses)).filter((f) => f.rule === "action-name-partial");

  test("does not fire: no names, or every clause named distinctly", () => {
    expect(found([act(), act()])).toEqual([]);
    expect(found([act("Feint"), act("Trip")])).toEqual([]);
  });

  test("FIRES: a partly named entry, and two clauses sharing a name", () => {
    expect(found([act("Feint"), act()]).map((f) => f.severity)).toEqual(["error"]);
    expect(found([act("Feint"), act("Feint")]).map((f) => f.severity)).toEqual(["error"]);
  });
});
