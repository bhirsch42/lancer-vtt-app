/**
 * Engage COMP/CON resolution tests — {@link engageCompConSteps}/{@link checkEngageCompConLegality}
 * turn the protocol into a grounded step list + its legality wall. These cover the engine claims:
 *   - reachable ONLY with an equipped SYSTEM carrying BOTH `tg_ai` AND `tg_no_cascade` — the
 *     cascade-immunity fact, gated off the real `ms_comp_con_class_assistant_unit` shape (via
 *     `equippedSystems`, never a `pilotEffectIds` injection — carrier-reachability discipline,
 *     mirroring `tables.test.ts`'s cascade fixtures) — `tg_ai` alone is NOT sufficient (a
 *     technophile-style custom NHP must NOT be Engage-reachable);
 *   - idempotent — an already-Engaged actor is rejected (no re-charge), and its own step
 *     builder yields zero steps (belt-and-braces);
 *   - priced as a protocol (0 action points, proven in `economy.test.ts`);
 *   - the landed `"COMP/CON Engaged"` status carries no clause of its own (a real attack
 *     resolution is bit-identical with/without the marker), and while it stands the carrier's
 *     talents and core bonuses gather nothing (Core p.106) while its frame traits still do;
 *   - undo round-trips through `invertSteps` (the marker disappears, byte-exact);
 *   - a comp/con carrier (tg_ai + tg_no_cascade, the real shipped shape per
 *     `ms_comp_con_class_assistant_unit`'s sidecar entry) re-proves the cascade immunity
 *     here — cross-checked, not re-implemented.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  hasStatus,
  COMPCON_ENGAGED_STATUS,
  type Combatant,
  type EncounterState,
  type StatusInstance,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { engageCompConSteps } from "./engageCompCon";
import { refereeSelfAction } from "./referee/refereeSelfAction";
import { checkEngageCompConLegality } from "./economy";
import { resolveOverheating } from "./tables";
import { resolve, diceInputSource } from "./resolve";
import { COMPCON_ENGAGED } from "./effects/seedEntries";
import { combatantEffectIds, gatherPilotHandlers, parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { carriedPilotFrameActionIds } from "./economy";
import { foldSelfSaveCheck } from "./selfCheck";

type MechArgs = {
  id?: string;
  statuses?: StatusInstance[];
  equippedSystems?: NonNullable<Combatant["base"]["equippedSystems"]>;
  pilotEffectIds?: string[];
  frameEffectIds?: string[];
};
function mech(args: MechArgs = {}): Combatant {
  const { id = "A", statuses = [], equippedSystems, pilotEffectIds, frameEffectIds } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 0, allegiance: "pc", maxStructure: 4, maxStress: 4, weapons: [],
      ...(equippedSystems ? { equippedSystems } : {}),
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
      ...(frameEffectIds ? { frameEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * The real comp/con system shape (`ms_comp_con_class_assistant_unit`'s sidecar entry):
 * `tg_ai` + `tg_no_cascade` — the cascade-immunity fact IS the comp/con-class marker (the only
 * other shipped carrier of this tag pair, `wm_uncle_class_comp_con`, is itself comp/con-class).
 */
function compConSystem(over: { id?: string } = {}) {
  return {
    id: over.id ?? "ms_comp_con_class_assistant_unit",
    instanceId: "system:0",
    name: "Test COMP/CON",
    tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }],
  };
}

/** A technophile-style system (`ms_technophile_1`'s real shape): `tg_ai` only, NO `tg_no_cascade` — must NOT be Engage-reachable. */
function technophileSystem() {
  return { id: "ms_technophile_1", instanceId: "system:0", name: "Test Technophile NHP", tags: [{ id: "tg_ai" }] };
}

