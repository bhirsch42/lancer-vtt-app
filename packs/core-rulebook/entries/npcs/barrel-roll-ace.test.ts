/**
 * Entry test — `npcf_barrel_roll_ace` and `npcf_chaff_launchers_ace` (Ace, Core p.295).
 *
 * Barrel Roll, RAW: "[rules text omitted]: [rules text omitted]
 *
 * ." Recharge 5+. Mechanized as an optional `causesMiss`
 * hit-side offer on the attack outcome (`compileHitOffers`).
 *
 * Chaff Launchers, RAW: "[rules text omitted]
 * ." Both halves
 * live on the Barrel Roll clauses, which read the Trait by id.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  findAffordance,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ForcedMoveStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type LoadedOverlay, type NpcClassBlock, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_barrel_roll_ace";
const CHAFF_ID = "npcf_chaff_launchers_ace";
const RECORD_KEY = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** The room applies `reactionSpentBy` as sibling `spend_reaction` commands; an entry test driving `resolve()` folds them by hand. */
function applyResolved(state: EncounterState, r: Resolved): EncounterState {
  let s = unwrap(applyEncounter(state, r.command)).state;
  for (const spent of r.reactionSpentBy ?? []) {
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: "authority", combatantId: spent.combatantId, name: spent.name })).state;
  }
  return s;
}

/** A REAL Ace (tier 1) off the purchased v3 fixture, evasion/armor zeroed so a scripted d20 always hits, at (0,0). Barrel Roll is a base feature; Chaff is optional. */
function spawnRealAce(opts: { chaff?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const aceClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!aceClass) throw new Error("npcc_ace not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium: new Compendium([pack]), ...(opts.chaff ? { optionalFeatureIds: [CHAFF_ID] } : {}) });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ace: ${r.error}`);
  return { ...r.value, base: { ...r.value.base, evasion: 0, edef: 0, armor: 0 }, pos: squareCell(0, 0) };
}

/** A hostile mech with NO weapons — the unarmed-strike fallback, one d20 + one d6. */
function unarmedHostile(pos: ReturnType<typeof squareCell>): Combatant {
  return {
    id: "hostile", kind: "mech", name: "hostile",
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/** Arena with the attacker's turn open: reactions gate on `activation.turn.phase === "acting"`. */
function arena(...cs: Combatant[]): EncounterState {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: "hostile" })).state;
}

const OFFER_ID = "ace#0:ace";
const TECH_OFFER_ID = "ace#1:ace";

function attack(extra: Partial<RequestAttack> = {}): RequestAttack {
  return { type: "request_attack", attacker: "hostile", target: { kind: "unit", id: "ace" }, accuracy: 0, ...extra };
}

