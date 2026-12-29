/**
 * Unit tests for the class-tier loadout redaction over a recorded resolution's sources
 * (`projects/accuracy-contribution-weapon-redaction.md` 1.2). Three things are under test and they
 * fail for different reasons, so they are asserted separately:
 *
 *   1. **Set derivation** — `undisclosedSourceNames` enumerates exactly the base fields
 *      `projectCombatantFor`'s class tier strips, ids AND display names, and the PAIRING with that
 *      function is itself pinned (a newly-kept or newly-stripped base field fails here).
 *   2. **The walk** — per CARRIER, sentinel-by-set, with the carrier-less fallback to the
 *      segment's attacker.
 *   3. **Non-mutation** — `EncounterHistory` holds the same arrays the room broadcasts, so an
 *      in-place rewrite would corrupt the authoritative record. Untouched steps come back by
 *      identity (`toBe`); rewritten ones are fresh objects (`not.toBe`) and their inputs are
 *      byte-unchanged afterwards.
 */
import { describe, expect, test } from "bun:test";
import { redactTechOption, redactUndisclosedSteps, undisclosedSourceNames, type UndisclosedSourceNames } from "./resolutionRedaction";
import { UNDISCLOSED_FEATURE_NAME, UNDISCLOSED_WEAPON_NAME } from "./steps";
import type { DamageStep, ResolvedStep, ToHitStep } from "./steps";
import { projectCombatantFor } from "./projection";
import { FORECAST_UNKNOWN } from "./attackForecast";
import { maskAttackForecast } from "./attackForecastMask";
import { emptyEncounter } from "./migrate";
import type { Combatant, CombatantId } from "./types";

/** A hostile NPC carrying one of EACH thing the class tier strips (the 1.2 fixture). */
function bombard(id: string, disclosure?: "class" | "loadout" | "full"): Combatant {
  return {
    id,
    kind: "npc",
    name: "Bombard",
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2,
      allegiance: "npc",
      weapons: [
        {
          id: "npcf_bombard_cannon_bombard",
          name: "Bombard Cannon",
          damage: { count: 0, sides: 6, bonus: 5, type: "explosive" },
          ap: false,
          overkill: false,
          reliable: 0,
          accuracy: -1,
        },
      ],
      equippedSystems: [{ id: "npcf_earthshaker_shells_bombard", instanceId: "system:0", name: "Earthshaker Shells" }],
      npcFeatures: [{ name: "Cluster Munitions", type: "Trait" }],
      npcFeatureEffectIds: ["npcf_cluster_munitions_bombard"],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...(disclosure !== undefined ? { disclosure } : {}),
  };
}

