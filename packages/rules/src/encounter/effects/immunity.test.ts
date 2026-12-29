/**
 * The Immunity facet + fold + the folded per-action tech-immunity predicate. Two layers:
 *
 *  (a) `foldModifiers` accumulates a modifier's `mod.immunity` scopes (the fold itself,
 *      independent of any authored content) — proves the facet is a real fold, not
 *      just a declared type.
 *  (b) `immuneToTechAction` against the REAL seed overlay's `SHUT_DOWN`/`BIOLOGICAL`
 *      entries — Shut Down blocks all four Quick Tech action ids (no exceptions, allied
 *      included); Biological blocks exactly Invade/Bolster and lets Scan/Lock On
 *      through; an unmarked combatant is never blocked; both scopes compose (ANY
 *      blocking scope blocks).
 *
 * The room-level hard gate (before dice, `gm_force` punches through) is proven at
 * `backend/src/encounterRoom.test.ts`'s "tech-immunity gate" suite — this file is the
 * pure rules-package floor.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { foldModifiers, type BoundModifier } from "./modifiers";
import { immuneToTechAction, foldedResistance, immuneToDamage, statusBlockedByImmunity, hasBlanketImmunity, SEED_OVERLAY } from "./seed";
import { interpretEffect } from "./interpret";
import type { OverlayEntry } from "./atoms";

/**
 * "Stay of Execution" lives in `packs/core-rulebook`; this local literal keeps the Immunity-fold
 * test hermetic. It exercises the ENGINE fold mechanism, not content faithfulness — the latter
 * is the pack's own `statuses/stay-of-execution.test.ts`'s job.
 */
const STAY_OF_EXECUTION_ENTRY: OverlayEntry = {
  id: "Stay of Execution",
  effects: [
    {
      kind: "modifier",
      mod: {
        immunity: [
          { kind: "damage" },
          { kind: "status", name: "Impaired" },
          { kind: "status", name: "Exposed" },
          { kind: "status", name: "Shredded" },
          { kind: "status", name: "Slowed" },
          { kind: "status", name: "Immobilized" },
          { kind: "status", name: "Jammed" },
          { kind: "status", name: "Prone" },
          { kind: "status", name: "Stunned" },
          { kind: "status", name: "Lock On" },
        ],
      },
    },
    {
      kind: "triggered",
      on: "status",
      match: { family: "status", change: "lost" },
      effect: [{ op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }],
    },
  ],
};
const OVERLAY_WITH_SOE = { ...SEED_OVERLAY, [STAY_OF_EXECUTION_ENTRY.id]: STAY_OF_EXECUTION_ENTRY };

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("foldModifiers — the immunity facet accumulates side-agnostically", () => {
  test("a modifier's mod.immunity scopes land in ModifierContributionSum.immunity", () => {
    const bound: BoundModifier[] = [
      { name: "Shut Down", carrier: "X", effect: { kind: "modifier", mod: { immunity: [{ kind: "tech" }] } } },
    ];
    const folded = foldModifiers(bound, "target", { state: arena(mech("X")), actors: { self: "X", target: "X" } });
    expect(folded.immunity).toEqual([{ kind: "tech" }]);
  });

  test("multiple modifiers' immunity scopes concatenate (composition)", () => {
    const bound: BoundModifier[] = [
      { name: "Shut Down", carrier: "X", effect: { kind: "modifier", mod: { immunity: [{ kind: "tech" }] } } },
      { name: "A Grant", carrier: "X", effect: { kind: "modifier", mod: { immunity: [{ kind: "status", name: "Stunned" }] } } },
    ];
    const folded = foldModifiers(bound, "target", { state: arena(mech("X")), actors: { self: "X", target: "X" } });
    expect(folded.immunity).toEqual([{ kind: "tech" }, { kind: "status", name: "Stunned" }]);
  });

  test("a modifier with no immunity facet contributes nothing (the fold stays empty)", () => {
    const bound: BoundModifier[] = [{ name: "Impaired", carrier: "X", effect: { kind: "modifier", mod: { attackerAccuracy: -1 } } }];
    const folded = foldModifiers(bound, "attacker", { state: arena(mech("X")), actors: { self: "X" } });
    expect(folded.immunity).toEqual([]);
  });
});

