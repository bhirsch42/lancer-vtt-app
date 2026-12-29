/**
 * Entry test — `t_heavy_gunner:2` (Heavy Gunner rank 2, "Hammerbeat").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_heavy_gunner.ranks[1]): "If you successfully hit
 * your Covering Fire target with the attack reaction granted by that talent, your target is
 * Immobilized until the end of their next turn."
 *
 * The talent rides its real carrier (`base.pilotEffectIds`). The clause matches
 * `reaction: "covering_fire"`, the fact `reactionAttackName` sets for Covering Fire's shot: a
 * Heavy ranged reaction attack at a target carrying the attacker's Mark. The discriminating cases
 * are an ordinary hit on the same marked target and an Overwatch with a non-Heavy weapon at it;
 * neither Immobilizes.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectsConfig, OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_heavy_gunner:2";
const MARK = "Covering Fire Mark" as const;

const HEAVY_RIFLE: WeaponProfile = {
  id: "mw_test_heavy_rifle",
  name: "Heavy Rifle",
  type: "Rifle",
  mount: "Heavy",
  range: [{ kind: "range", val: 10 }],
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};
const MAIN_RIFLE: WeaponProfile = { ...HEAVY_RIFLE, id: "mw_test_main_rifle", name: "Main Rifle", mount: "Main" };

/** A (the Heavy Gunner) and B, which optionally carries A's live Covering Fire Mark. */
function setup(opts: { markB: boolean; reaction: boolean; weapon?: WeaponProfile }) {
  const weapon = opts.weapon ?? HEAVY_RIFLE;
  const state = arena(
    combatant("A", { weapons: [HEAVY_RIFLE, MAIN_RIFLE], pos: squareCell(0, 0), pilotEffectIds: [ENTITY_ID], attackBonus: 2 }),
    combatant("B", {
      allegiance: "npc",
      evasion: 5,
      pos: squareCell(5, 0),
      statuses: opts.markB ? [{ name: MARK, expiry: { kind: "turn", edge: "start", who: "source" }, source: "A" }] : [],
    }),
  );
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: weapon.id,
    accuracy: 0,
    ...(opts.reaction ? { reaction: true } : {}),
  };
  return { state, intent };
}

const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) } as Record<string, OverlayEntry> };
/** d20=10 → 12 vs Evasion 5: a hit, no crit. Damage d6=3. */
const HIT = () => diceInputSource(scriptedDiceSource([10, 3]));
const immobilizedOf = (steps: readonly { op: string }[]) => steps.find((s): s is StatusAddStep => s.op === "status_add" && (s as StatusAddStep).status === "Immobilized");

describe("t_heavy_gunner:2 — Hammerbeat Immobilizes only on Covering Fire's reaction shot", () => {
  test("the talent rides its real carrier, base.pilotEffectIds", () => {
    const { state } = setup({ markB: true, reaction: true });
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toMatchObject({ ok: true });
  });

  test("the Covering Fire shot (a Heavy ranged reaction at A's marked target) Immobilizes it to the end of its next turn", () => {
    const { state, intent } = setup({ markB: true, reaction: true });
    const r = resolvedOrThrow(resolve({ state, intent, input: HIT(), actorId: "atk", effects }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(immobilizedOf(r.steps)).toEqual({ op: "status_add", target: "B", status: "Immobilized", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" });
  });

  test("an ordinary (non-reaction) hit on the same marked target does not Immobilize", () => {
    const { state, intent } = setup({ markB: true, reaction: false });
    const r = resolvedOrThrow(resolve({ state, intent, input: HIT(), actorId: "atk", effects }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(immobilizedOf(r.steps)).toBeUndefined();
  });

  test("an Overwatch with a non-Heavy weapon at the marked target is not the Covering Fire shot and does not Immobilize", () => {
    const { state, intent } = setup({ markB: true, reaction: true, weapon: MAIN_RIFLE });
    const r = resolvedOrThrow(resolve({ state, intent, input: HIT(), actorId: "atk", effects }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(immobilizedOf(r.steps)).toBeUndefined();
  });

  test("a Heavy reaction attack at an unmarked target is Overwatch and does not Immobilize", () => {
    const { state, intent } = setup({ markB: false, reaction: true });
    const r = resolvedOrThrow(resolve({ state, intent, input: HIT(), actorId: "atk", effects }));
    expect(immobilizedOf(r.steps)).toBeUndefined();
  });

  test("a missed Covering Fire shot does not Immobilize", () => {
    const { state, intent } = setup({ markB: true, reaction: true });
    // d20=1 → 3 vs Evasion 5: a miss.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects }));
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(immobilizedOf(r.steps)).toBeUndefined();
  });

  test("without the entry in the overlay, the Covering Fire shot does not Immobilize", () => {
    const { state, intent } = setup({ markB: true, reaction: true });
    const r = resolvedOrThrow(resolve({ state, intent, input: HIT(), actorId: "atk", effects: { overlay: SEED_OVERLAY } }));
    expect(immobilizedOf(r.steps)).toBeUndefined();
  });
});
