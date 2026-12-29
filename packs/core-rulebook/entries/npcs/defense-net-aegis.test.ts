/**
 * Entry test — `npcf_defense_net_aegis` (Aegis, System, Recharge 4+, Shield, Full Action), Core p.287.
 *
 * RAW: "[rules text omitted]
 *
 *
 * . ... [rules text omitted]
 *  ... [rules text omitted]
 *
 * ."
 *
 * **A PARTIAL mechanization, and this entry test pins both halves.** Authored: the self-planted
 * `Defense Net` + `Immobilized` pair (clause 0, Full), the protocol that lifts them (clause 1),
 * and the carrier-side slice of the +2 Difficulty (clause 2, a `targetAccuracy: -2` modifier
 * gated on the net being up AND the attacker standing at footprint range 4+ — Burst 3 centred on
 * the Aegis means "originating outside the area" is exactly range >= 4). Un-authored and
 * DEMANDED, with a loud `advisory` atom naming each: the area half of the +2 Difficulty, the
 * crit suppression, the allied IMPAIRED/SLOWED immunity, and the STUNNED/JAMMED/destroyed
 * auto-end. The tests below pin the un-automated halves as honestly absent rather than letting
 * them read as shipped.
 *
 * **The binding trap this entry's clause 2 exists to not fall into.** `targetAccuracy` folds
 * through `foldAttackModifiers`, whose ONE `attackPredicateContext` binds
 * `actors: { self: attacker, target, attacker }` — `self` is the ATTACKER on BOTH sides of the
 * fold. So the carrier-side condition must read `who: "target"` / `relativeTo: "target"`
 * (`t_combined_arms:1`'s shipped precedent), never `"self"`. Authored with `"self"` this clause
 * would ask whether the ATTACKER carries the net (never) and measure the attacker's range to
 * ITSELF (always 0, so `min: 4` never holds) — it would lint clean, ship, and do nothing.
 * `npcf_siege_armor_bombard`'s `relativeTo: "self"` is correct only because `resistance` folds
 * through `seed.ts`'s `foldWide`, which binds `self` to the TARGET. Two folds, two bindings.
 *
 * **Real carrier, not an injection.** `npcf_defense_net_aegis` is `type: "System"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Aegis carries it in `base.equippedSystems` and
 * NOT in `base.npcFeatureEffectIds` (the double-gather exclusion) — pinned directly and through
 * `verifyEntryCarrier`.
 *
 * **Composite ids only.** This is the corpus's first multi-clause GRANTED entry, the case
 * `decisions/0176` anticipated and left unproven: a bare granted id matching several affordance
 * records is rejected at the door. The activation tests fire `npcf_defense_net_aegis:0` / `:1`,
 * and one test pins that the bare id is refused.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  refereeCommand,
  refereeIntent,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type GenericResolutionIntent,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_defense_net_aegis";
const ACTIVATE = `${ENTITY_ID}:0`;
const DEACTIVATE = `${ENTITY_ID}:1`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Aegis (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealAegis(combatantId: string, opts: { pos?: Combatant["pos"]; statuses?: Combatant["statuses"]; evasion?: number } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const aegisClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis");
  if (!aegisClass) throw new Error("npcc_aegis not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: aegisClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_aegis: ${r.error}`);
  const c = r.value;
  return {
    ...c,
    base: { ...c.base, ...(opts.evasion !== undefined ? { evasion: opts.evasion } : {}) },
    ...(opts.statuses ? { statuses: opts.statuses } : {}),
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

/** A ranged weapon — carries `range`, so `isRangedAttack` reads true. */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** No `range` — `isRangedAttack` reads that absence as MELEE. RAW covers melee too, so the -2 must still land. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A pc-side attacker placed on the hex grid. */
function hostileMech(id: string, pos: Combatant["pos"], weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    // `attackBonus: 2` matters for the crit disclosure below: `isCrit` needs
    // `rawD20 + bonus + accuracyMod >= 20`, and the net's own -2 Difficulty subtracts from it.
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

function hexArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

const NET_UP: Combatant["statuses"] = [{ name: "Defense Net", expiry: { kind: "until_removed" } }];

/**
 * Fire `weapon` at an Aegis standing at hex origin from `distance` spaces away, with the net
 * up or down. `dice` is scripted long enough to feed the d20 + any difficulty dice + damage.
 */
function fireAtAegis(args: { distance: number; netUp: boolean; weapon: WeaponProfile; overlay: Record<string, OverlayEntry>; dice?: number[] }): Resolved {
  const { distance, netUp, weapon, overlay } = args;
  const aegis = spawnRealAegis("aegis", { pos: hexCell(0, 0, 0), evasion: 0, statuses: netUp ? NET_UP : [] });
  const attacker = hostileMech("attacker", hexCell(distance, 0, -distance), [weapon]);
  const state = hexArena(aegis, attacker);
  const intent: RequestAttack = { type: "request_attack", attacker: "attacker", target: { kind: "unit", id: "aegis" }, weapon: weapon.id, accuracy: 0 };
  return resolvedOrThrow(
    resolve({
      state,
      intent,
      input: diceInputSource(scriptedDiceSource(args.dice ?? [10, 1, 1, 1, 1, 4, 4, 4])),
      actorId: "authority",
      effects: { interactive: false, overlay },
    }),
  );
}

describe("npcf_defense_net_aegis — the shipped clause set", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped overlay entry schema-validates as Full-plant / Protocol-lift / carrier-side +2 Difficulty, with the advisory naming every un-automated half", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            { op: "add_status", status: "Defense Net", target: "self", until: { kind: "until_removed" } },
            { op: "add_status", status: "Immobilized", target: "self", until: { kind: "until_removed" } },
            { op: "advisory", message: expect.stringContaining("NOT AUTOMATED") as unknown as string },
          ],
        },
        {
          kind: "action",
          activation: "protocol",
          spendsRecharge: false,
          effect: [
            {
              op: "if",
              cond: { op: "has_status", who: "self", status: "Defense Net" },
              then: [
                { op: "remove_status", status: "Defense Net", target: "self" },
                { op: "remove_status", status: "Immobilized", target: "self" },
              ],
            },
          ],
        },
        {
          kind: "modifier",
          condition: {
            op: "and",
            preds: [
              { op: "has_status", who: "target", status: "Defense Net" },
              { op: "range_to", who: "attacker", relativeTo: "target", min: 4 },
            ],
          },
          mod: {
            targetAccuracy: -2,
            advisory: expect.stringContaining("carrier-side slice") as unknown as string,
          },
        },
      ],
    });
  });

  test("the modifier clause carries NO `match` — RAW covers ranged, melee AND tech alike, so a `{ family: 'attack', ranged: true }` gate would silently drop two thirds of the printed rule", () => {
    const modifier = shipped.effects[2] as { kind: string; match?: unknown };
    expect(modifier.kind).toBe("modifier");
    expect(modifier.match).toBeUndefined();
  });
});

