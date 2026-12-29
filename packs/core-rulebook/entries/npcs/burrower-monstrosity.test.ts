/**
 * Entry test — `npcf_burrower_monstrosity` (Monstrosity, Trait, Quick Action ×2), Core p.325.
 *
 * RAW, verified by reading `reference/lancer-core-book.txt` lines 16243-16250 (the page footer
 * stamps [325]): "[rules text omitted]
 *
 *
 *
 *  PRONE."
 *
 * The purchased v3 fixture splits that paragraph into TWO `actions[]` rows, both Quick —
 * `actions[0]` "Burrow" and `actions[1]` "Emerge" — so this entry is TWO `kind: "action"` clauses
 * in the SAME order, fired as `npcf_burrower_monstrosity:0` / `:1`. `spawnNpc` mints one
 * affordance record per feature action and `resolveActivate` hands that record's structured
 * `source` to `gatherActions`, which selects `clauses[source.index]` — so authoring order IS the
 * binding, and the tests below pin it.
 *
 * **A PARTIAL mechanization, and this entry test pins both halves.**
 *  - LIVE: the `Invisible` stamp is not cosmetic — the seed overlay's `Invisible` entry folds a
 *    real `missChance: 0.5`, so a real `resolve()` attack against a burrowed Monstrosity can
 *    early-out to a `miss_chance` step with NO `to_hit` at all. Asserted on both coin faces.
 *  - LIVE: Emerge lifts both statuses and force-saves every adjacent CHARACTER (allies included —
 *    RAW says "all characters"), Prone on a failure.
 *  - LIVE: "Cannot be used unless Burrowed" is the clause-level `condition`; an Emerge fired above
 *    ground emits nothing.
 *  - DEMANDED, and pinned here as honestly ABSENT rather than described and forgotten: the
 *    movement pass-through (`classifyOccupant` still returns `"blocked"`) and the "can only move,
 *    BOOST, or emerge" legality restriction (`checkActorStatusLegality` still returns `ok`).
 *    If either gap ever closes, the disclosure test reddens and this entry gets re-authored.
 *
 * **Trap 3:** the fixture's own `actions[1].add_status: [{id: "prone", aoe: true, save: "hull"}]`
 * is INERT DISPLAY DATA that no engine code reads (precedent `npcf_prowl_specter`). The Prone is
 * re-expressed for real as clause 1's `for_each` → `force_save` → `on_fail add_status`.
 *
 * **Real carrier, not an injection.** `type: "Trait"`, so a real `spawnNpc`'d Monstrosity carries
 * the id in `base.npcFeatureEffectIds` and NOT `base.equippedSystems` — and Burrower is an
 * OPTIONAL class pick (`optionalClassMin/Max: 1`), so the spawn passes
 * `optionalFeatureIds: ["npcf_burrower_monstrosity"]`. Pinned directly and via
 * `verifyEntryCarrier`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  classifyOccupant,
  findAffordance,
  grantedAffordanceKeys,
  squareCell,
  type Combatant,
  type EncounterState,
  type MissChanceStep,
  type SaveStep,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  checkActorStatusLegality,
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
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_burrower_monstrosity";
const BURROW = `${ENTITY_ID}:0`;
const EMERGE = `${ENTITY_ID}:1`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity (tier 1) off the purchased v3 fixture — never a synthetic stand-in.
 * Burrower is an OPTIONAL class feature, so it must be picked explicitly; a bare spawn carries
 * only `npcf_unique_physiology_monstrosity` and every activation below would throw for the wrong
 * reason.
 */
