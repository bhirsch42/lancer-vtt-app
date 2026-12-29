/**
 * **The resolution's warnings ORDER across the three seams `resolveSingleTarget` splices them at**
 * — the pre-roll modifier fold's own internal three-way concatenation, the S3 call-site splice,
 * and the hit-damage loop's per-instance order.
 *
 * **Provenance: a GRADUATED differential case** (`decisions/0158`'s graduation clause,
 * `resolve-single-target-decomposition` Phase 6). That project ran a temporary differential corpus
 * alongside its extractions; the clause says any case whose diff ever went non-empty is written up
 * as a named test before the corpus is deleted. This file is case
 * `g01-warning-order-advisories-spatial-riders-overshield-instances`, made permanent — one of
 * exactly two graduations.
 *
 * **Why it exists: the suite is MEASURABLY blind to this axis.** Measured in Phase 2 — reversing
 * the S3 seam's `warnings.push(...modifierWarnings)` concatenation turned only that corpus case
 * non-empty while `bun test packages/rules` stayed fully green across all 3,149 tests. `warnings`
 * is serialized straight into `ResolveResult`, so its order is observable behavior, and until this
 * file the differential was the only gate on it. It was about to be deleted.
 *
 * **The shape.** ONE resolution emitting SIX warnings from three different producers, asserted as
 * a whole array — length AND each entry's position — so a reordered concatenation, a splice moved
 * to the wrong point, or a dropped group fails loudly:
 *   1-2. {@link import("./resolve/attackModifiers").foldAttackModifiers}'s `atkMods.advisories`
 *        (the attacker wears two advisory-only probe statuses, no math);
 *   3.   the SAME fold's `attacker:`-prefixed deferred spatial rider;
 *   4.   the SAME fold's `target:`-prefixed one — 1-4 together pin that fold's internal
 *        three-way concatenation AND the S3 seam's splice into the resolution's own array;
 *   5-6. two per-instance OVERSHIELD absorbs out of {@link
 *        import("./resolve/damageApply").applyHitDamage}'s damage loop (primary, then rider) —
 *        pinning the loop's instance order at the far end of the same array.
 *
 * The two absorb warnings carry DIFFERENT numbers (9 of 9, then 3 of 4 off the drained ledger), so
 * swapping the instance order fails on the text rather than passing on two identical strings.
 *
 * **Sibling, not duplicate:** `resolve.triggerFireWarningOrder.test.ts` pins the two TRIGGER-FIRE
 * seams (`fireHitTriggers`/`fireMissTriggers`) with the same discipline. Different producers,
 * different seams; that file is the house precedent this one follows.
 *
 * A `spatialRiderDeferred` facet is the cheapest way to make slots 3 and 4 observable: it emits a
 * warning and no math, so it perturbs neither the to-hit nor the damage. Deliberately synthetic
 * (the same fixture-overlay convention the sibling file and `toHitReactionRegistry.test.ts` use) —
 * a green run here is order-of-emission, not content reachability.
 */
import { describe, expect, test } from "bun:test";
import {
  OVERSHIELD_RESOURCE,
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

/** The two deferred-spatial-rider carriers — one worn by the attacker, one by the target. */
const ATK_RIDER: OverlayEntry = {
  id: "fx_probe_attacker_rider",
  effects: [{ kind: "modifier", mod: { spatialRiderDeferred: "probe attacker-side spatial rider (deferred)" } }],
};
const TGT_RIDER: OverlayEntry = {
  id: "fx_probe_target_rider",
  effects: [{ kind: "modifier", mod: { spatialRiderDeferred: "probe target-side spatial rider (deferred)" } }],
};

/**
 * TWO damage instances — a 2d6 kinetic primary and a 1d6+1 energy rider — so the damage loop
 * runs twice against one shield and emits two absorb warnings in loop order.
 */
const TWO_INSTANCE_WEAPON: WeaponProfile = {
  id: "mw_warnorder_two_instance",
  name: "Two-Instance Cannon",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  riders: [{ count: 1, sides: 6, bonus: 1, type: "energy" }],
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** Two advisory-only probe statuses: the fold's advisory warning source, in fold order. */
const ADVISORY_ONE: OverlayEntry = { id: "fx_probe_advisory_one", effects: [{ kind: "modifier", mod: { advisory: "probe advisory one" } }] };
const ADVISORY_TWO: OverlayEntry = { id: "fx_probe_advisory_two", effects: [{ kind: "modifier", mod: { advisory: "probe advisory two" } }] };

const EFFECTS: EffectsConfig = {
  overlay: { ...SEED_OVERLAY, [ADVISORY_ONE.id]: ADVISORY_ONE, [ADVISORY_TWO.id]: ADVISORY_TWO, [ATK_RIDER.id]: ATK_RIDER, [TGT_RIDER.id]: TGT_RIDER },
};

/** The attacker: two advisory-only statuses (in fold order) plus the attacker-side rider. */
function warningAttacker(): Combatant {
  const a = mech("A", {}, [TWO_INSTANCE_WEAPON]);
  a.statuses = [
    { name: ADVISORY_ONE.id, expiry: { kind: "until_removed" } },
    { name: ADVISORY_TWO.id, expiry: { kind: "until_removed" } },
    { name: ATK_RIDER.id, expiry: { kind: "until_removed" } },
  ];
  return a;
}

/** The target: the target-side rider, plus an overshield sized to absorb BOTH instances. */
function shieldedTarget(): Combatant {
  const b = mech("B", { evasion: 0 }, []);
  b.current = { hp: 20, heat: 0, resources: { [OVERSHIELD_RESOURCE]: 12 } };
  b.statuses = [{ name: TGT_RIDER.id, expiry: { kind: "until_removed" } }];
  return b;
}

const INTENT: RequestAttack = {
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: TWO_INSTANCE_WEAPON.id,
  accuracy: 0,
};

describe("the resolution's warnings land in seam order: the pre-roll fold's, then the hit-damage loop's", () => {
  test("SIX warnings across three producers, in one exact order — the fold's advisories, its two prefixed spatial riders, then the damage loop's per-instance absorbs", () => {
    const state = arena(warningAttacker(), shieldedTarget());
    // d20=14 + attackBonus 2 = 16 >= evasion 0 → a plain hit (16 < 20, so no crit doubling).
    // Damage: 2d6 = 5+4 = 9 kinetic, then the rider 1d6+1 = 3+1 = 4 energy.
    const r = resolved(
      resolve({
        state,
        intent: INTENT,
        input: diceInputSource(scriptedDiceSource([14, 5, 4, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );

    expect(r.warnings).toHaveLength(6);
    // The probe statuses own their text, so every entry is matched exactly.
    expect(r.warnings[0]).toBe("probe advisory one");
    expect(r.warnings[1]).toBe("probe advisory two");
    expect(r.warnings[2]).toBe("attacker: probe attacker-side spatial rider (deferred)");
    expect(r.warnings[3]).toBe("target: probe target-side spatial rider (deferred)");
    // The primary drains 9 of the 12-point shield; the rider then meets the remaining 3 and is
    // only partly absorbed. Distinct numbers, so a swapped instance order cannot pass.
    expect(r.warnings[4]).toBe("B: OVERSHIELD absorbs 9 of the 9 damage.");
    expect(r.warnings[5]).toBe("B: OVERSHIELD absorbs 3 of the 4 damage.");
  });
});
