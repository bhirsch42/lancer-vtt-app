/**
 * Entry test — `npcf_natural_camouflage_monstrosity` (Monstrosity, Trait, optional mutation), Core p.325.
 *
 * RAW, verified by reading `reference/lancer-core-book.txt` lines 16227-16229 (the page's own
 * footer stamps [325] at line 16269): "[rules text omitted]
 * ."
 *
 * **A PARTIAL mechanization, and this entry test pins every half — the live ones by driving them and
 * the dead one as honestly absent.**
 *
 *  - LIVE, GM-gated: clause 0 (`free`, gated on the marker being ABSENT) plants the marker
 *    `Natural Camouflage` + the real `Invisible`; clause 1 (`free`, gated on the marker being
 *    PRESENT) lifts both. The two guards are exact mirrors. `Invisible` is not a label —
 *    the seed overlay folds a real `missChance: 0.5`, so a real `resolve()` attack on a
 *    camouflaged Monstrosity early-outs to a `miss_chance` step with NO `to_hit` at all. Asserted
 *    on both coin faces.
 *  - LIVE, always on: clause 2 upgrades soft cover's arithmetic to hard cover's. The engine settles
 *    the target's cover degree at S2.5 and threads it onto the S3 modifier fold as the attack-family
 *    `cover` fact, so `match: { family: "attack", cover: "soft" }` is a real gate and
 *    `targetAccuracy: -1` stacks onto the fold's own soft-cover −1 for a net −2.
 *  - DEMANDED, and pinned here as honestly ABSENT rather than described and forgotten:
 *    (1) the automatic "while adjacent to any terrain or cover" gate — every adjacency query in the
 *        engine is COMBATANT-to-COMBATANT (`spatialAnswerer.ts`'s `adjacent` arm reads
 *        `footprintCells(world, state.combatants[id])` for both sides; the `adjacent_to` predicate
 *        reads `combatantRange(ctx.state, whoId, relId)`), so an authored terrain gate would default
 *        to false and sit dark forever. Demand `terrain_cover_adjacency_query`.
 *    (2) hard cover's IDENTITY — the recorded `to_hit` step still reports `cover: "soft"`, because
 *        `ModifierContribution` carries no cover-quality field and cover is computed engine-side
 *        before any authored modifier runs. Demand `cover_quality_upgrade_facet`. The disclosure
 *        test below reddens the day that facet lands, which is exactly when this entry should be
 *        re-authored. The GM-facing text for this divergence rides CLAUSE 0's toggle advisory,
 *        not clause 2's `mod` — see the TWO DIRECTIONS arms for the measurement that moved it.
 *
 * **Why the toggle can be fired BARE, and what the two mirrored guards buy.** The v3 fixture gives
 * this feature no `actions[]`, so `spawnNpc` freezes NO affordance record for it and it reaches the
 * action wall as its bare id (the effect class). A bare fire therefore gathers BOTH action clauses
 * in one activation — the `ms_pattern_a_jericho` collision — and that is precisely the toggle we
 * want. Camouflage down: clause 0's guard holds and its adds land, clause 1's does not. Camouflage
 * up: clause 0's guard fails and clause 1 removes both. The emitted steps are identical to the
 * earlier idempotence-only shape (`add_status` is a resolve-time no-op for a status already
 * present, `interpret.ts:653-671`), but the WARNINGS are not — see the OFF-FIRE arm below.
 *
 * **Why clause 0 is guarded: unguarded, its advisory printed on the OFF fire.**
 * `resolve/activate.ts`'s loop runs every action clause on a bare fire and merges each clause's
 * warnings; `interpret.ts`'s `advisory` case pushes unconditionally even when the `add_status`
 * atoms beside it were skipped as no-ops. So before the guard, the second bare fire emitted
 * `steps: ["status_remove", "status_remove"]` AND the warning "NATURAL CAMOUFLAGE is now ON …" —
 * false at the moment it printed. The fix is the clause-level guard, not a reworded advisory.
 *
 * The order is still pinned below: the guards make it semantically inert today, but reversing the
 * clauses would put the toggle's correctness back on `add_status`'s `alreadyQueuedRemoval`
 * carve-out, which is a worse place for it.
 *
 * **Real carrier, not an injection.** `type: "Trait"`, so a real `spawnNpc`'d Monstrosity carries
 * the id in `base.npcFeatureEffectIds` and NOT `base.equippedSystems` (the double-gather
 * exclusion) — and Natural Camouflage is an OPTIONAL mutation (`optionalClassMin/Max: 1`), so the
 * spawn must pass `optionalFeatureIds`. Pinned directly and via `verifyEntryCarrier`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type MissChanceStep,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_natural_camouflage_monstrosity";
const CAMO_ON = `${ENTITY_ID}:0`;
const CAMO_OFF = `${ENTITY_ID}:1`;
const MARKER = "Natural Camouflage";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const SHIPPED = loadEntry(ENTITY_ID);
const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: SHIPPED };

/**
 * Spawn a REAL Monstrosity (tier 1) off the purchased v3 fixture — never a synthetic stand-in.
 * Natural Camouflage is an OPTIONAL mutation, so it must be picked explicitly; a bare spawn carries
 * only `npcf_unique_physiology_monstrosity` and every activation below would throw for the wrong
 * reason. `evasion: 0` on the attack fixtures so a to-hit lands deterministically off scripted dice.
 */
