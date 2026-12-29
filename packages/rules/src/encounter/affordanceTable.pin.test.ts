/**
 * **The pin for the frozen affordance table** (`decisions/0176`, `projects/affordance-table.md`) —
 * what a REAL `spawnMech`, `spawnPilot` and `spawnNpc` actually freeze onto `base.affordances`.
 *
 * **What this file pinned through Phases 1-2, and no longer can.** It was written as the safety net
 * for Phase 3's deletion of the five string-keyed maps: while the records were written *alongside*
 * `base.actionIds` / `base.actionUsageCaps` / `base.actionRecharge`, the assertion worth making was
 * **agreement** — same keys, same order, same caps, same recharge targets, entry for entry,
 * including the entries carrying NEITHER. Phase 3.1 deleted those maps, so that half of the pin
 * retired with them: there is no second description of the economy left to disagree with. What
 * survives, and is still load-bearing, is everything below — the composition of the frozen table
 * itself, measured off real content.
 *
 * **Why every fixture here is spawned from real content.** A hand-built `base` fixture never asks
 * the freezers a question — it asserts whatever the test author already believed. Every carrier
 * below comes out of `loadCoreCompendium()` or the purchased v3 NPC pack, through the real spawn
 * adapters, so the pin measures the shipped walk rather than a restatement of it.
 *
 * **The two-record item is load-bearing, not decoration.** `ms_pattern_a_smoke_charges` authors
 * ONE `actions[]` entry and ONE `deployables[]` entry, which `decisions/0123`'s unified affordance
 * space mints as `:0` and `:1` — so an implementation that took the `${itemId}:0` shortcut
 * (correct for every bare-fired entry in today's corpus, wrong the first time a deployable-bearing
 * entry is fired bare) **cannot pass this file**. `npcc_aegis`' Defense Net is the NPC-side twin,
 * and `pg_thermite_charge` the pilot-gear one — a gear item with ZERO `actions[]` whose sole
 * affordance is a deployable, i.e. an index-0 record that is not an action index at all.
 *
 * **Sparse maps are pinned in both directions.** `npcc_assassin` carries two granted actions and
 * a Recharge target on only ONE of them; `npcc_witch` carries three and two. A record that
 * invented a `recharge` for the uncapped sibling, or dropped the one that exists, fails here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { CORE_POWER_POOL, grantedAffordanceKeys, findAffordance, affordanceKey, type Affordance, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { carriedAffordances, carriedGrantedActionIds } from "./economy";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays, type LoadedOverlay } from "./effects/loader";
import { parseOverlayEntry } from "./effects/schema";
import { spawnMech, spawnNpc, spawnPilot, type NpcClassBlock } from "./spawn";

const compendium = loadCoreCompendium();
const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
const npcClass = (id: string): NpcClassBlock => {
  const cls = (v3.list("npc_class") as NpcClassBlock[]).find((c) => c.id === id);
  if (!cls) throw new Error(`fixture setup: no npc class ${id} in the v3 pack`);
  return cls;
};

const EVEREST = "mf_standard_pattern_i_everest";
/** ONE `actions[]` entry + ONE `deployables[]` entry ⇒ `:0` and `:1` — the anti-`${id}:0` specimen. */
const SMOKE = "ms_pattern_a_smoke_charges";
const PAINT_JOB = "ms_custom_paint_job";

