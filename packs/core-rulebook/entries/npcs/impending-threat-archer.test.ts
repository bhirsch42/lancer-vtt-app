/**
 * Entry tests — the interrupt window (`moveInterrupts.ts`): `npcf_impending_threat_archer` and
 * `npcf_moving_target_sniper`.
 *
 * Impending Threat, RAW: "Trigger: [rules text omitted]
 *
 * ."
 * Moving Target, RAW: "Trigger: [rules text omitted]. [rules text omitted]
 *
 * ."
 *
 * REAL tier-1 Archer and Sniper off the purchased v3 fixture; a hostile mech's `request_move`
 * through `refereeMove` with the production checkpoint consumers, and the watcher's shot through
 * `refereeIntent` (the room's path for the sibling reaction attack).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, loadedResourceKey, sideOf, squareCell, weaponInstanceKey, type Cell, type Combatant, type EncounterState, type ResolutionAbout, type ResolvedStep } from "@lancer-vtt/domain";
import {
  ANTI_MATERIEL_RIFLE_ID,
  IMPENDING_THREAT_SHOT_STATUS,
  interruptChoicePromptId,
  interruptShotPromptId,
  MOVE_CHECKPOINT_CONSUMERS,
  interruptOfferPromptId,
  narrateResolution,
  refereeIntent,
  refereeMove,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereePlan,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const IT_ID = "npcf_impending_threat_archer";
const MT_ID = "npcf_moving_target_sniper";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
// Suppress rides every Archer (a base feature): its own interrupt sits beside Impending Threat.
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [IT_ID]: loadEntry(IT_ID), [MT_ID]: loadEntry(MT_ID), npcf_suppress_archer: loadEntry("npcf_suppress_archer") };
const OFFER = (w: string) => interruptOfferPromptId(w === "archer" ? IT_ID : MT_ID, w);
const CHOICE = (w: string) => interruptChoicePromptId(w === "archer" ? IT_ID : MT_ID, w);
const SHOT = (w: string) => interruptShotPromptId(w === "archer" ? IT_ID : MT_ID, w);

function npc(classId: string, featureId: string, args: { id: string; pos: Cell; pick?: boolean }): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId)!;
  const r = spawnNpc({ combatantId: args.id, npcClass, tier: 1, compendium: new Compendium([pack]), ...(args.pick === false ? {} : { optionalFeatureIds: [featureId] }) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: args.pos };
}

const archer = (pos: Cell = squareCell(0, 0), pick = true) => npc("npcc_archer", IT_ID, { id: "archer", pos, pick });
const sniper = (pos: Cell = squareCell(0, 0)) => npc("npcc_sniper", MT_ID, { id: "sniper", pos });

function mech(id: string, pos: Cell, allegiance: "pc" | "npc" = "pc"): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { allegiance, maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

function arena(mover: string, ...cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 30 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: sideOf(s.combatants[mover]!) } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: mover })).state;
}

const move = (state: EncounterState, args: { to: Cell; choices?: Record<string, string>; mover?: string }): RefereePlan =>
  refereeMove(state, { type: "request_move", combatantId: args.mover ?? "pc", to: args.to, ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });

/** Apply a plan's entries the way the room walks them. */
function commit(state: EncounterState, plan: RefereePlan): EncounterState {
  let s = state;
  for (const e of plan.entries) s = unwrap(applyEncounter(s, e.command)).state;
  return s;
}

