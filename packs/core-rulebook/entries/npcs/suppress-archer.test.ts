/**
 * Entry test — `npcf_suppress_archer` (Archer, base Trait, Quick Action, Reaction). RAW: "[rules text omitted]
 *
 * ; …" Moving Target:
 * "Your Suppress target starts to move. Interrupt with a single weapon's attack."
 *
 * A REAL tier-1 Archer off the purchased v3 fixture (Suppress is a base feature). The Quick Action
 * drives `resolveActivate`; Moving Target drives the marked mech's `request_move` through
 * `refereeMove` and the Archer's shot through `refereeIntent`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, sideOf, squareCell, weaponInstanceKey, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  interruptShotPromptId,
  MOVE_CHECKPOINT_CONSUMERS,
  interruptOfferPromptId,
  refereeIntent,
  refereeMove,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  SUPPRESSED_STATUS,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereePlan,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ID = "npcf_suppress_archer";
const ACTION = `${ID}#Suppress`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([pack]);
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ID]: loadEntry(ID) };

function archer(): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_archer")!;
  const r = spawnNpc({ combatantId: "archer", npcClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

function mech(pos: Cell): Combatant {
  return {
    id: "pc",
    kind: "mech",
    name: "pc",
    pos,
    base: { allegiance: "pc", maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

function arena(actor: string, ...cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 30 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: sideOf(s.combatants[actor]!) } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: actor })).state;
}

function commit(state: EncounterState, plan: RefereePlan): EncounterState {
  let s = state;
  for (const e of plan.entries) s = unwrap(applyEncounter(s, e.command)).state;
  return s;
}

const suppress = (state: EncounterState) =>
  resolvedOrThrow(resolveActivate({ state, intent: { type: "request_activate", actor: "archer", action: ACTION, target: "pc" }, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));

/** The PC marked by a real Suppress, on the PC's own turn. */
function suppressed(at: Cell = squareCell(6, 0)): EncounterState {
  const cast = arena("archer", archer(), mech(at));
  const marked = unwrap(applyEncounter(cast, suppress(cast).command)).state;
  return arena("pc", marked.combatants["archer"]!, marked.combatants["pc"]!);
}

const move = (state: EncounterState, args: { to: Cell; choices?: Record<string, string> }): RefereePlan =>
  refereeMove(state, { type: "request_move", combatantId: "pc", to: args.to, ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });

describe("npcf_suppress_archer — the Quick Action", () => {
  test("the menu offers Suppress as its own action, and leaves out the compendium's Moving Target reaction row", () => {
    const rows = enumerateActions({ combatant: archer(), compendium, overlay: OVERLAY }).map((r) => r.id).filter((id) => id.startsWith(ID));
    expect(rows).toEqual([ACTION]);
  });

  test("within line of sight and Range 10 the target is Impaired and Suppressed by the Archer", () => {
    const state = arena("archer", archer(), mech(squareCell(6, 0)));
    const r = suppress(state);
    const after = unwrap(applyEncounter(state, r.command)).state;
    const names = after.combatants["pc"]!.statuses.filter((s) => s.source === "archer").map((s) => s.name);
    expect(names).toContain(SUPPRESSED_STATUS);
    expect(names).toContain("Impaired");
  });

  test("beyond Range 10 nothing lands, and the GM is told why", () => {
    const state = arena("archer", archer(), mech(squareCell(12, 0)));
    const r = suppress(state);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expect(r.warnings.join(" ")).toContain("Range 10");
  });
});

describe("npcf_suppress_archer — Moving Target: the Suppress target starts to move", () => {
  test("OFFERED before the move; Use asks the Archer's shot straight away (the mover has no choice)", () => {
    const state = suppressed();
    const offer = move(state, { to: squareCell(6, 3) });
    expect(offer.needsDecision).toMatchObject({ who: "archer", promptId: interruptOfferPromptId(ID, "archer"), title: "Moving Target" });
    const shot = move(state, { to: squareCell(6, 3), choices: { [interruptOfferPromptId(ID, "archer")]: "use" } });
    expect(shot.needsDecision).toMatchObject({ who: "archer", promptId: interruptShotPromptId(ID, "archer") });
  });

  test("the shot is granted (spends Suppress's reaction), and once taken the move lands and Suppress ends", () => {
    const state = suppressed();
    const choices = { [interruptOfferPromptId(ID, "archer")]: "use" };
    const marked = commit(state, move(state, { to: squareCell(6, 3), choices }));
    const lmg = weaponInstanceKey(marked.combatants["archer"]!.base.weapons!.find((w) => w.id === "npcf_light_machine_gun_archer")!);
    const shot = refereeIntent(marked, { type: "request_attack", attacker: "archer", target: { kind: "unit", id: "pc" }, weapon: lmg, reaction: true, accuracy: 0 }, { actorId: "gm", dice: scriptedDiceSource([1]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });
    expect(shot.rejection).toBeUndefined();
    const afterShot = commit(marked, shot);
    expect(afterShot.activation.reactionUses["archer"]?.[ID]).toBe(1);
    const done = move(afterShot, { to: squareCell(6, 3), choices: { ...choices, [interruptShotPromptId(ID, "archer")]: "take" } });
    expect(done.needsDecision).toBeUndefined();
    expect(done.finalState.combatants["pc"]!.pos).toEqual(squareCell(6, 3));
    expect(done.finalState.combatants["pc"]!.statuses.filter((s) => s.source === "archer").map((s) => s.name)).toEqual([]);
  });

  test("NOT OFFERED: a character the Archer has not suppressed moves", () => {
    expect(move(arena("pc", archer(), mech(squareCell(6, 0))), { to: squareCell(6, 3) }).needsDecision).toBeUndefined();
  });
});
