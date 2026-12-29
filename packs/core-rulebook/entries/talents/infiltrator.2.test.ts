/**
 * Entry test — `t_infiltrator:2` (Infiltrator rank 2, "Ambush").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_infiltrator.ranks[1]): "When you start
 * your turn Hidden, the first attack roll of any type that you make sends your target
 * reeling on a hit. Your target must succeed on a Hull save or become Slowed, Impaired,
 * and unable to take reactions until the end of their next turn." Mechanized as a
 * `triggered` clause, `on:"attack"`, `match:{firstAttackThisTurn:true, hit:true}`, gated
 * `condition: has_status(self,'Hidden')` -> `force_save` Hull on the target; `on_fail`
 * adds Slowed, Impaired and Reeling (all `until:"target_next_turn_end"`). Reeling is the
 * reaction wall's (`checkReactionStatusLegality`): the discriminating case is a later hit on the
 * Reeling target, which offers it no Brace, where the same hit on a target that passed the save
 * does.
 *
 * **START-OF-TURN APPROXIMATION (disclosed):** "start your turn Hidden" is approximated
 * by `has_status(self,'Hidden')` evaluated at first-attack time, not a true start-of-turn
 * latch — a mech that GAINS Hidden mid-turn, before its first attack, also qualifies
 * under the shipped behavior. Not separately tested (mechanically indistinguishable from
 * the ordinary positive case below, since there is no turn-start snapshot to diverge
 * from) but noted here per the module doc's disclosure.
 */
import { describe, expect, test } from "bun:test";
import { ATTACK_ORDINAL_RESOURCE, squareCell, type SaveStep, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectsConfig, OverlayEntry } from "@lancer-vtt/rules";
import { applyEncounter, type EncounterState } from "@lancer-vtt/domain";
import { checkReactionStatusLegality, diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type Resolved } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_infiltrator:2";

const TEST_RIFLE: WeaponProfile = {
  id: "mw_test_infiltrator2",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Attacker A (optionally Hidden, optionally not-first-attack-this-turn) vs a Hull-0 target B (so DC10 vs +0 makes the save roll alone decide pass/fail). */
function setup(opts: { hiddenA: boolean; alreadyAttacked?: boolean }) {
  return arena(
    combatant("A", {
      weapons: [TEST_RIFLE],
      pos: squareCell(0, 0),
      attackBonus: 2,
      pilotEffectIds: [ENTITY_ID],
      statuses: opts.hiddenA ? [{ name: "Hidden", expiry: { kind: "until_removed" } }] : [],
      ...(opts.alreadyAttacked ? { resources: { [ATTACK_ORDINAL_RESOURCE]: 1 } } : {}),
    }),
    combatant("B", { evasion: 5, save: 0, pos: squareCell(5, 0) }),
  );
}

const INTENT: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: TEST_RIFLE.id, accuracy: 0 };

describe("t_infiltrator:2 — Ambush's Hidden-gated first-attack Hull save into Slowed+Impaired", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a single Hidden-gated, first-attack+hit-matched force_save into Slowed+Impaired", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", firstAttackThisTurn: true, hit: true },
          condition: { op: "has_status", who: "self", status: "Hidden" },
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              on_fail: [
                { op: "add_status", status: "Slowed", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                { op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                { op: "add_status", status: "Reeling", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
              ],
            },
          ],
        },
      ],
    });
  });

  test("the talent rides its real carrier, base.pilotEffectIds", () => {
    expect(verifyEntryCarrier({ state: setup({ hiddenA: true }), combatantId: "A", entryId: ENTITY_ID })).toMatchObject({ ok: true });
  });

  test("Hidden + first attack this turn + hit + FAILED Hull save: the target is Slowed, Impaired and Reeling, sourced by the attacker", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ hiddenA: true });
    // d20=10 -> total 12 (attackBonus 2) >= evasion 5 -> hit, not crit. Damage d6=3. Hull save d20=1 -> 1+0=1 < DC 10 -> fail.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects }));
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", actor: "B", result: "fail" });
    const added = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(added.map((s) => s.status).sort()).toEqual(["Impaired", "Reeling", "Slowed"]);
    for (const s of added) expect(s).toMatchObject({ target: "B", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" });
  });

  test("Hidden + first attack + hit + a PASSED Hull save: no Slowed/Impaired — the save actually matters", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ hiddenA: true });
    // Hull save d20=15 -> 15+0=15 >= DC 10 -> pass.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3, 15])), actorId: "atk", effects }));
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: NOT Hidden — no save, no Slowed/Impaired, even on a qualifying first hit", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ hiddenA: false });
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: Hidden but NOT the first attack this turn — no save, no Slowed/Impaired", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ hiddenA: true, alreadyAttacked: true });
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: Hidden + first attack, but the attack MISSES — no save, no Slowed/Impaired (nothing to hit means nothing reels)", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ hiddenA: true });
    // d20=1 -> total 3 (attackBonus 2) < evasion 5 -> miss.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects }));
    const toHit = r.steps.find((s) => s.op === "to_hit") as { result: string } | undefined;
    expect(toHit?.result).toBe("miss");
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("control: without the entity in the overlay, a Hidden attacker's qualifying first hit triggers no save at all (the boon comes from THIS entry)", () => {
    const effects: EffectsConfig = { overlay: SEED_OVERLAY };
    const state = setup({ hiddenA: true });
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });
});

describe("t_infiltrator:2 — the ambushed target can't take reactions until the end of its next turn", () => {
  const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) } as Record<string, OverlayEntry> };

  /** A's ambush on B (hit, d6 3, Hull save `saveRoll`), applied to state. */
  function ambushed(saveRoll: number): EncounterState {
    const state = setup({ hiddenA: true });
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([10, 3, saveRoll])), actorId: "atk", effects }));
    const after = unwrap(applyEncounter(state, (r as Resolved).command)).state;
    const withC = unwrap(applyEncounter(after, { type: "add_combatant", actorId: "gm", combatant: combatant("C", { weapons: [TEST_RIFLE], pos: squareCell(0, 3) }) })).state;
    // Reactions gate on an acting turn: C's.
    return unwrap(applyEncounter(withC, { type: "activate_unit", actorId: "gm", combatantId: "C" })).state;
  }

  /** C's hit on B, interactive: B is offered Brace unless the reaction wall refuses it. */
  const secondHit = (state: EncounterState) =>
    resolve({ state, intent: { ...INTENT, attacker: "C" }, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects: { ...effects, interactive: true } });

  test("a failed save: the reaction wall refuses B, and C's hit on it offers no Brace", () => {
    const state = ambushed(1);
    const wall = checkReactionStatusLegality(state, "B");
    expect(wall.ok).toBe(false);
    if (!wall.ok) expect(wall.error).toContain("Reeling");
    const r = secondHit(state);
    expect(r.kind).toBe("resolved");
  });

  test("control: a passed save leaves B free to react, and the same hit offers it Brace", () => {
    const state = ambushed(15);
    expect(checkReactionStatusLegality(state, "B").ok).toBe(true);
    const r = secondHit(state);
    expect(r).toMatchObject({ kind: "needs_decision", promptId: "brace:B", who: "B" });
  });
});
