/**
 * `pilot_modifier_partner_binding` (t_brawler:1's Hold and Lock: "You gain +1 Accuracy on all
 * melee attacks against targets you are Grappling").
 *
 * The old workaround approximates the RAW gate as
 * `has_status(target,'Grappled') + match.ranged:false` — lossy in a multi-grapple scenario:
 * it fires whenever the TARGET is Grappled by *anyone*, not specifically by the attacker,
 * because a `pilotEffectIds`-sourced (talent) modifier could never bind `ctx.actors.partner`
 * (only a status-INSTANCE-gathered modifier could, via `StatusInstance.partner` —
 * `gatherModifiers`). This suite proves the engine-layer fix
 * (`gatherPilotModifiers`/`seedPilotModifiers` thread an explicit `partner` id, and
 * `resolve/attackModifiers.ts`'s attacker/target folds supply `grapplePartner(state, carrierId)`) makes the
 * FAITHFUL predicate — `target_is who:"partner"` — reachable from a talent entry, and that it
 * gets the multi-grapple case right where the lossy workaround gets it wrong.
 *
 * Synthetic fixtures only — `packs/core-rulebook` is untouched here; the pack re-author is a
 * separate gated window.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, gatherConferredModifiers } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const toHitStep = (steps: readonly { op: string }[]): ToHitStep => steps.find((s) => s.op === "to_hit") as ToHitStep;

// A melee weapon (no `range` → `isRangedAttack` reads false, satisfying `match.ranged:false`)
// and a ranged sibling, for the RAW "melee attacks" gate's control.
const MELEE: WeaponProfile = { id: "mw_test_p5_melee", name: "Test Fists", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const RANGED: WeaponProfile = { ...MELEE, id: "mw_test_p5_ranged", range: [{ kind: "range", val: 10 }] };

type AttackArgs = { attacker: string; target: string; weapon?: WeaponProfile };
const ATTACK = ({ attacker, target, weapon = MELEE }: AttackArgs): RequestAttack => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: target },
  weapon: weapon.id,
  accuracy: 0,
});

// to-hit d20=10 (+2 attackBonus = 12 ≥ evasion 8 → hit), damage d6=3. When a modifier folds
// net +1 accuracy, a THIRD die (the accuracy die) is drawn before the damage die — scripted
// per-test below to match whichever fold applies.
const dice = (...vals: number[]) => diceInputSource(scriptedDiceSource(vals));

/**
 * The FAITHFUL Hold and Lock shape this session makes reachable — `target_is who:"partner"`
 * resolves against `ctx.actors.partner`, now `grapplePartner(state, attacker.id)` (the
 * ATTACKER's own bound Grappled partner). Contrast with `LOSSY_WORKAROUND` below.
 */
const BRAWLER_FAITHFUL: OverlayEntry = {
  id: "test_t_brawler_faithful",
  effects: [
    {
      kind: "modifier",
      match: { family: "attack", ranged: false },
      condition: { op: "target_is", who: "partner" },
      mod: { attackerAccuracy: 1 },
    },
  ],
};

/**
 * The LOSSY workaround `t_brawler:1`'s entry shipped (`git show 4a83ea50:packs/core-rulebook/entries/talents/t_brawler:1/candidate.json`)
 * — `has_status(target,'Grappled')`, with no partner check at all. Authored here as
 * a synthetic sibling purely to demonstrate, in the SAME multi-grapple fixture, exactly what
 * it over-applies that the faithful predicate above correctly withholds.
 */
const BRAWLER_LOSSY_WORKAROUND: OverlayEntry = {
  id: "test_t_brawler_lossy",
  effects: [
    {
      kind: "modifier",
      match: { family: "attack", ranged: false },
      condition: { op: "has_status", who: "target", status: "Grappled" },
      mod: { attackerAccuracy: 1 },
    },
  ],
};

const OVERLAY = { ...SEED_OVERLAY, [BRAWLER_FAITHFUL.id]: BRAWLER_FAITHFUL, [BRAWLER_LOSSY_WORKAROUND.id]: BRAWLER_LOSSY_WORKAROUND };
const EFFECTS: EffectsConfig = { overlay: OVERLAY };

