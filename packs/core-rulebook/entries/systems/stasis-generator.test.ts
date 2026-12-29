/**
 * Entry test — `ms_stasis_generator`, [rules text omitted]
 *  line of sight and range 5: until the end of their next turn, they become
 * Stunned, gain Immunity to all damage and effects, and can't be moved, targeted, or affected by
 * any other character or effect. This can be used on each character 1/scene. Hostile characters
 * can succeed on an Engineering save to ignore this effect."
 *
 * The action plants Stunned and the companion "Stasis" status (`entries/statuses/stasis.ts`), which
 * carries the blanket `{kind:"all"}` immunity. The end-to-end test below activates the real action,
 * applies the resolution, and proves all five immunity read sites live on the target: status-add,
 * damage, tech action, forced move ("can't be moved") and targeting ("can't be targeted"). A
 * HOSTILE target rolls an Engineering save and is affected only on a FAIL; a willing ally (or self)
 * gets no save. "1/scene per character" is a per-target scene cap on the user (`event-engine-costs`
 * 6.3), proven by using it twice off committed state; the second use is refused with the reason.
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`,
 * never `pilotEffectIds`, and `verifyEntryCarrier` checks that. The `action` clause is invoked
 * directly through `resolveActivate`'s `intent.action`, so there is no handler-gather gap to prove.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  hasBlanketImmunity,
  immuneToDamage,
  immuneToTechAction,
  interpretEffect,
  refereeIntent,
  resolveActivate,
  scriptedDiceSource,
  statusBlockedByImmunity,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type GenericResolutionIntent,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_stasis_generator";
const SYSTEM_NAME = "Stasis Generator";
const STASIS_STATUS_ID = "Stasis";
/** The per-target scene cap's use every activation spends on the user, before the save. */
const USED_MARK: ResolvedStep = { op: "resource_delta", target: "A", key: "consume_cap:scene:stasis_generator@B", delta: 1 };

/** The activating combatant — carries `ms_stasis_generator` WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
function systemCarrier(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
      ...over,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A save/status TARGET — no system of its own; `allegiance`/`save` vary per test. */
