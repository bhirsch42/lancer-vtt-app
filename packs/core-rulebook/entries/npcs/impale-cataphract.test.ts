/**
 * Entry test — `npcf_impale_cataphract` (Cataphract, System, Recharge 6+, Full Action, Core p.297).
 *
 * See the entry module's doc comment for the full authoring writeup — including
 * `npc-features-fielded-roster` 15.2's re-author onto the schema 15.1 built (`choose_from_area`,
 * `place_adjacent`, `AreaSelector.passed_through`) and the deliberate SECOND `add_status` (RAW's
 * mutual Grapple bind, Core p.69).
 *
 * RAW: "[rules text omitted]
 *
 *
 * ." Mechanized as `move_self_toward_target {dist:8, toward:"chosen"}` →
 * `choose_from_area {in: {origin:"site" (the resolved endpoint), select:"character", size:1,
 * passed_through:true}}` (BOTH RAW halves — the endpoint disk AND the passed-through sweep) →
 * `force_save {stat:"hull", accuracy:-1}` → on fail two `add_status Grappled` (victim AND
 * Cataphract — the mutual bind) + `place_adjacent` (the real, automated pull).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { findAffordance, grantedAffordanceKeys, squareCell, type Combatant, type ForcedMoveStep, type SaveStep, type StatusAddStep } from "@lancer-vtt/domain";
import { applyEncounter } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_impale_cataphract";
const ACTION_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Cataphract (tier 1) off the purchased v3 fixture, at `pos`. Impale is a BASE feature — no optionalFeatureIds needed. */
function spawnRealCataphract(combatantId: string, pos?: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return pos !== undefined ? { ...r.value, pos } : r.value;
}

