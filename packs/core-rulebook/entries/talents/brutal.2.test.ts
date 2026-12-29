/**
 * Entry test — `t_brutal:2` (Brutal rank 2, "Cull the Herd").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_brutal.ranks[1].description): "Your
 * critical hits gain Knockback 1." RANK-2 DELTA ONLY — does not restate rank 1's
 * maximize-damage-on-crit facet (that's `t_brutal:1`'s own separate stacking entry).
 *
 * Knockback's real mechanism (per `coverage.ts`'s notes + the `t_juggernaut:1`/
 * `tg_knockback` precedent) is a sibling `triggered` on-hit clause emitting a
 * `forced_move` grounded step — NOT a recorded `tag:{name:"knockback"}` rider (that
 * form is provenance-only, for a mechanism that already rides a frozen WEAPON profile;
 * this is a talent-conferred, crit-gated push with no weapon tag to record against, so
 * authoring a rider here would be inert/redundant, never fired by anything). A single
 * unconditional `triggered` clause: `on:"attack"`, `match:{family:"attack",crit:true}`
 * (crit implies hit — never also set `hit:true`), `effect:[{op:"forced_move",dist:1,
 * away_from:"attacker",target:"target"}]`.
 *
 * RECIPIENT DIRECTION (the risk flag this entry test exists to pin): the TARGET (the
 * combatant that got crit) is displaced, and it moves AWAY FROM the ATTACKER (the
 * carrier who scored the crit) — `away_from:"attacker"`, never the reverse.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type ForcedMoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectsConfig, OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_brutal:2";

/** A 1d6+0 fixture weapon — a crit doubles the pool (2 draws, keep highest 1). */
const TEST_RIFLE: WeaponProfile = {
  id: "mw_test_brutal2",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

const INTENT: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: TEST_RIFLE.id, accuracy: 0 };

/** Attacker at (0,0), target at (5,0) — attacker's own weapon + optionally carries the talent. */
function setup(carriesTalent: boolean) {
  return arena(
    combatant("A", { weapons: [TEST_RIFLE], pos: squareCell(0, 0), pilotEffectIds: carriesTalent ? [ENTITY_ID] : [], attackBonus: 2 }),
    combatant("B", { evasion: 5, pos: squareCell(5, 0) }),
  );
}

describe("t_brutal:2 — Cull the Herd's crit-gated Knockback 1", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a single unconditional crit-matched forced_move rider", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true },
          effect: [{ op: "forced_move", dist: 1, away_from: "attacker", target: "target" }],
        },
      ],
    });
  });

  test("a critical hit (total >= 20) pushes the TARGET 1 space AWAY FROM the attacker", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup(true);
    // d20=20 -> total 22 (attackBonus 2) >= evasion 5 -> hit; total >= 20 -> crit.
    // Crit doubles the 1d6 pool to 2 draws, keep highest 1: script two damage draws.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([20, 3, 4])), actorId: "atk", effects }));
    const toHit = r.steps.find((s) => s.op === "to_hit") as { result: string } | undefined;
    expect(toHit?.result).toBe("crit");
    const push = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(push).toEqual({ op: "forced_move", target: "B", from: squareCell(5, 0), to: squareCell(6, 0), distance: 1 });
  });

  test("control: a non-crit HIT (total in [5,19]) does NOT push — the rider is crit-gated, not hit-gated", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup(true);
    // d20=10 -> total 12 (attackBonus 2) >= evasion 5 -> hit, but 12 < 20 -> not a crit.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects }));
    const toHit = r.steps.find((s) => s.op === "to_hit") as { result: string } | undefined;
    expect(toHit?.result).toBe("hit");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("control: without the talent in the overlay, an ordinary crit does NOT push — the push comes from THIS entry", () => {
    const effects: EffectsConfig = { overlay: SEED_OVERLAY };
    const state = setup(false);
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([20, 3, 4])), actorId: "atk", effects }));
    const toHit = r.steps.find((s) => s.op === "to_hit") as { result: string } | undefined;
    expect(toHit?.result).toBe("crit");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