function spawnRealMonstrosity(opts: { statuses?: Combatant["statuses"]; evasion?: number; weapons?: WeaponProfile[] } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "mon", npcClass: cls, tier: 1, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  const c = r.value;
  return {
    ...c,
    pos: squareCell(0, 0),
    base: { ...c.base, ...(opts.evasion !== undefined ? { evasion: opts.evasion } : {}), ...(opts.weapons !== undefined ? { weapons: opts.weapons } : {}) },
    statuses: [...c.statuses, ...(opts.statuses ?? [])],
  };
}

/** A ranged weapon — carries `range`, so the engine's cover fold engages at all. */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** No `range` — `isRangedAttack` reads that absence as MELEE, and RAW/engine alike exempt melee from cover. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function hostileMech(weapons: WeaponProfile[], statuses: Combatant["statuses"] = []): Combatant {
  return {
    id: "foe",
    kind: "mech",
    name: "foe",
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons },
    current: { hp: 15, heat: 0 },
    statuses,
    pos: squareCell(5, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function activate(state: EncounterState, action: string, overlay = OVERLAY): Resolved {
  const intent: RequestActivate = { type: "request_activate", actor: "mon", action };
  return resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
}

/**
 * **Camouflage ON for real, then hand the resulting state on.** Every "while camouflaged" test below
 * runs through THIS — a real `resolveActivate` of the shipped clause 0 whose command is really
 * applied — instead of hand-stamping `Invisible` onto a fixture. That is what makes the downstream
 * miss-coin assertions observations about the AUTHORED CLAUSE rather than about a status list this
 * test wrote itself: delete clause 0's `add_status` and they go red.
 */
function camouflagedArena(...others: Combatant[]): EncounterState {
  const state = arena(spawnRealMonstrosity({ evasion: 0 }), ...others);
  return unwrap(applyEncounter(state, activate(state, CAMO_ON).command)).state;
}

function statusesOf(state: EncounterState): string[] {
  return state.combatants["mon"]!.statuses.map((s) => s.name).sort();
}

function fireAt(args: { state: EncounterState; weapon: WeaponProfile; overlay: Record<string, (typeof SHIPPED)>; dice: number[]; attacker?: string; target?: string }): Resolved {
  const { state, weapon, overlay, dice } = args;
  const attacker = args.attacker ?? "foe";
  const target = args.target ?? "mon";
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: weapon.id, accuracy: 0 };
  return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }));
}

function toHitOf(r: Resolved): ToHitStep | undefined {
  return r.steps.find((s): s is ToHitStep => s.op === "to_hit");
}