/** A PC mech whose own weapon and tags must never be consulted against any NPC's sets. */
function pc(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      allegiance: "pc",
      weapons: [{ id: "mw_variable_sword", name: "Variable Sword", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

/** The room's own gate, in miniature: only these ids' records are class-tier redacted. */
function setsFor(hidden: Record<CombatantId, Combatant>): (id: CombatantId) => UndisclosedSourceNames | undefined {
  const cache: Record<string, UndisclosedSourceNames> = {};
  for (const [id, c] of Object.entries(hidden)) cache[id] = undisclosedSourceNames(c);
  return (id) => cache[id];
}

describe("undisclosedSourceNames — the set derivation, paired with projectCombatantFor", () => {
  test("every class-stripped base field contributes BOTH its id and its display name, split weapon-vs-feature", () => {
    const sets = undisclosedSourceNames(bombard("bomb"));
    expect([...sets.weapons].sort()).toEqual(["Bombard Cannon", "npcf_bombard_cannon_bombard"]);
    expect([...sets.features].sort()).toEqual([
      "Cluster Munitions",
      "Earthshaker Shells",
      "npcf_cluster_munitions_bombard",
      "npcf_earthshaker_shells_bombard",
    ]);
  });

  test("a multi-profile weapon's alternate firing modes are in the weapon set too (selectWeaponProfile hands one to the resolver)", () => {
    const c = bombard("bomb");
    const base = c.base as unknown as { weapons: { profiles?: unknown[] }[] };
    base.weapons[0]!.profiles = [{ id: "npcf_bombard_cannon_bombard_alt", name: "Bombard Cannon (Thumper)", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0 }];
    const sets = undisclosedSourceNames(c);
    expect(sets.weapons.has("npcf_bombard_cannon_bombard_alt")).toBe(true);
    expect(sets.weapons.has("Bombard Cannon (Thumper)")).toBe(true);
  });

  test("an empty base contributes nothing — no undefined, no empty string, in either set", () => {
    const bare = { ...pc("bare"), base: { ...pc("bare").base, weapons: undefined } };
    const sets = undisclosedSourceNames(bare);
    expect([...sets.weapons]).toEqual([]);
    expect([...sets.features]).toEqual([]);
  });

  test("THE PAIRING: projectCombatantFor's class tier keeps exactly {size, allegiance}, and every field it drops is one this function reads", () => {
    const c = bombard("bomb", "class");
    const state = emptyEncounter("enc", "Arena");
    const projected = projectCombatantFor({ combatant: c, viewerSlot: "p1", role: "player", state });
    // If this list ever grows, the class tier started disclosing something new and
    // `undisclosedSourceNames` is now over-redacting; if it shrinks, something new is hidden and
    // this walk is under-redacting. Either way, both files move together.
    expect(Object.keys(projected.base).sort()).toEqual(["allegiance", "size"]);
    // …and the four fields it dropped are precisely the four the sets are built from.
    const sets = undisclosedSourceNames(c);
    expect(sets.weapons.size + sets.features.size).toBe(6);
    for (const field of ["weapons", "equippedSystems", "npcFeatures", "npcFeatureEffectIds"] as const) {
      expect((c.base as Record<string, unknown>)[field]).toBeDefined();
      expect((projected.base as Record<string, unknown>)[field]).toBeUndefined();
    }
  });

  test("a revealed feature leaves the sets: a weapon with its name and alternate profiles, a system with its display row and effect id (decisions/0207)", () => {
    const c = bombard("bomb", "class");
    const base = c.base as unknown as { weapons: { profiles?: unknown[] }[]; npcFeatures: { id?: string }[] };
    base.weapons[0]!.profiles = [{ id: "npcf_bombard_cannon_bombard_alt", name: "Bombard Cannon (Thumper)", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0 }];
    base.npcFeatures[0]!.id = "npcf_cluster_munitions_bombard";
    const revealed: Combatant = { ...c, revealedFeatureIds: ["npcf_bombard_cannon_bombard", "npcf_cluster_munitions_bombard"] };
    const sets = undisclosedSourceNames(revealed);
    expect([...sets.weapons]).toEqual([]);
    expect([...sets.features].sort()).toEqual(["Earthshaker Shells", "npcf_earthshaker_shells_bombard"]);
  });

  test("THE PAIRING, revealed: every row the class tier shows is one the sets no longer hold, and every row it hides is still held", () => {
    const c: Combatant = { ...bombard("bomb", "class"), revealedFeatureIds: ["npcf_bombard_cannon_bombard", "npcf_earthshaker_shells_bombard"] };
    const projected = projectCombatantFor({ combatant: c, viewerSlot: "p1", role: "player", state: emptyEncounter("enc", "Arena") });
    const sets = undisclosedSourceNames(c);
    const shown = projected.base as { weapons?: { id: string; name: string }[]; equippedSystems?: { id: string; name: string }[] };
    expect(shown.weapons?.map((w) => w.id)).toEqual(["npcf_bombard_cannon_bombard"]);
    expect(shown.equippedSystems?.map((sys) => sys.id)).toEqual(["npcf_earthshaker_shells_bombard"]);
    for (const row of [...(shown.weapons ?? []), ...(shown.equippedSystems ?? [])]) {
      for (const n of [row.id, row.name]) expect(sets.weapons.has(n) || sets.features.has(n)).toBe(false);
    }
    expect([...sets.features].sort()).toEqual(["Cluster Munitions", "npcf_cluster_munitions_bombard"]);
  });

  test("a revealed weapon's sources keep their names through the walk; the unrevealed rider is still sentinelled", () => {
    const c: Combatant = { ...bombard("bomb", "class"), revealedFeatureIds: ["npcf_bombard_cannon_bombard"] };
    const steps = bombardArea();
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: c }), "bomb");
    expect(out[0]).toBe(steps[0]!);
    expect(out[1]).toBe(steps[1]!);
    expect((out[5] as DamageStep).source).toEqual({ kind: "rider", name: UNDISCLOSED_FEATURE_NAME });
  });

  test("THE PAIRING, third reader: maskAttackForecast hides a target's numbers exactly when projectCombatantFor drops its stat block, and renames exactly when it drops the loadout", () => {
    // Each viewer case is judged by what projectCombatantFor actually emitted (does the projected
    // base still carry `evasion` / `weapons`?), never by re-listing the tiers here.
    const viewers = [
      { label: "gm", viewerSlot: null, role: "gm" as const, over: {} },
      { label: "owner", viewerSlot: "p1", role: "player" as const, over: { controllerSlotId: "p1" } },
      { label: "view grant", viewerSlot: "p1", role: "player" as const, over: { visibilityGrantSlotIds: ["p1"] } },
      { label: "co-controller", viewerSlot: "p1", role: "player" as const, over: { coControllerSlotIds: ["p1"] } },
      { label: "unrelated player", viewerSlot: "p1", role: "player" as const, over: {} },
    ];
    let masked = 0;
    let unmasked = 0;
    for (const disclosure of ["class", "loadout", "full"] as const) {
      for (const v of viewers) {
        const c: Combatant = { ...bombard("bomb", disclosure), ...v.over };
        const state = { ...emptyEncounter("enc", "Arena"), combatants: { bomb: c } };
        const projected = projectCombatantFor({ combatant: c, viewerSlot: v.viewerSlot, role: v.role, state });
        const statBlockShown = "evasion" in projected.base;
        const loadoutShown = "weapons" in projected.base;
        const f = maskAttackForecast(
          {
            attackerId: "pc",
            targetId: "bomb",
            weaponId: "mw_rifle",
            techAttack: false,
            contributions: [{ kind: "modifier", name: "npcf_cluster_munitions_bombard", carrier: "bomb", side: "target", value: -1 }],
            net: -1,
            bonus: 0,
            cover: "none",
            defence: { vs: "evasion", value: 8 },
            damage: null,
            riders: { advantage: false, consumeOnHit: [] },
            warnings: [],
            hitChance: { hit: 0.5, crit: 0.05 },
          },
          { state, viewerSlot: v.viewerSlot, role: v.role },
        );
        const where = `${disclosure} / ${v.label}`;
        expect(f.defence.value === FORECAST_UNKNOWN, where).toBe(!statBlockShown);
        expect(f.contributions[0]!.name === UNDISCLOSED_FEATURE_NAME, where).toBe(!loadoutShown);
        if (statBlockShown) unmasked++;
        else masked++;
      }
    }
    // Both branches are exercised, so neither half of the equivalence is vacuous.
    expect(masked).toBeGreaterThan(0);
    expect(unmasked).toBeGreaterThan(0);
  });
});