describe("immuneToTechAction — the folded per-action predicate over the real seed overlay", () => {
  const ACTIONS = ["act_invade", "act_scan", "act_lock_on", "act_bolster"];

  test("Shut Down blocks ALL FOUR Quick Tech action ids — no exceptions (RAW: allied included)", () => {
    const s = arena(mech("def", [{ name: "Shut Down", expiry: { kind: "until_removed" } }]));
    for (const action of ACTIONS) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay: SEED_OVERLAY })).toBe(true);
    }
  });

  test("Biological blocks exactly Invade/Bolster and lets Scan/Lock On through", () => {
    const s = arena(mech("def", [{ name: "Biological", expiry: { kind: "until_removed" } }]));
    expect(immuneToTechAction({ state: s, targetId: "def", actionId: "act_invade", overlay: SEED_OVERLAY })).toBe(true);
    expect(immuneToTechAction({ state: s, targetId: "def", actionId: "act_bolster", overlay: SEED_OVERLAY })).toBe(true);
    expect(immuneToTechAction({ state: s, targetId: "def", actionId: "act_scan", overlay: SEED_OVERLAY })).toBe(false);
    expect(immuneToTechAction({ state: s, targetId: "def", actionId: "act_lock_on", overlay: SEED_OVERLAY })).toBe(false);
  });

  test("an unmarked combatant is never blocked", () => {
    const s = arena(mech("def"));
    for (const action of ACTIONS) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay: SEED_OVERLAY })).toBe(false);
    }
  });

  test("a combatant carrying BOTH Shut Down and Biological is blocked on everything (any blocking scope blocks)", () => {
    const s = arena(
      mech("def", [
        { name: "Shut Down", expiry: { kind: "until_removed" } },
        { name: "Biological", expiry: { kind: "until_removed" } },
      ]),
    );
    for (const action of ACTIONS) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay: SEED_OVERLAY })).toBe(true);
    }
  });

  test("defaults to the seed overlay when no overlay arg is passed", () => {
    const s = arena(mech("def", [{ name: "Shut Down", expiry: { kind: "until_removed" } }]));
    expect(immuneToTechAction({ state: s, targetId: "def", actionId: "act_scan" })).toBe(true);
  });
});

// ── the `resistance` facet + fold ──────────────────────────────────────────────────────────

describe("foldModifiers — the resistance facet accumulates side-agnostically", () => {
  test("a modifier's mod.resistance: \"all\" lands as the \"all\" sentinel", () => {
    const bound: BoundModifier[] = [
      { name: "Argonaut Shield", carrier: "X", effect: { kind: "modifier", mod: { resistance: "all" } } },
    ];
    const folded = foldModifiers(bound, "target", { state: arena(mech("X")), actors: { self: "X", target: "X" } });
    expect(folded.resistance).toEqual(["all"]);
  });

  test("a modifier's mod.resistance: DamageType[] lands as named types", () => {
    const bound: BoundModifier[] = [
      { name: "Scoped Grant", carrier: "X", effect: { kind: "modifier", mod: { resistance: ["kinetic", "energy"] } } },
    ];
    const folded = foldModifiers(bound, "target", { state: arena(mech("X")), actors: { self: "X", target: "X" } });
    expect(folded.resistance).toEqual(["kinetic", "energy"]);
  });

  test("multiple modifiers' resistance grants concatenate (composition)", () => {
    const bound: BoundModifier[] = [
      { name: "Grant A", carrier: "X", effect: { kind: "modifier", mod: { resistance: ["kinetic"] } } },
      { name: "Grant B", carrier: "X", effect: { kind: "modifier", mod: { resistance: "all" } } },
    ];
    const folded = foldModifiers(bound, "target", { state: arena(mech("X")), actors: { self: "X", target: "X" } });
    expect(folded.resistance).toEqual(["kinetic", "all"]);
  });

  test("a modifier with no resistance facet contributes nothing (the fold stays empty)", () => {
    const bound: BoundModifier[] = [{ name: "Impaired", carrier: "X", effect: { kind: "modifier", mod: { attackerAccuracy: -1 } } }];
    const folded = foldModifiers(bound, "attacker", { state: arena(mech("X")), actors: { self: "X" } });
    expect(folded.resistance).toEqual([]);
  });
});