describe("npcf_defense_net_aegis — reachability and the frozen action economy", () => {
  test("a REAL spawned Aegis carries the feature in base.equippedSystems (never npcFeatureEffectIds — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const aegis = spawnRealAegis("aegis");
    expect(aegis.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(aegis.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = hexArena({ ...aegis, pos: hexCell(0, 0, 0) });
    expect(verifyEntryCarrier({ state, combatantId: "aegis", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the compendium's TWO actions mint TWO affordances, and both freeze the feature's tg_recharge 4 — the Deactivate clause's `spendsRecharge: false` is what keeps the protocol from ever discharging (see the REAL TURN CYCLE arm)", () => {
    const aegis = spawnRealAegis("aegis");
    expect(aegis.base.affordances?.map((a) => ({ key: a.key, recharge: a.recharge }))).toEqual([
      { key: ACTIVATE, recharge: 4 },
      { key: DEACTIVATE, recharge: 4 },
    ]);
  });

  test("negative: a freshly spawned Aegis carries neither Defense Net nor Immobilized before activation", () => {
    expect(spawnRealAegis("aegis").statuses).toEqual([]);
  });
});

describe("npcf_defense_net_aegis — clause 0 (Full: raise the net) and clause 1 (Protocol: drop it)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  function activate(state: EncounterState, action: string): Resolved {
    const intent: RequestActivate = { type: "request_activate", actor: "aegis", action };
    return resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
  }

  test("clause 0, fired by COMPOSITE id, plants Defense Net + Immobilized on the Aegis itself and surfaces the un-automated halves as a warning", () => {
    const aegis = spawnRealAegis("aegis", { pos: hexCell(0, 0, 0) });
    const state = hexArena(aegis);
    const r = activate(state, ACTIVATE);

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds.map((s) => s.status).sort()).toEqual(["Defense Net", "Immobilized"]);
    expect(adds.every((s) => s.target === "aegis")).toBe(true);
    expect(adds.every((s) => JSON.stringify(s.expiry) === JSON.stringify({ kind: "until_removed" }))).toBe(true);

    // The honest half, loud: every un-automated clause is named in the resolution's warnings.
    const advisory = r.warnings.find((w) => w.includes("Defense Net is UP"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("cannot result in critical hits");
    expect(advisory).toContain("IMMUNITY to IMPAIRED and SLOWED");
    expect(advisory).toContain("STUNNED, JAMMED or destroyed");

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses.map((s) => s.name).sort()).toEqual(["Defense Net", "Immobilized"]);
  });

  test("clause 1, fired by COMPOSITE id with the net UP, lifts BOTH statuses", () => {
    const aegis = spawnRealAegis("aegis", {
      pos: hexCell(0, 0, 0),
      statuses: [
        { name: "Defense Net", expiry: { kind: "until_removed" } },
        { name: "Immobilized", expiry: { kind: "until_removed" } },
      ],
    });
    const state = hexArena(aegis);
    const r = activate(state, DEACTIVATE);

    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes.map((s) => s.status).sort()).toEqual(["Defense Net", "Immobilized"]);

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses).toEqual([]);
  });

  test("clause 1's `if` guard: fired with the net DOWN, the protocol strips NOTHING — an Immobilized the net never planted survives", () => {
    const aegis = spawnRealAegis("aegis", { pos: hexCell(0, 0, 0), statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] });
    const state = hexArena(aegis);
    const r = activate(state, DEACTIVATE);

    expect(r.steps.filter((s) => s.op === "status_remove")).toEqual([]);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses.map((s) => s.name)).toEqual(["Immobilized"]);
  });

  /**
   * **Never fire this entry bare** — and the reason is baseline-dependent, so this test pins the
   * hazard in a way that holds on both sides of the `affordance-table` integration.
   *
   * On THIS baseline (`main@63868814`, pre-`affordance-table`) the old string path returns the
   * entry's WHOLE clause list for a bare granted id: one bare activation runs clause 0 AND
   * clause 1 in a single resolution while the economy charges one affordance — measured below:
   * the bare id gathers BOTH action clauses, and the Full clause's net advisory surfaces. Once `decisions/0176` lands, a bare id matching several affordance records is
   * instead rejected at the door naming them. This entry is the corpus's first multi-clause
   * GRANTED entry, i.e. exactly the case `decisions/0176` said no existing test could observe.
   */
  test("the BARE id is unsafe for this multi-clause granted entry — it is never equivalent to firing clause 0", () => {
    const state = hexArena(spawnRealAegis("aegis", { pos: hexCell(0, 0, 0) }));
    const intent: RequestActivate = { type: "request_activate", actor: "aegis", action: ENTITY_ID };
    let refused = false;
    let warnings: string[] = [];
    try {
      warnings = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } })).warnings;
    } catch {
      refused = true; // post-`affordance-table`: the door rejects an ambiguous bare granted id.
    }
    if (!refused) {
      // pre-`affordance-table`: BOTH clauses ran off one bare fire — the incoherence 0176 replaces.
      const bare = gatherActions({ ownerId: "aegis", entityId: ENTITY_ID, overlay }).map((a) => a.effect.activation);
      expect(bare).toEqual(["full", "protocol"]);
      expect(warnings.some((w) => w.includes("Defense Net is UP"))).toBe(true);
    }
  });

  test("control: without the entry in the overlay, activating is refused outright (honest degrade, not free-floating engine behavior)", () => {
    const state = hexArena(spawnRealAegis("aegis", { pos: hexCell(0, 0, 0) }));
    const intent: RequestActivate = { type: "request_activate", actor: "aegis", action: ACTIVATE };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
  test("Deactivate never discharges: ending the net is not using the system (RAW p.287, 'until the Aegis ends it as a protocol')", () => {
    const aegis = spawnRealAegis("aegis", {
      pos: hexCell(0, 0, 0),
      statuses: [
        { name: "Defense Net", expiry: { kind: "until_removed" } },
        { name: "Immobilized", expiry: { kind: "until_removed" } },
      ],
    });
    const r = activate(hexArena(aegis), DEACTIVATE);
    expect(r.steps.filter((s) => s.op === "discharge_set")).toEqual([]);
  });

  test("REAL TURN CYCLE: raise, deactivate, re-raise after recharge, deactivate again — no Recharge roll ever gates the Deactivate", () => {
    // Turn-start Recharge rolls, in order: round 2 rolls 6 (the raise recharges), round 3 rolls 1
    // (nothing recharges). Before the fix, the round-2 Deactivate discharged `:1` and the round-3
    // roll of 1 left it discharged, so the second Deactivate was refused.
    const dice = scriptedDiceSource([6, 1]);
    const ctx = { actorId: "gm", dice, overlay };
    const drive = (s: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
      const plan = refereeCommand(s, command, ctx);
      if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
      return plan.finalState;
    };
    const fire = (s: EncounterState, action: string) => {
      const intent: RequestActivate = { type: "request_activate", actor: "aegis", action };
      const plan = refereeIntent(s, intent as GenericResolutionIntent, { ...ctx, checkpointConsumers: [] });
      if (plan.rejection) throw new Error(`${action} rejected: ${plan.rejection.message}`);
      return plan.finalState;
    };
    const pcTurn = (s: EncounterState) =>
      drive(drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" }), { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    const netUp = (s: EncounterState) => s.combatants.aegis!.statuses.some((x) => x.name === "Defense Net");
    const discharged = (s: EncounterState, key: string) => s.combatants.aegis!.current.affordanceState?.[key]?.discharged === true;

    let s = hexArena(spawnRealAegis("aegis", { pos: hexCell(0, 0, 0) }), hostileMech("pc1", hexCell(5, -5, 0), []));
    s = pcTurn(s);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "aegis" });
    s = fire(s, ACTIVATE);
    expect(netUp(s)).toBe(true);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "aegis" });

    s = pcTurn(drive(s, { type: "end_round", actorId: "gm" }));
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "aegis" }); // rolls 6: the raise recharges
    expect(discharged(s, ACTIVATE)).toBe(false);
    s = fire(s, DEACTIVATE);
    expect(netUp(s)).toBe(false);
    expect(discharged(s, DEACTIVATE)).toBe(false);
    s = fire(s, ACTIVATE);
    expect(netUp(s)).toBe(true);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "aegis" });

    s = pcTurn(drive(s, { type: "end_round", actorId: "gm" }));
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "aegis" }); // rolls 1
    s = fire(s, DEACTIVATE);
    expect(netUp(s)).toBe(false);
  });
});