function spawnRealMonstrosity(combatantId: string, opts: { pos?: Combatant["pos"]; statuses?: Combatant["statuses"]; evasion?: number } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cls, tier: 1, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  const c = r.value;
  return {
    ...c,
    base: { ...c.base, ...(opts.evasion !== undefined ? { evasion: opts.evasion } : {}) },
    ...(opts.statuses ? { statuses: opts.statuses } : {}),
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

const SHIPPED = loadEntry(ENTITY_ID);
const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: SHIPPED };

/**
 * **Burrow for real, then hand the resulting state on.** Every "while burrowed" test below runs
 * through THIS — a real `resolveActivate` of `npcf_burrower_monstrosity:0` whose command is really
 * applied — instead of hand-stamping `Burrowed`/`Invisible` onto a fixture. That is what makes the
 * downstream assertions (the Invisible miss chance, Emerge's `has_status` gate) observations about
 * the AUTHORED CLAUSE rather than about a status list this test wrote itself: delete clause 0's
 * `add_status` and these go red, which is exactly the coupling a hand-built fixture would hide.
 */
function burrowedArena(...others: Combatant[]): EncounterState {
  const state = arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }), ...others);
  const intent: RequestActivate = { type: "request_activate", actor: "mon", action: BURROW };
  const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
  return unwrap(applyEncounter(state, r.command)).state;
}

/** The burrowed Monstrosity itself, off {@link burrowedArena} — for the pure-function disclosure checks. */
function burrowedMonstrosity(): Combatant {
  return burrowedArena().combatants["mon"]!;
}

const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

describe("npcf_burrower_monstrosity — the shipped clause set", () => {
  const shipped = SHIPPED;

  test("the shipped overlay entry schema-validates as TWO Quick action clauses in compendium `actions[]` order — [0] Burrow, [1] Emerge — with Emerge gated on the marker Burrow plants", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "add_status", status: "Burrowed", target: "self", until: { kind: "until_removed" } },
            { op: "add_status", status: "Invisible", target: "self", until: { kind: "until_removed" } },
            { op: "advisory", message: expect.stringContaining("NOT AUTOMATED") as unknown as string },
          ],
        },
        {
          kind: "action",
          activation: "quick",
          condition: { op: "has_status", who: "self", status: "Burrowed" },
          effect: [
            { op: "remove_status", status: "Burrowed", target: "self" },
            { op: "remove_status", status: "Invisible", target: "self" },
            {
              op: "for_each",
              in: { shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "hull",
                  actor: "target",
                  cause: "prone",
                  on_fail: [{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }],
                },
              ],
            },
            { op: "advisory", message: expect.stringContaining("EMERGE") as unknown as string },
          ],
        },
      ],
    });
  });

  test("clause 1's area selector is `select: \"character\"` with `exclude_origin` — RAW says 'all characters adjacent', so an `enemy` gate would silently exempt the Monstrosity's own allies", () => {
    const emerge = shipped.effects[1] as { effect: { op: string; in?: Record<string, unknown> }[] };
    const forEach = emerge.effect.find((a) => a.op === "for_each");
    expect(forEach?.in).toEqual({ shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true });
  });

  test("the burrow clause plants NO movement-context status — none of Flying/Terraforming/Trampling/Prowling is stamped, because reusing one would invent a capability RAW does not grant (Trampling additionally arms the trample sweep)", () => {
    const burrow = shipped.effects[0] as { effect: { op: string; status?: string }[] };
    const planted = burrow.effect.filter((a) => a.op === "add_status").map((a) => a.status);
    expect(planted).toEqual(["Burrowed", "Invisible"]);
    for (const forbidden of ["Flying", "Terraforming", "Trampling", "Prowling"]) expect(planted).not.toContain(forbidden);
  });
});