describe("foldedResistance — the folded predicate over a synthetic overlay grant", () => {
  const overlay = {
    "Argonaut Shield": { id: "Argonaut Shield", effects: [{ kind: "modifier" as const, mod: { resistance: "all" as const } }] },
    "Scoped Grant": { id: "Scoped Grant", effects: [{ kind: "modifier" as const, mod: { resistance: ["kinetic" as const] } }] },
  };

  test("\"all\" resists every damage type", () => {
    const s = arena(mech("def", [{ name: "Argonaut Shield", expiry: { kind: "until_removed" } }]));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(true);
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "burn", overlay })).toBe(true);
  });

  test("a scoped grant resists only its named type", () => {
    const s = arena(mech("def", [{ name: "Scoped Grant", expiry: { kind: "until_removed" } }]));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(true);
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "energy", overlay })).toBe(false);
  });

  test("an unmarked combatant is never resistant", () => {
    const s = arena(mech("def"));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(false);
  });
});

/**
 * Gap B (`npc-features-fielded-roster` Phase 2, `decisions/0171`): before this phase,
 * `foldedResistance` read `foldSelf` → `gatherModifiers` (STATUS_VECTOR only), so a
 * PILOT-EFFECT-carried (or system/npc-feature-carried) Resistance grant could never fold no
 * matter how faithfully authored — the exact shape `npcf_point_defense_shield_cataphract`
 * (System) and `npcf_stampede_defense_berserker`/`npcf_siege_armor_bombard` (Trait, riding
 * `PILOT_EFFECT_VECTOR` via Gap A's `npcFeatureEffectIds`) need. This proves the composed
 * `gatherModifiersAt` fold reaches a pilot-effect carrier AND that the real attacker (never the
 * target) is what a condition like Point-Defense Shield's `is_closest_hostile` would see.
 */
describe("foldedResistance — Gap B: reaches a non-status (pilot-effect) carrier, attacker-aware (decisions/0171)", () => {
  const overlay = {
    pg_resist_from_attacker_x: {
      id: "pg_resist_from_attacker_x",
      effects: [{ kind: "modifier" as const, condition: { op: "attacker_is" as const, who: "atk-x" }, mod: { resistance: "all" as const } }],
    },
  };

  function mechWithPilotEffect(id: string, pilotEffectIds: string[]): Combatant {
    const m = mech(id);
    return { ...m, base: { ...m.base, pilotEffectIds } };
  }

  test("a PILOT-EFFECT-carried Resistance grant folds when the REAL attacker satisfies its condition — unreachable before Phase 2", () => {
    const s = arena(mechWithPilotEffect("def", ["pg_resist_from_attacker_x"]), mech("atk-x"), mech("atk-y"));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk-x", fromAttack: true, dtype: "kinetic", overlay })).toBe(true);
  });

  test("pin: the attacker threaded is the REAL attacker, never the target — a non-matching attacker does not satisfy the condition", () => {
    const s = arena(mechWithPilotEffect("def", ["pg_resist_from_attacker_x"]), mech("atk-x"), mech("atk-y"));
    // A context that silently substituted the target for the attacker (the pre-Phase-2 shape,
    // `attacker: targetId`) would ALSO read `false` here ("def" !== "atk-x"), so this case alone
    // doesn't discriminate — it's the sibling positive case above (attackerId: "atk-x" ⇒ true)
    // that reds under that exact mutation. This case guards the OTHER direction: the condition
    // is genuinely selective, not vacuously true for any attacker.
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk-y", fromAttack: true, dtype: "kinetic", overlay })).toBe(false);
  });
});

