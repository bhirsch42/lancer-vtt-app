/**
 * Entry test — `mw_fuel_rod_gun` (Fuel Rod Gun, the Nuclear Cavalier rank-3 "Here, Catch!"
 * integrated weapon): Main CQB, Limited 3, Unique, [Range 3][Threat 3][1d3+2 Energy], **"On
 * Attack: Clear 4 heat."**
 *
 * The one clause is a weapon-carried `triggered` clause at `match: { family: "attack", phase:
 * "declared" }` with `add_heat { amount: -4, target: "self" }`. What this pins, and why each pin
 * is load-bearing:
 *
 *   1. **Direction** — the clear lands on the WIELDER (`self`), never the target. A reviewer
 *      pattern-matching on `t_nuclear_cavalier:1`'s `add_heat target:"target"` ("deals +2 Heat")
 *      would flip this; the target-side `heat_delta` assertion below reads `[]`.
 *   2. **Timing** — the clear is recorded BEFORE `to_hit` (the declared fire's steps are spliced
 *      ahead of the sub-resolution's, `resolve/attack.ts`), and it lands on a MISS too: RAW "On
 *      Attack" is a firing cost/reward, not an on-hit rider.
 *   3. **Magnitude + clamp** — `heatDeltaStep` records the EFFECTIVE delta clamped at 0
 *      (`effects/hp.ts`): 6 → 2 is `-4`, 3 → 0 is `-3`, and a wielder at 0 heat records NO step
 *      at all.
 *   4. **Reachability** — the carrier is `base.weapons` (a real `spawnMech` freezes the
 *      talent-integrated grant there), and the gather is weapon-scoped (`gatherHandlers` off
 *      `overlay[<firing weapon id>]`): firing a DIFFERENT weapon on the same mech clears nothing.
 *      `verifyEntryCarrier` accepts the real vector and rejects the `pilotEffectIds` injection.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, type HeatDeltaStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_fuel_rod_gun";

/**
 * The Fuel Rod Gun's frozen profile (real GMS stats: 1d3+2 Energy, Limited 3, Unique). Entry tests
 * hand-build already-frozen profiles (the `tg_heat_self`/`mw_concussion_missiles` precedent);
 * `limited: 3` mirrors what the spawn freeze derives from `tg_limited` — it is engine-ledger
 * accounting, deliberately NOT re-authored in the overlay.
 */
const FUEL_ROD_GUN: WeaponProfile = {
  id: ENTITY_ID,
  name: "Fuel Rod Gun",
  damage: { count: 1, sides: 3, bonus: 2, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  limited: 3,
  tags: [{ id: "tg_limited", val: 3 }, { id: "tg_unique" }],
};

/** A second, plain weapon on the same mech — the "gather is weapon-scoped" negative. */
const PLAIN_GUN: WeaponProfile = {
  id: "mw_plain_weapon",
  name: "Plain Weapon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type FireArgs = {
  /** The wielder's starting heat (maxHeat is fixed at 8 so a 4-point clear is never cap-bound). */
  heat: number;
  /** Scripted d20: 10 (+2 attack bonus = 12 vs EVA 8) hits; 1 (= 3) misses. */
  d20: number;
  /** Which weapon the attack names — the Fuel Rod Gun by default. */
  weapon?: string;
  overlay: Record<string, OverlayEntry>;
};

/** A hits B with the named weapon; the Fuel Rod Gun AND a plain gun are both genuinely in A's `base.weapons`. */
function fire(args: FireArgs): { r: Resolved; state: ReturnType<typeof arena> } {
  const state = arena(
    combatant("A", { heat: args.heat, maxHeat: 8, weapons: [FUEL_ROD_GUN, PLAIN_GUN] }),
    combatant("B", { allegiance: "npc", maxHeat: 8 }),
  );
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: args.weapon ?? ENTITY_ID,
    accuracy: 0,
  };
  // Dice: [to-hit d20, one damage die] — the Fuel Rod Gun's 1d3 and the plain gun's 1d6 each draw one.
  const r = resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource([args.d20, 2])), actorId: "authority", effects: { overlay: args.overlay } }),
  );
  return { r, state };
}