// ── fixtures for the walk ─────────────────────────────────────────────────────────────────────

/** A real-shaped area record: one `to_hit` + weapon `damage` per caught target, then the class
 *  NPC's own Trait rider on the second one, then the trailing attack-ordinal bookkeeping. */
function bombardArea(): ResolvedStep[] {
  const toHit = (target: string): ToHitStep => ({
    op: "to_hit",
    attacker: "bomb",
    target,
    d20: 14,
    accuracy: -3,
    statusAccuracy: { intent: 0, attacker: 0, target: 0, weapon: -1 },
    accuracyContributions: [{ name: "npcf_bombard_cannon_bombard", carrier: "bomb", side: "attacker", value: -1 }],
    bonus: 2,
    total: 13,
    vs: "evasion",
    defense: 8,
    result: "hit",
  });
  const weaponDamage = (target: string): DamageStep => ({
    op: "damage",
    dtype: "explosive",
    dice: [],
    bonus: 5,
    preMitigation: 5,
    ap: false,
    armor: 0,
    resisted: false,
    final: 5,
    crit: false,
    target,
    source: { kind: "weapon", name: "Bombard Cannon", id: "npcf_bombard_cannon_bombard" },
  });
  return [
    toHit("t1"),
    weaponDamage("t1"),
    { op: "hp_delta", target: "t1", delta: -5 },
    toHit("t2"),
    weaponDamage("t2"),
    // The Trait rider — `effects/triggerBus.ts` stamps `firing.name` from the carrying entity id,
    // and omits `carrier` because the carrier IS the attacker.
    { op: "damage", dtype: "explosive", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "t2", source: { kind: "rider", name: "npcf_cluster_munitions_bombard" } },
    { op: "hp_delta", target: "t2", delta: -7 },
    { op: "resource_delta", target: "bomb", key: "attack_ordinal_this_turn", delta: 1 },
  ];
}