/**
 * Siege Armor's shape (`npcf_siege_armor_bombard`, Phase 4 authors it for real; this is the
 * pre-authoring unit proof over an in-memory overlay entry — `npc-features-fielded-roster`
 * Phase 2.5). RAW: "[rules text omitted]" →
 * `modifier { resistance: "all", condition: range_to(attacker, self, min: 4) }` (`min: 4`
 * because "beyond range 3" excludes exactly 3, per `decisions/0171`'s Q2 predicate). Needs live
 * hex geometry (`range_to` reads `combatantRange`), so this describe carries its own small
 * hex-placed helpers rather than reusing the square `arena()`/`mech()` pair above — mirrors
 * `interpret.test.ts`'s own `hexArena`/`placedMech`/`placedNpc` idiom.
 */
describe('foldedResistance — Siege Armor\'s shape: modifier { resistance: "all", condition: range_to(attacker, self, min: 4) }', () => {
  const SIEGE_ARMOR_ID = "test_siege_armor_pilot_effect";
  const overlay = {
    [SIEGE_ARMOR_ID]: {
      id: SIEGE_ARMOR_ID,
      effects: [
        {
          kind: "modifier" as const,
          condition: { op: "range_to" as const, who: "attacker" as const, relativeTo: "self" as const, min: 4 },
          mod: { resistance: "all" as const },
        },
      ],
    },
  };

  function hexArena(...cs: Combatant[]): EncounterState {
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return s;
  }
  function placedDefender(id: string, pos: Combatant["pos"], pilotEffectIds: string[]): Combatant {
    const m = mech(id);
    return { ...m, base: { ...m.base, pilotEffectIds }, pos };
  }
  function placedHostile(id: string, pos: Combatant["pos"]): Combatant {
    const m = mech(id);
    return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc" }, pos };
  }

  test("resists a hit from beyond range 3 — range 5", () => {
    const s = hexArena(placedDefender("def", hexCell(0, 0, 0), [SIEGE_ARMOR_ID]), placedHostile("atk", hexCell(5, 0, -5)));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "explosive", overlay })).toBe(true);
  });

  test("does NOT resist a hit at range 3 — RAW's own boundary excludes exactly 3", () => {
    const s = hexArena(placedDefender("def", hexCell(0, 0, 0), [SIEGE_ARMOR_ID]), placedHostile("atk", hexCell(3, 0, -3)));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "explosive", overlay })).toBe(false);
  });
});

/**
 * Stampede Defense's shape (`npcf_stampede_defense_berserker`, Phase 4 authors it for real; the
 * pre-authoring unit proof, `npc-features-fielded-roster` Phase 2.5). RAW: "Resistance to all
 * damage unless Impaired, Stunned, Immobilized, Shredded, Slowed or Exposed" → `modifier {
 * resistance: "all", condition: not(or(has_status self Impaired, Stunned, Immobilized, Shredded,
 * Slowed, Exposed)) }`. `has_status` takes exactly one status name, so the six-way exclusion is
 * one `or` over six `has_status` legs, wrapped in `not`.
 */
