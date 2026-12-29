/**
 * Entry test — `t_brawler:1` (Brawler rank 1, "Hold and Lock").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_brawler.ranks[0]): "You gain +1 Accuracy on
 * all melee attacks against targets you are Grappling." RECIPIENT: the Brawler itself
 * (`mod.attackerAccuracy`). CONDITION: the current attack's TARGET is the Brawler's OWN bound
 * Grappled partner, on a melee attack.
 *
 * **THE DRIVE'S HEADLINE — the last `agent_authored_unverified` row.** Re-authored (LL0 DSL
 * Primitives III, P5 pack-writer session) from the lossy `has_status(target,'Grappled') +
 * not(ranged_attack)` workaround to the FAITHFUL `target_is who:"partner"` predicate, made
 * reachable by the P5 engine session's `pilot_modifier_partner_binding` (`gatherPilotModifiers`/
 * `seedPilotModifiers` now thread an explicit `partner` id onto every emitted `BoundModifier`;
 * `resolve.ts`'s attacker/target folds supply `grapplePartner(state, carrierId)` — the carrier's
 * own bound Grappled partner). The workaround's defect: it fired against ANY Grappled target,
 * not specifically the attacker's OWN grapple partner — over-applying in a multi-grapple
 * scenario. This entry test proves the faithful predicate gets that scenario right where the
 * workaround gets it wrong (mirrors `resolve.p5PilotPartnerBinding.test.ts`'s own proof, here
 * run against the shipped entry rather than a synthetic fixture).
 *
 * **`trigger-event-families` Phase 2 tail-2 melee fix:** the melee gate moved off the
 * mechanical `not(ranged_attack)` conjunct (which a tech attack also satisfies, over-granting)
 * onto the honest positive `match.weaponType: "Melee"` — RAW says "melee attacks" explicitly.
 * `MELEE`/`RANGED` below now carry a compendium `type` (`"Melee"`/`"Rifle"`) so the native
 * match reads the same weapon-type fact `ranged: false` used to approximate.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_brawler:1";

/**
 * The LOSSY workaround this entry shipped BEFORE this session (unchanged in source, authored
 * here as a synthetic sibling purely to demonstrate, against the SAME multi-grapple fixture,
 * exactly what it over-applies that the faithful predicate correctly withholds).
 */
const LOSSY_WORKAROUND: OverlayEntry = {
  id: "test_t_brawler_lossy_contrast",
  effects: [
    {
      kind: "modifier",
      match: { family: "attack", ranged: false },
      condition: { op: "has_status", who: "target", status: "Grappled" },
      mod: { attackerAccuracy: 1 },
    },
  ],
};

const MELEE: WeaponProfile = { id: "mw_test_brawler_melee", name: "Test Fists", type: "Melee", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const RANGED: WeaponProfile = { ...MELEE, id: "mw_test_brawler_ranged", type: "Rifle", range: [{ kind: "range", val: 10 }] };

function mech(id: string, opts: { pilotEffectIds?: string[]; weapons?: WeaponProfile[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

function attack(attacker: string, target: string, weapon: WeaponProfile): RequestAttack {
  return { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: weapon.id, accuracy: 0 };
}

describe("t_brawler:1 — Hold and Lock's faithful partner-bound +1 Accuracy", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the FAITHFUL target_is who:'partner' clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", weaponType: "Melee" },
          condition: { op: "target_is", who: "partner" },
          mod: { attackerAccuracy: 1 },
        },
      ],
    });
  });

  test("+1 accuracy applies when the attacker is ACTUALLY grappling the target (A grapples C, A melees C)", () => {
    const a = mech("A", { pilotEffectIds: [ENTITY_ID], weapons: [MELEE] });
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const s = arena(a, c);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(resolve({ state: s, intent: attack("A", "C", MELEE), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "authority", effects: { overlay } }));
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
  });

  test("MULTI-GRAPPLE: +1 accuracy is WITHHELD when the target is Grappled by someone else — the faithfulness proof (A grapples C, A attacks D, but D is Grappled by E)", () => {
    const a = mech("A", { pilotEffectIds: [ENTITY_ID], weapons: [MELEE] });
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const d = mech("D");
    d.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "E" }]; // grappled by E, NOT by A
    const e = mech("E");
    const s = arena(a, c, d, e);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(resolve({ state: s, intent: attack("A", "D", MELEE), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay } }));
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
  });

  test("CONTRAST: the LOSSY has_status(target,'Grappled') workaround OVER-APPLIES in the identical multi-grapple fixture (the exact bug this re-author fixes)", () => {
    const a = mech("A", { pilotEffectIds: [LOSSY_WORKAROUND.id], weapons: [MELEE] });
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const d = mech("D");
    d.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "E" }];
    const e = mech("E");
    const s = arena(a, c, d, e);
    const overlay = { ...SEED_OVERLAY, [LOSSY_WORKAROUND.id]: LOSSY_WORKAROUND };
    const r = resolved(resolve({ state: s, intent: attack("A", "D", MELEE), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "authority", effects: { overlay } }));
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1); // over-applied — the bug the faithful predicate above correctly avoids
  });

  test("control: no bonus when the target carries no Grappled status at all", () => {
    const a = mech("A", { pilotEffectIds: [ENTITY_ID], weapons: [MELEE] });
    const b = mech("B");
    const s = arena(a, b);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(resolve({ state: s, intent: attack("A", "B", MELEE), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay } }));
    expect(toHitOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
  });

  test("control: RAW is melee-only — no bonus on a RANGED attack against the exact grapple partner", () => {
    const a = mech("A", { pilotEffectIds: [ENTITY_ID], weapons: [RANGED] });
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const s = arena(a, c);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolved(resolve({ state: s, intent: attack("A", "C", RANGED), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay } }));
    expect(toHitOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
  });

  test("control: without the entity in the overlay, an actual grapple partner attack gets no bonus (honest degrade)", () => {
    const attacker = mech("A", { weapons: [MELEE] }); // no pilotEffectIds
    attacker.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const s = arena(attacker, c);
    const r = resolved(resolve({ state: s, intent: attack("A", "C", MELEE), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(toHitOf(r).statusAccuracy?.attacker ?? 0).toBe(0);
  });
});
