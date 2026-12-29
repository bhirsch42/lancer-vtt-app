/**
 * **The ordering rule** (`decisions/0212` item 2, F2a; kernel 6.3, replacing the 1.1
 * characterization). Within one event, the trigger bus orders listeners:
 *   1. the event subject's own first; at a turn edge (`start_turn`/`end_turn`) the other
 *      characters' first instead (Core p.68, "effects caused by other characters always resolve
 *      first during a character's turn");
 *   2. everyone else by initiative (`state.order`; an absent combatant last);
 *   3. `priority`, higher first;
 *   4. gather vector: weapon/tag → pilot → status → system; then the site's own gather order.
 * Round edges have no subject: their carriers fire one by one in initiative order.
 *
 * The 1.1 characterization pinned what this replaced (initiative first, the site's own gather
 * order, round edges in insertion order); the diffs are BC-034..BC-036.
 *
 * Red-witnessed (2026-10-11) by: the subject group dropped from the key; the turn-edge exemption
 * dropped; the vector rank dropped; `refereeCommand`'s round carriers back to `Object.keys`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { diceInputSource, resolve, resolveLifecycleTrigger, type Resolved } from "./resolve";
import { fireTrigger, SEED_OVERLAY, staticHandlers, type Handler, type LoadedOverlay, type OverlayEntry, type TriggeredEffect } from "./effects";
import { refereeCommand } from "./referee/refereeCommand";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** The marker statuses the steps land, in step order: each clause adds one status named for itself. */
const markers = (steps: readonly ResolvedStep[]): string[] => steps.flatMap((s) => (s.op === "status_add" ? [s.status] : []));

/** A clause that marks its carrier with `label` (the status name is the witness of who fired, in what order). */
function clause(on: TriggeredEffect["on"], label: string, extra: Partial<TriggeredEffect> = {}): TriggeredEffect {
  return { kind: "triggered", on, effect: [{ op: "add_status", status: label, target: "self" }], ...extra } as TriggeredEffect;
}

const entry = (id: string, ...effects: TriggeredEffect[]): OverlayEntry => ({ id, effects });

// ── 1. The comparator, fed directly ───────────────────────────────────────────────────────────

describe("the F2a comparator", () => {
  const fire = (state: EncounterState, args: { family?: "start_turn" | "start_round"; subject?: string; handlers: Handler[] }) => {
    const family = args.family ?? "start_round";
    return markers(fireTrigger(family, staticHandlers(args.handlers), { state, dice: scriptedDiceSource([]), event: { family }, ...(args.subject !== undefined ? { primaryTarget: args.subject } : {}) }).steps);
  };
  const h = (source: string, label: string, opts: { priority?: number; vector?: Handler["vector"]; on?: "start_turn" | "start_round" } = {}): Handler => ({
    source,
    ...(opts.vector !== undefined ? { vector: opts.vector } : {}),
    effect: clause(opts.on ?? "start_round", label, opts.priority !== undefined ? { priority: opts.priority } : {}),
  });

  test("the subject's own listeners first, even behind everyone in initiative", () => {
    const s = { ...arena(mech("A"), mech("B")), order: ["A", "B"] };
    expect(fire(s, { subject: "B", handlers: [h("A", "A"), h("B", "B")] })).toEqual(["B", "A"]);
  });

  test("at a turn edge the other characters' listeners come first, the turn-taker's last (Core p.68)", () => {
    const s = { ...arena(mech("A"), mech("B")), order: ["B", "A"] };
    expect(fire(s, { family: "start_turn", subject: "B", handlers: [h("B", "B", { on: "start_turn" }), h("A", "A", { on: "start_turn" })] })).toEqual(["A", "B"]);
  });

  test("everyone else by initiative, and initiative beats priority", () => {
    const s = { ...arena(mech("A"), mech("B"), mech("C")), order: ["C", "A", "B"] };
    expect(fire(s, { subject: "A", handlers: [h("B", "B-p9", { priority: 9 }), h("C", "C"), h("A", "A")] })).toEqual(["A", "C", "B-p9"]);
  });

  test("within one carrier: priority, then weapon → pilot → status → system, then gather order", () => {
    const s = { ...arena(mech("A")), order: ["A"] };
    const handlers = [h("A", "system", { vector: "system" }), h("A", "status", { vector: "status" }), h("A", "pilot", { vector: "pilot" }), h("A", "weapon", { vector: "weapon" }), h("A", "status-p1", { vector: "status", priority: 1 })];
    expect(fire(s, { subject: "A", handlers })).toEqual(["status-p1", "weapon", "pilot", "status", "system"]);
  });

  test("a source missing from state.order sorts after every ordered one, whatever its priority", () => {
    const s = { ...arena(mech("A"), mech("Z")), order: ["A"] };
    expect(fire(s, { handlers: [h("Z", "Z-p9", { priority: 9 }), h("A", "A-p0")] })).toEqual(["A-p0", "Z-p9"]);
  });
});

// ── 2. The resolved miss: the subject is the target ───────────────────────────────────────────