describe("npcf_defense_net_aegis — clause 2, the carrier-side +2 Difficulty, through a real resolve() attack", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("net UP, attacker at range 4 (the RAW boundary — Burst 3 centred on the Aegis, so 4 is the first space OUTSIDE): -2 to the attacker's net accuracy", () => {
    const r = fireAtAegis({ distance: 4, netUp: true, weapon: RANGED_WEAPON, overlay });
    expect(toHitOf(r).statusAccuracy?.target).toBe(-2);
    expect(toHitOf(r).accuracy).toBeLessThan(0);
  });

  test("net UP, attacker at range 7 (well outside): still -2", () => {
    expect(toHitOf(fireAtAegis({ distance: 7, netUp: true, weapon: RANGED_WEAPON, overlay })).statusAccuracy?.target).toBe(-2);
  });

  test("net UP, attacker at range 3 — INSIDE the Burst 3 area, which RAW exempts: no penalty (the inclusive min:4 boundary holds)", () => {
    const r = fireAtAegis({ distance: 3, netUp: true, weapon: RANGED_WEAPON, overlay });
    expect(toHitOf(r).statusAccuracy?.target ?? 0).toBe(0);
    expect(toHitOf(r).accuracy).toBe(0);
  });

  test("net DOWN, attacker at range 7: no penalty — the has_status conjunct is what makes this a raised shield rather than a permanent trait", () => {
    const r = fireAtAegis({ distance: 7, netUp: false, weapon: RANGED_WEAPON, overlay });
    expect(toHitOf(r).statusAccuracy?.target ?? 0).toBe(0);
  });

  test("net UP, a MELEE attack from range 4: STILL -2 — RAW covers 'ranged, melee, and tech' alike, and the clause deliberately carries no ranged gate", () => {
    expect(toHitOf(fireAtAegis({ distance: 4, netUp: true, weapon: MELEE_WEAPON, overlay })).statusAccuracy?.target).toBe(-2);
  });

  test("control: without the entry in the overlay, the same net-up range-4 attack takes no penalty (honest degrade)", () => {
    const r = fireAtAegis({ distance: 4, netUp: true, weapon: RANGED_WEAPON, overlay: SEED_OVERLAY });
    expect(toHitOf(r).statusAccuracy?.target ?? 0).toBe(0);
  });

  test("DISCLOSURE, the un-automated half pinned as absent: RAW says a covered attack 'cannot result in critical hits' — a natural 20 from range 4 with the net UP still CRITS", () => {
    const r = fireAtAegis({ distance: 4, netUp: true, weapon: RANGED_WEAPON, overlay, dice: [20, 1, 1, 6, 6, 6, 6] });
    expect(toHitOf(r).d20).toBe(20);
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.crit).toBe(true); // no engine facet suppresses a crit — see the activation advisory + demand 2.
  });
});
