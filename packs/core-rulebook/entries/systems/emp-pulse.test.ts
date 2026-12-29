/**
 * Entry test — `ms_emp_pulse`, Quick action: "You become Stunned until the end of your next turn
 * and all characters within burst 1 without the Biological tag must succeed on a Systems save or
 * also become Stunned until the end of their next turn. Characters other than yourself can only
 * be Stunned 1/scene by this effect."
 *
 * What this pins, arm by arm:
 *  - the COST is unconditional: the activator Stuns ITSELF even with nobody adjacent (no die drawn);
 *  - the Burst 1 save hits every NON-Biological CHARACTER within 1 — hostile AND allied — the
 *    activator excluded; a FAIL lands Stunned keyed off the STUNNED character's own next turn
 *    end, a PASS lands nothing;
 *  - the NEGATIVE cases: a Biological character adjacent to the pulse is filtered out of the
 *    enumeration (no save drawn at all), and a character outside Burst 1 is never touched;
 *  - the un-mechanized "1/scene per character" remainder is an `advisory` atom that REACHES the
 *    GM through `Resolved.warnings` on every activation (never a silent no-op).
 *
 * The fixture carries the entry in `base.equippedSystems`, and `verifyEntryCarrier` checks that
 * directly. The `kind:"action"` clause is invoked by `resolveActivate` by the intent's own id, so
 * there is no handler-gather vector in play.
 *
 * **Dice discipline:** `for_each` enumerates in `id` order, so the scripted d20 stream feeds
 * targets deterministically; a scripted source with `[]` is the proof that an arm draws NO die.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type ResolvedStep, type SaveStep, type StatusAddStep } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  gatherActions,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_emp_pulse";
const SYSTEM_NAME = "EMP Pulse";
const STUNNED = "Stunned";
const BIOLOGICAL = "Biological";
const NEXT_TURN_END = { kind: "turn", edge: "end", who: "target" } as const;

/** The activating mech — carries `ms_emp_pulse` WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
function pulser(id: string, pos: Combatant["pos"]): Combatant {
  return combatant(id, {
    allegiance: "pc",
    maxHp: 10,
    equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
    pos,
  });
}

/** A real Biological NPC carries the intrinsic `Biological` status from spawn (spawn/npc.ts). */
function biological(id: string, pos: Combatant["pos"]): Combatant {
  return combatant(id, {
    allegiance: "npc",
    maxHp: 10,
    statuses: [{ name: BIOLOGICAL, expiry: { kind: "until_removed" } }],
    pos,
  });
}

function activate(state: ReturnType<typeof arena>, overlay: Record<string, OverlayEntry>, d20s: number[]) {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
  return resolvedOrThrow(
    resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource(d20s)), actorId: "authority", effects: { overlay } }),
  );
}

const saves = (steps: ResolvedStep[]) => steps.filter((s): s is SaveStep => s.op === "save");
const stuns = (steps: ResolvedStep[]) => steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.status === STUNNED);

