/**
 * Entry test — `pg_stealth_hardsuit` (Stealth Hardsuit, pilot gear).
 *
 * Three independent facets, proven at three different tiers. Facets (2) and (3) are the two
 * halves of this item's RAW: the grant, and the dispersal that ends it.
 *
 * **(1) The pilot-stat bonuses are ENGINE-NATIVE** (see the entry module's doc comment) — they
 * live one layer down, in the compendium/roster build, NOT in overlay/combat-resolution
 * content. Mechanism traced (`packages/rules/src/compute.ts`):
 *   - `collectPilotGearBonuses` reads `pilot.gear` against the `pilot_gear`
 *     compendium and structurally pulls each equipped item's `bonuses` array
 *     (same `.passthrough()` pattern as mech bonuses).
 *   - `computePilotStats` folds those bonuses (`makeBonusApplier`) onto the
 *     pilot's on-foot base stats (Core p. 28/48): `pilot_evasion`/`pilot_edef`/
 *     `pilot_speed` are all `replace`-mode per this item's data (8/8/4) — this
 *     item carries NO `pilot_hp`/`pilot_armor` bonus (unlike its Assault/Heavy
 *     Hardsuit siblings), so hp/armor stay at bare bases.
 *
 * **Historical note, corrected 2026-08-28:** this header used to say `packs/core-rulebook`
 * carries no dependency on `@lancer-vtt/compendium`, so an entry test here could not
 * `loadCoreCompendium()`. That was true when facet (1) was written and is **false now** — the
 * dependency was added in `2fb59e48` (the `ms_markerlight` port) and is declared in this pack's
 * `package.json` today; several sibling entry tests import it directly. The `compute()` fixture
 * below is therefore a *retained* choice, not a forced one: it is a tight, fast unit over the
 * bonus fold and there is no reason to churn it. **New facets should NOT copy it.** Facet (3)
 * below uses the real compendium and a real spawn, because a hand-built fixture proves only that
 * the code does what the fixture says — which is precisely how facet (2) shipped green while
 * missing half its RAW. (The same stale claim still sits in `pg_mobility_hardsuit`,
 * `pg_assault_hardsuit` and `ms_turret_drones`' headers — logged to friction, not swept here:
 * other entries, other lanes' surface.)
 *
 * Facet (1) exercises
 * the REAL `compute()`/`collectPilotGearBonuses` pipeline (imported from
 * `@lancer-vtt/rules`, which resolves `@lancer-vtt/compendium` fine from its OWN
 * node_modules — the transitive runtime dependency is real) against a hand-built
 * fixture "compendium" whose `getById("pilot_gear", "pg_stealth_hardsuit")` returns
 * the item's REAL `bonuses` array transcribed verbatim from
 * `reference/lancer-data/lib/pilot_gear.json` — the same "hand-built fixture, no
 * vendored LCP" precedent as the seed corpus's `mw_sledgehammer` and `tg_heat_self`'s
 * hand-frozen `WeaponProfile` (`TESTING.md`).
 *
 * **(2) The Quick-to-Invisible grant, session-one-combat-readiness Phase 6.4 — now
 * authored, under the BARE id.** `freezePilotGearActionIds` freezes this item's real
 * compendium `actions[0]` as the COMPOSITE overlay id `pg_stealth_hardsuit:0` — a
 * different string than this entry's bare id — and the action body is authored under the bare id, exactly like
 * `ms_active_camouflage` (a mech system with the identical composite/bare split).
 * `gatherActions`' composite→bare fallback (`effects/loader.ts` ~858-928) is what makes
 * this bare-keyed entry reachable at the REAL frozen id `pg_stealth_hardsuit:0` — the
 * SAME fallback `ms_active_camouflage`'s own entry test already proves, mirrored here.
 *
 * **(3) The RAW dispersal — `fielded-hardsuit-raw-gaps` Phase 2, `decisions/0166`.** RAW, Core
 * p.106, verbatim: *"STEALTH HARDSUIT: As a quick action, pilots wearing stealth hardsuits can
 * become Invisible. **They cease to be Invisible if they take any damage.**"* Facet (2) authored
 * only the first sentence. The second had **nowhere to live**: every damage-family fire site in
 * the engine gathered STATUS handlers only, so an `on: "damage"` clause on a pilot-gear item
 * parsed, linted and shipped a green entry test while never firing. Phase 1 gave
 * `compileAutomaticOutcome` a `gatherPilotHandlers({ family: "damage" })` pass; the second clause
 * on the shipped entry is the content that now rides it, and the last describe in this file is
 * its proof — over a real `spawnPilot`, the real compendium, and the real shipped sidecar run
 * through the production load path, never a hand-built fixture.
 *
 * **COVERAGE ENVELOPE — what the shipped dispersal does NOT do.** Stated here in plain words
 * because a per-entry entry test asserts the shape an author WROTE and can never assert what the book
 * REQUIRES — the exact mechanism that let the missing clause ship green the first time. The
 * clause fires from two sites (`decisions/0175`): attack damage reaches it through
 * `compileAutomaticOutcome`, inside `gatherReaction`'s **attack-damage interception window**, and
 * every non-attack damage emitter — the burn tick, dangerous terrain, a meltdown blast, a mine
 * burst, a bulldoze run-over, Jockey Menu's Damage option and GM-adjudicated damage — reaches it
 * through the trigger bus's notification site (`resolveDamageTrigger`, whose doc carries the site
 * audit; the room-tier proofs are `backend/src/damageNotificationBurnHardsuit.integration.test.ts`
 * and `backend/src/damageNotificationEmitters.integration.test.ts`). The two attack hits that open
 * no window — a Reliable weapon's floor damage on a miss, and Sniper's Mark's structure
 * substitution — reach it through `gatherDamageNotification` (the Reliable arm is asserted below).
 * It does **NOT** fire on: attack damage taken while no turn is in progress, because the attack
 * path returns early unless `activation.turn.phase === "acting"`; and damage an authored `damage`
 * atom deals, or heat re-typed as energy
 * on a target with no heat track (a pilot is one), from inside a running effect handler
 * (`projects/damage-family-inside-interpret-effect.md`). **RAW says "any damage" — this is
 * narrower than RAW, deliberately and knowingly.** It is a property of the fire SITES, not of
 * this content: Personal Shield's shipped self-clear lives with the identical envelope. The
 * outside-a-turn arm is asserted below, not merely described.
 *
 * **DICE-STREAM TRAP, for whoever edits these arms next.** Against an Invisible target the stream
 * is `[coin, d20, ...damage]`, NOT `[d20, ...damage]`. The seed `Invisible` entry carries
 * `missChance: 0.5` (RAW Core p.77), and `rollPreRollMissChance` draws ONE d2 immediately before
 * the d20 — `1` = miss outright (a pure-record `miss_chance` step, and NO `to_hit` step at all),
 * `2` = the shot proceeds. Script the coin one slot short and every arm below lands off-by-one and
 * reads as a rules failure rather than a test bug.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData, type ResolvedStep, type StatusRemoveStep } from "@lancer-vtt/domain";
import type { LoadedOverlay, SidecarFiles } from "@lancer-vtt/rules";
import {
  compute,
  diceInputSource,
  gatherActions,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  spawnMech,
  spawnPilot,
  SEED_OVERLAY,
  type Bonus,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const STEALTH_HARDSUIT = "pg_stealth_hardsuit";

/** Verbatim from `reference/lancer-data/lib/pilot_gear.json`'s `pg_stealth_hardsuit`. */
const STEALTH_HARDSUIT_BONUSES: Bonus[] = [
  { id: "pilot_evasion", val: 8, replace: true },
  { id: "pilot_edef", val: 8, replace: true },
  { id: "pilot_speed", val: 4, replace: true },
];

