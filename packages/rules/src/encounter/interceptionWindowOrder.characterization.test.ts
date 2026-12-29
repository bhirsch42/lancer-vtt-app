/**
 * **CHARACTERIZATION — each interception window's offer order today.** Kernel 1.2. Each window
 * offers its reactions one prompt at a time, so the order is the order the halts arrive in. The
 * kernel's F2a comparator orders only the trigger bus, so these windows keep their orders until
 * their stages move onto the loop: the declared and to-hit sections flip with `event-engine-to-hit`,
 * the damage and structure sections with `event-engine-damage` (agreed at kernel 6.3), each
 * ledgering its own diffs (`projects/event-engine/behaviour-changes.md`).
 *
 * Today's orders, measured:
 *   - **Declared** (`declaredReactions.ts`; flipped by `event-engine-to-hit` 4.4, the ruled order):
 *     reactions to the declaration, after the declarer's own declared clauses, per named target, by
 *     initiative, the target itself included.
 *   - **The attack outcome** (`toHitReactionRegistry.ts`; flipped by `event-engine-to-hit` 3.4, the
 *     ruled order, no longer a characterization): the target's own replacements (Hunker Down, Barrel
 *     Roll) and Valiant Aid are asked before the outcome lands; the reactions to it (Turret Attack,
 *     Ace's Acrobatics, the bystanders) after the attack's consequences, so after the damage window's
 *     Brace, in the F2a order (the target's own, then by initiative).
 *   - **Damage** (`reactionRegistry.ts`): the automatic `on: "damage"` clauses (Argonaut Shield's
 *     split) compose first with no prompt, then Brace, then the target's authored offers, then
 *     protectors (Intercede).
 *   - **Structure** (`structureIntercept.ts`): one offer, Custom Paint Job.
 *
 * Red-witnessed (2026-10-11) by: `bystanderCandidates` walking `state.order`; the to-hit pass
 * compiling hit offers before turrets; the damage window compiling protectors first. The outcome
 * section is red against the to-hit window (it asked the deployer first, before any damage).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import { SEED_OVERLAY, type LoadedOverlay, type TriggeredEffect } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, type SidecarFiles } from "./effects/sidecar";
import { AUTHORED_ACCEPT_OPTION, BRACE_OPTION, gatherReaction, REACTION_OFFERS, type ReactionContext } from "./reactionRegistry";
import { STRUCTURE_INTERCEPT_OFFERS } from "./structureIntercept";
import { TO_HIT_DECLINE_OPTION } from "./toHitReactionRegistry";
import { diceInputSource, resolve } from "./resolve";

const GM = "gm";

function unit(id: string, x: number, opts: { npc?: boolean; y?: number; base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {}): Combatant {
  return {
    id,
    kind: opts.npc ? "npc" : "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: opts.npc ? "npc" : "pc", ...opts.base },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, opts.y ?? 0),
  };
}

function arena(cs: Combatant[], activate: string): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: activate })).state;
}

/** Answer each halt with `answer` and collect who was asked, in order, until the gather settles. */
function haltSequence(run: (choices: Record<string, string>) => void, answer: (promptId: string) => string): { who: string | undefined; promptId: string }[] {
  const seen: { who: string | undefined; promptId: string }[] = [];
  const choices: Record<string, string> = {};
  for (let i = 0; i < 10; i++) {
    try {
      run(choices);
      return seen;
    } catch (e) {
      if (!(e instanceof NeedsDecisionSignal)) throw e;
      seen.push({ who: e.who, promptId: e.promptId });
      choices[e.promptId] = answer(e.promptId);
    }
  }
  throw new Error("the window never settled");
}

// ── Declared ────────────────────────────────────────────────────────────────────────────────────

describe("reactions to the declaration: by initiative, the target included (R5, BC-057)", () => {
  const GUN: WeaponProfile = { id: "mw_order_gun", name: "Order Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
  const ANYONE: TriggeredEffect = { kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, name: "Anyone", optional: true, bystander: true, effect: [] };
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, fx_sys: { id: "fx_sys", effects: [ANYONE] } };
  const sys = { equippedSystems: [{ id: "fx_sys", instanceId: "system:0", name: "fx_sys" }] };

  test("initiative T, C, B, A; offers arrive T, C, B", () => {
    let state = arena([unit("A", 0, { base: { weapons: [GUN] } }), unit("B", 3, { base: sys }), unit("C", 4, { y: 1, base: sys }), unit("T", 5, { base: sys })], "A");
    state = { ...state, order: ["T", "C", "B", "A"] };
    const intent = (choices: Record<string, string>): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, weapon: GUN.id, accuracy: 0, choices });
    const asked: string[] = [];
    const choices: Record<string, string> = {};
    for (let i = 0; i < 5; i++) {
      const r = resolve({ state, intent: intent(choices), input: diceInputSource(scriptedDiceSource([1])), effects: { overlay, interactive: true } });
      if (r.kind !== "needs_decision") break;
      asked.push(r.promptId);
      choices[r.promptId] = TO_HIT_DECLINE_OPTION;
    }
    expect(asked).toEqual(["T#T#0:T", "C#T#0:C", "B#T#0:B"]);
  });
});