describe("npcf_impale_cataphract — moves up to 8, picks a passed-through/ended-adjacent character, force-saves (Hull, +1 Difficulty), Grapples BOTH sides and pulls on a fail", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the authored Full action", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            { op: "move_self_toward_target", dist: 8, toward: "chosen", upTo: true, provokesReactions: true },
            {
              op: "choose_from_area",
              prompt: "impale_target",
              in: { shape: "disk", size: 1, origin: "site", select: "character", passed_through: true },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "hull",
                  actor: "target",
                  cause: "impale",
                  accuracy: -1,
                  on_fail: [
                    { op: "add_status", status: "Grappled", target: "target", partner: "self", until: { kind: "until_removed" } },
                    { op: "add_status", status: "Grappled", target: "self", partner: "target", until: { kind: "until_removed" } },
                    { op: "place_adjacent", target: "target", to: "self" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability: a real Cataphract carries Impale in equippedSystems (System — Q1 pin 1, never npcFeatureEffectIds) with no optionalFeatureIds needed, and verifyEntryCarrier ACCEPTS it", () => {
    const boss = spawnRealCataphract("boss");
    expect(boss.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(boss.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(grantedAffordanceKeys(boss.base.affordances)).toContain(ACTION_ID);
    expect(findAffordance(boss.base.affordances, ACTION_ID)?.recharge).toBe(6);
    const state = arena(boss);
    const verdict = verifyEntryCarrier({ state, combatantId: "boss", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("interactive activation with no answer halts on a DIRECTION prompt naming the mover", () => {
    const boss = spawnRealCataphract("boss", squareCell(0, 0));
    const state = arena(boss);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("boss");
    expect(r.answerKind).toBe("direction");
  });

  test("ONE candidate auto-resolves the pick (no prompt): a FAILED Hull save (d20=5, difficulty d6=6 -> total -1 < DC 12) Grapples BOTH sides; the pull is a no-op since the victim is ALREADY adjacent to the endpoint", () => {
    const boss = spawnRealCataphract("boss", squareCell(0, 0));
    // Adjacent to the endpoint (8,0) — Chebyshev distance 1 — the ONLY candidate in the area.
    // `select:"character"` (RAW: "a character") reads either side — no allegiance gate.
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(9, 0) });
    const state = arena(boss, foe);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, toward: squareCell(8, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([5, 6])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "boss")!;
    expect(move.to).toEqual(squareCell(8, 0));
    expect(move.distance).toBe(8);

    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    // `dc` is the ACTIVATING actor's own `saveTarget` (`ctx.defaultSaveDc`, `resolveActivate`'s
    // own doc: "the activating actor is the one forcing any save the action contains") — the
    // Cataphract's real tier-1 `saveTarget` is 12, not the bare-fallback 10.
    expect(save).toMatchObject({ actor: "foe", against: "hull", d20: 5, accuracy: -6, bonus: 0, total: -1, result: "fail" });

    // BOTH sides are Grappled — 15.2's deliberate second `add_status` (RAW Core p.69's mutual
    // bind: the shipped Phase-6.2 clause grappled the victim only, which silently disabled the
    // grapple's drag/no-Boost/no-reaction machinery for the Cataphract's own side).
    const victimGrapple = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.target === "foe" && s.status === "Grappled");
    expect(victimGrapple).toMatchObject({ op: "status_add", target: "foe", status: "Grappled", partner: "boss", expiry: { kind: "until_removed" } });
    const casterGrapple = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.target === "boss" && s.status === "Grappled");
    expect(casterGrapple).toMatchObject({ op: "status_add", target: "boss", status: "Grappled", partner: "foe", expiry: { kind: "until_removed" } });

    // The pull is claimed (`place_adjacent`) but a no-op here: `foe` is ALREADY footprint-adjacent
    // to the Cataphract's landing cell (8,0), so "already adjacent — stays put" emits no step.
    expect(r.steps.some((s) => s.op === "forced_move" && s.target === "foe")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["foe"]!.pos).toEqual(squareCell(9, 0));

    // The single-candidate pick auto-resolves with no prompt, but still records a "the only
    // candidate" warning.
    expect(r.warnings.some((w) => w.includes("pick: foe") || w.includes("pick: Foe"))).toBe(true);

    expect(applied.combatants["boss"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });
  });

  test("TWO candidates: the GM picks the passed-through one over the round trip (--toward, then the impale_target pick, then the place_adjacent TIE), the pull actually lands", () => {
    // `Trampling` (the marker Trample's own turn-start clause grants — `TRAMPLING_STATUS`,
    // `movement.ts`) is what lets the mover clear an occupied CHARACTER cell (tier 1a) rather
    // than stopping short of it; a bare `spawnNpc` carries no statuses (the marker is granted by
    // a turn-start lifecycle trigger this direct `resolveActivate` call never fires), so it's
    // hand-added here to reach the full 8-space travel through Grunt's occupied (4,0).
    const bossSpawn = spawnRealCataphract("boss", squareCell(0, 0));
    const boss: Combatant = { ...bossSpawn, statuses: [{ name: "Trampling", expiry: { kind: "until_removed" }, source: "boss" }] };
    // Adjacent to the (8,0) endpoint — a real candidate, left un-picked.
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(9, 0) });
    // ON the (0,0)->(8,0) straight-line path, NOT adjacent to either end — reachable only via
    // `passed_through:true`. Picking it forces a REAL pull: the two nearest free landings to
    // (4,0) among the cells adjacent to (8,0) are (7,0) and (7,1), both Chebyshev-3 — a tie.
    const grunt = combatant("grunt", { allegiance: "pc", pos: squareCell(4, 0) });
    const state = arena(boss, foe, grunt);
    const baseIntent = { type: "request_activate" as const, actor: "boss", action: ACTION_ID, toward: squareCell(8, 0) };
    // A single SHARED dice source across all three round-trip attempts: a `needs_decision` halt
    // re-runs the WHOLE clause from the top on the next submission (iterate-pure, no held server
    // state — `NeedsDecision`'s own doc), so the Hull save's [d20, difficulty d6] draws ONCE to
    // reach (and halt on) the placement tie, then AGAIN when the fully-answered submission re-runs
    // the same clause to completion. Two attempts that reach the save = four values, not two.
    const dice = diceInputSource(scriptedDiceSource([5, 6, 5, 6]));

    // Leg 1: `toward` only — halts on the "impale_target" combatant pick, naming both candidates.
    const leg1 = resolveActivate({ state, intent: baseIntent, input: dice, actorId: "authority", effects: { overlay, interactive: true } });
    if (leg1.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${leg1.kind}`);
    expect(leg1.who).toBe("boss");
    expect(leg1.promptId).toBe("impale_target");
    expect(leg1.answerKind).toBe("combatant");
    expect(leg1.options.map((o) => o.id).sort()).toEqual(["foe", "grunt"]);

    // Leg 2: the pick answered — resolves through to the force_save (FAIL, scripted) and the
    // mutual Grapple, then halts on the placement TIE between (7,0) and (7,1).
    const leg2Intent: RequestActivate = { ...baseIntent, choices: { impale_target: "grunt" } };
    const leg2 = resolveActivate({ state, intent: leg2Intent, input: dice, actorId: "authority", effects: { overlay, interactive: true } });
    if (leg2.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${leg2.kind}`);
    expect(leg2.who).toBe("boss");
    expect(leg2.promptId).toBe("place_adjacent:grunt");
    expect(leg2.answerKind).toBe("cell");
    expect(leg2.options.map((o) => o.id).sort()).toEqual(["7,0", "7,1"]);

    // Leg 3: the tie answered — the WHOLE clause re-runs and resolves fully.
    const leg3Intent: RequestActivate = { ...baseIntent, choices: { impale_target: "grunt", "place_adjacent:grunt": "7,0" } };
    const r = resolvedOrThrow(resolveActivate({ state, intent: leg3Intent, input: dice, actorId: "authority", effects: { overlay, interactive: true } }));

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "boss")!;
    expect(move.to).toEqual(squareCell(8, 0));

    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    expect(save).toMatchObject({ actor: "grunt", against: "hull", result: "fail" });

    const victimGrapple = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.target === "grunt" && s.status === "Grappled");
    expect(victimGrapple).toMatchObject({ target: "grunt", status: "Grappled", partner: "boss" });
    const casterGrapple = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.target === "boss" && s.status === "Grappled");
    expect(casterGrapple).toMatchObject({ target: "boss", status: "Grappled", partner: "grunt" });

    // The pull LANDS this time — grunt was not already adjacent, so `place_adjacent` emits a
    // real `forced_move` to the chosen tie cell (7,0).
    const pull = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "grunt")!;
    expect(pull.to).toEqual(squareCell(7, 0));

    // `foe`, the un-picked candidate, carries no Grapple and was never moved.
    expect(r.steps.some((s) => (s.op === "status_add" || s.op === "forced_move") && s.target === "foe")).toBe(false);

    expect(r.warnings.some((w) => w.startsWith("pick: grunt") || w.startsWith("pick: Grunt"))).toBe(true);
  });

  test("a PASSED Hull save (d20=15, difficulty d6=1 -> total 14 >= DC 10): no Grapple, no pull", () => {
    const boss = spawnRealCataphract("boss", squareCell(0, 0));
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(9, 0) });
    const state = arena(boss, foe);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, toward: squareCell(8, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([15, 1])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    expect(save).toMatchObject({ actor: "foe", result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Grappled")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move" && s.target === "foe")).toBe(false);
  });

  test("control: no character is within 1 of the endpoint or on the path — the save never fires (an honest no-op, no dice drawn for it)", () => {
    const boss = spawnRealCataphract("boss", squareCell(0, 0));
    const far = combatant("far", { allegiance: "pc", pos: squareCell(20, 20) });
    const state = arena(boss, { ...far, id: "far" });
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, toward: squareCell(8, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move" && s.target === "boss")).toBe(true);
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const boss = spawnRealCataphract("boss", squareCell(0, 0));
    const state = arena(boss);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
