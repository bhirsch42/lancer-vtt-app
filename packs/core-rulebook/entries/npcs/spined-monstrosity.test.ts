/**
 * Entry test — `npcf_spined_monstrosity` (Spined, Monstrosity, Trait — an OPTIONAL MUTATION), Core p.325.
 *
 * RAW: "[rules text omitted]
 * damage to the attacker." The v3 fixture's `active_effects[0]` carries
 * `damage: [{ type: "Kinetic", val: [1,2,3], ap: true }]` — kinetic and AP come from there, not
 * from a glyph in a PDF extraction (`decisions/0122`).
 *
 * What this file proves, and — as important — what it MEASURES rather than asserts:
 *
 * 1. **Reachability.** Spined has no `base: true` in the fixture, so a bare `npcc_monstrosity`
 *    spawn does NOT carry it; `spawnNpc({ optionalFeatureIds: ["npcf_spined_monstrosity"] })`
 *    puts it in `base.npcFeatureEffectIds`. Both halves are pinned against a
 *    real spawn, run through `verifyEntryCarrier`, and the WRONG vector (`pilotEffectIds`) is
 *    pinned as rejected.
 * 2. **The actor binding, which is the entry's most load-bearing token.**
 *    `compileAutomaticOutcome` binds `actors: { self: target, target: target, attacker }` — BOTH
 *    `self` and `target` name the DAMAGED carrier. `target: "target"` would therefore have the
 *    Monstrosity spike ITSELF, silently. The discriminating arm below asserts both directions.
 * 3. **`{tier:[1,2,3]}` reads the MONSTROSITY's frozen tier** (`resolveMagnitude`'s `who` defaults
 *    to `"self"`). All three tiers are driven, because T1 alone cannot discriminate the binding —
 *    a mech attacker carries no `tier`, so a mis-bound magnitude degrades to the T1 value.
 * 4. **`ap: true` moves HP** — the attacker carries armor 2 against a 1-point riposte, so a
 *    non-AP riposte would mitigate to 0 and emit no `hp_delta` at all.
 * 5. **The `ranged: false` complement**, and the measurement that makes it acceptable: a RANGED
 *    hit does not fire it, and a TECH attack — the complement-encoding gotcha's usual victim —
 *    **cannot reach this window at all**, because `resolve/attack.ts`'s
 *    `skipWeaponDamage = intent.tech || isNoDamageMeleeAction(...)` skips the whole
 *    `applyHitDamage` block and `applyHitDamage` is `gatherReaction`'s only caller. Pinned, not
 *    assumed.
 * 6. **The window's two-way mismatch with RAW's "takes damage"** (demand `raw_damage_taken_window_vs_rolled_window`): WIDER — a
 *    melee hit fully absorbed by Armor still ripostes; NARROWER — nothing outside sequenced combat
 *    does. RELIABLE-floor damage from a melee MISS DOES riposte, through the miss arm's
 *    notification pass (`damage-family-attack-path-holes`).
 * 7. **The advisory is swallowed** (demand `automatic_damage_window_warning_thread`, the same open thread
 *    `npcf_aggression_berserker` carries). Asserted the "wrong" way round on purpose — see that
 *    test's own comment.
 *
 * There is deliberately NO per-round cap: RAW gives Spined none, unlike Aggression's "for the
 * first time each round". A second melee hit in the same round ripostes again, and that is pinned.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type HpDeltaStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type NpcTier,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_spined_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** The authored GM-facing envelope text, pinned verbatim by the schema test below. */
const ADVISORY = "SPINED: the riposte is AUTOMATIC — no GM roll, no reaction spent, no prompt. Two envelope facts, stated because a table can observe both. (1) ENCODING: RAW says \"from a melee weapon\", but `DamageMatch` carries exactly one backed fact — `ranged` — so this clause encodes the melee half as the complement `ranged: false`. Measured, not assumed: at THIS window that complement is nearly exact, because a tech attack never reaches it (`attack.ts`'s `skipWeaponDamage = intent.tech || isNoDamageMeleeAction(...)` bypasses `applyHitDamage` entirely, so the damage window never opens for one) — what it still admits beyond a melee weapon is a profile with NO range data at all and the built-in Improvised Attack, both melee-shaped. Demand: melee_weapon_fact_on_damage_match. (2) WINDOW: this is the attack-damage window — opened on a HIT once damage is ROLLED, and on a RELIABLE floor from a MISS, inside sequenced combat and BEFORE mitigation. So Spined DOES fire on a melee hit whose damage Armor fully absorbs (RAW: \"takes damage\") and on RELIABLE-floor damage from a melee MISS, and does NOT fire on burn, heat, hazard/dangerous terrain, mine detonation, bulldoze or save-based damage, or on any damage outside a turn. Demand: raw_damage_taken_window_vs_rolled_window.";