const PILOT_GEAR_ITEMS: Record<string, { bonuses: Bonus[] }> = {
  [STEALTH_HARDSUIT]: { bonuses: STEALTH_HARDSUIT_BONUSES },
};

// Minimal fixture standing in for `@lancer-vtt/compendium`'s `Compendium`
// class (this pack has no direct dependency on that package — see header).
// `compute()`'s `collectPilotGearBonuses` only ever calls
// `compendium.getById("pilot_gear", id)`, so a structurally-matching fixture
// exercises the exact same runtime code path.
type CompendiumArg = Parameters<typeof compute>[1];

function fixtureCompendium(): CompendiumArg {
  return {
    getById: (_type: string, id: string) => PILOT_GEAR_ITEMS[id],
  } as unknown as CompendiumArg;
}

function fixturePilot(gear: string[]): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear,
    printedMechs: {},
    mechs: [],
    owner: "actor-1",
  };
}

describe("pg_stealth_hardsuit — engine-native pilot gear bonuses (no overlay footprint)", () => {
  const compendium = fixtureCompendium();

  test("control: bare pilot (no gear) sits at bare on-foot bases", () => {
    const { pilot } = compute(fixturePilot([]), compendium);
    expect(pilot.combat.hp).toBe(6); // 6 + grit(0)
    expect(pilot.combat.armor).toBe(0);
    expect(pilot.combat.evasion).toBe(10);
    expect(pilot.combat.edef).toBe(10);
    expect(pilot.combat.speed).toBe(4);
  });

  test("Stealth Hardsuit equipped: evasion/edef/speed REPLACE to 8/8/4, hp/armor untouched", () => {
    const { pilot } = compute(fixturePilot([STEALTH_HARDSUIT]), compendium);
    // The gotcha this pins: pilot_evasion/edef are `replace`-mode on this item's
    // data (8/8), NOT additive onto the base (10/10) — a naive-sum bug would read
    // 18/18 instead. Also: unlike Assault/Heavy Hardsuit, this item carries NO
    // pilot_hp/pilot_armor bonus, so hp/armor must stay at their bare bases.
    expect(pilot.combat.hp).toBe(6); // 6 + grit(0), no pilot_hp bonus on this item
    expect(pilot.combat.armor).toBe(0); // no pilot_armor bonus on this item
    expect(pilot.combat.evasion).toBe(8);
    expect(pilot.combat.edef).toBe(8);
    expect(pilot.combat.speed).toBe(4);
  });

  test("isolation: with the gear absent, none of its bonuses leak in", () => {
    const bare = compute(fixturePilot([]), compendium).pilot;
    const equipped = compute(fixturePilot([STEALTH_HARDSUIT]), compendium).pilot;
    expect(equipped.combat.evasion).not.toBe(bare.combat.evasion);
    expect(equipped.combat.edef).not.toBe(bare.combat.edef);
    expect(equipped.combat.hp).toBe(bare.combat.hp); // hp is unaffected by THIS item
    expect(equipped.combat.armor).toBe(bare.combat.armor); // armor is unaffected by THIS item
  });
});