// ── To-hit ──────────────────────────────────────────────────────────────────────────────────────

describe("the attack outcome: the target's own replacement first, the reactions to it after the attack's damage (R1, R4, BC-052)", () => {
  test("a hit with a turret in range and a Hunker-Down-shaped clause on the target: target, then its Brace, then the deployer", () => {
    const TURRET = "order_turret_sys";
    const HUNKER = "order_hunker_pilot";
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [TURRET]: { id: TURRET, effects: [{ kind: "triggered", on: "attack", optional: true, name: "turret_attack", match: { family: "attack", hit: true }, effect: [] }] },
      [HUNKER]: { id: HUNKER, effects: [{ kind: "triggered", on: "attack", optional: true, name: "hunker_down", match: { family: "attack", hit: true }, effect: [] }] },
    };
    const GUN: WeaponProfile = { id: "mw_order_gun", name: "Order Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
    const deployer = unit("D", 0, { base: { equippedSystems: [{ id: TURRET, instanceId: `system:${TURRET}`, name: TURRET }] } });
    const drone: Combatant = { ...unit("T", 1), kind: "object", base: { ...unit("T", 1).base, size: 0.5, speed: 0 }, objectGroupId: "D:turret_drones" };
    const target = unit("B", 10, { base: { pilotEffectIds: [HUNKER] } });
    const state = arena([deployer, drone, unit("A", 4, { base: { weapons: [GUN] } }), target], "A");
    const asked: (string | undefined)[] = [];
    const choices: Record<string, string> = {};
    for (let i = 0; i < 6; i++) {
      const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0, choices };
      const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), effects: { overlay, interactive: true } });
      if (r.kind !== "needs_decision") break;
      asked.push(r.who);
      choices[r.promptId] = r.options.some((o) => o.id === TO_HIT_DECLINE_OPTION) ? TO_HIT_DECLINE_OPTION : r.options[r.options.length - 1]!.id;
    }
    expect(asked).toEqual(["B", "B", "D"]);
  });
});

// ── Damage ──────────────────────────────────────────────────────────────────────────────────────

const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}

describe("damage window: automatic split, then Brace, then the target's authored offer, then the protector", () => {
  // Shipped Argonaut Shield, Bondmate and Intercede (t_bonded:2), plus a synthetic authored target offer.
  const overlay: LoadedOverlay = {
    ...mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(readSidecarFiles(SIDECAR_DIR))])),
    "Aegis-Like": { id: "Aegis-Like", effects: [{ kind: "triggered", on: "damage", optional: true, effect: [{ op: "add_status", status: "Absorbed", until: { kind: "until_removed" }, target: "self" }] }] },
  };
  const target = unit("B", 5, { statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "E" }, { name: "Aegis-Like", expiry: { kind: "until_removed" } }] });
  const protector = unit("D", 6, { base: { pilotEffectIds: ["t_bonded:2"] }, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }] });
  const state = arena([unit("A", 0), target, protector, unit("E", 5, { y: 1 })], "A");
  const ctx = (choices: Record<string, string>, interactive: boolean): ReactionContext => ({
    state,
    attacker: state.combatants["A"]!,
    target: state.combatants["B"]!,
    choices,
    interactive,
    ranged: true,
    dice: scriptedDiceSource([]),
    overlay,
  });
  const accept = (promptId: string) => (promptId.startsWith("brace:") ? BRACE_OPTION : AUTHORED_ACCEPT_OPTION);

  test("the prompts arrive Brace, then the target's authored offer, then the protector's Intercede", () => {
    const seen = haltSequence((choices) => gatherReaction(ctx(choices, true)), accept);
    expect(seen).toEqual([
      { who: "B", promptId: "brace:B" },
      { who: "B", promptId: "B#1:B" },
      { who: "D", promptId: "D#0:D" },
    ]);
  });

  test("all accepted: the split composes with no prompt, and the spends and steps follow offer order", () => {
    const outcome = gatherReaction(ctx({ "brace:B": BRACE_OPTION, "B#1:B": AUTHORED_ACCEPT_OPTION, "D#0:D": AUTHORED_ACCEPT_OPTION }, false));
    expect(outcome.split).toEqual({ partnerId: "E" });
    expect(outcome.resistant).toBe(true);
    expect(outcome.redirect).toEqual({ partnerId: "D" });
    expect(outcome.spendReactionBy).toEqual([
      { combatantId: "B", name: "brace" },
      { combatantId: "D", name: "intercede" },
    ]);
    expect(outcome.steps.flatMap((s) => (s.op === "status_add" ? [s.status] : []))).toEqual(["Braced", "Absorbed"]);
  });

  test("the registries behind it: Brace is the only built-in damage offer", () => {
    expect(REACTION_OFFERS.map((o) => o.id)).toEqual(["brace"]);
  });
});

// ── Structure ───────────────────────────────────────────────────────────────────────────────────

describe("structure window: one offer", () => {
  test("Custom Paint Job is the only structure intercept", () => {
    expect(STRUCTURE_INTERCEPT_OFFERS.map((o) => o.id)).toEqual(["custom_paint_job"]);
  });
});