describe("redactUndisclosedSteps — the walk", () => {
  test("a class-tier NPC's own area attack: every weapon source AND the rider are sentinelled, ids dropped, on every segment", () => {
    const steps = bombardArea();
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: bombard("bomb") }), "bomb");

    for (const s of out) {
      if (s.op === "to_hit") expect(s.accuracyContributions).toEqual([{ name: UNDISCLOSED_WEAPON_NAME, carrier: "bomb", side: "attacker", value: -1 }]);
    }
    const sources = out.filter((s): s is DamageStep => s.op === "damage").map((s) => s.source);
    expect(sources).toEqual([
      { kind: "weapon", name: UNDISCLOSED_WEAPON_NAME },
      { kind: "weapon", name: UNDISCLOSED_WEAPON_NAME },
      { kind: "rider", name: UNDISCLOSED_FEATURE_NAME },
    ]);
    // The `id` really is gone, not merely overwritten — the key itself must not be present.
    for (const s of sources) expect(Object.hasOwn(s!, "id")).toBe(false);
    expect(JSON.stringify(out)).not.toContain("Bombard Cannon");
    expect(JSON.stringify(out)).not.toContain("npcf_");
  });

  test("a class-tier NPC's Recharge feature key on `discharge_set` is sentinelled; a weapon instance key passes (narration-ledger-retirement)", () => {
    const steps: ResolvedStep[] = [
      { op: "discharge_set", target: "bomb", key: "npcf_earthshaker_shells_bombard:0", discharged: true },
      { op: "discharge_set", target: "bomb", key: "npc:0", discharged: true },
    ];
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: bombard("bomb") }), "bomb");
    expect(out.map((s) => (s.op === "discharge_set" ? s.key : undefined))).toEqual([UNDISCLOSED_FEATURE_NAME, "npc:0"]);
    // Disclosed: identity.
    expect(redactUndisclosedSteps(steps, () => undefined, "bomb")).toEqual(steps);
  });

  test("a `cost_waived` record names its replacing clause and pool: both sentinelled for a class-tier carrier, the id dropped (resolution-events 2.5)", () => {
    const sys = { ...bombard("bomb"), base: { ...bombard("bomb").base, equippedSystems: [{ id: "ms_case", instanceId: "s:0", name: "Case" }] } };
    const steps: ResolvedStep[] = [{ op: "cost_waived", target: "bomb", key: "ms_case", amount: 2, by: { carrier: "bomb", id: "ms_case", name: "Efficiency" } }];
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: sys }), "bomb");
    expect(out).toEqual([{ op: "cost_waived", target: "bomb", key: UNDISCLOSED_FEATURE_NAME, amount: 2, by: { carrier: "bomb", name: UNDISCLOSED_FEATURE_NAME } }]);
    expect(JSON.stringify(out)).not.toContain("ms_case");
    // Disclosed: identity.
    expect(redactUndisclosedSteps(steps, () => undefined, "bomb")[0]).toBe(steps[0]);
  });

  test("a `loadout` NPC and a PC are untouched — the gate is the caller's, and an unmatched set redacts nothing", () => {
    const steps = bombardArea();
    // `setFor` answering `undefined` (the room's own answer for a disclosed NPC) ⇒ identity.
    const disclosed = redactUndisclosedSteps(steps, () => undefined, "bomb");
    expect(disclosed).toEqual(steps);
    for (let i = 0; i < steps.length; i++) expect(disclosed[i]).toBe(steps[i]);
    // A set that exists but names OTHER things ⇒ also identity.
    const wrongSets = redactUndisclosedSteps(steps, setsFor({ bomb: pc("bomb") }), "bomb");
    for (let i = 0; i < steps.length; i++) expect(wrongSets[i]).toBe(steps[i]);
  });

  test("a PC's own contributions on a class NPC's step are untouched — `tg_accurate` and a status name are in nobody's consulted set", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "hero",
      target: "bomb",
      d20: 14,
      accuracy: 0,
      statusAccuracy: { intent: 0, attacker: 1, target: -1 },
      accuracyContributions: [
        { name: "tg_accurate", carrier: "hero", side: "attacker", value: 1 },
        { name: "Impaired", carrier: "hero", side: "attacker", value: -1 },
        // The class NPC's OWN conferred difficulty, carried by the NPC — this one moves.
        { name: "npcf_earthshaker_shells_bombard", carrier: "bomb", side: "target", value: -1 },
      ],
      bonus: 0,
      total: 14,
      vs: "evasion",
      defense: 8,
      result: "hit",
    };
    const out = redactUndisclosedSteps([toHit], setsFor({ bomb: bombard("bomb") }), "hero");
    expect((out[0] as ToHitStep).accuracyContributions).toEqual([
      { name: "tg_accurate", carrier: "hero", side: "attacker", value: 1 },
      { name: "Impaired", carrier: "hero", side: "attacker", value: -1 },
      { name: UNDISCLOSED_FEATURE_NAME, carrier: "bomb", side: "target", value: -1 },
    ]);
  });

  test("a conferred contribution is redacted by ITS OWN carrier — a second class NPC buffing a PC's attack, attacker untouched", () => {
    const toHit: ToHitStep = {
      op: "to_hit",
      attacker: "hero",
      target: "foe",
      d20: 14,
      accuracy: 1,
      statusAccuracy: { intent: 0, attacker: 1, target: 0 },
      accuracyContributions: [
        { name: "mw_variable_sword", carrier: "hero", side: "attacker", value: 1 },
        { name: "npcf_cluster_munitions_bombard", carrier: "ally", side: "attacker", value: 1 },
      ],
      bonus: 0,
      total: 15,
      vs: "evasion",
      defense: 8,
      result: "hit",
    };
    const out = redactUndisclosedSteps([toHit], setsFor({ ally: bombard("ally") }), "hero");
    expect((out[0] as ToHitStep).accuracyContributions).toEqual([
      // The attacker is a PC, so `setFor("hero")` is `undefined` and its own weapon id stands —
      // the ally's sets are never consulted for a `hero`-carried contribution. Per carrier, not
      // per actor: the redaction follows the class NPC's entry even into a PC's attack.
      { name: "mw_variable_sword", carrier: "hero", side: "attacker", value: 1 },
      { name: UNDISCLOSED_FEATURE_NAME, carrier: "ally", side: "attacker", value: 1 },
    ]);
  });

  test("a save's contributions ride the same walk", () => {
    const steps: ResolvedStep[] = [
      { op: "save", actor: "hero", against: "hull", d20: 4, accuracy: -1, bonus: 0, total: 3, dc: 10, result: "fail", accuracyContributions: [{ name: "npcf_earthshaker_shells_bombard", carrier: "bomb", value: -1 }] },
    ];
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: bombard("bomb") }));
    expect(out[0]).toEqual({ ...steps[0], accuracyContributions: [{ name: UNDISCLOSED_FEATURE_NAME, carrier: "bomb", value: -1 }] } as ResolvedStep);
  });

  describe("the carrier-less damage source's attacker fallback", () => {
    const carrierless: DamageStep = { op: "damage", dtype: "explosive", dice: [], bonus: 5, preMitigation: 5, ap: false, armor: 0, resisted: false, final: 5, crit: false, target: "t1", source: { kind: "weapon", name: "Bombard Cannon", id: "npcf_bombard_cannon_bombard" } };

    test("falls back to the segment's `to_hit` attacker when one precedes it", () => {
      const toHit: ToHitStep = { op: "to_hit", attacker: "bomb", target: "t1", d20: 14, accuracy: 0, bonus: 2, total: 16, vs: "evasion", defense: 8, result: "hit" };
      const out = redactUndisclosedSteps([toHit, carrierless], setsFor({ bomb: bombard("bomb") }));
      expect((out[1] as DamageStep).source).toEqual({ kind: "weapon", name: UNDISCLOSED_WEAPON_NAME });
    });

    test("falls back to `fallbackActor` (about.actor) when no `to_hit` precedes it", () => {
      const out = redactUndisclosedSteps([carrierless], setsFor({ bomb: bombard("bomb") }), "bomb");
      expect((out[0] as DamageStep).source).toEqual({ kind: "weapon", name: UNDISCLOSED_WEAPON_NAME });
    });

    test("with neither, it is left alone rather than guessed at", () => {
      const out = redactUndisclosedSteps([carrierless], setsFor({ bomb: bombard("bomb") }));
      expect(out[0]).toBe(carrierless);
    });

    test("the LATEST `to_hit` wins, so a second segment's rider is scored against its own attacker", () => {
      const pcHit: ToHitStep = { op: "to_hit", attacker: "hero", target: "bomb", d20: 14, accuracy: 0, bonus: 0, total: 14, vs: "evasion", defense: 8, result: "hit" };
      const out = redactUndisclosedSteps([pcHit, carrierless], setsFor({ bomb: bombard("bomb") }), "bomb");
      // `fallbackActor` said "bomb", but the segment's own to_hit says the attacker is the PC —
      // whose sets are not consulted, so the source stands.
      expect(out[1]).toBe(carrierless);
    });
  });

  test("a damage source matched by its `id` alone (name already a display string the set holds only as an id) still redacts", () => {
    const step: DamageStep = { op: "damage", dtype: "explosive", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "t1", source: { kind: "rider", name: "Shell Barrage", id: "npcf_cluster_munitions_bombard", carrier: "bomb" } };
    const out = redactUndisclosedSteps([step], setsFor({ bomb: bombard("bomb") }));
    expect((out[0] as DamageStep).source).toEqual({ kind: "rider", name: UNDISCLOSED_FEATURE_NAME, carrier: "bomb" });
  });
});

