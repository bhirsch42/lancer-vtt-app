/**
 * Entry test — `t_juggernaut:2` (Juggernaut rank 2, "[rules text omitted]
 *  a space occupied by another character, the other character must succeed on a
 * Hull save or be knocked Prone. If you Ram a target into an obstruction large enough to stop
 * their movement, your target takes 1d6 kinetic damage."
 *
 * The goldens drive a real Ram (`request_attack` with `weapon: "act_ram"` and the `ram_push`
 * answer) through `resolve()` on a square map. The Ram's own 1-space knockback is the push; when
 * it stops short, the forced-move step records the collision and this rank's clause reads it.
 *
 * **Reachability (`decisions/0083`):** the talent rides `base.pilotEffectIds`, and
 * `verifyEntryCarrier` accepts it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, emptyEncounter, setCellTerrain, squareCell, worldFor, type Combatant, type EncounterState, type ForcedMoveStep, type ResolvedStep } from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_juggernaut:2";

function mech(id: string, x: number, opts: { allegiance?: "pc" | "npc"; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: opts.allegiance === "npc" ? "npc" : "mech",
    name: id,
    pos: squareCell(x, 0),
    base: { allegiance: opts.allegiance ?? "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}) },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** The Juggernaut A at (0,0) Rams the NPC B at (1,0); whatever is at (2,0) is what B is driven into. */
function field(behindB: Combatant[], opts: { talent?: boolean; wall?: boolean } = {}): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of [mech("A", 0, { pilotEffectIds: opts.talent === false ? [] : [ENTITY_ID] }), mech("B", 1, { allegiance: "npc" }), ...behindB]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  if (opts.wall) s = { ...s, terrain: setCellTerrain({ space: worldFor(s), terrain: s.terrain, cell: squareCell(2, 0), entry: customTerrainCell({ blocksMovement: true }) }) };
  return s;
}

const ram = (push: "push" | "no_push"): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: push } });

const proneOn = (steps: readonly ResolvedStep[], id: string) => steps.some((s) => s.op === "status_add" && s.status === "Prone" && s.target === id);
const hpLoss = (steps: readonly ResolvedStep[], id: string) => steps.filter((s) => s.op === "hp_delta" && s.target === id).reduce((n, s) => n - (s as { delta: number }).delta, 0);
const saves = (steps: readonly ResolvedStep[]) => steps.filter((s) => s.op === "save");

describe("t_juggernaut:2 — Kinetic Mass Transfer (a Ram push that stops short)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  function fire(state: EncounterState, push: "push" | "no_push", opts: { dice: number[]; overlay?: LoadedOverlay }): Resolved {
    const r = resolve({ state, intent: ram(push), input: diceInputSource(scriptedDiceSource(opts.dice)), actorId: "gm", effects: { overlay: opts.overlay ?? overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return r as Resolved;
  }

  test("reachability: the talent rides base.pilotEffectIds and verifyEntryCarrier accepts it", () => {
    expect(verifyEntryCarrier({ state: field([]), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  // ── into a character ────────────────────────────────────────────────────────────────

  test("GOLDEN (into a character): B is rammed toward its ally C, which it can't end on; B stays put, and C fails its Hull save (d20 2) and is knocked Prone", () => {
    // Dice: the Ram's d20 (10), then C's Hull save (2).
    const r = fire(field([mech("C", 2, { allegiance: "npc" })]), "push", { dice: [10, 2] });
    const push = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(push.collision).toEqual({ at: squareCell(2, 0), occupants: ["C"], obstructed: false });
    expect(saves(r.steps).map((s) => (s as { actor: string }).actor)).toEqual(["C"]);
    expect(proneOn(r.steps, "C")).toBe(true);
    expect(hpLoss(r.steps, "B")).toBe(0); // passable, so not an obstruction
  });

  test("a passed Hull save (d20 20) leaves C standing", () => {
    const r = fire(field([mech("C", 2, { allegiance: "npc" })]), "push", { dice: [10, 20] });
    expect(saves(r.steps)).toHaveLength(1);
    expect(proneOn(r.steps, "C")).toBe(false);
  });

  // ── into an obstruction ─────────────────────────────────────────────────────────────

  test("GOLDEN (into an obstruction): a wall behind B stops the push, and B takes 1d6 kinetic (rolled 4)", () => {
    const r = fire(field([], { wall: true }), "push", { dice: [10, 4] });
    const push = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(push.collision).toEqual({ at: squareCell(2, 0), occupants: [], obstructed: true });
    expect(hpLoss(r.steps, "B")).toBe(4);
    expect(saves(r.steps)).toEqual([]);
  });

  test("both: a hostile of B's own Size blocks the push, so B takes the 1d6 (3) and the blocker saves (fails on 1)", () => {
    const r = fire(field([mech("D", 2)]), "push", { dice: [10, 3, 1] });
    expect(hpLoss(r.steps, "B")).toBe(3);
    expect(proneOn(r.steps, "D")).toBe(true);
  });

  // ── the wrong carrier, and the gates ────────────────────────────────────────────────

  test("WRONG CARRIER: the same Ram into C and into a wall from a mech without the talent — no save, no damage", () => {
    const intoC = fire(field([mech("C", 2, { allegiance: "npc" })], { talent: false }), "push", { dice: [10] });
    expect(saves(intoC.steps)).toEqual([]);
    expect(proneOn(intoC.steps, "C")).toBe(false);
    const intoWall = fire(field([], { talent: false, wall: true }), "push", { dice: [10] });
    expect(hpLoss(intoWall.steps, "B")).toBe(0);
  });

  test("control: without the entry in the overlay, nothing beyond the Ram itself", () => {
    const r = fire(field([], { wall: true }), "push", { dice: [10], overlay: SEED_OVERLAY });
    expect(hpLoss(r.steps, "B")).toBe(0);
  });

  test("no push, no collision: a Ram without the knockback triggers nothing", () => {
    const r = fire(field([mech("C", 2, { allegiance: "npc" })]), "no_push", { dice: [10] });
    expect(saves(r.steps)).toEqual([]);
    expect(proneOn(r.steps, "C")).toBe(false);
  });

  test("a push into open ground records no collision and spends no use", () => {
    const r = fire(field([]), "push", { dice: [10] });
    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!.collision).toBeUndefined();
    expect(r.resourceCapConsumeSteps ?? []).toEqual([]);
  });

  test("1/round: after one collision, a second Ram into the wall the same round deals nothing", () => {
    const state = field([], { wall: true });
    const first = fire(state, "push", { dice: [10, 4] });
    expect(first.resourceCapConsumeSteps).toHaveLength(1);
    const after = unwrap(applyEncounter(state, { ...first.command, steps: [...first.command.steps, ...(first.resourceCapConsumeSteps ?? [])] })).state;
    const second = fire(after, "push", { dice: [10, 4] });
    expect(hpLoss(second.steps, "B")).toBe(0);
  });
});