describe('foldedResistance — Stampede Defense\'s shape: modifier { resistance: "all", condition: not(or(has_status self <the six>)) }', () => {
  const STAMPEDE_ID = "test_stampede_defense_pilot_effect";
  const EXCLUDED_STATUSES = ["Impaired", "Stunned", "Immobilized", "Shredded", "Slowed", "Exposed"] as const;
  const overlay = {
    [STAMPEDE_ID]: {
      id: STAMPEDE_ID,
      effects: [
        {
          kind: "modifier" as const,
          condition: {
            op: "not" as const,
            pred: { op: "or" as const, preds: EXCLUDED_STATUSES.map((status) => ({ op: "has_status" as const, who: "self" as const, status })) },
          },
          mod: { resistance: "all" as const },
        },
      ],
    },
  };

  function defender(statuses: Combatant["statuses"] = []): Combatant {
    const m = mech("def", statuses);
    return { ...m, base: { ...m.base, pilotEffectIds: [STAMPEDE_ID] } };
  }

  test("resists when clean (no status carried)", () => {
    const s = arena(defender());
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(true);
  });

  for (const status of EXCLUDED_STATUSES) {
    test(`does NOT resist while carrying ${status}`, () => {
      const s = arena(defender([{ name: status, expiry: { kind: "until_removed" } }]));
      expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(false);
    });
  }

  test("a status NOT in the excluded six (e.g. Prone) does not suppress the Resistance", () => {
    const s = arena(defender([{ name: "Prone", expiry: { kind: "until_removed" } }]));
    expect(foldedResistance({ state: s, targetId: "def", attackerId: "atk", fromAttack: true, dtype: "kinetic", overlay })).toBe(true);
  });
});

// ── the damage/status Immunity read-sites ──────────────────────────────────────────────────

describe("immuneToDamage — the folded damage-scope predicate over the real Stay of Execution entry", () => {
  test("Stay of Execution blocks EVERY damage type (no `types` scope ⇒ all)", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: s, targetId: "def", dtype, overlay: OVERLAY_WITH_SOE })).toBe(true);
    }
  });

  test("an unmarked combatant is never damage-immune", () => {
    const s = arena(mech("def"));
    expect(immuneToDamage({ state: s, targetId: "def", dtype: "kinetic", overlay: SEED_OVERLAY })).toBe(false);
  });

  test("a scoped-types grant (synthetic) blocks only its named types", () => {
    const overlay = { "Scoped Immunity": { id: "Scoped Immunity", effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "damage" as const, types: ["burn" as const] }] } }] } };
    const s = arena(mech("def", [{ name: "Scoped Immunity", expiry: { kind: "until_removed" } }]));
    expect(immuneToDamage({ state: s, targetId: "def", dtype: "burn", overlay })).toBe(true);
    expect(immuneToDamage({ state: s, targetId: "def", dtype: "kinetic", overlay })).toBe(false);
  });
});

describe("statusBlockedByImmunity — the folded status-scope predicate over the real Stay of Execution entry", () => {
  test("Stay of Execution blocks its representative named statuses (the v1 approximation of RAW's \"all effects\")", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Impaired", overlay: OVERLAY_WITH_SOE })).toBe(true);
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Stunned", overlay: OVERLAY_WITH_SOE })).toBe(true);
  });

  test("name comparison is case-/whitespace-insensitive, mirroring the overlay's own status lookup", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "  impaired  ", overlay: OVERLAY_WITH_SOE })).toBe(true);
  });

  test("a status NOT on the immunity list is not blocked", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Bolster", overlay: OVERLAY_WITH_SOE })).toBe(false);
  });

  test("an unmarked combatant blocks nothing", () => {
    const s = arena(mech("def"));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Impaired", overlay: SEED_OVERLAY })).toBe(false);
  });
});

// ── Flying's Prone-immunity ────────────────────────────────────────────────────────────────

describe("statusBlockedByImmunity — Flying blocks Prone (RAW Core p.63, over the real seed overlay)", () => {
  test("Flying blocks a status_add Prone", () => {
    const s = arena(mech("def", [{ name: "Flying", expiry: { kind: "until_removed" } }]));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Prone", overlay: SEED_OVERLAY })).toBe(true);
  });

  test("Flying does not block an unrelated status", () => {
    const s = arena(mech("def", [{ name: "Flying", expiry: { kind: "until_removed" } }]));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Impaired", overlay: SEED_OVERLAY })).toBe(false);
  });

  test("an unmarked combatant is never Prone-immune", () => {
    const s = arena(mech("def"));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Prone", overlay: SEED_OVERLAY })).toBe(false);
  });
});

// ── the `{kind:"all"}` blanket immunity arm (Stasis Generator) ─────────────────────────────

