/**
 * Tests for the **authoring hard gate** ({@link OverlayEntrySchema}). The gate must parse-validate
 * a well-formed authored entry and **reject** a malformed one — that asymmetry is the whole point:
 * a malformed author response never reaches disk. Also guards the schema↔interpreter atom-op parity.
 */

import { describe, expect, test } from "bun:test";
import {
  IMPAIRED,
  SEED_ENTRIES,
  IMPLEMENTED_ATOM_OPS,
  SCHEMA_ATOM_OPS,
  OverlayEntrySchema,
  parseOverlayEntry,
} from "./index";

/**
 * `mw_concussion_missiles` lives in `packs/core-rulebook`; this local literal keeps the
 * schema-shape smoke test independent of the pack. Deliberately NOT typed `: OverlayEntry` —
 * `parseOverlayEntry` takes `unknown`, so this compiles as a plain structural literal.
 */
const CONTROL_FLOW_EXAMPLE = {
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

describe("OverlayEntrySchema — accepts well-formed entries", () => {
  test("parses a control-flow entry (Concussion Missiles shape: triggered → force_save → add_status)", () => {
    const r = parseOverlayEntry(CONTROL_FLOW_EXAMPLE);
    expect(r.success).toBe(true);
  });

  test("parses a modifier seed entry (Impaired)", () => {
    expect(parseOverlayEntry(IMPAIRED).success).toBe(true);
  });

  // `OverlayEntrySchema` validates ONLY the native `on`/`match` shape, and every SEED_ENTRIES
  // entry ships native — so this is a plain "the whole seed set schema-validates" smoke test.
  const NATIVE_SHAPE_SEED_IDS = new Set(["act_invade", "fx_turn_start_demo", "tg_knockback", "act_ram", "act_grapple", "Engaged"]);

  test("parses EVERY hand-authored seed entry (all native-shape)", () => {
    for (const entry of SEED_ENTRIES) {
      const r = parseOverlayEntry(entry);
      if (!r.success) {
        throw new Error(`seed entry "${entry.id}" failed the schema gate: ${r.error.message}`);
      }
    }
    // Sanity: the native-shape set matches something real in SEED_ENTRIES (never silently empty).
    const seedIds = new Set(SEED_ENTRIES.map((e) => e.id));
    for (const id of NATIVE_SHAPE_SEED_IDS) expect(seedIds.has(id)).toBe(true);
  });

  // `AttackMatch.actionId` — the composite-id vocabulary an author writes for a system-carried
  // tech-attack clause (`ms_markerlight:0`-shaped).
  test("parses an entry whose attack-family match carries the new actionId field (a Markerlight-shaped author's intent)", () => {
    const r = parseOverlayEntry({
      id: "ms_markerlight",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, actionId: "ms_markerlight:0" },
          effect: [{ op: "add_heat", amount: 2 }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  test("parses actionId as an any-of array too (ms_aggressive_system_sync's two tech-attack actions)", () => {
    const r = parseOverlayEntry({
      id: "ms_aggressive_system_sync",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, actionId: ["ms_aggressive_system_sync:0", "ms_aggressive_system_sync:1"] },
          effect: [{ op: "add_heat", amount: 2 }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  // `AttackMatch.cover` + `AttackMatch.actionId` on a **`modifier`** clause
  // (`npc-features-fielded-roster` Phase 8.1). This is the assertion `pack-authoring.md`'s Phase 7
  // ledger row asks for and the one a hand-built `OverlayEntry` literal cannot make: a typed
  // literal never touches this zod gate, so a `TriggerMatch` type that gained a field its schema
  // did not (exactly what happened to `DamageMatch.ranged` for two sessions) typechecks and
  // passes everywhere until a real sidecar entry is finally run through `parseOverlayEntry`
  // and rejected with "Unrecognized key(s) in object". Both fields are exercised on a `modifier`
  // clause specifically, because that is the clause kind Sniper's Mark's own facet will author
  // and the kind whose `match` had no event facts behind it at all before this phase.
  test("parses a MODIFIER clause whose attack-family match carries cover + actionId (the Sniper's Mark facet's own shape)", () => {
    const r = parseOverlayEntry({
      id: "npcf_snipers_mark_sniper_probe",
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", cover: "none", actionId: "npcf_anti_materiel_rifle_sniper" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  test("parses cover as an any-of array too (a clause that wants either degree)", () => {
    const r = parseOverlayEntry({
      id: "ms_cover_any_probe",
      effects: [{ kind: "modifier", match: { family: "attack", cover: ["soft", "hard"] }, mod: { attackerAccuracy: 1 } }],
    });
    expect(r.success).toBe(true);
  });

  test("parses cover on a TRIGGERED clause too (the resolved-phase fires carry the same fact)", () => {
    const r = parseOverlayEntry({
      id: "ms_cover_triggered_probe",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, cover: "hard" },
          effect: [{ op: "add_heat", amount: 1 }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  // forced_move's chosen-direction mode (SNOW_CRASH's attacker-directed push):
  // toward:"chosen" + an explicit chooser.
  test("parses forced_move with the chosen-direction mode + an explicit chooser (t_hacker:1-shaped)", () => {
    const r = parseOverlayEntry({
      id: "t_hacker",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [{ op: "forced_move", dist: 3, target: "target", toward: "chosen", chooser: "attacker" }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  test("parses forced_move with toward:\"chosen\" and NO chooser (the default-to-attacker shape)", () => {
    const r = parseOverlayEntry({
      id: "t_hacker",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  // `StatScaledAmount.stat` gains `"speed"` (`npc-features-fielded-roster` Phase 3.3) —
  // Charge/Avalanche Charge's "move Speed in a straight line", and `move_self_toward_target`'s
  // `dist` widens from `NumberOrTemplate` to a full `MagnitudeValue` to carry it.
  test("parses move_self_toward_target with dist: { stat: \"speed\" } (Charge-shaped)", () => {
    const r = parseOverlayEntry({
      id: "npcf_charge_cataphract",
      effects: [
        {
          kind: "triggered",
          on: "action",
          effect: [{ op: "move_self_toward_target", dist: { stat: "speed" } }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  // `TierScaledAmount` (`npc-features-fielded-roster` Phase 3.4, demand (d)) — Trample's
  // "{2/3/4} kinetic" bracket notation, a `MagnitudeValue` sibling of `StatScaledAmount`.
  test("parses a tier-scaled magnitude { tier: [2,3,4] } on add_heat (Trample-shaped)", () => {
    const r = parseOverlayEntry({
      id: "npcf_trample_cataphract",
      effects: [
        {
          kind: "triggered",
          on: "move",
          effect: [{ op: "add_heat", amount: { tier: [2, 3, 4] } }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  test("parses a tier-scaled magnitude with an explicit who (relativeTo the referenced actor)", () => {
    const r = parseOverlayEntry({
      id: "npcf_trample_cataphract",
      effects: [
        {
          kind: "triggered",
          on: "move",
          effect: [{ op: "heal", amount: { tier: [2, 3, 4], who: "attacker" } }],
        },
      ],
    });
    expect(r.success).toBe(true);
  });
});

describe("OverlayEntrySchema — rejects malformed entries (the gate works)", () => {
  test("rejects a non-object", () => {
    expect(parseOverlayEntry(null).success).toBe(false);
    expect(parseOverlayEntry("nope").success).toBe(false);
  });

  test("rejects an empty id (it keys the file-per-entity write)", () => {
    expect(parseOverlayEntry({ id: "", effects: [] }).success).toBe(false);
  });

  test("rejects a missing effects array", () => {
    expect(parseOverlayEntry({ id: "mw_x" }).success).toBe(false);
  });

  test("rejects an unknown clause kind", () => {
    expect(parseOverlayEntry({ id: "mw_x", effects: [{ kind: "narrative", text: "..." }] }).success).toBe(false);
  });

  test("rejects an unknown atom op (a hallucinated op the interpreter has no case for)", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "teleport", target: "self" }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects a wrong-typed atom field (add_heat.amount must be a number)", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_heat", amount: "two" }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("accepts forced_move.toward naming a bound combatant (Magnetic Cannon's pull toward the attacker)", () => {
    const pull = { id: "mw_x", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", dist: 3, toward: "attacker" }] }] };
    expect(parseOverlayEntry(pull).success).toBe(true);
  });

  test("rejects forced_move.toward with a value other than \"chosen\" or a bound actor (a hallucinated direction keyword)", () => {
    const bad = {
      id: "mw_x",
      effects: [
        { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", dist: 3, toward: "away" }] },
      ],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects an unknown extra key (strict — an author hallucinating a field)", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: -1 }, bogusExtra: true }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  describe("the attack-verb axis is closed (ATTACK_VERBS)", () => {
    const onAttack = (verb: unknown) => ({
      id: "mw_x",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", verb }, effect: [{ op: "add_heat", amount: 1 }] }],
    });
    const scoped = (verb: unknown) => ({ id: "mw_x", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, attackScope: { verb } } }] });
    /** A rejection that names the legal verbs, so the author sees the fix, not just "invalid". */
    const rejectsNamingVerbs = (raw: unknown) => {
      const r = parseOverlayEntry(raw);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.message).toContain('"improvised_attack"');
    };

    test("AttackMatch.verb rejects 'barrage' (a Barrage shot presents as 'skirmish') and the typo 'skirmisch'", () => {
      rejectsNamingVerbs(onAttack("barrage"));
      rejectsNamingVerbs(onAttack("skirmisch"));
      rejectsNamingVerbs(onAttack(["ram", "barrage"]));
    });

    test("attackScope.verb rejects 'barrage'", () => {
      rejectsNamingVerbs(scoped("barrage"));
    });

    test("positive controls: a legal verb, and an any-of array of legal verbs, parse", () => {
      expect(parseOverlayEntry(onAttack("ram")).success).toBe(true);
      expect(parseOverlayEntry(onAttack(["ram", "grapple"])).success).toBe(true);
      expect(parseOverlayEntry(scoped("ram")).success).toBe(true);
    });

    test("a modifier clause's match rejects `verb` (the fold's event has no verb, so it could never fire); other match keys still parse", () => {
      const modMatch = (match: unknown) => ({ id: "mw_x", effects: [{ kind: "modifier", match, mod: { attackerAccuracy: 1 } }] });
      expect(parseOverlayEntry(modMatch({ family: "attack", verb: "ram" })).success).toBe(false);
      expect(parseOverlayEntry(modMatch({ family: "attack", ranged: true })).success).toBe(true);
    });
  });

  test("rejects a StatScaledAmount with a stat outside the closed size/maxHp/speed enum", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_heat", amount: { stat: "evasion" } }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects a TierScaledAmount with fewer than 3 tiers (the RAW bracket is always [T1,T2,T3])", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "move", effect: [{ op: "add_heat", amount: { tier: [2, 3] } }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects a TierScaledAmount with a non-numeric tier entry", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "move", effect: [{ op: "add_heat", amount: { tier: [2, 3, "4"] } }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects an invalid trigger family", () => {
    const bad = { id: "mw_x", effects: [{ kind: "triggered", on: "on_sneeze", effect: [] }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  describe("the turn/round edge is the family name (start_turn/end_turn/start_round/end_round)", () => {
    const clause = (on: string, match?: unknown) => ({
      id: "mw_x",
      effects: [{ kind: "triggered", on, ...(match !== undefined ? { match } : {}), effect: [{ op: "add_heat", amount: 1 }] }],
    });

    test("the retired `turn`/`round` families are rejected", () => {
      expect(parseOverlayEntry(clause("turn", { family: "turn", edge: "start" })).success).toBe(false);
      expect(parseOverlayEntry(clause("round")).success).toBe(false);
    });

    test("a dead `edge` or `active` field on the new families is rejected (strict arms)", () => {
      expect(parseOverlayEntry(clause("start_turn", { family: "start_turn", edge: "start" })).success).toBe(false);
      expect(parseOverlayEntry(clause("end_turn", { family: "end_turn", active: true })).success).toBe(false);
    });

    test("positive controls: all four names parse, with or without the empty match", () => {
      for (const on of ["start_turn", "end_turn", "start_round", "end_round"]) {
        expect(parseOverlayEntry(clause(on)).success).toBe(true);
        expect(parseOverlayEntry(clause(on, { family: on })).success).toBe(true);
      }
    });
  });

  test("rejects the retired flat trigger-point shape (no `on`, a `trigger` field the native schema doesn't recognize)", () => {
    const bad = { id: "mw_x", effects: [{ kind: "triggered", trigger: "on_hit", effect: [] }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects actionId on a WRONG-family match (strict per-family arms — a turn match doesn't carry an attack-family field)", () => {
    const bad = { id: "mw_x", effects: [{ kind: "triggered", on: "start_turn", match: { family: "start_turn", actionId: "ms_markerlight:0" }, effect: [] }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  // `AttackMatch.cover` is deliberately schema-narrower than the open `MatchStringFieldSchema`
  // its TS type could have reused — an out-of-vocab degree would typecheck nowhere but would
  // sail through an open-string gate and then silently never match at fire time.
  test("rejects an out-of-vocab cover degree (the narrow enum, not an open string)", () => {
    const bad = { id: "mw_x", effects: [{ kind: "modifier", match: { family: "attack", cover: "full" }, mod: { attackerAccuracy: 1 } }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects a capitalized cover degree (the exact typo class an open-string gate would pass)", () => {
    const bad = { id: "mw_x", effects: [{ kind: "modifier", match: { family: "attack", cover: "None" }, mod: { attackerAccuracy: 1 } }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects cover on a WRONG-family match (strict per-family arms)", () => {
    const bad = { id: "mw_x", effects: [{ kind: "triggered", on: "start_turn", match: { family: "start_turn", cover: "none" }, effect: [] }] };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects an out-of-vocab status expiry on add_status", () => {
    const bad = {
      id: "mw_x",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Impaired", until: "forever" }] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("accepts a deeply-nested valid control-flow tree (force_save → on_fail → if → add_status)", () => {
    const good = {
      id: "mw_nested",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [
            {
              op: "force_save",
              stat: "hull",
              on_fail: [
                {
                  op: "if",
                  cond: { op: "has_status", who: "target", status: "Lock On" },
                  then: [{ op: "add_status", status: "Impaired", until: { kind: "save_ends" } }],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(OverlayEntrySchema.safeParse(good).success).toBe(true);
  });

  // `has_capability` is the sanctioned replacement for the `stat maxHeat`-style null-sentinel
  // workaround; this proves the gate accepts it and closes off `kind` as a predicate.
  test("accepts has_capability with a real capability key", () => {
    const good = {
      id: "mw_capability",
      effects: [
        { kind: "modifier", condition: { op: "has_capability", who: "target", capability: "heatTrack" }, mod: { advisory: "heat-only" } },
      ],
    };
    expect(OverlayEntrySchema.safeParse(good).success).toBe(true);
  });

  test("rejects has_capability with an out-of-vocab capability key", () => {
    const bad = {
      id: "mw_capability_bad",
      effects: [
        { kind: "modifier", condition: { op: "has_capability", who: "target", capability: "sensors" }, mod: { advisory: "nope" } },
      ],
    };
    expect(OverlayEntrySchema.safeParse(bad).success).toBe(false);
  });

  // The two Gap B predicates (`npc-features-fielded-roster` Phase 2, `decisions/0171`):
  // Siege Armor's range-band gate and Point-Defense Shield's closest-hostile gate.
  test("accepts range_to with both max and min omitted, and with either or both set", () => {
    const bare = {
      id: "npcf_siege_armor_bombard",
      effects: [{ kind: "modifier", condition: { op: "range_to", who: "attacker", relativeTo: "self" }, mod: { resistance: "all" } }],
    };
    const minOnly = {
      id: "npcf_siege_armor_bombard",
      effects: [{ kind: "modifier", condition: { op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, mod: { resistance: "all" } }],
    };
    const both = {
      id: "npcf_siege_armor_bombard",
      effects: [{ kind: "modifier", condition: { op: "range_to", who: "attacker", relativeTo: "self", min: 4, max: 10 }, mod: { resistance: "all" } }],
    };
    expect(OverlayEntrySchema.safeParse(bare).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(minOnly).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(both).success).toBe(true);
  });

  test("rejects range_to with an extra unknown key (strict)", () => {
    const bad = {
      id: "npcf_siege_armor_bombard",
      effects: [{ kind: "modifier", condition: { op: "range_to", who: "attacker", relativeTo: "self", min: 4, bogus: true }, mod: { resistance: "all" } }],
    };
    expect(OverlayEntrySchema.safeParse(bad).success).toBe(false);
  });

  test("accepts is_closest_hostile with unique: true or false", () => {
    const uniqueTrue = {
      id: "npcf_point_defense_shield_cataphract",
      effects: [
        { kind: "modifier", condition: { op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, mod: { resistance: "all" } },
      ],
    };
    const uniqueFalse = {
      id: "npcf_point_defense_shield_cataphract",
      effects: [
        { kind: "modifier", condition: { op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: false }, mod: { resistance: "all" } },
      ],
    };
    expect(OverlayEntrySchema.safeParse(uniqueTrue).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(uniqueFalse).success).toBe(true);
  });

  test("rejects is_closest_hostile with `unique` missing (required, not optional)", () => {
    const bad = {
      id: "npcf_point_defense_shield_cataphract",
      effects: [{ kind: "modifier", condition: { op: "is_closest_hostile", who: "attacker", relativeTo: "self" }, mod: { resistance: "all" } }],
    };
    expect(OverlayEntrySchema.safeParse(bad).success).toBe(false);
  });

  test("has_status.source: the three shapes parse; the retired sibling ops and a bare-string source are rejected (decisions/0183)", () => {
    const entry = (condition: unknown) => ({ id: "Sniper's Mark", effects: [{ kind: "modifier", condition, mod: { substituteStructureDamage: true } }] });
    const base = { op: "has_status", who: "target", status: "Sniper's Mark" };
    expect(OverlayEntrySchema.safeParse(entry(base)).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(entry({ ...base, source: "carrier" })).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(entry({ ...base, source: { id: "ms_type_i_flight_system" } })).success).toBe(true);
    expect(OverlayEntrySchema.safeParse(entry({ ...base, source: { actor: "attacker" } })).success).toBe(true);
    // A bare string other than "carrier" was `has_status_from`'s literal form; now it must say `{ id }`.
    expect(OverlayEntrySchema.safeParse(entry({ ...base, source: "attacker" })).success).toBe(false);
    expect(OverlayEntrySchema.safeParse(entry({ ...base, source: { id: "x", actor: "self" } })).success).toBe(false);
    for (const op of ["has_status_from_source", "has_status_from", "has_status_from_actor"]) {
      expect(OverlayEntrySchema.safeParse(entry({ ...base, op, source: "attacker" })).success).toBe(false);
    }
  });
});

// The `deploy_mine` atom schema: `damage` optional, an authored `trigger`/`areaGrants` narrowed
// to the engine's own literal unions.
describe("deploy_mine schema — 2.4 widening (damage optional, trigger/areaGrants narrow unions)", () => {
  // The HEX Explosive Mine clause shape (damage authored, no trigger/areaGrants).
  test("still accepts the shipped HEX-shaped clause (damage authored, no trigger/areaGrants)", () => {
    const good = {
      id: "ms_pattern_b_hex_charges",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_mine",
              name: "Explosive Mine",
              burstRadius: 1,
              damage: { count: 2, sides: 6 },
              damageType: "explosive",
              saveAxis: "agility",
              groupId: "hex_mine",
            },
          ],
        },
      ],
    };
    expect(OverlayEntrySchema.safeParse(good).success).toBe(true);
  });

  test("accepts a Smoke-Mine-shaped clause: no damage, trigger:\"ally\", areaGrants:\"soft_cover\"", () => {
    const good = {
      id: "ms_pattern_a_smoke_charges",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_mine",
              name: "Smoke Mine",
              burstRadius: 3,
              damageType: "explosive",
              trigger: "ally",
              areaGrants: "soft_cover",
              groupId: "smoke_mine",
            },
          ],
        },
      ],
    };
    const r = parseOverlayEntry(good);
    expect(r.success).toBe(true);
  });

  // `damageType` is optional too — required exactly when `damage`/`objectDamage` is authored,
  // which `spawnMine`'s own construction-time guard enforces, not this schema. The Smoke Mine's
  // REAL shape omits it entirely alongside `damage`.
  test("accepts a Smoke-Mine-shaped clause with damageType ALSO omitted (the Smoke Mine's real, real shape — no damage payload of any kind)", () => {
    const good = {
      id: "ms_pattern_a_smoke_charges",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_mine",
              name: "Smoke Mine",
              burstRadius: 3,
              trigger: "ally",
              areaGrants: "soft_cover",
              groupId: "smoke_mine",
            },
          ],
        },
      ],
    };
    const r = parseOverlayEntry(good);
    expect(r.success).toBe(true);
  });

  test("rejects an out-of-union trigger value (only \"ally\" is authorable)", () => {
    const bad = {
      id: "mw_x",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "deploy_mine", name: "X", burstRadius: 1, damageType: "explosive", trigger: "enemy", groupId: "x" }],
        },
      ],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects an out-of-union areaGrants value (only \"soft_cover\" is authorable)", () => {
    const bad = {
      id: "mw_x",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "deploy_mine", name: "X", burstRadius: 1, damageType: "explosive", areaGrants: "hard_cover", groupId: "x" }],
        },
      ],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });
});

// The `action` clause's authored Full-Repair-grain usage cap (`projects/track-damage-event-family.md`
// D3). The facet is the authored stand-in for a `tg_limited` tag the compendium record does not
// carry, so the gate has to accept a well-formed `{max}` and refuse every shape that would freeze
// a nonsense cap at spawn.
describe("action clause `limitedUses` — the authored Full-Repair-grain usage cap (D3)", () => {
  // The `ms_custom_paint_job` shape Phase 1 step 4 will author: one charge, spent per Full Repair.
  test("accepts an action clause carrying limitedUses: { max: 1 }", () => {
    const good = {
      id: "ms_custom_paint_job",
      effects: [
        {
          kind: "action",
          activation: "reaction",
          limitedUses: { max: 1 },
          effect: [{ op: "set_hp", target: "self", val: 1 }],
        },
      ],
    };
    const r = parseOverlayEntry(good);
    expect(r.success).toBe(true);
  });

  test("accepts a max above 1 (a Limited 3 carrier needs no reshape)", () => {
    const good = {
      id: "ms_x",
      effects: [{ kind: "action", activation: "quick", limitedUses: { max: 3 }, effect: [] }],
    };
    expect(parseOverlayEntry(good).success).toBe(true);
  });

  test("rejects max: 0 (a zero cap is an uncastable action, never an authoring intent)", () => {
    const bad = {
      id: "ms_x",
      effects: [{ kind: "action", activation: "quick", limitedUses: { max: 0 }, effect: [] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  test("rejects a non-integer max (the frozen cap is a whole charge count)", () => {
    const bad = {
      id: "ms_x",
      effects: [{ kind: "action", activation: "quick", limitedUses: { max: 1.5 }, effect: [] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  // Deliberately NOT `NumberOrTemplate` (which `ResourceCapSchema.max` is) — a `{VAL}` binds from a
  // tag value at FOLD time, and this cap is read at SPAWN time where no binding exists. See the
  // facet's own doc in `atoms.ts`.
  test("rejects a {VAL} template max (nothing binds a template at spawn)", () => {
    const bad = {
      id: "ms_x",
      effects: [{ kind: "action", activation: "quick", limitedUses: { max: "{VAL}" }, effect: [] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  // `grain`/`limited` are the facet's fixed semantics, not authored fields — an author writing
  // `grain: "round"` would be asking for a cadence this facet cannot deliver.
  test("rejects an extra key inside the facet (strict — grain/limited are not authorable)", () => {
    const bad = {
      id: "ms_x",
      effects: [{ kind: "action", activation: "quick", limitedUses: { max: 1, grain: "round" }, effect: [] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  // The facet is action-only. A `triggered` clause's per-round cadence cap is
  // `consumeResourceOnApply`; `limitedUses` must not have leaked into TRIGGERED_SHARED_FIELDS.
  test("rejects limitedUses on a triggered clause (action-only — triggered clauses cap via consumeResourceOnApply)", () => {
    const bad = {
      id: "ms_x",
      effects: [{ kind: "triggered", on: "attack", limitedUses: { max: 1 }, effect: [] }],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });

  // The same guard from the other side: `consumeResourceOnApply` stays off the action clause, so
  // an author cannot reach for the per-ROUND cadence where D3 requires the Full-Repair one.
  test("rejects consumeResourceOnApply on an action clause (its reset rides round_start — the wrong cadence)", () => {
    const bad = {
      id: "ms_x",
      effects: [
        { kind: "action", activation: "quick", consumeResourceOnApply: { key: "ms_x", max: 1 }, effect: [] },
      ],
    };
    expect(parseOverlayEntry(bad).success).toBe(false);
  });
});

describe("schema ↔ interpreter atom-op parity (the reactive-defenses merge-touch-point)", () => {
  test("SCHEMA_ATOM_OPS set-equals IMPLEMENTED_ATOM_OPS", () => {
    // If this fails, the engine's atom vocabulary and the authoring gate's schema have drifted —
    // most likely a new atom op landed in the interpreter without a matching schema arm. Add the
    // arm to `schema.ts` (and a fixture above), then re-run.
    expect([...SCHEMA_ATOM_OPS].sort()).toEqual([...IMPLEMENTED_ATOM_OPS].sort());
  });
});

describe("deploy_object's ObjectProfileSchema — `blocksFlight` (flight-relevant-terrain Phase 4)", () => {
  function deployEntry(objectProfile: Record<string, unknown>): unknown {
    return {
      id: "ms_full_height_cover",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "deploy_object", name: "Bulkhead", sectionCount: 2, kind: "object", armor: 0, groupId: "bulkhead", objectProfile }],
        },
      ],
    };
  }

  test("accepts `blocksFlight: true` on a deployed object's profile (the strict allowlist mirrors ObjectProfile)", () => {
    expect(OverlayEntrySchema.safeParse(deployEntry({ blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true })).success).toBe(true);
  });

  test("still rejects a non-boolean `blocksFlight`", () => {
    expect(OverlayEntrySchema.safeParse(deployEntry({ blocksMovement: true, blocksFlight: "yes" })).success).toBe(false);
  });
});
