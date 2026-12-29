/**
 * Entry test — `tg_inaccurate` (Heavy Machine Gun vertical slice).
 *
 * The first authored-content entry test, and the worked instance the H3 entry test format is
 * being discovered from (DH3/DH6). It lives under
 * `entries/tags/inaccurate.ts`, in the pack workspace that rehearses the future standalone
 * content-pack repo — so it imports the engine ONLY via package names (`@lancer-vtt/*`),
 * never a relative path reaching outside the pack. The shape it establishes:
 *
 *   1. **Load the SHIPPED pure data.** The test reads this pack's own exported sidecar file
 *      (`../../../sidecar/overlay/tg_inaccurate.json`, relative to this entry dir) and runs it
 *      through the schema gate (`parseOverlayEntry`) — so the entry test validates the *artifact we
 *      ship*, not a TS copy of it. The sidecar stays pure data; the test is TS in the pack.
 *   2. **Setup.** A fixture attacker frozen with a Heavy Machine Gun (real GMS stats:
 *      2d6+4 kinetic, tag `tg_inaccurate`; no core LCP is vendored, so the weapon's stat
 *      block is a fixture — the seed's `mw_sledgehammer` precedent) vs a plain target.
 *   3. **Scripted dice + fixed intent.** Fire the HMG with a scripted dice source.
 *   4. **End-state assertion.** The resolved `to_hit` step records the authored tag's
 *      contribution to net accuracy (`statusAccuracy.attacker`) — INACCURATE folds a −1
 *      Difficulty onto the attacker, gathered off the frozen weapon's tags. A control run
 *      with the tag NOT modeled records 0, proving the −1 comes from the authored entry.
 *
 * Faithfulness (RAW Core p.105): "Inaccurate" is a flat tag in 100% of published Lancer
 * content — a bare tag = +1 Difficulty = −1 net accuracy. The vestigial `{VAL}` in the
 * data's tag *name* is never populated on any weapon, so the entry is authored flat.
 */
import { describe, expect, test } from "bun:test";
import { type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

/** The Heavy Machine Gun's frozen profile (real GMS stats; the core LCP isn't vendored). */
const HEAVY_MACHINE_GUN: WeaponProfile = {
  id: "mw_heavy_machine_gun",
  name: "Heavy Machine Gun",
  damage: { count: 2, sides: 6, bonus: 4, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  tags: [{ id: "tg_inaccurate" }],
};

/** Fire the attacker's HMG at the target under a given overlay; return the to_hit step. */
function fireHmg(overlay: Record<string, OverlayEntry>): ToHitStep {
  const state = arena(combatant("A", { weapons: [HEAVY_MACHINE_GUN] }), combatant("B", { weapons: [HEAVY_MACHINE_GUN] }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  // `effects` is an EffectsConfig — the overlay rides its `.overlay` field (a bare map falls
  // back to SEED_OVERLAY). Enough scripted dice to cover d20 + a difficulty die + damage rolls.
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay } }));
  return toHitStepOf(r);
}

describe("tg_inaccurate — HMG's INACCURATE folds −1 Difficulty onto the attacker", () => {
  const shipped = loadEntry("tg_inaccurate");

  test("the shipped entry schema-validates and is the flat −1 modifier", () => {
    expect(shipped).toEqual({ id: "tg_inaccurate", effects: [{ kind: "modifier", mod: { attackerAccuracy: -1 } }] });
  });

  test("firing the HMG with tg_inaccurate modeled records −1 attacker accuracy", () => {
    // The real load shape: the seed overlay merged with the authored entry.
    const toHit = fireHmg({ ...SEED_OVERLAY, tg_inaccurate: shipped });
    expect(toHit.statusAccuracy?.attacker).toBe(-1);
    // A difficulty die was actually rolled + subtracted (end-state: the roll got worse).
    expect(toHit.accuracy).toBeLessThan(0);
  });

  test("control: with the tag NOT modeled, the same HMG records 0 — the −1 comes from the authored entry", () => {
    const toHit = fireHmg({ ...SEED_OVERLAY });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });
});