describe("npcf_burrower_monstrosity — reachability and the frozen action economy", () => {
  test("a REAL spawned Monstrosity carries the Trait in base.npcFeatureEffectIds (never equippedSystems — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0) });
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect((mon.base.equippedSystems ?? []).some((s) => s.id === ENTITY_ID)).toBe(false);
    expect((mon.base.weapons ?? []).some((w) => w.id === ENTITY_ID)).toBe(false);
    expect(verifyEntryCarrier({ state: arena(mon), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the compendium's TWO actions mint TWO affordances, :0 and :1, and NEITHER carries a recharge target (the feature has no tg_recharge — decisions/0176; base.actionRecharge is deleted)", () => {
    const mon = spawnRealMonstrosity("mon");
    expect(grantedAffordanceKeys(mon.base.affordances)).toEqual([BURROW, EMERGE]);
    expect(findAffordance(mon.base.affordances, BURROW)?.recharge).toBeUndefined();
    expect(findAffordance(mon.base.affordances, EMERGE)?.recharge).toBeUndefined();
    expect(mon.base.affordances?.map((a) => a.source)).toEqual([
      { kind: "granted", itemId: ENTITY_ID, index: 0 },
      { kind: "granted", itemId: ENTITY_ID, index: 1 },
    ]);
  });

  test("negative: a freshly spawned Monstrosity is neither Burrowed nor Invisible — it carries only the spawn-attached Biological marker (role: \"biological\"), NOT an empty list", () => {
    expect(spawnRealMonstrosity("mon").statuses.map((s) => s.name)).toEqual(["Biological"]);
  });
});

describe("npcf_burrower_monstrosity — clause 0 (Quick: Burrow) and clause 1 (Quick: Emerge)", () => {
  const overlay = OVERLAY;

  function activate(state: EncounterState, action: string, dice: number[] = []): Resolved {
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action };
    return resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } }));
  }

  test("clause 0, fired by COMPOSITE id :0, plants Burrowed + Invisible on the Monstrosity itself and surfaces the two un-automated halves as a warning", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0) });
    const state = arena(mon);
    const r = activate(state, BURROW);

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds.map((s) => s.status)).toEqual(["Burrowed", "Invisible"]);
    expect(adds.every((s) => s.target === "mon")).toBe(true);
    expect(adds.every((s) => JSON.stringify(s.expiry) === JSON.stringify({ kind: "until_removed" }))).toBe(true);

    // The honest half, loud: both demanded gaps are named in the resolution's warnings.
    const advisory = r.warnings.find((w) => w.includes("BURROWED"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("burrowed_movement_context");
    expect(advisory).toContain("overlay_legality_gate_restriction");
    // …and the LIVE half is stated positively, not buried under the gaps.
    expect(advisory).toContain("miss-chance coin");

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["mon"]!.statuses.map((s) => s.name).sort()).toEqual(["Biological", "Burrowed", "Invisible"]);
  });

  test("clause 0 fires the Burrow clause ONLY — the composite id selects clauses[source.index], so :0 never runs Emerge's removes or its area save", () => {
    const state = arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }), combatant("foe", { allegiance: "pc", pos: squareCell(1, 0) }));
    const r = activate(state, BURROW);
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.warnings.filter((w) => w.includes("BURROWED")).length).toBe(1);
    expect(r.warnings.some((w) => w.includes("EMERGE"))).toBe(false);
  });

  test("clause 1, fired by COMPOSITE id :1 while Burrowed, lifts BOTH statuses and leaves the spawn-attached Biological marker alone", () => {
    const state = burrowedArena();
    const r = activate(state, EMERGE);

    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes.map((s) => s.status)).toEqual(["Burrowed", "Invisible"]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["mon"]!.statuses.map((s) => s.name)).toEqual(["Biological"]);
  });

  test("clause 1 force-saves EVERY adjacent CHARACTER — the Monstrosity's own ALLY included (RAW: 'all characters adjacent'), Prone on a failed HULL save vs the emerging actor's own save target", () => {
    // Enumeration walks `Object.keys(state.combatants).sort()`, so the dice feed in id order: ally, foe.
    const ally = combatant("ally", { allegiance: "npc", pos: squareCell(1, 1) });
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(-1, 0) });
    const state = burrowedArena(ally, foe);
    // d20 = 5 (ally) and 5 (foe); both < the Monstrosity's tier-1 saveTarget of 10 → both fail.
    const r = activate(state, EMERGE, [5, 5]);

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves.map((s) => s.actor)).toEqual(["ally", "foe"]);
    expect(saves.every((s) => s.against === "hull")).toBe(true);
    expect(saves.every((s) => s.result === "fail")).toBe(true);
    expect(saves[0]).toMatchObject({ actor: "ally", d20: 5, bonus: 0, total: 5, result: "fail" });

    const prones = r.steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.status === "Prone");
    expect(prones.map((s) => s.target)).toEqual(["ally", "foe"]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["ally"]!.statuses.map((s) => s.name)).toContain("Prone");
    expect(applied.combatants["foe"]!.statuses.map((s) => s.name)).toContain("Prone");
  });

  test("clause 1: a PASSED Hull save takes no Prone — the save still fires, the status does not land", () => {
    const state = burrowedArena(combatant("foe", { allegiance: "pc", pos: squareCell(1, 0) }));
    const r = activate(state, EMERGE, [15]);

    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    expect(save).toMatchObject({ actor: "foe", against: "hull", d20: 15, total: 15, result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
  });

  test("clause 1's `exclude_origin`: the emerging Monstrosity never force-saves ITSELF out of its own emerge", () => {
    const state = burrowedArena(combatant("foe", { allegiance: "pc", pos: squareCell(1, 0) }));
    const r = activate(state, EMERGE, [5]);
    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves.map((s) => s.actor)).toEqual(["foe"]);
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone" && (s as StatusAddStep).target === "mon")).toBe(false);
  });

  test("clause 1's radius is Burst 1 (adjacent): a character two spaces away is NOT saved, and with nobody adjacent no save fires at all — an honest no-op, no dice drawn", () => {
    const state = burrowedArena(combatant("far", { allegiance: "pc", pos: squareCell(2, 0) }));
    const r = activate(state, EMERGE, []);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    // The emerge itself still happened.
    expect(r.steps.filter((s) => s.op === "status_remove").map((s) => (s as StatusRemoveStep).status)).toEqual(["Burrowed", "Invisible"]);
  });

  test("clause 1's `condition` IS RAW's 'Cannot be used unless Burrowed': fired above ground it emits NOTHING — no removes, no area save on the adjacent character — and says why", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }); // never burrowed
    const state = arena(mon, combatant("foe", { allegiance: "pc", pos: squareCell(1, 0) }));
    const r = activate(state, EMERGE, [5]);

    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["foe"]!.statuses.map((s) => s.name)).not.toContain("Prone");
  });

  test("control: without the entry in the overlay, activating either clause is refused outright (honest degrade, not free-floating engine behavior)", () => {
    const state = arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }));
    for (const action of [BURROW, EMERGE]) {
      const intent: RequestActivate = { type: "request_activate", actor: "mon", action };
      expect(() =>
        resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
      ).toThrow(/has no overlay action/);
    }
  });
});