describe("the resolved miss: the target's listeners first, then the attacker's", () => {
  const WEAPON: WeaponProfile = { id: "mw_order_miss", name: "Order Miss Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  const MISS = { family: "attack" as const, hit: false };
  const missClause = (label: string, extra: Partial<TriggeredEffect> = {}) => clause("attack", label, { match: MISS, ...extra });

  /** One clause per vector each side can carry at the miss; `bSysPriority` lifts the target's system clause. */
  function scene(order: string[], bSysPriority?: number) {
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      atk_pilot: entry("atk_pilot", missClause("A-pilot")),
      atk_sys: entry("atk_sys", missClause("A-system")),
      "Tgt Status": entry("Tgt Status", missClause("B-status")),
      tgt_pilot: entry("tgt_pilot", missClause("B-pilot")),
      tgt_sys: entry("tgt_sys", missClause("B-system", bSysPriority !== undefined ? { priority: bSysPriority } : {})),
    };
    const a = mech("A", { weapons: [WEAPON], pilotEffectIds: ["atk_pilot"], equippedSystems: [{ id: "atk_sys", instanceId: "system:atk", name: "atk_sys" }] });
    const b = mech("B", { evasion: 100, pilotEffectIds: ["tgt_pilot"], equippedSystems: [{ id: "tgt_sys", instanceId: "system:tgt", name: "tgt_sys" }] }, [{ name: "Tgt Status", expiry: { kind: "until_removed" } }]);
    const state = { ...arena(a, b), order };
    const r = resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return markers(r.steps);
  }

  test("whatever the initiative, each side pilot → status → system", () => {
    expect(scene(["A", "B"])).toEqual(["B-pilot", "B-status", "B-system", "A-pilot", "A-system"]);
    expect(scene(["B", "A"])).toEqual(["B-pilot", "B-status", "B-system", "A-pilot", "A-system"]);
    expect(scene([])).toEqual(["B-pilot", "B-status", "B-system", "A-pilot", "A-system"]);
  });

  test("priority reorders within a side, never across sides", () => {
    expect(scene(["A", "B"], 5)).toEqual(["B-system", "B-pilot", "B-status", "A-pilot", "A-system"]);
  });
});

// ── 3. Round edges: carrier by carrier, by initiative ─────────────────────────────────────────

describe("round edges fire each carrier's clauses in initiative order", () => {
  const overlay: LoadedOverlay = {
    ...SEED_OVERLAY,
    first_added: entry("first_added", clause("end_round", "first-added:end"), clause("start_round", "first-added:start")),
    second_added: entry("second_added", clause("end_round", "second-added:end"), clause("start_round", "second-added:start")),
  };

  test("refereeCommand's end_round: round_end for every carrier, then round_start for every carrier, each by initiative", () => {
    // Inserted F then S; initiative puts S first.
    const f = mech("F", { pilotEffectIds: ["first_added"] });
    const sMech = mech("S", { pilotEffectIds: ["second_added"] });
    let state = arena(f, sMech);
    state = { ...state, order: ["S", "F"] };
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: GM, combatantId: "S" })).state;
    state = unwrap(applyEncounter(state, { type: "end_turn", actorId: GM, combatantId: "S" })).state;
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: GM, combatantId: "F" })).state;
    state = unwrap(applyEncounter(state, { type: "end_turn", actorId: GM, combatantId: "F" })).state;
    const plan = refereeCommand(state, { type: "end_round", actorId: GM }, { actorId: GM, dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    expect(markers(steps)).toEqual(["second-added:end", "first-added:end", "second-added:start", "first-added:start"]);
  });

  test("resolveLifecycleTrigger still fires in the carriers argument's order; refereeCommand is what sorts them", () => {
    const state = { ...arena(mech("F", { pilotEffectIds: ["first_added"] }), mech("S", { pilotEffectIds: ["second_added"] })), order: ["F", "S"] };
    const r = resolveLifecycleTrigger({ state, point: "round_end", carriers: ["S", "F"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(markers((r as Resolved).steps)).toEqual(["second-added:end", "first-added:end"]);
  });
});

// ── 4. One carrier's vectors at a lifecycle point ──────────────────────────────────────────────

describe("one carrier's vectors at a lifecycle point: pilot → status → system", () => {
  test("turn start: pilot, then status, then system, though the site gathers status first", () => {
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      "Own Status": entry("Own Status", clause("start_turn", "status")),
      own_pilot: entry("own_pilot", clause("start_turn", "pilot")),
      own_sys: entry("own_sys", clause("start_turn", "system")),
    };
    const c = mech("A", { pilotEffectIds: ["own_pilot"], equippedSystems: [{ id: "own_sys", instanceId: "system:own", name: "own_sys" }] }, [{ name: "Own Status", expiry: { kind: "until_removed" } }]);
    const r = resolveLifecycleTrigger({ state: arena(c), point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(markers((r as Resolved).steps)).toEqual(["pilot", "status", "system"]);
  });
});