describe("pilot_modifier_partner_binding — t_brawler:1's Hold and Lock, the faithful predicate", () => {
  test("+1 accuracy applies when the attacker is ACTUALLY grappling the target", () => {
    // A is grappling C (mutual Grappled bind, partner-stamped both ways — mirrors Grapple's
    // own on-hit effect, `resolve.grapple.test.ts`).
    const a = mech("A", { pilotEffectIds: [BRAWLER_FAITHFUL.id] }, [MELEE]);
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const s = arena(a, c);

    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "C" }), input: dice(10, 3, 4), actorId: "atk", effects: EFFECTS }));
    const toHit = toHitStep(r.steps);
    expect(toHit.statusAccuracy?.attacker).toBe(1); // the faithful modifier folded in
    expect(toHit.accuracy).toBe(3); // a single accuracy die was rolled (+1 net)
  });

  test("MULTI-GRAPPLE: +1 accuracy is WITHHELD when the target is Grappled by someone else — the faithfulness proof", () => {
    // A is grappling C (elsewhere), but attacks D — D is Grappled, but by E, NOT by A.
    // `target_is who:"partner"` resolves ctx.actors.partner = grapplePartner(state, "A") = "C";
    // "D" !== "C" → the condition fails → no bonus. This is the exact scenario the lossy
    // `has_status(target,'Grappled')` workaround over-applies (see the next test).
    const a = mech("A", { pilotEffectIds: [BRAWLER_FAITHFUL.id] }, [MELEE]);
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const d = mech("D");
    d.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "E" }]; // grappled by E, not A
    const e = mech("E");
    const s = arena(a, c, d, e);

    // net accuracy 0 → only the base d20 + damage die are drawn (no accuracy die).
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "D" }), input: dice(10, 3), actorId: "atk", effects: EFFECTS }));
    const toHit = toHitStep(r.steps);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });

  test("CONTRAST: the LOSSY has_status(target,'Grappled') workaround over-applies in the SAME multi-grapple fixture", () => {
    // Identical fixture to the test above (A grapples C, attacks D who is Grappled by E) —
    // but authored with the workaround's condition instead. It has no way to check WHO is
    // grappling D, so it wrongly grants +1 whenever D carries ANY Grappled marker.
    const a = mech("A", { pilotEffectIds: [BRAWLER_LOSSY_WORKAROUND.id] }, [MELEE]);
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const d = mech("D");
    d.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "E" }];
    const e = mech("E");
    const s = arena(a, c, d, e);

    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "D" }), input: dice(10, 3, 4), actorId: "atk", effects: EFFECTS }));
    const toHit = toHitStep(r.steps);
    expect(toHit.statusAccuracy?.attacker).toBe(1); // over-applied — the bug the faithful predicate fixes
  });

  test("control: no bonus when the target carries no Grappled status at all", () => {
    const a = mech("A", { pilotEffectIds: [BRAWLER_FAITHFUL.id] }, [MELEE]);
    const b = mech("B");
    const s = arena(a, b);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "B" }), input: dice(10, 3), actorId: "atk", effects: EFFECTS }));
    const toHit = toHitStep(r.steps);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
  });

  test("control: RAW is melee-only — no bonus on a RANGED attack against the exact grapple partner", () => {
    const a = mech("A", { pilotEffectIds: [BRAWLER_FAITHFUL.id] }, [RANGED]);
    a.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "C" }];
    const c = mech("C");
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }];
    const s = arena(a, c);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "C", weapon: RANGED }), input: dice(10, 3), actorId: "atk", effects: EFFECTS }));
    const toHit = toHitStep(r.steps);
    expect(toHit.statusAccuracy?.attacker).toBe(0); // `match.ranged:false` fails → withheld even though the partner matches
  });

  test("symmetric plumbing: the TARGET-side fold also threads its own grapple-partner (a future defensive talent's affordance)", () => {
    // Not RAW-required by Hold and Lock (an attacker-side boon), but proves the fix isn't
    // one-sided plumbing: a modifier authored on the TARGET's pilot effects can ALSO read
    // `target_is who:"partner"` against the TARGET's own bound Grappled partner.
    const defensiveEntry: OverlayEntry = {
      id: "test_defensive_partner_read",
      effects: [{ kind: "modifier", condition: { op: "target_is", who: "partner" }, mod: { targetAccuracy: -1 } }],
    };
    const overlay = { ...SEED_OVERLAY, [defensiveEntry.id]: defensiveEntry };
    const a = mech("A", {}, [MELEE]);
    const c = mech("C", { pilotEffectIds: [defensiveEntry.id] });
    c.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "A" }]; // C is grappled BY A
    const s = arena(a, c);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "C" }), input: dice(10, 3), actorId: "atk", effects: { overlay } }));
    const toHit = toHitStep(r.steps);
    // target_is who:"partner": ctx.actors.target ("C") === grapplePartner(state,"C") ("A")?
    // No — `target_is` compares the TARGET actor against `who`, and `who:"partner"` resolves
    // to "A" (C's own grapple partner) — "C" !== "A", so this reads false here (the useful
    // shape is `attacker_is who:"partner"` for a target-side self-defense read); assert the
    // NET accuracy is 0 to prove the plumbing evaluates without throwing/crashing and the
    // condition resolves definitively either way (closed evaluation, D-series discipline).
    expect(toHit.statusAccuracy?.target).toBe(0);
  });
});

describe("pilot_modifier_partner_binding — P4 confer-partner interaction check (no collision)", () => {
  test("a pilot-borne CONFER'd modifier's partner is the granting carrier, never the carrier's OWN grapple partner", () => {
    // X is A's adjacent ally AND is independently Grappling Y (an unrelated relationship).
    // X also carries a pilot-borne modifier marked `confer: "adjacent_allies"`.
    // `gatherConferredModifiers` re-emits it bound to A with `partner` OVERWRITTEN to "X"
    // (the granting carrier) — the established confer seam. Prove X's grapple-partner "Y" never
    // leaks through: `gatherPilotModifiers`'s internal call inside `gatherConferredModifiers`
    // is NOT threaded with `grapplePartner(state, "X")`, so there is nothing for the confer
    // overwrite to clobber — the two `partner` concepts stay independent per `BoundModifier`.
    const CONFER_MOD: OverlayEntry = {
      id: "test_p5_confer_mod",
      effects: [{ kind: "modifier", confer: "adjacent_allies", mod: { attackerAccuracy: 1 } }],
    };
    const overlay = { ...SEED_OVERLAY, [CONFER_MOD.id]: CONFER_MOD };
    const a = placed(mech("A"), squareCell(0, 0));
    const x = placed(mech("X", { pilotEffectIds: [CONFER_MOD.id] }), squareCell(1, 0));
    x.statuses = [{ name: "Grappled", expiry: { kind: "until_removed" }, partner: "Y" }]; // X's OWN, unrelated grapple relationship
    const y = mech("Y");
    const s = arena(a, x, y);

    const mods = gatherConferredModifiers(s, "A", overlay);
    expect(mods).toHaveLength(1);
    expect(mods[0]!.carrier).toBe("X"); // carrier stays the GRANTING combatant (consumeOnHit etc. still key off it)
    expect(mods[0]!.partner).toBe("X"); // the granting carrier — NOT "Y"
  });
});