/** A Threat-1 melee weapon — `isRangedAttack` reads `range[0].kind === "threat"` ⇒ `ranged: false`. */
const AXE: WeaponProfile = {
  id: "mw_test_axe",
  name: "Axe",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A genuinely RANGED weapon — the negative arm for `match.ranged: false`. */
const RIFLE: WeaponProfile = { ...AXE, id: "mw_test_rifle", name: "Rifle", range: [{ kind: "range", val: 10 }] };

/** A RELIABLE melee weapon: on a MISS it still deals 2 — real damage from a melee weapon that never opens the window. */
const RELIABLE_AXE: WeaponProfile = { ...AXE, id: "mw_test_reliable_axe", name: "Reliable Axe", reliable: 2 };

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture. Spined is an OPTIONAL mutation
 * (`optionalClassMin`/`Max` are both 1 — the GM picks exactly one), so `optionalFeatureIds` is
 * what fields it; mirrors `npcf_guardian_aegis`'s own spawn helper.
 *
 * `evasion`/`edef`/`armor` default to 0 so the scripted d20 always lands and the arithmetic below
 * is exact — this entry test is about the riposte, not about the Monstrosity's own defenses. The one
 * arm that cares (the Armor-absorbed envelope test) overrides `armor` explicitly.
 */
function spawnRealMonstrosity(
  combatantId: string,
  opts: { tier?: NpcTier; spined?: boolean; armor?: number; evasion?: number; pos?: Combatant["pos"] } = {},
): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cls,
    tier: opts.tier ?? 1,
    compendium,
    optionalFeatureIds: opts.spined === false ? [] : [ENTITY_ID],
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return {
    ...r.value,
    base: { ...r.value.base, armor: opts.armor ?? 0, evasion: opts.evasion ?? 0, edef: 0 },
    pos: opts.pos ?? squareCell(0, 0),
  };
}

/** A mech attacker with **armor 2** — nonzero so the riposte's `ap: true` is discriminated by HP movement, not by a schema pin. */
function brawler(id: string, weapon: WeaponProfile, pos = squareCell(1, 0)): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 2, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [weapon],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/** Arena + activate the ATTACKER's turn — `gatherReaction` early-returns unless `activation.turn.phase === "acting"`. */
function arena(attackerId: string, ...cs: Combatant[]): EncounterState {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

/** Drive one real attack against the Monstrosity. Default dice: d20 = 10 (hits vs evasion 0), damage d6 = 5. */
function hitTheMonstrosity(
  state: EncounterState,
  overlay: Record<string, unknown>,
  opts: { dice?: number[]; tech?: boolean } = {},
): Resolved {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "atk",
    target: { kind: "unit", id: "mons" },
    accuracy: 0,
    ...(opts.tech ? { tech: true, weapon: "mw_test_tech_probe" } : {}),
  } as RequestAttack;
  return resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource(opts.dice ?? [10, 5])), actorId: "authority", effects: { interactive: false, overlay: overlay as never } }),
  );
}

const damageSteps = (r: Resolved): DamageStep[] => r.steps.filter((s): s is DamageStep => s.op === "damage");
/** The riposte: the damage step landing on the ATTACKER (never the carrier). */
const riposte = (r: Resolved): DamageStep[] => damageSteps(r).filter((s) => s.target === "atk");
/** The triggering attack's own hit on the Monstrosity. */
const incoming = (r: Resolved): DamageStep[] => damageSteps(r).filter((s) => s.target === "mons");