/** A frozen on-foot PILOT combatant — mirrors `pg_patch`/`pg_corrective`'s D9.7 shape. */
function pilot(id: string): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 0.5, saveTarget: 10, attackBonus: 0, allegiance: "pc" },
    current: { hp: 8 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("pg_stealth_hardsuit — Phase 6.4, Quick self-Invisible, reachable via the REAL frozen composite id", () => {
  const shipped = loadEntry("pg_stealth_hardsuit");
  const overlay = { ...SEED_OVERLAY, pg_stealth_hardsuit: shipped };

  test("the shipped entry schema-validates, and its Quick action is UNCHANGED by Phase 2's second clause", () => {
    // Facet (2)'s own regression guard against facet (3)'s edit: the dispersal was APPENDED, so
    // the grant must still be the entry's first and only `action` clause, byte-identical.
    expect(shipped.id).toBe("pg_stealth_hardsuit");
    expect(shipped.effects.filter((e) => e.kind === "action")).toEqual([
      { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Invisible", target: "self", until: { kind: "until_removed" } }] },
    ]);
  });

  test("activating by the REAL frozen composite id (pg_stealth_hardsuit:0 — what freezePilotGearActionIds actually mints) lands self-Invisible through resolveActivate end to end", () => {
    const state = arena(pilot("A"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "pg_stealth_hardsuit:0" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Invisible", expiry: { kind: "until_removed" }, source: "A" }]);
  });

  test("activating by the bare id also lands self-Invisible — the fallback never shadows the exact match", () => {
    const state = arena(pilot("A"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "pg_stealth_hardsuit" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Invisible", expiry: { kind: "until_removed" }, source: "A" }]);
  });

  test("REGRESSION NET: gatherActions' composite->bare fallback resolves pg_stealth_hardsuit:0 against this bare-keyed entry", () => {
    expect(gatherActions({ ownerId: "c1", entityId: "pg_stealth_hardsuit:0", overlay })).toHaveLength(1);
    expect(gatherActions({ ownerId: "c1", entityId: "pg_stealth_hardsuit", overlay })).toHaveLength(1);
  });

  test("control: without the shipped entry in the overlay, the composite id resolves to nothing", () => {
    expect(gatherActions({ ownerId: "c1", entityId: "pg_stealth_hardsuit:0", overlay: SEED_OVERLAY })).toHaveLength(0);
  });
});

// ── Facet (3): the RAW dispersal, over a REAL spawn and the REAL shipped sidecar. See the
// file header for the coverage envelope and the dice-stream trap. ─────────────────────────────

const SIDECAR_DIR = join(import.meta.dir, "../../sidecar");

/** Read the whole shipped sidecar so it can go through the PRODUCTION load path below. */
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into this sidecar, so
// the WHOLE-pack "resolves against the real compendium" claim genuinely needs the purchased NPC
// `.lcp` merged in too — `loadCoreCompendium()` alone (base packs only) does not resolve those
// ids, and `requireSidecarContent` would throw for a fact that has nothing to do with this
// entry's own facets. Merge in the SAME v3 fixture every NPC-content test uses
// (`packages/compendium/test/fixtures/lancer-npc-data-v3.lcp`), mirroring what a real GM world
// with this pack installed actually has on hand. (No count named on purpose: the roster lane
// keeps landing entries. `requireSidecarContent` is the AUTHORING gate and still throws
// whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT loader per-entry, so
// this file's use is unaffected. This comment is the one the siblings above point at.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const realCompendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const parsedSidecar = parseSidecar(readSidecarFiles(SIDECAR_DIR));
// Fail loud if the shipped pack can't resolve against the real compendium, rather than silently
// running the arms below against an unmerged overlay — which would pass vacuously.
requireSidecarContent(parsedSidecar.entries, realCompendium);
const SHIPPED_OVERLAY: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsedSidecar]));

const AMR = "mw_anti_materiel_rifle";
const EVEREST = "mf_standard_pattern_i_everest";

/** GMS's starter Assault Rifle — RELIABLE 2, so a miss still deals 2. */
const ASSAULT_RIFLE = "mw_assault_rifle";

function realPilotData(id: string, gear: string[], weaponId: string = AMR): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear,
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId }] }] }],
      },
    ],
    owner: "actor-1",
  };
}