describe("npcf_barrel_roll_ace — a hit on the Ace becomes a miss and the Ace flies 6", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [CHAFF_ID]: loadEntry(CHAFF_ID) };
  const run = (a: { state: EncounterState; intent: RequestAttack; dice: number[]; interactive?: boolean; overlay?: LoadedOverlay }) =>
    resolve({ state: a.state, intent: a.intent, input: diceInputSource(scriptedDiceSource(a.dice)), actorId: "authority", effects: { interactive: a.interactive ?? false, overlay: a.overlay ?? overlay } });

  test("reachability: a real Ace carries Barrel Roll as a Reaction (npcFeatureEffectIds, never equippedSystems), its :0 record has Recharge 5, and verifyEntryCarrier ACCEPTS it", () => {
    const ace = spawnRealAce();
    expect(ace.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(ace.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(findAffordance(ace.base.affordances, RECORD_KEY)?.recharge).toBe(5);
    expect(verifyEntryCarrier({ state: bareArena(ace), combatantId: "ace", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
    expect(spawnRealAce({ chaff: true }).base.npcFeatureEffectIds).toContain(CHAFF_ID);
  });

  test("ACCEPT: the hit records as a miss (no damage), the Ace flies 6 spaces, the reaction is spent and the Recharge record discharges", () => {
    const ace = spawnRealAce();
    const state = arena(ace, unarmedHostile(squareCell(1, 0)));
    const intent = attack({ choices: { [OFFER_ID]: "use" }, reactionToward: squareCell(0, 20) });
    const r = resolvedOrThrow(run({ state, intent, dice: [10, 5] }));

    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("miss");
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "ace")!;
    expect(move.distance).toBe(6);
    expect(move.to).toEqual(squareCell(0, 6));

    const applied = applyResolved(state, r);
    expect(applied.combatants["ace"]!.pos).toEqual(squareCell(0, 6));
    expect(applied.combatants["ace"]!.current.hp).toBe(ace.base.maxHp);
    expect(applied.combatants["ace"]!.current.affordanceState?.[RECORD_KEY]?.discharged).toBe(true);
    expect(applied.activation.reactionSlot["ace"]).toBe(0);
    // No Chaff Launchers: no soft cover.
    expect(applied.combatants["ace"]!.statuses.map((s) => s.name)).not.toContain("Soft Cover");
  });

  test("DECLINE: the hit lands in full, no flight, no reaction spent", () => {
    const ace = spawnRealAce();
    const state = arena(ace, unarmedHostile(squareCell(1, 0)));
    const r = resolvedOrThrow(run({ state, intent: attack({ choices: { [OFFER_ID]: "decline" } }), dice: [10, 5] }));
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")!.final).toBe(5);
    const applied = applyResolved(state, r);
    expect(applied.combatants["ace"]!.pos).toEqual(squareCell(0, 0));
    expect(applied.combatants["ace"]!.current.affordanceState?.[RECORD_KEY]?.discharged).toBeUndefined();
  });

  test("interactive: an unanswered hit halts on the Ace's offer; once the record is discharged no offer is raised", () => {
    const ace = spawnRealAce();
    const state = arena(ace, unarmedHostile(squareCell(1, 0)));
    const halted = run({ state, intent: attack(), dice: [10, 5], interactive: true });
    if (halted.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${halted.kind}`);
    expect(halted.who).toBe("ace");
    expect(halted.promptId).toBe(OFFER_ID);

    const spent: Combatant = { ...ace, current: { ...ace.current, affordanceState: { [RECORD_KEY]: { discharged: true } } } };
    const r = resolvedOrThrow(run({ state: arena(spent, unarmedHostile(squareCell(1, 0))), intent: attack(), dice: [10, 5], interactive: true }));
    expect(r.steps.some((s) => s.op === "damage")).toBe(true);
  });

  test("a MISS never offers Barrel Roll", () => {
    const ace = { ...spawnRealAce(), base: { ...spawnRealAce().base, evasion: 8 } };
    const r = resolvedOrThrow(run({ state: arena(ace, unarmedHostile(squareCell(1, 0))), intent: attack(), dice: [1], interactive: true }));
    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("miss");
  });

  test("tech attacks: NOT offered without Chaff Launchers (the hit lands)", () => {
    const state = arena(spawnRealAce(), unarmedHostile(squareCell(1, 0)));
    const r = resolvedOrThrow(run({ state, intent: attack({ tech: true }), dice: [10, 5], interactive: true }));
    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("hit");
  });

  test("tech attacks WITH Chaff Launchers: offered, and accepting causes the miss", () => {
    const ace = spawnRealAce({ chaff: true });
    const state = arena(ace, unarmedHostile(squareCell(1, 0)));
    const halted = run({ state, intent: attack({ tech: true }), dice: [10, 5], interactive: true });
    if (halted.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${halted.kind}`);
    expect(halted.promptId).toBe(TECH_OFFER_ID);
    const r = resolvedOrThrow(run({ state, intent: attack({ tech: true, choices: { [TECH_OFFER_ID]: "use" }, reactionToward: squareCell(0, 20) }), dice: [10, 5] }));
    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("miss");
  });

  test("Chaff Launchers: after Barrel Roll the Ace carries Soft Cover (expiring at the end of its next turn)", () => {
    const ace = spawnRealAce({ chaff: true });
    const state = arena(ace, unarmedHostile(squareCell(1, 0)));
    const r = resolvedOrThrow(run({ state, intent: attack({ choices: { [OFFER_ID]: "use" }, reactionToward: squareCell(0, 20) }), dice: [10, 5] }));
    const applied = applyResolved(state, r);
    const cover = applied.combatants["ace"]!.statuses.find((s) => s.name === "Soft Cover");
    expect(cover).toBeDefined();
    expect(cover!.expiry).toMatchObject({ kind: "turn", edge: "end" });
  });

  test("control: without the entry in the overlay, the same hit is never offered and lands", () => {
    const state = arena(spawnRealAce(), unarmedHostile(squareCell(1, 0)));
    const r = resolvedOrThrow(run({ state, intent: attack({ choices: { [OFFER_ID]: "use" } }), dice: [10, 5], overlay: SEED_OVERLAY }));
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")!.final).toBe(5);
  });
});