describe("npcf_burrower_monstrosity — the INVISIBLE half is REAL, through a real resolve() attack", () => {
  const overlay = OVERLAY;

  /** Fire a real ranged attack at the Monstrosity. `dice[0]` is the pre-roll Invisible coin when one is drawn. */
  function fireAtMonstrosity(args: { burrowed: boolean; dice: number[] }): Resolved {
    const attacker = combatant("attacker", { allegiance: "pc", pos: squareCell(3, 0), weapons: [RANGED_WEAPON] });
    // The burrowed board is produced by a REAL clause-0 activation (`burrowedArena`), so this
    // reads clause 0's own `add_status Invisible` — not a status this test stamped by hand.
    const base = args.burrowed ? burrowedArena(attacker) : arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }), attacker);
    const mon = base.combatants["mon"]!;
    const state = { ...base, combatants: { ...base.combatants, mon: { ...mon, base: { ...mon.base, evasion: 0 } } } };
    const intent: RequestAttack = { type: "request_attack", attacker: "attacker", target: { kind: "unit", id: "mon" }, weapon: RANGED_WEAPON.id, accuracy: 0 };
    return resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource(args.dice)), actorId: "authority", effects: { interactive: false, overlay } }),
    );
  }

  test("burrowed, coin on the MISS face: the attack misses outright BEFORE the d20 — a pure-record `miss_chance` step at 0.5, and NO `to_hit` step at all", () => {
    const r = fireAtMonstrosity({ burrowed: true, dice: [1, 12, 4] });
    const miss = r.steps.find((s): s is MissChanceStep => s.op === "miss_chance");
    expect(miss).toMatchObject({ op: "miss_chance", attacker: "attacker", target: "mon", coin: 1, chance: 0.5 });
    expect(r.steps.some((s) => s.op === "to_hit")).toBe(false);
    expect(r.warnings.some((w) => w.includes("Invisible"))).toBe(true);
  });

  test("burrowed, coin on the PROCEED face: the resolution continues to a real to-hit — the coin is drawn either way, so being burrowed is a genuine 50% miss chance, not a warning", () => {
    const r = fireAtMonstrosity({ burrowed: true, dice: [2, 12, 4] });
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(12); // the d20 is the SECOND draw — the coin consumed the first.
  });

  test("control: NOT burrowed, same dice — no coin is drawn at all, so the d20 is the FIRST draw and no miss_chance step can exist", () => {
    // Same leading face as the miss-coin script, but no coin is drawn: 1 is the d20, then 4 is the d6 damage
    // (the treatment's 12 would land on the d6 here). A wrongly drawn coin would read 1 as a miss.
    const r = fireAtMonstrosity({ burrowed: false, dice: [1, 4, 4] });
    expect(r.steps.some((s) => s.op === "miss_chance")).toBe(false);
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(1);
  });
});