/**
 * A REAL `spawnPilot`'d on-foot pilot wearing the REAL shipped Stealth Hardsuit and carrying
 * Invisible — not a hand-built `Combatant` like `pilot()` above. Load-bearing: only a real spawn
 * proves `pg_stealth_hardsuit` actually reaches `base.pilotGearEffectIds`, which is the single
 * vector the Phase 1 gather walks. A hand-built base would pass by construction.
 */
function realArena(opts: { activate: boolean; weaponId?: string }): EncounterState {
  const attacker = {
    ...unwrap(spawnMech({ combatantId: "A", pilotData: realPilotData("ap", [], opts.weaponId), mechIdx: 0, compendium: realCompendium })),
    pos: squareCell(0, 0),
  };
  const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: realPilotData("P", [STEALTH_HARDSUIT]), compendium: realCompendium }));
  const target = {
    ...spawned,
    pos: squareCell(5, 0),
    statuses: [...spawned.statuses, { name: "Invisible", expiry: { kind: "until_removed" as const } }],
  };
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  // The envelope arm deliberately skips this: no `activate_unit` ⇒ `turn.phase !== "acting"`.
  return opts.activate ? unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state : s;
}

/** Fire the real AMR at the real Invisible pilot. Dice stream `[coin, d20, ...damage]` — see header. */
function fireAtInvisiblePilot(opts: { activate: boolean; coin: number; d20: number; overlay?: LoadedOverlay; weaponId?: string }): readonly ResolvedStep[] {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "P" }, accuracy: 0 };
  const r = resolve({
    state: realArena({ activate: opts.activate, ...(opts.weaponId ? { weaponId: opts.weaponId } : {}) }),
    intent,
    input: diceInputSource(scriptedDiceSource([opts.coin, opts.d20, 3, 3, 3, 3, 3])),
    actorId: "authority",
    effects: { interactive: false, overlay: opts.overlay ?? SHIPPED_OVERLAY },
  });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