describe("npcf_natural_camouflage_monstrosity — the shipped clause set", () => {
  test("the shipped overlay entry schema-validates as free-plant / guarded free-lift / always-on soft-cover upgrade, with the advisory naming the un-automated gate", () => {
    expect(SHIPPED).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "free",
          // The mirror of clause 1's guard, and it is the FIX for a shipped content defect: a bare
          // fire runs every action clause and `interpret.ts`'s `advisory` case pushes
          // unconditionally, so an ungated clause 0 printed "NATURAL CAMOUFLAGE is now ON" on the
          // OFF fire. See the OFF-FIRE arm below and the AIMED RED WITNESS note above it.
          condition: { op: "not", pred: { op: "has_status", who: "self", status: MARKER } },
          effect: [
            { op: "add_status", status: MARKER, target: "self", until: { kind: "until_removed" } },
            { op: "add_status", status: "Invisible", target: "self", until: { kind: "until_removed" } },
            { op: "advisory", message: expect.stringContaining("WHY THIS IS A GM TOGGLE AND NOT AUTOMATIC") as unknown as string },
          ],
        },
        {
          kind: "action",
          activation: "free",
          condition: { op: "has_status", who: "self", status: MARKER },
          effect: [
            { op: "remove_status", status: MARKER, target: "self" },
            { op: "remove_status", status: "Invisible", target: "self" },
          ],
        },
        {
          kind: "modifier",
          match: { family: "attack", cover: "soft" },
          // NO `advisory` here, and the `toEqual` above is what enforces it. `foldModifiers`
          // (`packages/rules/src/encounter/effects/modifiers.ts`) accumulates `advisory` only
          // under its `side === "attacker"` branch while `targetAccuracy` is target-side, so the
          // two could never land on the same attack: the text was dropped unread on the attack
          // this clause modifies and printed as a false statement on one it does not affect.
          // The disclosure lives on clause 0's toggle advisory instead, where it is true.
          mod: { targetAccuracy: -1 },
        },
      ],
    });
  });

  test("clause ORDER is pinned: the ADD clause is index 0 and the REMOVE clause index 1, and BOTH now carry mutually exclusive guards — the guards make the order semantically inert, but reversed it would put correctness back on `add_status`'s `alreadyQueuedRemoval` carve-out", () => {
    const actions = SHIPPED.effects.filter((e) => e.kind === "action");
    expect(actions).toHaveLength(2);
    // The two guards are exact mirrors, so exactly one action clause runs on any bare fire.
    expect((actions[0] as { condition?: unknown }).condition).toEqual({ op: "not", pred: { op: "has_status", who: "self", status: MARKER } });
    expect((actions[1] as { condition?: unknown }).condition).toEqual({ op: "has_status", who: "self", status: MARKER });
    expect((actions[0] as { effect: { op: string }[] }).effect.map((a) => a.op)).toEqual(["add_status", "add_status", "advisory"]);
    expect((actions[1] as { effect: { op: string }[] }).effect.map((a) => a.op)).toEqual(["remove_status", "remove_status"]);
  });

  test("clause 2 carries NO `ranged` gate — the engine's own cover fold is already ranged-only, so authoring one would duplicate a gate the engine owns", () => {
    const modifier = SHIPPED.effects[2] as { kind: string; match?: { ranged?: unknown } };
    expect(modifier.kind).toBe("modifier");
    expect(modifier.match?.ranged).toBeUndefined();
  });
});