describe("npcf_burrower_monstrosity — DISCLOSURES: the two demanded halves pinned as honestly ABSENT", () => {
  test("DISCLOSURE (demand burrowed_movement_context): RAW says a burrowed Monstrosity 'can freely move through spaces occupied by characters and other obstructions' — `classifyOccupant` still returns \"blocked\", because its exemption tiers are hard-keyed on Flying/Terraforming/Trampling/Prowling and there is no Burrowed branch", () => {
    const burrowed = burrowedMonstrosity();
    const hostile = combatant("foe", { allegiance: "pc", pos: squareCell(1, 0), size: 1 });
    expect(classifyOccupant(burrowed, hostile)).toBe("blocked");

    // The control that proves this test can distinguish: the SAME Monstrosity carrying one of
    // the four hard-keyed names DOES pass through. So the "blocked" above is the missing
    // Burrowed branch, not a broken fixture.
    const flying = { ...burrowed, statuses: [...burrowed.statuses, { name: "Flying", expiry: { kind: "until_removed" } as const }] };
    expect(classifyOccupant(flying, hostile)).toBe("noStop");
  });

  test("DISCLOSURE (demand overlay_legality_gate_restriction): RAW says a burrowed Monstrosity 'can only move, BOOST, or emerge' — `checkActorStatusLegality` still says OK to a burrowed attack, because the legality wall's vocabulary is hard-coded and no authored clause can extend it", () => {
    const burrowed = burrowedMonstrosity();
    const state = arena(burrowed);
    expect(checkActorStatusLegality({ state, actor: "mon", isAttack: true, weapon: RANGED_WEAPON.id }).ok).toBe(true);

    // The control: the wall DOES bite on a name it knows, so an `ok` above is a genuine gap
    // rather than a check that never rejects anything.
    const stunned = { ...burrowed, statuses: [...burrowed.statuses, { name: "Stunned", expiry: { kind: "until_removed" } as const }] };
    const stunnedState = arena(stunned);
    expect(checkActorStatusLegality({ state: stunnedState, actor: "mon", isAttack: true, weapon: RANGED_WEAPON.id }).ok).toBe(false);
  });

  test("DISCLOSURE: Emerge does NOT move the Monstrosity — RAW emerges it 'into a free space' and nothing checks or changes its cell; the advisory says to place it by hand", () => {
    const state = burrowedArena();
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: EMERGE };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));

    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["mon"]!.pos).toEqual(squareCell(0, 0));
    expect(r.warnings.some((w) => w.includes("EMERGE") && w.includes("by hand"))).toBe(true);
  });
});
