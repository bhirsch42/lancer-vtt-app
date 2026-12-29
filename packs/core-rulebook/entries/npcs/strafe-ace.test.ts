/**
 * Entry test — `npcf_strafe_ace` (Ace, optional Trait, Quick Action, 1/round, Core p.295).
 * RAW: "[rules text omitted]
 * ."
 *
 * Mechanized as a flying `move_self_toward_target` (Speed, chosen heading, provokes reactions) then
 * a `choose_from_area` pick over the crossed-or-endpoint-adjacent characters taking a
 * `damage { tier: [3,4,6] } kinetic`. Known gap (entry module doc): a target adjacent only to the
 * middle of the path is not offered.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, squareCell, type Combatant, type ForcedMoveStep, type HpDeltaStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_strafe_ace";
const ACTION_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Ace (tier 1) off the purchased v3 fixture. Strafe is optional: it fields only via `optionalFeatureIds`. */
export function spawnRealAce(combatantId: string, opts: { pos?: Combatant["pos"]; strafe?: boolean; optional?: string[] } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const aceClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!aceClass) throw new Error("npcc_ace not found in the v3 fixture — fixture regression");
  const optionalFeatureIds = [...(opts.strafe ? [ENTITY_ID] : []), ...(opts.optional ?? [])];
  const r = spawnNpc({ combatantId, npcClass: aceClass, tier: 1, compendium, ...(optionalFeatureIds.length > 0 ? { optionalFeatureIds } : {}) });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ace: ${r.error}`);
  return opts.pos !== undefined ? { ...r.value, pos: opts.pos } : r.value;
}

describe("npcf_strafe_ace — flies Speed toward a chosen heading, then deals 3 kinetic to one character crossed or beside the landing cell", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("reachability: fielded with optionalFeatureIds, a real Ace carries Strafe (Trait, never equippedSystems) and verifyEntryCarrier ACCEPTS it; a bare spawn lacks the action", () => {
    expect(grantedAffordanceKeys(spawnRealAce("bare").base.affordances)).not.toContain(ACTION_ID);
    const ace = spawnRealAce("ace", { strafe: true });
    expect(ace.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(ace.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    expect(grantedAffordanceKeys(ace.base.affordances)).toContain(ACTION_ID);
    expect(verifyEntryCarrier({ state: arena(ace), combatantId: "ace", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("interactive activation with no answer halts on a DIRECTION prompt", () => {
    const ace = spawnRealAce("ace", { pos: squareCell(0, 0), strafe: true });
    const intent: RequestActivate = { type: "request_activate", actor: "ace", action: ACTION_ID };
    const r = resolveActivate({ state: arena(ace), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("ace");
    expect(r.answerKind).toBe("direction");
  });

  test("the Ace flies its Speed and the character beside the landing cell takes exactly 3 kinetic, with no attack roll or save", () => {
    const ace = spawnRealAce("ace", { pos: squareCell(0, 0), strafe: true });
    const speed = ace.base.speed;
    // Prisoner on foot, adjacent to the landing cell (speed, 0).
    const prisoner = combatant("prisoner", { allegiance: "pc", pos: squareCell(speed, 1), hp: 20 });
    const state = arena(ace, prisoner);
    const intent: RequestActivate = { type: "request_activate", actor: "ace", action: ACTION_ID, toward: squareCell(speed + 10, 0) };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }));

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "ace")!;
    expect(move.to).toEqual(squareCell(speed, 0));
    expect(r.steps.some((s) => s.op === "save" || s.op === "to_hit")).toBe(false);
    const hit = r.steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "prisoner")!;
    expect(hit).toBeDefined();
    expect(hit.delta).toBe(-3);
  });

  test("a character the Ace flies over (below the path, not beside the landing cell) is offered and hit; two candidates halt for the GM's pick", () => {
    const ace = spawnRealAce("ace", { pos: squareCell(0, 0), strafe: true });
    const speed = ace.base.speed;
    const below = combatant("below", { allegiance: "pc", pos: squareCell(2, 0), hp: 20 });
    const beside = combatant("beside", { allegiance: "pc", pos: squareCell(speed, 1), hp: 20 });
    const state = arena(ace, below, beside);
    const base = { type: "request_activate" as const, actor: "ace", action: ACTION_ID, toward: squareCell(speed + 10, 0) };
    const leg1 = resolveActivate({ state, intent: base, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (leg1.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${leg1.kind}`);
    expect(leg1.promptId).toBe("strafe_target");
    expect(leg1.options.map((o) => o.id).sort()).toEqual(["beside", "below"].sort());
    const r = resolvedOrThrow(
      resolveActivate({ state, intent: { ...base, choices: { strafe_target: "below" } }, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "below")?.delta).toBe(-3);
    expect(r.steps.some((s) => s.op === "hp_delta" && s.target === "beside")).toBe(false);
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const ace = spawnRealAce("ace", { pos: squareCell(0, 0), strafe: true });
    const intent: RequestActivate = { type: "request_activate", actor: "ace", action: ACTION_ID };
    expect(() => resolveActivate({ state: arena(ace), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } })).toThrow(/has no overlay action/);
  });
});
