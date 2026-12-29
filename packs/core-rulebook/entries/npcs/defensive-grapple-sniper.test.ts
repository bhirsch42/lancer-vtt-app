/**
 * Entry test — `npcf_defensive_grapple_sniper` (Sniper, optional System, Recharge 4+). RAW:
 * "Defensive Grapple (Quick): [rules text omitted]
 * ." "Relocation (Reaction, 1/round). Trigger: An enemy character in line of
 * sight moves. You use Defensive Grapple."
 *
 * A REAL tier-1 Sniper off the purchased v3 fixture. The Quick action drives `resolveActivate`
 * (Strafe's flight); Relocation drives a hostile mech's `request_move` through `refereeMove`, then
 * the Sniper's own reaction move.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, sideOf, squareCell, type Cell, type Combatant, type EncounterState, type ForcedMoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  MOVE_CHECKPOINT_CONSUMERS,
  moveCheckpointPromptId,
  moveSpacesPromptId,
  OVERWATCH_CHECKPOINT_ID,
  REACTION_GRAPPLE_STATUS,
  refereeMove,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereePlan,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_defensive_grapple_sniper";
const RECORD = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([pack]);
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

function sniper(pick = true): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper")!;
  const r = spawnNpc({ combatantId: "sniper", npcClass, tier: 1, compendium, ...(pick ? { optionalFeatureIds: [ENTITY_ID] } : {}) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

const RIFLE: WeaponProfile = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };

function pc(weapons: WeaponProfile[] = []): Combatant {
  return {
    id: "pc",
    kind: "mech",
    name: "pc",
    pos: squareCell(5, 0),
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(actor: string, ...cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: sideOf(s.combatants[actor]!) } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: actor })).state;
}

const move = (state: EncounterState, args: { mover?: string; to: Cell; choices?: Record<string, string> }): RefereePlan =>
  refereeMove(state, { type: "request_move", combatantId: args.mover ?? "pc", to: args.to, ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });

/** The Sniper's reaction move, its landing answered. */
const grapple = (state: EncounterState, landing: string, more: Record<string, string> = {}) =>
  move(state, { mover: "sniper", to: state.combatants["sniper"]!.pos!, choices: { [moveSpacesPromptId("sniper")]: landing, ...more } });

describe("npcf_defensive_grapple_sniper — the Quick action", () => {
  test("reachability: a real Sniper carries it; the Quick action is a row, Relocation is answered as a prompt (no row)", () => {
    const s = sniper();
    expect(verifyEntryCarrier({ state: arena("sniper", s), combatantId: "sniper", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
    const rows = enumerateActions({ combatant: s, compendium, overlay: OVERLAY }).map((r) => r.id).filter((id) => id.startsWith(`${ENTITY_ID}:`));
    expect(rows).toEqual([RECORD]);
  });

  test("flies 5 spaces toward the chosen point, over a character in the way", () => {
    const blocker: Combatant = { ...pc(), id: "blocker", pos: squareCell(2, 0) };
    const state = arena("sniper", sniper(), blocker);
    const intent: RequestActivate = { type: "request_activate", actor: "sniper", action: RECORD, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY, interactive: true } }));
    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move" && s.target === "sniper")!.to).toEqual(squareCell(5, 0));
  });
});

describe("npcf_defensive_grapple_sniper — Relocation: an enemy in sight moves, the Sniper grapples", () => {
  const start = () => arena("pc", sniper(), pc());
  const offerOf = (state: EncounterState, to: Cell = squareCell(5, 3)) => move(state, { to }).needsDecision;

  test("OFFERED while charged; Use discharges the system, spends the reaction, commits the move and asks the landing (any free space within 5)", () => {
    const state = start();
    const offer = offerOf(state);
    expect(offer).toMatchObject({ who: "sniper", title: "Relocation" });
    const plan = move(state, { to: squareCell(5, 3), choices: { [offer!.promptId]: "use" } });
    const after = plan.finalState;
    expect(after.combatants["pc"]!.pos).toEqual(squareCell(5, 3));
    expect(after.combatants["sniper"]!.current.affordanceState?.[RECORD]?.discharged).toBe(true);
    expect(after.activation.reactionSlot["sniper"]).toBe(0);
    expect(after.combatants["sniper"]!.statuses.map((s) => s.name)).toContain(REACTION_GRAPPLE_STATUS);
    expect(plan.needsDecision).toMatchObject({ who: "sniper", title: "Defensive Grapple", answerKind: "cell", intent: { type: "request_move", combatantId: "sniper" } });
    const ids = plan.needsDecision!.options!.map((o) => o.id);
    expect(ids).toContain("0,5");
    expect(ids).not.toContain("0,6");
  });

  test("the answered landing moves the Sniper there and the marker comes off", () => {
    const state = start();
    const after = move(state, { to: squareCell(5, 3), choices: { [offerOf(state)!.promptId]: "use" } }).finalState;
    const plan = grapple(after, "0,5");
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["sniper"]!.pos).toEqual(squareCell(0, 5));
    expect(plan.finalState.combatants["sniper"]!.statuses.map((s) => s.name)).not.toContain(REACTION_GRAPPLE_STATUS);
  });

  test("RECHARGE: with the system discharged, Relocation is not offered", () => {
    const s = sniper();
    const discharged: Combatant = { ...s, current: { ...s.current, affordanceState: { [RECORD]: { discharged: true } } } };
    expect(offerOf(arena("pc", discharged, pc()))).toBeUndefined();
  });

  test("the grapple provokes reactions: a PC whose Threat covers the Sniper's start is offered Overwatch", () => {
    const state = arena("pc", sniper(), pc([RIFLE]));
    const offer = offerOf(state, squareCell(1, 0));
    const after = move(state, { to: squareCell(1, 0), choices: { [offer!.promptId]: "use" } }).finalState;
    expect(grapple(after, "0,5").needsDecision).toMatchObject({ who: "pc", promptId: moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "pc") });
  });

  test("control: unpicked, never offered", () => {
    expect(offerOf(arena("pc", sniper(false), pc()))).toBeUndefined();
  });
});