/** A real level-2 GMS Everest pilot equipping exactly `systems` and carrying exactly `gear`. */
function mechPilot(args: { systems?: string[]; gear?: string[] } = {}): PilotData {
  const { systems = [], gear = [] } = args;
  return {
    id: "p1",
    callsign: "FIRE HORSE",
    name: "Brin",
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
        name: "Fire Horse",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

function spawnedMech(args: { pilot?: PilotData; overlay?: LoadedOverlay } = {}): Combatant {
  const { pilot = mechPilot({ systems: [SMOKE], gear: ["pg_patch", "pg_thermite_charge"] }), overlay } = args;
  const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium, ...(overlay ? { overlay } : {}) });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

function spawnedPilot(): Combatant {
  const r = spawnPilot({ combatantId: "c2", pilotData: mechPilot({ gear: ["pg_patch", "pg_thermite_charge"] }), compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

function spawnedNpc(classId: string, tier: 1 | 2 | 3 = 2): Combatant {
  const r = spawnNpc({ combatantId: "n1", npcClass: npcClass(classId), tier, compendium: v3 });
  if (!r.ok) throw new Error(`spawn setup failed for ${classId}: ${r.error}`);
  return r.value;
}

/** The granted-class records, in frozen order — the half `grantedAffordanceKeys` projects. */
function grantedRecords(c: Combatant): Affordance[] {
  return (c.base.affordances ?? []).filter((a) => a.source.kind === "granted");
}

/**
 * **The self-consistency assertion**, applied to every carrier below.
 *
 * Two things, and only two, because only two are still checkable now that the maps this used to
 * compare against are deleted (`affordance-table` Phase 3.1):
 *
 *   1. Every record's `key` is exactly what {@link affordanceKey} spells for its own `source`, so
 *      `key` and `source` can never drift apart — the failure a `${itemId}:0` shortcut produces,
 *      where the key names clause 0 while the source names clause 1.
 *   2. `grantedAffordanceKeys` projects exactly the granted records, in table order — the pin on
 *      the successor to the deleted `base.actionIds`, so a caller that swapped one for the other
 *      keeps its exact sequence.
 *
 * **Deliberately NOT re-asserted here:** each record's `cap`/`recharge` against a second source.
 * Through Phases 1-2 that compared the record to the parallel map; with one description of the
 * economy left, the same expression compares the table to itself and proves nothing. The caps and
 * recharge targets are pinned against REAL CONTENT instead, per-carrier, in the arms below — which
 * is where they were always the load-bearing half.
 */
function expectRecordsSelfConsistent(c: Combatant) {
  const records = grantedRecords(c);
  // **No non-emptiness assertion here, deliberately.** An NPC class whose features grant no
  // actions freezes an empty granted table legitimately, and the corpus sweep below hits several —
  // so a `length > 0` here would fail on honest content. Non-vacuity is carried where it belongs:
  // each named arm asserts an EXACT key list, and the sweep counts how many carriers had records.
  expect(records.map((a) => a.key)).toEqual(grantedAffordanceKeys(c.base.affordances) ?? []);
  for (const record of records) {
    expect(record.key).toBe(affordanceKey(record.source));
  }
}

describe("the frozen affordance table is internally consistent — spawnMech", () => {
  test("every granted record's key is affordanceKey(its own source), and grantedAffordanceKeys projects them in table order", () => {
    expectRecordsSelfConsistent(spawnedMech());
  });

  test("a ONE-action + ONE-deployable system mints TWO records at :0 and :1 — the `${id}:0` shortcut cannot pass", () => {
    const records = grantedRecords(spawnedMech()).filter((a) => a.source.kind === "granted" && a.source.itemId === SMOKE);
    expect(records.map((a) => a.key)).toEqual([`${SMOKE}:0`, `${SMOKE}:1`]);
    expect(records.map((a) => (a.source.kind === "granted" ? a.source.index : -1))).toEqual([0, 1]);
    // Both draw ONE RAW charge pool (`decisions/0123`), so both carry the same pooled item-level
    // Limited pool — the `pool` field survives the fold onto the record unchanged.
    for (const record of records) {
      expect(record.limited).toEqual({ max: 3, pool: SMOKE });
    }
  });

  test("the EFFECT class freezes bare-keyed records with no index — Power Up's 1/scene is the specimen", () => {
    const c = spawnedMech();
    const effects = (c.base.affordances ?? []).filter((a) => a.source.kind === "effect");
    // The Everest's own cadenced entries: Initiative (1/scene), Power Up (1/scene), and Power
    // Up's granted Boost (1/turn). Bare ids, no `:N` — for this class the bare id IS the whole
    // address, and one bare activation of Power Up fires BOTH its authored clauses against this
    // one entry-level cap.
    expect(effects.map((a) => a.key)).toEqual([
      "everest_initiative",
      "everest_hyperspec_fuel_injector",
      "everest_hyperspec_fuel_injector_boost",
    ]);
    for (const record of effects) {
      expect(record.source).toEqual({ kind: "effect", entityId: record.key });
      expect(record.key).toBe(affordanceKey(record.source));
    }
    // The caps, against REAL frame content (frames.json's own `frequency` strings), not against a
    // second copy of the same table. The core activation's cap is Core Power, whatever frames.json prints.
    expect(effects.find((a) => a.key === "everest_hyperspec_fuel_injector")?.limited).toEqual({ max: 1, pool: CORE_POWER_POOL });
    // And the wire id an effect-class record carries really is the BARE entry id — the
    // counter-evidence that killed "refuse bare". `findAffordance` is the exact-key door every
    // reader uses, so this is the read path, not a restatement of the table.
    expect(findAffordance(c.base.affordances, "everest_hyperspec_fuel_injector")?.limited).toEqual({ max: 1, pool: CORE_POWER_POOL });
  });

  test("a mech with no action-granting gear freezes only its frame's effect records — no empty-array placeholder for the granted half", () => {
    const c = spawnedMech({ pilot: mechPilot() });
    expect(grantedAffordanceKeys(c.base.affordances)).toEqual([]);
    expect(grantedRecords(c)).toEqual([]);
    expect((c.base.affordances ?? []).every((a) => a.source.kind === "effect")).toBe(true);
  });
});

describe("the frozen affordance table is internally consistent — spawnPilot", () => {
  test("every granted record's key is affordanceKey(its own source), and grantedAffordanceKeys projects them in table order", () => {
    expectRecordsSelfConsistent(spawnedPilot());
  });

  test("a gear item with ZERO actions[] and one deployables[] freezes an index-0 record that is not an action index", () => {
    const records = grantedRecords(spawnedPilot());
    expect(records.map((a) => a.key)).toEqual(["pg_patch:0", "pg_thermite_charge:0"]);
    // Pilot gear's `Limited {N}` freezes as an unpooled `limited` pool and no rate (`decisions/0202`).
    expect(records.map((a) => a.limited)).toEqual([{ max: 1 }, { max: 1 }]);
    expect(records.map((a) => a.cap)).toEqual([undefined, undefined]);
  });

  test("the mech's frozen pilotBlock carries the SAME records, so a dismounted pilot's table does not depend on how it got onto the map", () => {
    const block = spawnedMech().base.pilotBlock;
    expect(block?.affordances).toEqual(spawnedPilot().base.affordances);
    expect(block?.affordances?.map((a) => a.key)).toEqual(grantedAffordanceKeys(block?.affordances));
  });
});

describe("the frozen affordance table is internally consistent — spawnNpc", () => {
  test("Assassin: two granted actions, a Recharge target on only ONE — the record table is sparse exactly where the content is", () => {
    const c = spawnedNpc("npcc_assassin");
    expectRecordsSelfConsistent(c);
    const records = grantedRecords(c);
    expect(records.map((a) => a.key)).toEqual(["npcf_assassins_mark_assassin:0", "npcf_leap_assassin:0"]);
    expect(records.map((a) => a.recharge)).toEqual([undefined, 5]);
    // No NPC spawn path freezes a usage cap at all today, so every NPC record is capless —
    // and that absence is pinned, not assumed.
    expect(records.every((a) => a.cap === undefined)).toBe(true);
  });

  test("Aegis: ONE feature minting TWO actions freezes two records at :0 and :1, each carrying the shared target", () => {
    const c = spawnedNpc("npcc_aegis");
    expectRecordsSelfConsistent(c);
    const records = grantedRecords(c);
    expect(records.map((a) => a.key)).toEqual(["npcf_defense_net_aegis:0", "npcf_defense_net_aegis:1"]);
    expect(records.map((a) => (a.source.kind === "granted" ? a.source.index : -1))).toEqual([0, 1]);
    expect(records.map((a) => a.recharge)).toEqual([4, 4]);
  });

  test("Witch: three granted actions, two Recharge targets — the shape holds at every tier", () => {
    for (const tier of [1, 2, 3] as const) {
      const c = spawnedNpc("npcc_witch", tier);
      expectRecordsSelfConsistent(c);
      expect(grantedRecords(c).map((a) => a.recharge !== undefined)).toEqual([false, true, true]);
    }
  });

  test("every real v3 NPC class is self-consistent, at every tier — the corpus sweep, not three hand-picked classes", () => {
    let withRecords = 0;
    for (const cls of v3.list("npc_class") as NpcClassBlock[]) {
      for (const tier of [1, 2, 3] as const) {
        const r = spawnNpc({ combatantId: "n1", npcClass: cls, tier, compendium: v3 });
        if (!r.ok) continue;
        expectRecordsSelfConsistent(r.value);
        if ((r.value.base.affordances ?? []).length > 0) withRecords++;
      }
    }
    // Non-vacuity: the sweep really did see action-granting NPCs, not an all-empty corpus.
    expect(withRecords).toBeGreaterThan(30);
  });
});

/**
 * The overlay-minted half. These composite ids exist ONLY as `carriedGrantedActionIds`' ephemeral
 * enumerate-time mint — `ms_custom_paint_job` carries no `actions[]`, no `deployables[]` and no
 * `tg_limited` — so the FROZEN table can never hold them, and a derivation that read
 * `base.affordances` alone would report a real carrier as carrying nothing.
 */
const PAINT_JOB_ENTRY = (() => {
  const r = parseOverlayEntry({
    id: PAINT_JOB,
    effects: [{ kind: "action", activation: "reaction", limitedUses: { max: 1 }, effect: [{ op: "set_hp", target: "self", val: 1 }] }],
  });
  if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
  return r.data;
})();
/**
 * The UNCAPPED twin — an authored `action` clause with NO `limitedUses`, so `freezeOverlayAffordances`
 * skips it and its id exists ONLY as `carriedAffordances`' call-time mint. Type-I Flight System is
 * the real carrier of this shape (`decisions/0176`).
 */
const FLIGHT = "ms_type_i_flight_system";
const FLIGHT_ENTRY = (() => {
  const r = parseOverlayEntry({
    id: FLIGHT,
    effects: [{ kind: "action", activation: "protocol", effect: [{ op: "add_status", target: "self", status: "Flying" }] }],
  });
  if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
  return r.data;
})();
const OVERLAY: LoadedOverlay = mergeOverlays(SEED_OVERLAY, { [PAINT_JOB]: PAINT_JOB_ENTRY, [FLIGHT]: FLIGHT_ENTRY });

describe("carriedAffordances mirrors carriedGrantedActionIds — the live question, not the frozen one", () => {
  test("same keys, same order, for a plain frozen carrier", () => {
    const c = spawnedMech();
    expect(carriedAffordances(c, SEED_OVERLAY).map((a) => a.key)).toEqual([...carriedGrantedActionIds(c, SEED_OVERLAY)]);
  });

  test("an overlay-minted id whose clause carries `limitedUses` is FROZEN as a record at spawn (`affordance-table` Phase 3.1)", () => {
    const c = spawnedMech({ pilot: mechPilot({ systems: [SMOKE, PAINT_JOB] }), overlay: OVERLAY });
    // Through Phases 1-2 this id was NOT frozen: `freezeActionIds` could not reach it (no
    // compendium `actions[]`/`deployables[]`) and only its CAP was frozen, into a
    // `base.actionUsageCaps` entry (since deleted) keyed by an id no other frozen list held. With one record per
    // affordance a frozen cap with no record is unreadable — `structureIntercept.ts` and
    // `tables.ts` both find this charge by walking `base.affordances` for `source.itemId`, and
    // neither has an overlay in scope to re-mint from — so the record is frozen beside its cap.
    expect(grantedAffordanceKeys(c.base.affordances)).toContain(`${PAINT_JOB}:0`);
    const frozen = findAffordance(c.base.affordances, `${PAINT_JOB}:0`);
    expect(frozen?.source).toEqual({ kind: "granted", itemId: PAINT_JOB, index: 0 });
    expect(frozen?.limited).toEqual({ max: 1 });

    // `carriedAffordances`' call-time mint dedupes against the frozen keys, so the live answer is
    // unchanged: exactly one record for this id, and the bar row it produces is the same one.
    const carried = carriedAffordances(c, OVERLAY);
    expect(carried.map((a) => a.key)).toEqual([...carriedGrantedActionIds(c, OVERLAY)]);
    expect(carried.filter((a) => a.key === `${PAINT_JOB}:0`)).toEqual([frozen as Affordance]);
  });

  test("order contract: frozen records first, then the mint", () => {
    const c = spawnedMech({ pilot: mechPilot({ systems: [SMOKE, PAINT_JOB] }), overlay: OVERLAY });
    expect(carriedAffordances(c, OVERLAY).map((a) => a.key)).toEqual([`${SMOKE}:0`, `${SMOKE}:1`, `${PAINT_JOB}:0`]);
  });

  test("`overlay` stays a REQUIRED parameter: a clause with no `limitedUses` is never frozen, so only the mint can see it", () => {
    // Custom Paint Job's clause carries `limitedUses`, so Phase 3.1's freeze arm caught it and a
    // SEED_OVERLAY caller now sees it on the frozen half. Type-I Flight System's does NOT — the
    // arm skips an uncapped clause — so that id still exists ONLY as the call-time mint, and a
    // defaulted overlay still makes the derivation blind to it. That is what keeps `overlay`
    // required rather than defaultable.
    const c = spawnedMech({ pilot: mechPilot({ systems: [SMOKE, PAINT_JOB, FLIGHT] }), overlay: OVERLAY });
    expect(grantedAffordanceKeys(c.base.affordances)).not.toContain(`${FLIGHT}:0`);
    expect(carriedAffordances(c, SEED_OVERLAY).map((a) => a.key)).not.toContain(`${FLIGHT}:0`);
    expect(carriedAffordances(c, OVERLAY).map((a) => a.key)).toContain(`${FLIGHT}:0`);
  });

  test("a destroyed system's affordances drop out, exactly as its ids do", () => {
    const c = spawnedMech();
    const instanceId = c.base.equippedSystems?.find((s) => s.id === SMOKE)?.instanceId;
    expect(instanceId).toBeDefined();
    const destroyed: Combatant = { ...c, current: { ...c.current, resources: { [`destroyed:${instanceId}`]: 1 } } };
    // Pinned against the id derivation rather than against a hardcoded list: if the destroy
    // convention ever moves, both sides move together or this fails.
    expect(carriedAffordances(destroyed, SEED_OVERLAY).map((a) => a.key)).toEqual([
      ...carriedGrantedActionIds(destroyed, SEED_OVERLAY),
    ]);
    expect(carriedAffordances(c, SEED_OVERLAY).length).toBeGreaterThan(carriedAffordances(destroyed, SEED_OVERLAY).length);
  });

  test("effect-class records are NOT in carriedAffordances — it mirrors the granted derivation, and the class split stays two derivations", () => {
    const c = spawnedMech();
    expect((c.base.affordances ?? []).some((a) => a.source.kind === "effect")).toBe(true);
    expect(carriedAffordances(c, SEED_OVERLAY).every((a) => a.source.kind === "granted")).toBe(true);
  });
});
