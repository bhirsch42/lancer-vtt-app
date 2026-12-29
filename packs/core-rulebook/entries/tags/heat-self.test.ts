/**
 * Entry test — `tg_heat_self` (Thermal Lance vertical slice).
 *
 * Follows the `tg_inaccurate` worked shape (`TESTING.md`) with one load-bearing twist:
 * **Heat (Self)'s mechanism does NOT come from the overlay at all.** Unlike Inaccurate
 * (whose −1 Difficulty is gathered live off `gatherWeaponModifiers`), the self-heat
 * cost is baked into the frozen `WeaponProfile.selfHeat` field at spawn time
 * (`weaponProfile.ts`'s `freezeProfileCore`: `selfHeat = tagVal(tagById("tg_heat_self"))`)
 * and applied unconditionally on fire — hit OR miss — straight out of `resolve.ts`
 * (documented there as "RAW Core pp.104-106; verified `raw-fidelity-sweep` item 4").
 * The authored overlay entry is a **recorded `tag` rider** (the same pattern as
 * `tg_ap`/`tg_overkill`/`tg_reliable`/`tg_limited`, `AUTHORING-PLAYBOOK.md` "a `{VAL}`
 * tag template") — it records the tag's bound value into the audit/coverage trail but
 * emits no step itself; the real mechanism "already rides the frozen weapon profile."
 * So the control below isolates the `selfHeat` FIELD's presence on the frozen profile
 * (mirroring exactly what `freezeProfileCore` would have produced from the raw tag),
 * not the overlay's presence — proving the engine's native heat-on-fire behavior, which
 * is what an author needs to trust before shipping the rider.
 *
 *   1. **Load the SHIPPED pure data.** Reads this pack's own exported sidecar file
 *      (`../../../sidecar/overlay/tg_heat_self.json`) and runs it through the schema
 *      gate (`parseOverlayEntry`) — validates the artifact we ship, not a TS copy.
 *   2. **Setup.** A fixture attacker frozen with a Thermal Lance (real GMS stats:
 *      1d6+3 energy, tag `tg_heat_self` val 2 — `reference/lancer-data/lib/weapons.json`
 *      `mw_thermal_lance`; no core LCP is vendored, so the weapon's stat block is a
 *      fixture — the seed's `mw_sledgehammer`/tg_inaccurate's HMG precedent). The frozen
 *      `selfHeat: 2` is set directly on the fixture (entry tests hand-build already-frozen
 *      `WeaponProfile`s, bypassing `freezeProfileCore` — same shape `tg_inaccurate`'s
 *      HMG fixture sets `ap`/`overkill`/`reliable` directly).
 *   3. **Scripted dice + fixed intent.** Fire the Thermal Lance with a scripted dice
 *      source (a clean miss, to prove Heat (Self) is unconditional on hit/miss — RAW).
 *   4. **End-state assertion.** The resolved step list carries a `heat_delta` step on
 *      the attacker with `delta: 2` — the {VAL}=2 binding proven end-to-end through the
 *      engine's native path. A control run with NO `tg_heat_self` tag (no `selfHeat`
 *      field) on an otherwise-identical weapon records no `heat_delta` step at all.
 *
 * Faithfulness (RAW Core pp.104-106): "Heat {VAL} (Self)" deals its value to the user
 * immediately after the weapon/system is used — no save, no roll, unconditional on the
 * attack's hit/miss outcome. `mw_thermal_lance` (GMS, Heavy Cannon) carries it at val 2.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type HeatDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, parseOverlayEntry, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** The Thermal Lance's frozen profile (real GMS stats: `mw_thermal_lance`, 1d6+3 energy, Heavy Cannon). */
const THERMAL_LANCE: WeaponProfile = {
  id: "mw_thermal_lance",
  name: "Thermal Lance",
  damage: { count: 1, sides: 6, bonus: 3, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  tags: [{ id: "tg_heat_self", val: 2 }],
  // Mirrors what `freezeProfileCore` derives from the raw tag (`weaponProfile.ts:276`) —
  // entry tests hand-build already-frozen profiles, same as `tg_inaccurate`'s HMG fixture.
  selfHeat: 2,
};

/** A plain (no self-heat) weapon with identical damage — the control's baseline. */
const PLAIN_LANCE: WeaponProfile = {
  id: "mw_thermal_lance",
  name: "Thermal Lance",
  damage: { count: 1, sides: 6, bonus: 3, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function combatant(id: string, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** Fire A's Thermal Lance at B (a scripted CLEAN MISS — d20 of 1 vs 8 Evasion) and return the steps. */
function fireLance(weapon: WeaponProfile, overlay: Record<string, OverlayEntry>) {
  const state = arena(combatant("A", [weapon]), combatant("B", [weapon]));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1, 3])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

describe("tg_heat_self — Thermal Lance deals 2 Heat to its own wielder on fire", () => {
  const shipped = loadEntry("tg_heat_self");

  test("the shipped entry schema-validates and is the recorded selfHeat tag rider", () => {
    // The authored/on-disk shape carries the unbound `{VAL}` template in the numeric slot
    // (the loader binds it per-weapon) — the same seedEntries.ts:41 idiom for typing it.
    const VAL: number = "{VAL}" as unknown as number;
    expect(shipped).toEqual({
      id: "tg_heat_self",
      effects: [{ kind: "modifier", mod: { tag: { name: "selfHeat", val: VAL } } }],
    });
  });

  test("firing the Thermal Lance (a clean MISS) still records +2 heat on the attacker — unconditional on hit/miss", () => {
    const steps = fireLance(THERMAL_LANCE, { ...SEED_OVERLAY, tg_heat_self: shipped });
    const toHit = steps.find((s) => s.op === "to_hit");
    expect(toHit && "result" in toHit ? toHit.result : undefined).toBe("miss");
    const heat = steps.find((s): s is HeatDeltaStep => s.op === "heat_delta" && s.target === "A");
    expect(heat?.delta).toBe(2);
  });

  test("control: an otherwise-identical weapon with NO selfHeat field records no heat_delta step", () => {
    const steps = fireLance(PLAIN_LANCE, { ...SEED_OVERLAY, tg_heat_self: shipped });
    const heat = steps.find((s): s is HeatDeltaStep => s.op === "heat_delta" && s.target === "A");
    expect(heat).toBeUndefined();
  });
});