describe("blanket immunity `{kind:\"all\"}` — one scope honored at every read-site", () => {
  const overlay = { Stasis: { id: "Stasis", effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "all" as const }] } }] } };
  const blanket = (): EncounterState => arena(mech("def", [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } }]));

  test("blocks EVERY named status (no name list needed — RAW's \"all effects\")", () => {
    const s = blanket();
    for (const name of ["Impaired", "Stunned", "Lock On", "Jammed", "Some Homebrew Status"]) {
      expect(statusBlockedByImmunity({ state: s, targetId: "def", name, overlay })).toBe(true);
    }
  });

  test("blocks EVERY damage type", () => {
    const s = blanket();
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: s, targetId: "def", dtype, overlay })).toBe(true);
    }
  });

  test("blocks EVERY tech action id", () => {
    const s = blanket();
    for (const action of ["act_invade", "act_scan", "act_lock_on", "act_bolster"]) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay })).toBe(true);
    }
  });

  test("hasBlanketImmunity is true under `{kind:\"all\"}`, false otherwise", () => {
    expect(hasBlanketImmunity({ state: blanket(), targetId: "def", overlay })).toBe(true);
    // a non-blanket immunity (Stay of Execution's damage/status scopes) is NOT a blanket
    const soe = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    expect(hasBlanketImmunity({ state: soe, targetId: "def", overlay: OVERLAY_WITH_SOE })).toBe(false);
    // an unmarked combatant holds no blanket
    expect(hasBlanketImmunity({ state: arena(mech("def")), targetId: "def", overlay })).toBe(false);
  });

  test("a non-blanket damage scope does NOT spill into status/tech (no false blanket)", () => {
    const scoped = { "Damage Only": { id: "Damage Only", effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "damage" as const }] } }] } };
    const s = arena(mech("def", [{ name: "Damage Only", expiry: { kind: "until_removed" } }]));
    expect(immuneToDamage({ state: s, targetId: "def", dtype: "kinetic", overlay: scoped })).toBe(true);
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Stunned", overlay: scoped })).toBe(false);
    expect(hasBlanketImmunity({ state: s, targetId: "def", overlay: scoped })).toBe(false);
  });
});

// ── `{kind:"damage_and_effects"}` ──────────────────────────────────────────────────────────
// The narrower blanket that clears Stay of Execution's status-enumerability gap WITHOUT also
// tripping the movement/targeting control-axis gates `{kind:"all"}` (Stasis) trips.

describe('blanket immunity `{kind:"damage_and_effects"}` — the content axes only, deliberately NOT the control axis', () => {
  const overlay = {
    "Stay of Execution": {
      id: "Stay of Execution",
      effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "damage_and_effects" as const }] } }],
    },
  };
  const marked = (): EncounterState => arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));

  test("blocks EVERY named status (no name list needed — same unenumerable-'all effects' shape as `all`)", () => {
    const s = marked();
    for (const name of ["Impaired", "Stunned", "Lock On", "Jammed", "Some Homebrew Status"]) {
      expect(statusBlockedByImmunity({ state: s, targetId: "def", name, overlay })).toBe(true);
    }
  });

  test("blocks EVERY damage type", () => {
    const s = marked();
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: s, targetId: "def", dtype, overlay })).toBe(true);
    }
  });

  test("blocks EVERY tech action id", () => {
    const s = marked();
    for (const action of ["act_invade", "act_scan", "act_lock_on", "act_bolster"]) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay })).toBe(true);
    }
  });

  test("hasBlanketImmunity is FALSE under `{kind:\"damage_and_effects\"}` — the point of the split", () => {
    // Contrast with the sibling `{kind:"all"}` describe block above, where the same predicate is true.
    expect(hasBlanketImmunity({ state: marked(), targetId: "def", overlay })).toBe(false);
  });
});