describe("redactUndisclosedSteps — non-mutation (the history holds these same arrays)", () => {
  test("rewritten steps are FRESH objects, untouched ones are the SAME objects, and the input is byte-unchanged", () => {
    const steps = bombardArea();
    const before = JSON.stringify(steps);
    const out = redactUndisclosedSteps(steps, setsFor({ bomb: bombard("bomb") }), "bomb");

    expect(out).not.toBe(steps);
    expect(JSON.stringify(steps)).toBe(before); // the input list never moved
    for (let i = 0; i < steps.length; i++) {
      const rewritten = JSON.stringify(out[i]) !== JSON.stringify(steps[i]);
      if (rewritten) expect(out[i]).not.toBe(steps[i]);
      else expect(out[i]).toBe(steps[i]);
    }
    // The `hp_delta` / `resource_delta` bookkeeping in particular is pass-through by identity.
    expect(out[2]).toBe(steps[2]);
    expect(out[7]).toBe(steps[7]);
    // The nested contribution array of a rewritten `to_hit` is fresh too, not the input's.
    expect((out[0] as ToHitStep).accuracyContributions).not.toBe((steps[0] as ToHitStep).accuracyContributions);
  });

  test("an empty step list is legal and returns an empty list", () => {
    expect(redactUndisclosedSteps([], setsFor({}))).toEqual([]);
  });
});

describe("redactTechOption — the class-tier sentinel for about.techOption (comms-attack-reaction-cards 1.3)", () => {
  test("replaces the option's name with the feature sentinel, drops its raw id, keeps the core action's name", () => {
    expect(redactTechOption({ id: "fragment_signal", name: "Fragment Signal", action: "Invade" })).toEqual({ name: UNDISCLOSED_FEATURE_NAME, action: "Invade" });
    expect(redactTechOption({ id: "x", name: "X" })).toEqual({ name: UNDISCLOSED_FEATURE_NAME });
  });

  test("absent in, absent out — an entry that never recorded an option stays that way", () => {
    expect(redactTechOption(undefined)).toBeUndefined();
  });
});