describe("checkEngageCompConLegality — reachability + idempotent-already-engaged", () => {
  test("rejects an actor with no COMP/CON-class system at all", () => {
    const v = checkEngageCompConLegality(arena(mech()), { type: "request_engage_compcon", actor: "A" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no COMP/CON-class system");
  });

  test("rejects a technophile-style AI carrier (tg_ai only, no tg_no_cascade) — tg_ai alone is NOT sufficient", () => {
    const a = mech({ equippedSystems: [technophileSystem()] });
    const v = checkEngageCompConLegality(arena(a), { type: "request_engage_compcon", actor: "A" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no COMP/CON-class system");
  });

  test("accepts an actor carrying a cascade-immune AI system (tg_ai + tg_no_cascade)", () => {
    const a = mech({ equippedSystems: [compConSystem()] });
    const v = checkEngageCompConLegality(arena(a), { type: "request_engage_compcon", actor: "A" });
    expect(v.ok).toBe(true);
  });

  test("rejects (idempotent) an actor already Engaged", () => {
    const a = mech({ equippedSystems: [compConSystem()], statuses: [{ name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" } }] });
    const v = checkEngageCompConLegality(arena(a), { type: "request_engage_compcon", actor: "A" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already Engaged");
  });

  test("rejects an unknown actor", () => {
    const v = checkEngageCompConLegality(arena(mech()), { type: "request_engage_compcon", actor: "ghost" });
    expect(v.ok).toBe(false);
  });
});

describe("engageCompConSteps — lands the marker, idempotent", () => {
  test("lands COMP/CON Engaged (until_removed) on a comp/con carrier", () => {
    const a = mech({ equippedSystems: [compConSystem()] });
    const steps = engageCompConSteps(arena(a), "A");
    expect(steps).toEqual([{ op: "status_add", target: "A", status: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" }, appliedTurn: 0 }]);
  });

  test("yields NO step when the actor is already Engaged (belt-and-braces, mirrors disengageSteps)", () => {
    const a = mech({
      equippedSystems: [compConSystem()],
      statuses: [{ name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" } }],
    });
    expect(engageCompConSteps(arena(a), "A")).toEqual([]);
  });

  test("undo round-trips: engage -> undo removes the marker byte-exact", () => {
    const a = mech({ equippedSystems: [compConSystem()] });
    const state = arena(a);
    const steps = engageCompConSteps(state, "A");
    const after = applyResolved(state, steps);
    expect(hasStatus(after.combatants.A!.statuses, COMPCON_ENGAGED_STATUS)).toBe(true);
    const inverse = invertSteps(steps);
    const restored = applyResolved(after, inverse);
    expect(hasStatus(restored.combatants.A!.statuses, COMPCON_ENGAGED_STATUS)).toBe(false);
    expect(restored.combatants.A).toEqual(state.combatants.A);
  });
});

function shipped(file: string): OverlayEntry {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", file), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped ${file} failed the schema gate: ${gated.error}`);
  return gated.data;
}

describe("COMP/CON Engaged: the AI doesn't benefit from the pilot's talents (Core p.106)", () => {
  const HACKER_1 = shipped("t_hacker-1.json");
  const ACE_1 = shipped("t_ace-1.json");
  const LEADER_1 = shipped("t_leader-1.json");
  const INITIATIVE = shipped("everest_initiative.json");
  const overlay = { ...SEED_OVERLAY, [HACKER_1.id]: HACKER_1, [ACE_1.id]: ACE_1, [LEADER_1.id]: LEADER_1, [INITIATIVE.id]: INITIATIVE };
  const engaged: StatusInstance = { name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" } };
  const flying: StatusInstance = { name: "Flying", expiry: { kind: "until_removed" } };

  function pilotFrame(statuses: StatusInstance[]): Combatant {
    return mech({ equippedSystems: [compConSystem()], pilotEffectIds: [HACKER_1.id, ACE_1.id, LEADER_1.id], frameEffectIds: [INITIATIVE.id], statuses });
  }

  const attackHandlers = (c: Combatant) => gatherPilotHandlers({ carrierId: c.id, pilotEffectIds: combatantEffectIds(c), overlay, family: "attack" });
  const aceAgility = (c: Combatant) => foldSelfSaveCheck({ state: arena(c), carrierId: c.id, overlay, scope: { stat: "agility" } }).saveCheckBonus;

  test("off COMP/CON, the talents' on-attack handlers gather (Hacker 1's Lock On rider, Ace 1's Acrobatics); under it, none", () => {
    expect(attackHandlers(pilotFrame([]))).toHaveLength(2);
    expect(attackHandlers(pilotFrame([engaged]))).toEqual([]);
  });

  test("off COMP/CON, a flying Ace gets +1 Accuracy on Agility saves; under it, none", () => {
    expect(aceAgility(pilotFrame([flying]))).toBe(1);
    expect(aceAgility(pilotFrame([flying, engaged]))).toBe(0);
  });

  test("a talent's granted action leaves the mech's actions under COMP/CON; a frame trait's stays", () => {
    expect([...carriedPilotFrameActionIds(pilotFrame([]), overlay)].sort()).toEqual([INITIATIVE.id, LEADER_1.id].sort());
    expect([...carriedPilotFrameActionIds(pilotFrame([engaged]), overlay)]).toEqual([INITIATIVE.id]);
  });

  test("the seed entry carries no clause: nothing but the talent gate rides the marker", () => {
    expect(COMPCON_ENGAGED.effects).toEqual([]);
  });

  test("an attack's to-hit resolution is bit-identical whether or not the target/attacker carries the marker", () => {
    const withoutMarker = arena(mech({ id: "A" }), mech({ id: "B" }));
    const withMarker = arena(
      mech({ id: "A", statuses: [{ name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" } }] }),
      mech({ id: "B", statuses: [{ name: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" } }] }),
    );
    const intent = { type: "request_attack" as const, attacker: "A", target: { kind: "unit" as const, id: "B" }, accuracy: 0 };
    const r1 = resolve({ state: withoutMarker, intent, input: diceInputSource(scriptedDiceSource([10, 4])) });
    const r2 = resolve({ state: withMarker, intent, input: diceInputSource(scriptedDiceSource([10, 4])) });
    expect(r1.kind).toBe("resolved");
    expect(r2.kind).toBe("resolved");
    if (r1.kind !== "resolved" || r2.kind !== "resolved") return;
    const t1 = r1.steps.find((s) => s.op === "to_hit");
    const t2 = r2.steps.find((s) => s.op === "to_hit");
    expect(t2).toEqual(t1); // identical roll, identical total/result — the marker changed nothing.
  });
});

describe("cascade-immunity cross-check (P1, re-proven reachable via the same real comp/con shape)", () => {
  test("a comp/con carrier (tg_ai + tg_no_cascade) does NOT cascade on a forced d20=1", () => {
    const a = mech({ equippedSystems: [compConSystem()] });
    const r = resolveOverheating({ combatant: a, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    // Only the table's own d6 is drawn — no cascade d20 at all (the self-exemption: `tg_ai` +
    // `tg_no_cascade` together contribute no cascade risk). This is NOT re-implemented here —
    // it falls out of `hasActiveCascadeSource` unchanged; this test just re-proves it
    // reachable through the SAME real fixture shape Engage COMP/CON's own reachability uses.
    expect(r.steps.find((s) => s.op === "ai_cascade_check")).toBeUndefined();
  });
});

describe("taking control back from COMP/CON (Core p.106): a protocol at the start of a later turn, pilot aboard", () => {
  const ctx = { actorId: "gm" };
  const apply = (s: EncounterState, command: Parameters<typeof applyEncounter>[1]) => unwrap(applyEncounter(s, command)).state;
  const takeBack = (s: EncounterState) => refereeSelfAction(s, { type: "request_take_back_compcon", actor: "A" }, ctx);
  const engagedOf = (s: EncounterState) => hasStatus(s.combatants.A!.statuses, COMPCON_ENGAGED_STATUS);

  /** A's first turn: activate, Engage. */
  function engagedTurn(): EncounterState {
    const s = apply(arena(mech({ equippedSystems: [compConSystem()] })), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const plan = refereeSelfAction(s, { type: "request_engage_compcon", actor: "A" }, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }

  /** End A's turn and the round, hand the next round's opening to A's side, then start A's next turn. */
  function nextTurn(s: EncounterState): EncounterState {
    const ended = apply(apply(s, { type: "end_turn", actorId: "gm", combatantId: "A" }), { type: "end_round", actorId: "gm" });
    const pcFirst = apply(ended, { type: "set_activation", actorId: "gm", activation: { ...ended.activation, activeSide: "pc" } });
    return apply(pcFirst, { type: "activate_unit", actorId: "gm", combatantId: "A" });
  }

  test("at the start of a later turn it removes the marker, and undo puts the exact instance back", () => {
    const s = nextTurn(engagedTurn());
    const plan = takeBack(s);
    expect(plan.rejection).toBeUndefined();
    expect(engagedOf(plan.finalState)).toBe(false);
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    expect(applyResolved(plan.finalState, invertSteps(steps)).combatants.A!.statuses).toEqual(s.combatants.A!.statuses);
  });

  test("refused on the turn it Engaged", () => {
    const plan = takeBack(engagedTurn());
    expect(plan.rejection?.message).toContain("Engaged its COMP/CON this turn");
  });

  test("refused once the turn has spent anything (not the start of the turn)", () => {
    const s = apply(nextTurn(engagedTurn()), { type: "spend_action", actorId: "gm", points: 1 });
    expect(takeBack(s).rejection?.message).toContain("only at the start of A's own turn");
  });

  test("refused outside the mech's own turn", () => {
    const s = apply(nextTurn(engagedTurn()), { type: "end_turn", actorId: "gm", combatantId: "A" });
    expect(takeBack(s).rejection?.message).toContain("only at the start of A's own turn");
  });

  test("refused with the pilot not aboard, and with no COMP/CON Engaged", () => {
    const s = nextTurn(engagedTurn());
    const unpiloted = { ...s, combatants: { ...s.combatants, A: { ...s.combatants.A!, statuses: [...s.combatants.A!.statuses, { name: "Unpiloted", expiry: { kind: "until_removed" as const } }] } } };
    expect(takeBack(unpiloted).rejection?.message).toContain("pilot isn't aboard");
    const plain = apply(arena(mech()), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    expect(takeBack(plain).rejection?.message).toContain("isn't Engaged");
  });
});