function heatDeltasFor(r: Resolved, id: string): HeatDeltaStep[] {
  return r.steps.filter((s): s is HeatDeltaStep => s.op === "heat_delta" && s.target === id);
}

describe("mw_fuel_rod_gun — 'On Attack: Clear 4 heat' clears the WIELDER's heat on every firing, hit or miss, clamped at 0", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as ONE declared-phase self-targeted -4 add_heat clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          // `phase: "declared"` — the one attack-family fire that runs BEFORE the roll; the
          // resolved-phase fires stamp `phase: "resolved"` and fail this strict-equality match.
          match: { family: "attack", phase: "declared" },
          // `target: "self"` — RAW "clear 4 heat" is the wielder's own track. A negative amount IS
          // the clear: `heatDeltaStep` clamps at 0 and records the effective delta.
          effect: [{ op: "add_heat", amount: -4, target: "self" }],
        },
      ],
    });
  });

  test("reachability: the carrier is base.weapons — verifyEntryCarrier ACCEPTS the real vector and REJECTS a pilotEffectIds injection", () => {
    const real = arena(combatant("A", { weapons: [FUEL_ROD_GUN] }));
    expect(verifyEntryCarrier({ state: real, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "weapon" });

    const injected = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }));
    const verdict = verifyEntryCarrier({ state: injected, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? "" : verdict.reason).toContain("pilotEffectIds");
  });

  test("HIT at 6 heat: exactly one heat_delta of -4 lands on the WIELDER, none on the target, and it is recorded BEFORE to_hit", () => {
    const { r, state } = fire({ heat: 6, d20: 10, overlay });
    expect(toHitStepOf(r).result).toBe("hit");

    expect(heatDeltasFor(r, "A")).toEqual([{ op: "heat_delta", target: "A", delta: -4 }]);
    expect(heatDeltasFor(r, "B")).toEqual([]);

    // Timing: the declared fire's steps are spliced ahead of the roll.
    const heatIdx = r.steps.findIndex((s) => s.op === "heat_delta");
    const toHitIdx = r.steps.findIndex((s) => s.op === "to_hit");
    expect(heatIdx).toBeGreaterThanOrEqual(0);
    expect(heatIdx).toBeLessThan(toHitIdx);

    // End state: apply the command for real — A sits at 2 heat, B's heat is untouched.
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.A!.current.heat).toBe(2);
    expect(after.combatants.B!.current.heat).toBe(0);
  });

  test("MISS at 6 heat: the clear still lands (RAW 'On Attack' is a firing cost/reward, not an on-hit rider)", () => {
    const { r } = fire({ heat: 6, d20: 1, overlay });
    expect(toHitStepOf(r).result).toBe("miss");
    expect(heatDeltasFor(r, "A")).toEqual([{ op: "heat_delta", target: "A", delta: -4 }]);
  });

  test("partial clear at 3 heat: the recorded delta is the EFFECTIVE -3 (clamped at 0), never a phantom -4", () => {
    const { r, state } = fire({ heat: 3, d20: 10, overlay });
    expect(heatDeltasFor(r, "A")).toEqual([{ op: "heat_delta", target: "A", delta: -3 }]);
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.A!.current.heat).toBe(0);
  });

  test("negative — nothing to clear: a wielder at 0 heat records NO heat_delta step at all", () => {
    const { r } = fire({ heat: 0, d20: 10, overlay });
    expect(heatDeltasFor(r, "A")).toEqual([]);
    expect(toHitStepOf(r).result).toBe("hit"); // the attack itself still resolved normally
  });

  test("negative — outside the window: firing a DIFFERENT weapon on the same mech (Fuel Rod Gun still equipped) clears nothing", () => {
    const { r } = fire({ heat: 6, d20: 10, weapon: PLAIN_GUN.id, overlay });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });

  test("control: without the entry in the overlay, the SAME Fuel Rod Gun attack records no heat_delta", () => {
    const { r } = fire({ heat: 6, d20: 10, overlay: SEED_OVERLAY });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });
});