/** The watcher's reaction attack at the mover, through the room's referee. */
function shoot(state: EncounterState, args: { attacker: string; weapon: string; dice: number[] }): RefereePlan {
  return refereeIntent(state, { type: "request_attack", attacker: args.attacker, target: { kind: "unit", id: "pc" }, weapon: args.weapon, reaction: true, accuracy: 0 }, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
}

const weaponKey = (c: Combatant, id: string) => weaponInstanceKey(c.base.weapons!.find((w) => w.id === id)!);

describe("npcf_impending_threat_archer — the mover gives up the move or is attacked", () => {
  const start = () => arena("pc", archer(), mech("pc", squareCell(6, 0)));

  test("reachability: a real Archer picking it carries it, and verifyEntryCarrier accepts it", () => {
    const a = archer();
    expect(a.base.npcFeatureEffectIds).toContain(IT_ID);
    expect(verifyEntryCarrier({ state: arena("archer", a), combatantId: "archer", entryId: IT_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("OFFERED to the Archer before anything moves; Use asks the MOVER to give up or continue", () => {
    const state = start();
    const offer = move(state, { to: squareCell(6, 3) });
    expect(offer.needsDecision).toMatchObject({ who: "archer", promptId: OFFER("archer"), title: "Impending Threat" });
    expect(offer.entries).toEqual([]);
    const ask = move(state, { to: squareCell(6, 3), choices: { [OFFER("archer")]: "use" } });
    expect(ask.needsDecision).toMatchObject({ who: "pc", promptId: CHOICE("archer"), options: [{ id: "give_up" }, { id: "continue" }] });
    expect(ask.finalState.combatants["pc"]!.pos).toEqual(squareCell(6, 0));
  });

  test("GIVE UP: the move is rejected, the mover stays, and the Archer's reaction is spent", () => {
    const state = start();
    const plan = move(state, { to: squareCell(6, 3), choices: { [OFFER("archer")]: "use", [CHOICE("archer")]: "give_up" } });
    expect(plan.rejection?.message).toContain("gives up its move");
    const after = commit(state, plan);
    expect(after.combatants["pc"]!.pos).toEqual(squareCell(6, 0));
    expect(after.activation.reactionUses["archer"]?.[IT_ID]).toBe(1);
    expect(after.activation.reactionSlot["archer"]).toBe(0);
  });

  test("CONTINUE: the shot marker commits and the Archer is asked to shoot; its reaction attack is a granted shot (spends Impending Threat, not Overwatch); then the move goes on and the marker clears", () => {
    const state = start();
    const choices = { [OFFER("archer")]: "use", [CHOICE("archer")]: "continue" };
    const plan = move(state, { to: squareCell(6, 3), choices });
    expect(plan.needsDecision).toMatchObject({ who: "archer", promptId: SHOT("archer"), options: [{ id: "take" }, { id: "decline" }] });
    const marked = commit(state, plan);
    expect(marked.combatants["pc"]!.pos).toEqual(squareCell(6, 0));
    expect(marked.combatants["pc"]!.statuses.find((s) => s.name === IMPENDING_THREAT_SHOT_STATUS)?.source).toBe("archer");

    // The LMG at 6 spaces: outside Overwatch's Threat 1, inside Range 10 — accepted only as the granted shot.
    // A miss (d20 1), so no Brace offer holds the shot.
    const shot = shoot(marked, { attacker: "archer", weapon: weaponKey(marked.combatants["archer"]!, "npcf_light_machine_gun_archer"), dice: [1] });
    expect(shot.rejection).toBeUndefined();
    expect(shot.needsDecision).toBeUndefined();
    const afterShot = commit(marked, shot);
    expect(afterShot.activation.reactionUses["archer"]?.[IT_ID]).toBe(1);
    // The card names the reaction (npc-gaps 2.17): `about.reaction` is the feature id, `about.item` its name, and the receipt carries an IMPENDING THREAT row.
    const rider = shot.entries[0]!.broadcastRider as { resolution: { steps: ResolvedStep[]; kind?: string; about?: ResolutionAbout } };
    expect(rider.resolution.about).toMatchObject({ reaction: IT_ID, item: { name: "Impending Threat", id: IT_ID } });
    const receipt = narrateResolution({ steps: rider.resolution.steps, kind: rider.resolution.kind, about: rider.resolution.about, structured: true }).receipt;
    expect(receipt.some((r) => r.label === "IMPENDING THREAT" && r.text === "reaction")).toBe(true);
    expect(afterShot.activation.reactionUses["archer"]?.["overwatch"]).toBeUndefined();

    const done = move(afterShot, { to: squareCell(6, 3), choices: { ...choices, [SHOT("archer")]: "take" } });
    expect(done.rejection).toBeUndefined();
    expect(done.needsDecision).toBeUndefined();
    expect(done.finalState.combatants["pc"]!.pos).toEqual(squareCell(6, 3));
    expect(done.finalState.combatants["pc"]!.statuses.map((s) => s.name)).not.toContain(IMPENDING_THREAT_SHOT_STATUS);
  });

  test("without the marker the same reaction attack at 6 is an Overwatch, refused for Threat", () => {
    const state = start();
    const shot = shoot(state, { attacker: "archer", weapon: weaponKey(state.combatants["archer"]!, "npcf_light_machine_gun_archer"), dice: [20, 1] });
    expect(shot.rejection?.category).toBe("range");
  });

  test("NOT OFFERED: beyond Range 10 at the move's start, an allied mover, or the feature unpicked", () => {
    expect(move(arena("pc", archer(), mech("pc", squareCell(12, 0))), { to: squareCell(12, 3) }).needsDecision).toBeUndefined();
    expect(move(arena("ally", archer(), mech("ally", squareCell(6, 0), "npc")), { mover: "ally", to: squareCell(6, 3) }).needsDecision).toBeUndefined();
    expect(move(arena("pc", archer(squareCell(0, 0), false), mech("pc", squareCell(6, 0))), { to: squareCell(6, 3) }).needsDecision).toBeUndefined();
  });

  test("the observed-move window (after the move) does not offer an interrupt clause", () => {
    const state = start();
    const done = move(state, { to: squareCell(6, 3), choices: { [OFFER("archer")]: "decline" } });
    expect(done.needsDecision).toBeUndefined();
    expect(done.finalState.combatants["pc"]!.pos).toEqual(squareCell(6, 3));
  });
});

describe("npcf_moving_target_sniper — give up the move, or the Anti-materiel Rifle", () => {
  test("the Sniper's rifle is the frozen weapon the grant names", () => {
    expect(sniper().base.weapons!.some((w) => w.id === ANTI_MATERIEL_RIFLE_ID)).toBe(true);
  });

  test("offered at range 20, and on CONTINUE the shot is asked", () => {
    const state = arena("pc", sniper(), mech("pc", squareCell(18, 0)));
    expect(move(state, { to: squareCell(18, 3) }).needsDecision).toMatchObject({ who: "sniper", title: "Moving Target" });
    const plan = move(state, { to: squareCell(18, 3), choices: { [OFFER("sniper")]: "use", [CHOICE("sniper")]: "continue" } });
    expect(plan.needsDecision).toMatchObject({ who: "sniper", promptId: SHOT("sniper") });
  });

  test("with the rifle UNLOADED, continuing reloads it instead: the move goes on and the reaction is spent", () => {
    const s = sniper();
    const key = weaponKey(s, ANTI_MATERIEL_RIFLE_ID);
    const unloaded: Combatant = { ...s, current: { ...s.current, resources: { ...s.current.resources, [loadedResourceKey(key)]: 0 } } };
    const state = arena("pc", unloaded, mech("pc", squareCell(18, 0)));
    const plan = move(state, { to: squareCell(18, 3), choices: { [OFFER("sniper")]: "use", [CHOICE("sniper")]: "continue" } });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["pc"]!.pos).toEqual(squareCell(18, 3));
    expect(plan.finalState.combatants["sniper"]!.current.resources?.[loadedResourceKey(key)]).toBe(1);
    expect(plan.finalState.activation.reactionUses["sniper"]?.[MT_ID]).toBe(1);
  });
});