// ── the `immunity-foldwide` widening: every read-site reaches every carrier vector ──────────
//
// Gap B (`decisions/0171`) moved `foldedResistance`/`immuneToDamage` off the narrow status-only
// `foldSelf` onto the composed `foldWide`/`gatherModifiersAt` (STATUS + PILOT_EFFECT + SYSTEM),
// but deliberately left `statusBlockedByImmunity`/`hasBlanketImmunity`/`immuneToTechAction`
// behind. That split is what made Aegis's Regenerative Shielding
// (`npcf_regenerative_shielding_aegis`, Trait → `base.npcFeatureEffectIds` →
// `PILOT_EFFECT_VECTOR`; RAW p.287 "Immunity to IMPAIRED and SLOWED") unauthorable: the clause
// would have folded nothing at the one read-site it needs. This block pins the widening at the
// unit floor — the three moved predicates over a non-status carrier — with `immuneToDamage` kept
// alongside as the CONTROL that already worked, so a failure here can only be about the
// read-site's fold width, never about the carrier vector itself.
describe("the immunity read-sites reach a non-status carrier (immunity-foldwide)", () => {
  /** Regenerative Shielding's exact authored shape, keyed on the real feature id. */
  const REGEN_SHIELDING = {
    id: "npcf_regenerative_shielding_aegis",
    effects: [
      {
        kind: "modifier" as const,
        mod: { immunity: [{ kind: "status" as const, name: "Impaired" }, { kind: "status" as const, name: "Slowed" }] },
      },
    ],
  };
  /** The same status-scoped grant on the OTHER widened vector — an equipped mech system. */
  const SYSTEM_GRANT = {
    id: "ms_test_foldwide_status_immunity",
    effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "status" as const, name: "Jammed" }] } }],
  };
  /** A tech-scoped and a blanket grant, likewise carried off a non-status vector. */
  const TECH_GRANT = {
    id: "npcf_test_foldwide_tech_immunity",
    effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "tech" as const, except: ["act_scan"] }] } }],
  };
  const BLANKET_GRANT = {
    id: "npcf_test_foldwide_blanket_immunity",
    effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "all" as const }] } }],
  };
  /** The control: a DAMAGE-scoped grant on the same vector, reachable since Gap B. */
  const DAMAGE_GRANT = {
    id: "npcf_test_foldwide_damage_immunity",
    effects: [{ kind: "modifier" as const, mod: { immunity: [{ kind: "damage" as const, types: ["burn" as const] }] } }],
  };
  const overlay = {
    ...SEED_OVERLAY,
    [REGEN_SHIELDING.id]: REGEN_SHIELDING,
    [SYSTEM_GRANT.id]: SYSTEM_GRANT,
    [TECH_GRANT.id]: TECH_GRANT,
    [BLANKET_GRANT.id]: BLANKET_GRANT,
    [DAMAGE_GRANT.id]: DAMAGE_GRANT,
  };

  /** Where a Trait-typed NPC feature REALLY lives after Gap A — never a `statuses` hack. */
  function npcWithFeature(id: string, featureIds: string[]): Combatant {
    const m = mech(id);
    return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc", npcFeatureEffectIds: featureIds } };
  }
  /** Where a mech system REALLY lives — `base.equippedSystems`, the SYSTEM_VECTOR. */
  function mechWithSystem(id: string, entryId: string): Combatant {
    const m = mech(id);
    return { ...m, base: { ...m.base, equippedSystems: [{ id: entryId, instanceId: "system:0", name: entryId }] } };
  }

  test("CONTROL — the npc-feature vector already folded before this change: a damage-scoped grant reaches immuneToDamage", () => {
    // Green both before and after the widening. If THIS ever reds, the problem is the carrier
    // vector (Gap A/Gap B), not the status/tech/blanket read-sites this block is about.
    const s = arena(npcWithFeature("aegis", [DAMAGE_GRANT.id]));
    expect(immuneToDamage({ state: s, targetId: "aegis", dtype: "burn", overlay })).toBe(true);
    expect(immuneToDamage({ state: s, targetId: "aegis", dtype: "kinetic", overlay })).toBe(false);
  });

  test("statusBlockedByImmunity blocks BOTH statuses Regenerative Shielding names, off npcFeatureEffectIds", () => {
    const s = arena(npcWithFeature("aegis", [REGEN_SHIELDING.id]));
    expect(statusBlockedByImmunity({ state: s, targetId: "aegis", name: "Impaired", overlay })).toBe(true);
    expect(statusBlockedByImmunity({ state: s, targetId: "aegis", name: "Slowed", overlay })).toBe(true);
  });

  test("the grant is SCOPED, not blanket — a status it does not name still lands, and no blanket/damage/tech immunity spills out", () => {
    const s = arena(npcWithFeature("aegis", [REGEN_SHIELDING.id]));
    expect(statusBlockedByImmunity({ state: s, targetId: "aegis", name: "Stunned", overlay })).toBe(false);
    expect(hasBlanketImmunity({ state: s, targetId: "aegis", overlay })).toBe(false);
    expect(immuneToDamage({ state: s, targetId: "aegis", dtype: "kinetic", overlay })).toBe(false);
    expect(immuneToTechAction({ state: s, targetId: "aegis", actionId: "act_invade", overlay })).toBe(false);
  });

  test("the discriminating negative — a combatant NOT carrying the feature is not immune to either status", () => {
    const s = arena(npcWithFeature("aegis", [REGEN_SHIELDING.id]), mech("bystander"));
    expect(statusBlockedByImmunity({ state: s, targetId: "bystander", name: "Impaired", overlay })).toBe(false);
    expect(statusBlockedByImmunity({ state: s, targetId: "bystander", name: "Slowed", overlay })).toBe(false);
  });

  test("statusBlockedByImmunity reaches the SYSTEM vector too (equippedSystems), not just the pilot-effect one", () => {
    const s = arena(mechWithSystem("def", SYSTEM_GRANT.id));
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Jammed", overlay })).toBe(true);
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Impaired", overlay })).toBe(false);
  });

  test("immuneToTechAction folds a tech scope off a non-status carrier, `except` honored", () => {
    const s = arena(npcWithFeature("npc", [TECH_GRANT.id]));
    expect(immuneToTechAction({ state: s, targetId: "npc", actionId: "act_invade", overlay })).toBe(true);
    expect(immuneToTechAction({ state: s, targetId: "npc", actionId: "act_scan", overlay })).toBe(false);
  });

  test("hasBlanketImmunity folds a `{kind:\"all\"}` scope off a non-status carrier", () => {
    const s = arena(npcWithFeature("npc", [BLANKET_GRANT.id]), mech("bystander"));
    expect(hasBlanketImmunity({ state: s, targetId: "npc", overlay })).toBe(true);
    expect(hasBlanketImmunity({ state: s, targetId: "bystander", overlay })).toBe(false);
  });

  test("end to end through the REAL interpreter: the add_status atom emits NO step and a RAW-cited warning", () => {
    const s = arena(mech("caster"), npcWithFeature("aegis", [REGEN_SHIELDING.id]));
    const out = interpretEffect(
      [{ op: "add_status", status: "Impaired", target: "target", until: { kind: "until_removed" } }],
      { state: s, actors: { self: "caster", target: "aegis" }, dice: scriptedDiceSource([]), overlay },
    );
    expect(out.steps.filter((st) => st.op === "status_add")).toEqual([]);
    expect(out.warnings.some((w) => w.includes("IMMUNE to Impaired"))).toBe(true);
  });

  test("the same interpreter call against a NON-carrier still emits the status_add step (the interpreter half's negative)", () => {
    const s = arena(mech("caster"), mech("bystander"));
    const out = interpretEffect(
      [{ op: "add_status", status: "Impaired", target: "target", until: { kind: "until_removed" } }],
      { state: s, actors: { self: "caster", target: "bystander" }, dice: scriptedDiceSource([]), overlay },
    );
    expect(out.steps.filter((st) => st.op === "status_add").length).toBe(1);
  });
});