function target(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_stasis_generator — Quick action lands Stunned + Stasis, hostile-only Engineering save", () => {
  const shipped = loadEntry(ENTITY_ID);
  const stasisStatus = loadEntry(STASIS_STATUS_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [STASIS_STATUS_ID]: stasisStatus };

  test("the shipped entry schema-validates as the per-target scene cap's gate, its use, and an if/hostile_to-gated force_save wrapping the two-status effect", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          reach: 5,
          condition: { op: "cap_open", who: "self", cap: { key: "stasis_generator", max: 1, per: "scene" }, on: "target" },
          effect: [
            { op: "use_cap", cap: { key: "stasis_generator", max: 1, per: "scene" }, on: "target" },
            {
              op: "if",
              cond: { op: "hostile_to", who: "target", relativeTo: "self" },
              then: [
                {
                  op: "force_save",
                  stat: "engineering",
                  actor: "target",
                  on_fail: [
                    { op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                    { op: "add_status", status: "Stasis", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                  ],
                },
              ],
              else: [
                { op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                { op: "add_status", status: "Stasis", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(systemCarrier("A"), target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], pilotEffectIds: [ENTITY_ID] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const state = arena(hacked, target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("a WILLING ALLY target (same side as the activator) gets NO save — both statuses land unconditionally", () => {
    const state = arena(systemCarrier("A"), target("B", { allegiance: "pc" }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    // dice: [] — a willing ally never draws a save die; an empty scripted source proves it (would throw "exhausted" otherwise).
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      USED_MARK,
      { op: "status_add", target: "B", status: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
      { op: "status_add", target: "B", status: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("a HOSTILE target draws an Engineering save; a FAIL lands both statuses", () => {
    // defaultSaveDc = A's base.saveTarget ?? 10 = 10; B's save 0; d20=8 → total 8 < 10 → fail.
    const state = arena(systemCarrier("A"), target("B", { allegiance: "npc"}));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      USED_MARK,
      { op: "save", actor: "B", against: "engineering", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 10, result: "fail" },
      { op: "status_add", target: "B", status: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
      { op: "status_add", target: "B", status: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("a HOSTILE target draws an Engineering save; a PASS ignores the whole effect — neither status lands", () => {
    // Same DC 10, save 0; d20=15 → total 15 >= 10 → pass.
    const state = arena(systemCarrier("A"), target("B", { allegiance: "npc"}));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([USED_MARK, { op: "save", actor: "B", against: "engineering", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 10, result: "pass" }]);
  });

  test("once Stasis lands (willing-ally, no-save path), the blanket immunity is live at EVERY read-site end-to-end", () => {
    const state = arena(systemCarrier("A"), target("B"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    // damage — every type (was the v1 partial); now ALSO status/tech via the {kind:"all"} blanket
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: applied, targetId: "B", dtype, overlay })).toBe(true);
    }
    expect(hasBlanketImmunity({ state: applied, targetId: "B", overlay })).toBe(true);
    for (const name of ["Impaired", "Stunned", "Lock On"]) {
      expect(statusBlockedByImmunity({ state: applied, targetId: "B", name, overlay })).toBe(true);
    }
    for (const action of ["act_invade", "act_scan", "act_lock_on", "act_bolster"]) {
      expect(immuneToTechAction({ state: applied, targetId: "B", actionId: action, overlay })).toBe(true);
    }
    // 'can't be moved' — a forced_move against the Stasis'd target emits no displacement step
    const move = interpretEffect(
      [{ op: "forced_move", dist: 3, target: "target" }],
      { state: applied, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]), overlay },
    );
    expect(move.steps).toEqual([]);
    expect(move.warnings.some((w) => w.includes("can't be moved"))).toBe(true);
    // 'can't be targeted' — a direct attack on the Stasis'd target is rejected before resolution
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
    const plan = refereeIntent(applied, attack as GenericResolutionIntent, {
      actorId: "A",
      dice: scriptedDiceSource([15, 4, 4]),
      overlay,
      checkpointConsumers: [],
    });
    expect(plan.rejection).toBeDefined();
    expect(plan.rejection!.message).toContain("can't be targeted");
  });

  test("1/SCENE PER CHARACTER: after a use on B commits, a second use on B is refused, a use on C still lands, and another carrier may still use theirs on B", () => {
    const state = arena(systemCarrier("A"), target("B", { allegiance: "npc" }), target("C", { allegiance: "npc" }), systemCarrier("D"));
    const use = ({ state: s, actor, target: tgt, dice }: { state: EncounterState; actor: string; target: string; dice: number[] }) =>
      resolveActivate({ state: s, intent: { type: "request_activate", actor, action: ENTITY_ID, target: tgt }, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } });
    // The first use: B passes its save, so the effect is ignored, but the use still counts.
    const first = use({ state, actor: "A", target: "B", dice: [15] });
    if (first.kind !== "resolved") throw new Error(`expected resolved, got ${first.kind}`);
    const after = unwrap(applyEncounter(state, first.command)).state;
    const again = use({ state: after, actor: "A", target: "B", dice: [8] });
    if (again.kind !== "resolved") throw new Error(`expected resolved, got ${again.kind}`);
    expect(again.steps).toEqual([]);
    expect(again.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
    // At the table the GM's second use is refused before any die, with the reason.
    const refused = refereeIntent(after, { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" } as GenericResolutionIntent, { actorId: "A", dice: scriptedDiceSource([8]), overlay, checkpointConsumers: [] });
    expect(refused.rejection?.message).toContain("requires: not yet used on B this scene");
    const fresh = use({ state: after, actor: "A", target: "C", dice: [8] });
    if (fresh.kind !== "resolved") throw new Error(`expected resolved, got ${fresh.kind}`);
    expect(fresh.steps.some((st) => st.op === "status_add" && st.status === STASIS_STATUS_ID)).toBe(true);
    const other = use({ state: after, actor: "D", target: "B", dice: [8] });
    if (other.kind !== "resolved") throw new Error(`expected resolved, got ${other.kind}`);
    expect(other.steps.some((st) => st.op === "status_add" && st.status === STASIS_STATUS_ID)).toBe(true);
  });

  test("REGRESSION NET: the loader's composite->bare fallback resolves ms_stasis_generator:0 against this bare-keyed entry", () => {
    expect(gatherActions({ ownerId: "c1", entityId: "ms_stasis_generator:0", overlay })).toHaveLength(1);
    expect(gatherActions({ ownerId: "c1", entityId: ENTITY_ID, overlay })).toHaveLength(1);
  });
});