const invisibilityDispersals = (steps: readonly ResolvedStep[]): string[] =>
  steps.filter((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Invisible").map((s) => s.target);
const damageLanded = (steps: readonly ResolvedStep[]): boolean => steps.some((s) => s.op === "hp_delta" && s.target === "P");

describe("pg_stealth_hardsuit — the RAW dispersal, over a real spawnPilot and the real shipped sidecar (Phase 2, decisions/0166)", () => {
  test("the shipped entry now carries BOTH RAW clauses, and facet (2)'s quick action is untouched", () => {
    expect(SHIPPED_OVERLAY[STEALTH_HARDSUIT]).toEqual({
      id: "pg_stealth_hardsuit",
      effects: [
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Invisible", target: "self", until: { kind: "until_removed" } }] },
        { kind: "triggered", on: "damage", effect: [{ op: "remove_status", status: "Invisible", target: "self" }] },
      ],
    });
  });

  test("the real spawn genuinely carries the vector the Phase 1 gather walks", () => {
    const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: realPilotData("P", [STEALTH_HARDSUIT]), compendium: realCompendium }));
    expect(spawned.kind).toBe("pilot");
    expect(spawned.base.pilotGearEffectIds).toContain(STEALTH_HARDSUIT);
  });

  test("POSITIVE: the pilot takes damage and ceases to be Invisible, exactly as the book says", () => {
    const steps = fireAtInvisiblePilot({ activate: true, coin: 2, d20: 18 }); // coin 2 ⇒ the shot proceeds past the 50% facet
    expect(damageLanded(steps)).toBe(true);
    expect(invisibilityDispersals(steps)).toEqual(["P"]);
  });

  test("PRE-FIX CONTROL: the SAME hit against the SAME real spawn, with the dispersal clause absent, disperses nothing", () => {
    // Not a restatement of the positive — this is the shipped state of the world BEFORE this
    // phase, and the arm that proves the defect was real rather than merely reported. The pilot
    // took a rifle round and stayed permanently Invisible.
    const preFix: LoadedOverlay = {
      ...SHIPPED_OVERLAY,
      [STEALTH_HARDSUIT]: { ...SHIPPED_OVERLAY[STEALTH_HARDSUIT]!, effects: SHIPPED_OVERLAY[STEALTH_HARDSUIT]!.effects.filter((e) => e.kind !== "triggered") },
    };
    const steps = fireAtInvisiblePilot({ activate: true, coin: 2, d20: 18, overlay: preFix });
    expect(damageLanded(steps)).toBe(true);
    expect(invisibilityDispersals(steps)).toEqual([]);
  });

  test("NEGATIVE (the discriminating one): an undamaged turn does NOT disperse — the d20 misses, the Invisibility stands", () => {
    const steps = fireAtInvisiblePilot({ activate: true, coin: 2, d20: 1 });
    expect(damageLanded(steps)).toBe(false);
    expect(invisibilityDispersals(steps)).toEqual([]);
  });

  test("POSITIVE: a RELIABLE miss (GMS Assault Rifle, Reliable 2) still deals its floor, so the pilot ceases to be Invisible", () => {
    // `damage-family-attack-path-holes`: the floor opens no reaction window, but the automatic
    // clause is notified all the same (`gatherDamageNotification`).
    const steps = fireAtInvisiblePilot({ activate: true, coin: 2, d20: 1, weaponId: ASSAULT_RIFLE });
    expect(steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(damageLanded(steps)).toBe(true);
    expect(invisibilityDispersals(steps)).toEqual(["P"]);
  });

  test("NEGATIVE: a shot lost to Invisibility's OWN pre-roll coin deals no damage, so the Invisibility survives its own facet", () => {
    const steps = fireAtInvisiblePilot({ activate: true, coin: 1, d20: 18 });
    expect(steps.some((s) => s.op === "miss_chance")).toBe(true);
    expect(damageLanded(steps)).toBe(false);
    expect(invisibilityDispersals(steps)).toEqual([]);
  });

  test("ENVELOPE: the identical damaging hit taken with NO turn in progress does NOT disperse (see this file's header)", () => {
    // The RAW-narrowing, asserted rather than assumed: same attack, same real spawn, same shipped
    // overlay, damage still lands — only the turn phase differs, and RAW's "any damage" is not met.
    // `decisions/0175` deliberately leaves this hole open: it lives in `gatherReaction`'s phase
    // gate, and the non-attack bus site never fires for attack damage.
    const steps = fireAtInvisiblePilot({ activate: false, coin: 2, d20: 18 });
    expect(damageLanded(steps)).toBe(true);
    expect(invisibilityDispersals(steps)).toEqual([]);
  });
});