describe("npcf_spined_monstrosity — the automatic melee riposte, its actor binding, its tier scaling, and the window's two-way mismatch with RAW", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as ONE non-optional damage-window trigger, ranged:false, -> [damage(attacker, kinetic, AP, {tier}), advisory]", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "damage",
          match: { family: "damage", ranged: false },
          effect: [
            { op: "damage", target: "attacker", dtype: "kinetic", ap: true, amount: { tier: [1, 2, 3] } },
            { op: "advisory", message: ADVISORY },
          ],
        },
      ],
    });
    // NON-optional by ABSENCE, not by `optional: false` — `compileAuthoredOffers`/
    // `compileProtectorOffers` key on `optional !== true`, and an explicit `false` would read
    // identically while inviting a future reader to think a prompt was considered and declined.
    // RAW says "automatically", and a Trait spends no reaction; pinned so it stays absent.
    const clause = shipped.effects[0] as { optional?: unknown; protector?: unknown; condition?: unknown };
    expect(clause.optional).toBeUndefined();
    expect(clause.protector).toBeUndefined();
    // No cap, deliberately: RAW gives Spined no per-round/per-turn limit (unlike Aggression's
    // "for the first time each round"), so there is no marker-status latch and no `condition`.
    expect(clause.condition).toBeUndefined();
  });

  test("reachability: an OPTIONAL-mutation spawn carries Spined in npcFeatureEffectIds (Trait — never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const mons = spawnRealMonstrosity("mons");
    expect(mons.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mons.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(verifyEntryCarrier({ state: bareArena(mons), combatantId: "mons", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("control: a BARE Monstrosity (no optionalFeatureIds) does not carry Spined at all — it is a mutation, not a base Trait", () => {
    const bare = spawnRealMonstrosity("mons", { spined: false });
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: bareArena(bare), combatantId: "mons", entryId: ENTITY_ID }).ok).toBe(false);

    // And behaviourally: the same melee hit that ripostes below draws nothing here.
    const state = arena("atk", bare, brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);
    expect(incoming(r)).toHaveLength(1); // the hit really landed…
    expect(riposte(r)).toHaveLength(0); // …and nothing came back.
  });

  test("the WRONG carrier vector FAILS reachability — the same Monstrosity with Spined moved to pilotEffectIds is rejected", () => {
    const raw = spawnRealMonstrosity("mons");
    const miscarried: Combatant = {
      ...raw,
      base: {
        ...raw.base,
        npcFeatureEffectIds: (raw.base.npcFeatureEffectIds ?? []).filter((id) => id !== ENTITY_ID),
        pilotEffectIds: [ENTITY_ID],
      },
    };
    const verdict = verifyEntryCarrier({ state: bareArena(miscarried), combatantId: "mons", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable — narrowing for the reason string below");
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.reason).toContain("npcFeatureEffectIds");

    // **Why `verifyEntryCarrier` has to be the gate.** The lying fixture still FIRES:
    // `combatantEffectIds` unions pilot/frame/gear/npc-feature ids into ONE list before
    // `gatherPilotHandlers` runs, so an entry test injecting this id via `pilotEffectIds` would read
    // green while proving nothing about a real spawned Monstrosity. Pinned, not hidden.
    const state = arena("atk", miscarried, brawler("atk", AXE));
    expect(riposte(hitTheMonstrosity(state, overlay))).toHaveLength(1);
  });

  test("real MELEE damage: the riposte fires automatically — 1 kinetic AP at the ATTACKER, armor ignored, HP moves", () => {
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);

    // Non-vacuity: a genuine MELEE hit really landed on the Monstrosity for 5.
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit");
    expect(state.combatants.atk!.base.weapons![0]!.range).toEqual([{ kind: "threat", val: 1 }]);
    expect(incoming(r)).toHaveLength(1);
    expect(incoming(r)[0]!.final).toBe(5);

    const back = riposte(r);
    expect(back).toHaveLength(1);
    expect(back[0]!.dtype).toBe("kinetic");
    expect(back[0]!.ap).toBe(true);
    expect(back[0]!.preMitigation).toBe(1);
    // `ap: true` ⇒ `mitigate` reports `armor: 0` and does not subtract the attacker's armor 2.
    expect(back[0]!.armor).toBe(0);
    expect(back[0]!.final).toBe(1);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.atk!.current.hp).toBe(19);
  });

  test("ACTOR BINDING (the load-bearing token): the riposte hits the ATTACKER and NOT the Monstrosity — self and target BOTH name the carrier", () => {
    const mons = spawnRealMonstrosity("mons");
    const state = arena("atk", mons, brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);

    // **Asserted self-harm-first, on purpose.** `compileAutomaticOutcome` binds
    // `actors: { self: target, target: target, attacker }` — BOTH `self` and `target` name the
    // DAMAGED carrier — so `target: "target"` compiles, lints clean, ships, and silently has the
    // Monstrosity spike ITSELF. Leading with the carrier's own HP makes the red witness for that
    // mis-authoring read as what it is (the carrier lost an extra point) instead of as a bare
    // missing-step count. The Monstrosity loses the incoming 5 and NOT a point more.
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.mons!.current.hp).toBe(mons.current.hp - 5);
    const carrierHp = r.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "mons");
    expect(carrierHp).toHaveLength(1);
    expect(carrierHp[0]!.delta).toBe(-5);

    // And the outbound direction: exactly two damage steps in the whole resolution — the attack
    // in, the riposte out — with the riposte landing on the attacker.
    expect(damageSteps(r)).toHaveLength(2);
    expect(riposte(r)).toHaveLength(1);
    expect(incoming(r)).toHaveLength(1);
  });

  test("{tier} scaling reads the MONSTROSITY's own frozen tier, not the attacker's: T1 -> 1, T2 -> 2, T3 -> 3", () => {
    // T1 alone cannot discriminate the binding — a mech attacker carries no `tier`, so a
    // mis-bound magnitude degrades (with an advisory) to `tier[0]`, which is also 1. T2/T3 are
    // the arms that prove `resolveMagnitude`'s `who` default of `"self"` lands on the carrier.
    for (const [tier, expected] of [[1, 1], [2, 2], [3, 3]] as const) {
      const mons = spawnRealMonstrosity("mons", { tier: tier as NpcTier });
      expect(mons.tier).toBe(tier);
      const state = arena("atk", mons, brawler("atk", AXE));
      const back = riposte(hitTheMonstrosity(state, overlay));
      expect(back).toHaveLength(1);
      expect(back[0]!.preMitigation).toBe(expected);
      expect(back[0]!.final).toBe(expected);
    }
  });

  test("NEGATIVE ARM — a RANGED hit does not fire it: the `match.ranged: false` gate, discriminated behaviourally", () => {
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", RIFLE, squareCell(4, 0)));
    const r = hitTheMonstrosity(state, overlay);
    // Non-vacuity: the rifle really connected for the same 5.
    expect(incoming(r)).toHaveLength(1);
    expect(incoming(r)[0]!.final).toBe(5);
    expect(riposte(r)).toHaveLength(0);
  });

  test("MEASURED, not assumed: a TECH attack cannot reach this window at all — the ranged:false complement gotcha does not bite here", () => {
    // The standard objection to `match.ranged: false` (AUTHORING-PLAYBOOK's complement gotcha,
    // lint rule 5) is that a tech attack is ALSO not-ranged. At the DAMAGE window that objection
    // is structurally void: `resolve/attack.ts`'s
    // `skipWeaponDamage = intent.tech || isNoDamageMeleeAction(intent.weapon)` skips the whole
    // `applyHitDamage` block, and `applyHitDamage` is `gatherReaction`'s ONLY caller — so a tech
    // attack never opens the damage window and no `on:"damage"` clause of any authoring can fire
    // from one. Pinned here so the claim in the entry's doc comment is a measurement, not a belief.
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay, { tech: true, dice: [15, 10] });
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit");
    expect(toHit.vs).toBe("edef"); // it really was a tech attack.
    expect(damageSteps(r)).toHaveLength(0); // no weapon damage at all, hence no window…
    expect(riposte(r)).toHaveLength(0); // …hence no riposte.
  });

  test("ENVELOPE, WIDER than RAW: a melee hit whose damage Armor fully ABSORBS still ripostes — the window opens before mitigation", () => {
    // RAW says "after the Monstrosity TAKES damage"; the engine's window is Brace's — "you are
    // HIT and damage has been ROLLED" — and it opens BEFORE any instance is mitigated. So an
    // armor-10 Monstrosity taking a 5-damage swing takes nothing and still spikes the attacker.
    // Recorded as the entry's demand `raw_damage_taken_window_vs_rolled_window`.
    const state = arena("atk", spawnRealMonstrosity("mons", { armor: 10 }), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);
    expect(incoming(r)).toHaveLength(1);
    expect(incoming(r)[0]!.preMitigation).toBe(5);
    expect(incoming(r)[0]!.final).toBe(0); // nothing was actually TAKEN…
    expect(riposte(r)).toHaveLength(1); // …and Spined fired anyway.
    expect(riposte(r)[0]!.final).toBe(1);
  });

  test("RAW: RELIABLE-floor damage from a melee MISS deals real damage and DRAWS the riposte", () => {
    // `applyReliableFloorDamage` opens no reaction window, but it notifies the target's automatic
    // `on:"damage"` clauses (`gatherDamageNotification`, `damage-family-attack-path-holes`). A
    // Reliable melee weapon that MISSES deals genuine damage from a melee weapon — exactly RAW's
    // trigger — so Spined fires. It stayed silent before that project.
    const state = arena("atk", spawnRealMonstrosity("mons", { evasion: 20 }), brawler("atk", RELIABLE_AXE));
    const r = hitTheMonstrosity(state, overlay, { dice: [2, 5] });
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("miss"); // it really missed…
    expect(incoming(r)).toHaveLength(1);
    expect(incoming(r)[0]!.final).toBe(2); // …and the Reliable floor really landed.
    expect(riposte(r)).toHaveLength(1);
    expect(riposte(r)[0]!.final).toBe(1);
  });

  test("ENVELOPE: OUTSIDE sequenced combat (no turn in the acting phase) the damage window never runs — Spined does not fire", () => {
    // `bareArena` never activates anyone, so `activation.turn.phase !== "acting"` and
    // `gatherReaction` early-returns before `compileAutomaticOutcome` is ever reached.
    const state = bareArena(spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);
    expect(incoming(r)[0]!.final).toBe(5);
    expect(riposte(r)).toHaveLength(0);
  });

  test("NO CAP, and that is RAW: a SECOND melee hit in the same round ripostes again", () => {
    // Spined has no "first time each round" clause (unlike Aggression) and no `frequency` in the
    // fixture — so there is deliberately no marker-status latch. Reaching for one after authoring
    // Aggression would encode a different rule.
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const first = hitTheMonstrosity(state, overlay);
    expect(riposte(first)).toHaveLength(1);
    const afterFirst = unwrap(applyEncounter(state, first.command)).state;
    expect(afterFirst.combatants.atk!.current.hp).toBe(19);

    const second = hitTheMonstrosity(afterFirst, overlay);
    expect(riposte(second)).toHaveLength(1);
    expect(riposte(second)[0]!.final).toBe(1);
    const afterSecond = unwrap(applyEncounter(afterFirst, second.command)).state;
    expect(afterSecond.combatants.atk!.current.hp).toBe(18);
  });

  test("no reaction is spent and no prompt is minted — and the OPTIONAL mis-authoring is shown to be the thing that would break both", () => {
    // The shipped, non-optional clause: it just fires, and nobody's reaction moves.
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);
    expect(riposte(r)).toHaveLength(1);
    expect(r.reactionSpentBy).toBeUndefined();

    // **Non-vacuity for the two assertions above.** `optional: true` would route the SAME clause
    // through `compileAuthoredOffers` instead of `compileAutomaticOutcome`: a prompt, a
    // `reactionAvailable` gate, and a `spendReactionBy` on accept — none of which RAW grants a
    // Trait that fires "automatically". Both consequences are measured here rather than argued.
    const optionalClause = { ...(shipped.effects[0] as object), optional: true };
    const mis = { ...shipped, effects: [optionalClause] } as typeof shipped;
    const misOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: mis };

    // (a) Non-interactive (the CLI / replay default) silently DECLINES — the trait stops working.
    const declined = hitTheMonstrosity(state, misOverlay);
    expect(incoming(declined)).toHaveLength(1); // the hit still lands…
    expect(riposte(declined)).toHaveLength(0); // …and the riposte is simply gone.

    // (b) Interactive mints a prompt — the resolution halts on a decision instead of resolving.
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "mons" }, accuracy: 0 };
    const halted = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: true, overlay: misOverlay as never } });
    expect(halted.kind).toBe("needs_decision");
  });

  // Flipped by `npc-features-fielded-roster` Phase 13.1, which threaded the automatic window's warnings.
  test("the authored advisory reaches Resolved.warnings from the automatic damage window (tripwire flipped by Phase 13.1)", () => {
    const state = arena("atk", spawnRealMonstrosity("mons"), brawler("atk", AXE));
    const r = hitTheMonstrosity(state, overlay);
    expect(riposte(r)).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes("SPINED"))).toBe(true);
  });
});