describe("npcf_natural_camouflage_monstrosity — reachability and the frozen action economy", () => {
  test("a REAL spawned Monstrosity carries the feature in base.npcFeatureEffectIds (never equippedSystems — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity();
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect((mon.base.equippedSystems ?? []).some((s) => s.id === ENTITY_ID)).toBe(false);
    expect(verifyEntryCarrier({ state: arena(mon), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the fixture feature carries no `actions[]`, so the spawn freezes NO affordance record — the fact that makes the BARE id the toggle's real fire route", () => {
    expect(spawnRealMonstrosity().base.affordances).toBeUndefined();
  });

  test("negative: a freshly spawned Monstrosity carries neither the marker nor Invisible (only the class's own Biological)", () => {
    expect(statusesOf(arena(spawnRealMonstrosity()))).toEqual(["Biological"]);
  });
});

describe("npcf_natural_camouflage_monstrosity — the GM toggle (clauses 0 and 1)", () => {
  test("clause 0, fired by COMPOSITE id, plants the marker + Invisible on the Monstrosity itself and surfaces the un-automated gate as a warning", () => {
    const state = arena(spawnRealMonstrosity());
    const r = activate(state, CAMO_ON);

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds.map((s) => s.status).sort()).toEqual(["Invisible", MARKER]);
    expect(adds.every((s) => s.target === "mon")).toBe(true);
    expect(adds.every((s) => JSON.stringify(s.expiry) === JSON.stringify({ kind: "until_removed" }))).toBe(true);

    // The honest half, loud: the un-automated RAW gate is named in the resolution's warnings.
    const advisory = r.warnings.find((w) => w.includes("NATURAL CAMOUFLAGE is now ON"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("while adjacent to any terrain or cover");
    expect(advisory).toContain("terrain_cover_adjacency_query");

    // …and it is ALSO where the soft-cover half's arithmetic-not-identity divergence is
    // disclosed. That text used to ride clause 2's own `mod.advisory`, where it was dropped on
    // the attack it modified and printed falsely on one it did not. Here it fires on a GM
    // action and states a standing fact about the entry, so it is true whenever it prints.
    expect(advisory).toContain("reproduces hard cover's ARITHMETIC, not its IDENTITY");
    expect(advisory).toContain("cover_quality_upgrade_facet");

    expect(statusesOf(unwrap(applyEncounter(state, r.command)).state)).toEqual(["Biological", "Invisible", MARKER]);
  });

  test("clause 1, fired by COMPOSITE id with the camouflage UP, lifts BOTH the marker and Invisible", () => {
    const state = camouflagedArena();
    const r = activate(state, CAMO_OFF);

    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes.map((s) => s.status).sort()).toEqual(["Invisible", MARKER]);
    expect(statusesOf(unwrap(applyEncounter(state, r.command)).state)).toEqual(["Biological"]);
  });

  test("clause 1's guard: fired with the camouflage DOWN, it strips NOTHING — an Invisible this trait never planted survives", () => {
    const state = arena(spawnRealMonstrosity({ statuses: [{ name: "Invisible", expiry: { kind: "until_removed" } }] }));
    const r = activate(state, CAMO_OFF);

    expect(r.steps.filter((s) => s.op === "status_remove")).toEqual([]);
    expect(statusesOf(unwrap(applyEncounter(state, r.command)).state)).toEqual(["Biological", "Invisible"]);
  });

  test("the BARE id is the real toggle, both ways: one fire turns camouflage ON, a second fire (add_status idempotent, guard now met) turns it OFF", () => {
    const s0 = arena(spawnRealMonstrosity());
    const on = activate(s0, ENTITY_ID);
    expect(on.steps.map((s) => s.op)).toEqual(["status_add", "status_add"]);
    const s1 = unwrap(applyEncounter(s0, on.command)).state;
    expect(statusesOf(s1)).toEqual(["Biological", "Invisible", MARKER]);

    const off = activate(s1, ENTITY_ID);
    expect(off.steps.map((s) => s.op)).toEqual(["status_remove", "status_remove"]);
    const s2 = unwrap(applyEncounter(s1, off.command)).state;
    expect(statusesOf(s2)).toEqual(["Biological"]);
  });

  test("THE OFF FIRE SAYS NOTHING FALSE: the \"is now ON\" advisory rides clause 0, which is gated on the marker being ABSENT — so the second bare fire, the one that STRIPS both statuses, no longer announces that the camouflage is on", () => {
    const s0 = arena(spawnRealMonstrosity());
    const on = activate(s0, ENTITY_ID);
    // Positive half: the fire that really turns it on still prints the advisory, exactly once.
    expect(on.warnings.filter((w) => w.includes("NATURAL CAMOUFLAGE is now ON"))).toHaveLength(1);

    const s1 = unwrap(applyEncounter(s0, on.command)).state;
    const off = activate(s1, ENTITY_ID);
    // Negative half — THE ARM. A bare fire runs EVERY action clause on the entry
    // (`resolve/activate.ts`'s loop) and merges each clause's warnings, and `interpret.ts`'s
    // `advisory` case pushes unconditionally even when the `add_status` atoms beside it were
    // skipped as no-ops. Ungated, clause 0's advisory therefore printed "is now ON" on the very
    // fire that removed both statuses.
    expect(off.warnings.filter((w) => w.includes("is now ON"))).toEqual([]);
    // …and it is SILENT for a stated reason rather than by accident: clause 0 declined on its
    // condition, which is what the activation loop reports when a clause-level gate is unmet.
    expect(off.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
    // The toggle itself is unmoved by the gate — still two removals and a clean status list.
    expect(off.steps.map((s) => s.op)).toEqual(["status_remove", "status_remove"]);
    expect(statusesOf(unwrap(applyEncounter(s1, off.command)).state)).toEqual(["Biological"]);
  });

  test("control: without the entry in the overlay, activating is refused outright (honest degrade, not free-floating engine behavior)", () => {
    const state = arena(spawnRealMonstrosity());
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: CAMO_ON };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});

describe("npcf_natural_camouflage_monstrosity — Invisible has teeth (the 50% pre-roll miss coin)", () => {
  test("camouflaged (via a REAL clause-0 activation), the losing coin face early-outs to a miss_chance step with NO to_hit at all", () => {
    const state = camouflagedArena(hostileMech([RANGED_WEAPON]));
    const r = fireAt({ state: state, weapon: RANGED_WEAPON, overlay: OVERLAY, dice: [1, 15, 4, 4, 4] });
    const coin = r.steps.find((s): s is MissChanceStep => s.op === "miss_chance");
    expect(coin).toBeDefined();
    expect(coin!.coin).toBe(1); // the miss face — the step is recorded ONLY on this face
    expect(coin!.chance).toBe(0.5); // the seed `Invisible` entry's own missChance, folded off the authored status
    expect(toHitOf(r)).toBeUndefined();
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
  });

  /**
   * The winning face records NO `miss_chance` step (it exists only on the miss face), so "a coin was
   * drawn" is proven the only way it can be: by the DICE CURSOR. The coin eats the first scripted
   * die, so the d20 must be the SECOND one — 15, not 2. The uncamouflaged control below fires the
   * same script and reads d20 = 15's neighbour, which is what makes this discriminate.
   */
  test("camouflaged, the winning coin face draws the coin and THEN the d20 — the d20 is the second scripted die, not the first", () => {
    const state = camouflagedArena(hostileMech([RANGED_WEAPON]));
    const r = fireAt({ state: state, weapon: RANGED_WEAPON, overlay: OVERLAY, dice: [2, 15, 4, 4, 4] });
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    expect(toHitOf(r)!.d20).toBe(15);
  });

  test("control: NOT camouflaged, the same attack draws no coin at all — the miss chance is the authored clause's Invisible, not a property of Monstrosities", () => {
    const state = arena(spawnRealMonstrosity({ evasion: 0 }), hostileMech([RANGED_WEAPON]));
    // Same leading face as the winning-coin script, but no coin is drawn: 2 is the d20, then 4s feed the d6
    // damage (the treatment's 15 would land on the d6 here). A wrongly drawn coin would make the d20 read 4.
    const r = fireAt({ state: state, weapon: RANGED_WEAPON, overlay: OVERLAY, dice: [2, 4, 4, 4, 4] });
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    // No coin was drawn, so the FIRST scripted die is the d20 — the cursor proof, mirrored.
    expect(toHitOf(r)!.d20).toBe(2);
  });
});

describe("npcf_natural_camouflage_monstrosity — clause 2, soft cover treated as hard cover, through a real resolve() attack", () => {
  const SOFT_COVER: Combatant["statuses"] = [{ name: "Soft Cover", expiry: { kind: "until_removed" } }];

  function fireIntoCover(statuses: Combatant["statuses"], weapon: WeaponProfile, overlay: Record<string, (typeof SHIPPED)>): Resolved {
    const state = arena(spawnRealMonstrosity({ statuses, evasion: 0 }), hostileMech([weapon]));
    return fireAt({ state: state, weapon: weapon, overlay: overlay, dice: [15, 4, 4, 4, 4, 4, 4] });
  }

  test("soft cover + this entry: the attacker faces the fold's own −1 PLUS the authored −1 — a net −2, hard cover's number to the point", () => {
    const th = toHitOf(fireIntoCover(SOFT_COVER, RANGED_WEAPON, OVERLAY))!;
    expect(th.statusAccuracy?.cover).toBe(-1);
    expect(th.statusAccuracy?.target).toBe(-1);
  });

  test("control: soft cover, entry ABSENT — only the fold's own −1 lands, so the −1 above is the authored clause and not the engine", () => {
    const th = toHitOf(fireIntoCover(SOFT_COVER, RANGED_WEAPON, SEED_OVERLAY))!;
    expect(th.statusAccuracy?.cover).toBe(-1);
    expect(th.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("no cover at all: the clause does not fire — it upgrades cover, it does not grant it", () => {
    const th = toHitOf(fireIntoCover([], RANGED_WEAPON, OVERLAY))!;
    expect(th.statusAccuracy?.cover).toBeUndefined();
    expect(th.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("a MELEE attack into the same soft cover: nothing at all — cover is ranged-only in RAW and in the engine, which is why clause 2 needs no `ranged` gate of its own", () => {
    const th = toHitOf(fireIntoCover(SOFT_COVER, MELEE_WEAPON, OVERLAY))!;
    expect(th.statusAccuracy?.cover).toBeUndefined();
    expect(th.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("DISCLOSURE, the un-automated half pinned as absent: the recorded to_hit still reports cover \"soft\" — this clause reproduces hard cover's ARITHMETIC, never its IDENTITY (demand cover_quality_upgrade_facet)", () => {
    const th = toHitOf(fireIntoCover(SOFT_COVER, RANGED_WEAPON, OVERLAY))!;
    expect(th.cover).toBe("soft");
  });

  // ── THE TWO DIRECTIONS: the fold's sides, measured through a real resolve() ────────────────
  //
  // Why clause 2 carries no advisory.
  //
  // `foldModifiers` (`packages/rules/src/encounter/effects/modifiers.ts`) accumulates `advisory`
  // ONLY under `side === "attacker"`, into `atkMods.advisories`, and that is the facet's one read
  // site in the engine. `targetAccuracy` is target-side. So a `mod` carrying both can never land
  // both on one attack. With an advisory on clause 2 the measurements were: Monstrosity as TARGET → `-1` applied,
  // `warnings: []`, text dropped unread; Monstrosity as ATTACKER → `statusAccuracy.target: 0`
  // (the clause contributed nothing) and the text PRINTED, telling the GM the Monstrosity was
  // harder to hit on an attack where it was doing the shooting.

  test("THE ATTACKER-SIDE FALSE ADVISORY, closed: a Monstrosity SHOOTING AT a soft-covered target draws no Natural Camouflage warning at all — the clause contributes nothing on that attack, so there is nothing true to say about it", () => {
    const state = arena(spawnRealMonstrosity({ evasion: 0, weapons: [RANGED_WEAPON] }), hostileMech([], SOFT_COVER));
    const r = fireAt({ state, weapon: RANGED_WEAPON, overlay: OVERLAY, dice: [15, 4, 4, 4, 4, 4, 4], attacker: "mon", target: "foe" });

    // THE ARM: no Natural Camouflage text anywhere in the warnings channel.
    expect(r.warnings.filter((w) => w.includes("Natural Camouflage"))).toEqual([]);
    expect(r.warnings.filter((w) => w.includes("treats soft cover as hard cover"))).toEqual([]);

    // …and the clause genuinely does not fire on this side either: only the engine's own cover
    // −1 lands, with no authored target-side term. That pairing is what makes the missing text
    // correct rather than merely absent.
    const th = toHitOf(r)!;
    expect(th.statusAccuracy?.cover).toBe(-1);
    expect(th.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("CONTROL, the direction that DOES fire: with the Monstrosity as the TARGET in soft cover the authored −1 still lands, and the warnings channel is empty there too", () => {
    const r = fireIntoCover(SOFT_COVER, RANGED_WEAPON, OVERLAY);
    expect(toHitOf(r)!.statusAccuracy?.target).toBe(-1);
    // An advisory on this clause would have been DROPPED here — target-side facets never reach
    // `atkMods.advisories`. Pinned so a future author cannot re-add one and read a green suite
    // as evidence that it prints.
    expect(r.warnings.filter((w) => w.includes("Natural Camouflage"))).toEqual([]);
  });
});