describe("ms_emp_pulse — Quick action: self-Stun (cost) + Burst 1 Systems save vs non-Biological characters, 1/scene cap advisory", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as self-Stun → for_each(Burst 1, character, not Biological) → Systems save → Stunned, + the 1/scene advisory", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "add_status", status: STUNNED, until: NEXT_TURN_END, target: "self" },
            {
              op: "for_each",
              in: {
                shape: "disk",
                size: 1,
                origin: "self",
                select: "character",
                exclude_origin: true,
                where: { op: "not", pred: { op: "has_status", who: "target", status: BIOLOGICAL } },
              },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "systems",
                  actor: "target",
                  on_fail: [{ op: "add_status", status: STUNNED, until: NEXT_TURN_END, target: "target" }],
                },
              ],
            },
            { op: "advisory", message: expect.stringContaining("1/scene") },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(pulser("A", squareCell(0, 0)));
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = combatant("A", { pilotEffectIds: [ENTITY_ID], pos: squareCell(0, 0) });
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("the COST is unconditional: with nobody adjacent the activator Stuns ITSELF until the end of its next turn, and no die is drawn", () => {
    // dice: [] — an empty scripted source throws "exhausted" if any save were rolled.
    const state = arena(pulser("A", squareCell(0, 0)), combatant("far", { allegiance: "npc", pos: squareCell(5, 5) }));
    const r = activate(state, overlay, []);
    expect(r.steps).toEqual([
      { op: "status_add", target: "A", status: STUNNED, expiry: NEXT_TURN_END, appliedTurn: 0, source: "A" },
    ]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["A"]!.statuses.map((s) => s.name)).toEqual([STUNNED]);
    expect(applied.combatants["far"]!.statuses).toEqual([]);
  });

  test("Burst 1 catches every NON-Biological CHARACTER within 1 — hostile AND allied — the activator excluded; FAIL → Stunned until THEIR next turn end, PASS → nothing", () => {
    // Enumeration is id-ordered: "ally" then "foe". defaultSaveDc = A's saveTarget ?? 10; save bonus 0.
    // ally d20=15 → 15 >= 10 → pass; foe d20=4 → 4 < 10 → fail.
    const state = arena(
      pulser("A", squareCell(0, 0)),
      combatant("foe", { allegiance: "npc", pos: squareCell(1, 0) }),
      combatant("ally", { allegiance: "pc", pos: squareCell(0, 1) }),
    );
    const r = activate(state, overlay, [15, 4]);
    expect(r.steps).toEqual([
      { op: "status_add", target: "A", status: STUNNED, expiry: NEXT_TURN_END, appliedTurn: 0, source: "A" },
      { op: "save", actor: "ally", against: "systems", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 10, result: "pass" },
      { op: "save", actor: "foe", against: "systems", d20: 4, accuracy: 0, bonus: 0, total: 4, dc: 10, result: "fail" },
      { op: "status_add", target: "foe", status: STUNNED, expiry: NEXT_TURN_END, appliedTurn: 0, source: "A" },
    ]);
    // the activator never saves against its own pulse — its Stun is the unconditional cost above
    expect(saves(r.steps).map((s) => s.actor)).toEqual(["ally", "foe"]);
    // end state: A and foe Stunned, ally (passed) clean
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["A"]!.statuses.map((s) => s.name)).toEqual([STUNNED]);
    expect(applied.combatants["foe"]!.statuses.map((s) => s.name)).toEqual([STUNNED]);
    expect(applied.combatants["ally"]!.statuses).toEqual([]);
  });

  test("RECIPIENT — 'YOU become Stunned': even when a driver binds an explicit target, the cost lands on the ACTIVATOR, never on the bound target", () => {
    // resolveActivate binds `target` to self only when the intent carries none (activate.ts:141), so a
    // no-target activation cannot tell `target:"self"` from `target:"target"` apart. This is the arm
    // that can: a GM binding "foe" as the intent target. RAW's self-Stun must still hit A; foe gets
    // only the Burst 1 save (d20=2 → fail → its OWN Stun, sourced from the for_each, not the cost).
    const state = arena(pulser("A", squareCell(0, 0)), combatant("foe", { allegiance: "npc", pos: squareCell(1, 0) }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "foe" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([2])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps[0]).toEqual({ op: "status_add", target: "A", status: STUNNED, expiry: NEXT_TURN_END, appliedTurn: 0, source: "A" });
    expect(stuns(r.steps).map((s) => s.target)).toEqual(["A", "foe"]);
  });

  test("NEGATIVE — 'without the Biological tag': an adjacent BIOLOGICAL character is filtered out of the burst entirely — no save drawn, never Stunned", () => {
    // dice: [] — proves the Biological neighbour draws no Systems save at all (not "saves and passes").
    const state = arena(pulser("A", squareCell(0, 0)), biological("bio", squareCell(1, 0)));
    const r = activate(state, overlay, []);
    expect(saves(r.steps)).toEqual([]);
    expect(stuns(r.steps).map((s) => s.target)).toEqual(["A"]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["bio"]!.statuses.map((s) => s.name)).toEqual([BIOLOGICAL]);
  });

  test("NEGATIVE — outside the window: a character 2 cells away is outside Burst 1 and is never saved or Stunned, while the adjacent one still is", () => {
    // Only "near" is enumerated → one d20; "out" at distance 2 draws none. d20=3 → fail.
    const state = arena(
      pulser("A", squareCell(0, 0)),
      combatant("near", { allegiance: "npc", pos: squareCell(-1, 0) }),
      combatant("out", { allegiance: "npc", pos: squareCell(2, 0) }),
    );
    const r = activate(state, overlay, [3]);
    expect(saves(r.steps).map((s) => s.actor)).toEqual(["near"]);
    expect(stuns(r.steps).map((s) => s.target)).toEqual(["A", "near"]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["out"]!.statuses).toEqual([]);
  });

  test("the un-mechanized 1/scene-per-character cap REACHES THE GM: the advisory rides Resolved.warnings on every activation, adjacent character or not", () => {
    const alone = activate(arena(pulser("A", squareCell(0, 0))), overlay, []);
    const crowded = activate(arena(pulser("A", squareCell(0, 0)), combatant("foe", { allegiance: "npc", pos: squareCell(1, 0) })), overlay, [2]);
    for (const r of [alone, crowded]) {
      const advisory = r.warnings.filter((w) => w.includes("EMP PULSE") && w.includes("1/scene") && w.includes("per_target_scene_use_cap"));
      expect(advisory).toHaveLength(1);
    }
  });

  test("REGRESSION NET: the loader's composite->bare fallback resolves ms_emp_pulse:0 against this bare-keyed entry", () => {
    expect(gatherActions({ ownerId: "c1", entityId: `${ENTITY_ID}:0`, overlay })).toHaveLength(1);
    expect(gatherActions({ ownerId: "c1", entityId: ENTITY_ID, overlay })).toHaveLength(1);
  });
});
