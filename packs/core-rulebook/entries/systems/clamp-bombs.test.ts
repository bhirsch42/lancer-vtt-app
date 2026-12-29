/**
 * Entry test — `ms_clamp_bombs` (Limited 4; the record carries no `actions[]`, so the bomb is the
 * `deployables[0]` row): "[rules text omitted]
 *  succeed on an Engineering save, or the bombs [rules text omitted]
 *  detonate, dealing 1d6+3 AP Explosive damage. All characters adjacent
 * to the target take half damage. The target can disarm and detach the bombs by voluntarily moving
 * at least 4 spaces before the end of their turn."
 *
 * What this proves, and what it deliberately does not:
 *   - **The authored half** — clause 0 (the deployables[0]-offset row `ms_clamp_bombs:0`,
 *     `decisions/0123` D3) forces an ENGINEERING save on the target; a FAIL plants the marker
 *     status "Clamp Bombs Attached" on the TARGET until the end of the target's next turn (the
 *     detonation moment) and raises the GM advisory; a PASS lands nothing at all — no status, no
 *     advisory. The DC is the bomber's own frozen `base.saveTarget`, never authored.
 *   - **The engine-native half (Limited 4)** — NOT authored: `spawnMech`'s `freezeActionCaps`
 *     mints `ms_clamp_bombs:0` with `cap {scene, max 4, limited, pool}` straight off the item's
 *     `tg_limited` (the `ms_turret_drones` precedent). Pinned here on a REAL spawned carrier, with
 *     the fifth activation refused by `checkGrantedActionLegality`, and the entry is pinned to
 *     carry NO `limitedUses` (an authored copy would be dead weight — `freezeOverlayAffordances`
 *     skips every key the compendium walk already froze).
 *   - **The GM-driven remainder** — the detonation (1d6+3 AP Explosive, half to adjacent) and the
 *     move-4-to-disarm both belong on a companion STATUS entry ("Clamp Bombs Attached"): every fire
 *     site that can observe the VICTIM's turn-end/move walks the victim's own carriers, never the
 *     bomber's system. Until that entry exists, the on_fail branch's `advisory` is how the
 *     remainder reaches the GM — pinned below as raised on a clamp-on and NOT on a pass.
 *
 * The carrier is a REAL `spawnMech`'d Everest whose loadout equips the system
 * (`base.equippedSystems`), and `verifyEntryCarrier` checks it both ways.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  findAffordance,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import {
  checkGrantedActionLegality,
  diceInputSource,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  verifyEntryCarrier,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_clamp_bombs";
/** The deployables[0]-offset composite row `freezeActionIds` mints — the record has zero actions[], so the bomb row is `:0`. */
const ACTION_ID = `${ENTITY_ID}:0`;
const MARKER = "Clamp Bombs Attached";
const EVEREST = "mf_standard_pattern_i_everest";
const GM = "gm";

const SHIPPED = loadEntry(ENTITY_ID);
const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: SHIPPED };
const EFFECTS: EffectsConfig = { overlay: OVERLAY };
const compendium = loadCoreCompendium();

/** A real level-2 Everest pilot equipping exactly `systems` — the carrier vector a system really lives on. */
function mechPilot(systems: string[]): PilotData {
  return {
    id: "p1",
    callsign: "LODESTAR",
    name: "Iskander",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Lodestar",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

/** Spawn the real bomber. */
function bomber(systems: string[] = [ENTITY_ID]): Combatant {
  const r = spawnMech({ combatantId: "A", pilotData: mechPilot(systems), mechIdx: 0, compendium, overlay: OVERLAY });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

/** A save TARGET — no system of its own; `engineering` is the save ROLL BONUS on that axis (`decisions/0163`). */
function victim(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], engineering: 0, ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return state;
}

const fire = (target: string): RequestActivate => ({ type: "request_activate", actor: "A", action: ACTION_ID, target });

describe("ms_clamp_bombs — the authored clause", () => {
  test("the shipped entry schema-validates as ONE quick action: Engineering save on the target, on_fail plants the marker (until the target's next turn-end) + the GM advisory; NO limitedUses, NO on_pass", () => {
    expect(SHIPPED).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "force_save",
              stat: "engineering",
              actor: "target",
              on_fail: [
                { op: "add_status", status: MARKER, until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
                { op: "advisory", message: expect.stringContaining("DETONATE") as unknown as string },
              ],
            },
          ],
        },
      ],
    });
    // The Limited 4 charge is the ENGINE ledger off `tg_limited` — an authored `limitedUses` would be a dead duplicate.
    expect(JSON.stringify(SHIPPED)).not.toContain("limitedUses");
  });

  test("reachability convention: the real spawned Everest carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(bomber(), victim("B"));
    expect(state.combatants["A"]!.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = victim("A", { allegiance: "pc", pilotEffectIds: [ENTITY_ID] });
    const state = arena(hacked, victim("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });
});

describe("Limited 4 is the ENGINE's frozen ledger off the item's own tg_limited — nothing authored, nothing fixture-injected", () => {
  test("spawn freezes {grain:'scene', max:4, limited:true, pool:'ms_clamp_bombs'} on the :0 row", () => {
    const c = bomber();
    expect(findAffordance(c.base.affordances, ACTION_ID)?.limited).toEqual({ max: 4, pool: ENTITY_ID });
    expect(c.current.affordanceState?.[ACTION_ID]?.uses).toBeUndefined();
  });

  test("control: a mech that doesn't equip the system freezes no cap and no row for it", () => {
    expect(findAffordance(bomber([]).base.affordances, ACTION_ID)).toBeUndefined();
  });

  test("the wall: four activations are legal; after the engine has spent all four charges the FIFTH is refused", () => {
    let state = arena(bomber(), victim("B"));
    for (let n = 0; n < 4; n++) {
      expect(checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID, overlay: OVERLAY })).toEqual({ ok: true, value: undefined });
      // A tg_limited-sourced Limited pool is keyed on the item id (`pool: ms_clamp_bombs`): the referee's
      // own `spend_action_use` fold threads `pool` through so the reducer stamps the ledger under
      // the pool key, and the wall reads `affordanceState[limited.pool ?? key]` — the same key.
      state = unwrap(
        applyEncounter(state, { type: "spend_action_use", actorId: GM, combatantId: "A", actionId: ACTION_ID, grain: "scene", max: 4, pool: ENTITY_ID }),
      ).state;
    }
    expect(state.combatants["A"]?.current.affordanceState?.[ENTITY_ID]?.uses).toBe(4);
    const fifth = checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID, overlay: OVERLAY });
    expect(fifth.ok).toBe(false);
  });
});

describe("the clause body: Engineering save on the target; only a FAIL clamps the bombs on", () => {
  test("FAIL (d20=1): the save is recorded against the bomber's own frozen saveTarget, the marker lands on the TARGET until the end of ITS next turn, and the detonation/disarm advisory reaches the GM", () => {
    const a = bomber();
    const state = arena(a, victim("B"));
    const r = resolveActivate({ state, intent: fire("B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: EFFECTS });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const dc = a.base.saveTarget!;
    expect(dc).toBeGreaterThan(1);
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "engineering", d20: 1, accuracy: 0, bonus: 0, total: 1, dc, result: "fail" },
      { op: "status_add", target: "B", status: MARKER, expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
    // The honest half, loud: the GM sees the un-automated detonation, the splash and the disarm.
    const advisory = r.warnings.find((w) => w.includes("Clamp Bombs CLAMPED ON"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("1d6+3 AP Explosive");
    expect(advisory).toContain("adjacent");
    expect(advisory).toContain("4 spaces");
    expect(advisory).toContain("NOT AUTOMATED");

    // End state: the marker is on the victim (and NOT on the bomber), keyed to the victim's turn-end.
    const applied = unwrap(applyEncounter(state, r.command)).state;
    const onB = applied.combatants["B"]!.statuses.find((s) => s.name === MARKER);
    expect(onB).toBeDefined();
    expect(onB!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(applied.combatants["A"]!.statuses.some((s) => s.name === MARKER)).toBe(false);
  });

  test("the target's own Engineering axis is what it rolls (bonus +3 → 3+d20)", () => {
    const state = arena(bomber(), victim("B", { engineering: 3 }));
    const r = resolveActivate({ state, intent: fire("B"), input: diceInputSource(scriptedDiceSource([2])), actorId: "authority", effects: EFFECTS });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps[0]).toMatchObject({ op: "save", actor: "B", against: "engineering", d20: 2, bonus: 3, total: 5, result: "fail" });
  });

  test("PASS (d20=20): the whole effect is negated — the save step only; no marker on anyone, and NO advisory (the GM is not told about a detonation that will never happen)", () => {
    const a = bomber();
    const state = arena(a, victim("B"));
    const r = resolveActivate({ state, intent: fire("B"), input: diceInputSource(scriptedDiceSource([20])), actorId: "authority", effects: EFFECTS });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "engineering", d20: 20, accuracy: 0, bonus: 0, total: 20, dc: a.base.saveTarget!, result: "pass" }]);
    expect(r.warnings.some((w) => w.includes("Clamp Bombs CLAMPED ON"))).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["B"]!.statuses.some((s) => s.name === MARKER)).toBe(false);
    expect(applied.combatants["A"]!.statuses.some((s) => s.name === MARKER)).toBe(false);
  });

  test("an ALLIED target saves too — RAW has no hostile/ally carve-out ('a character within Sensors')", () => {
    const state = arena(bomber(), victim("B", { allegiance: "pc" }));
    const r = resolveActivate({ state, intent: fire("B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: EFFECTS });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.map((s) => s.op)).toEqual(["save", "status_add"]);
  });

  test("control: the SAME arena/intent with NO ms_clamp_bombs overlay entry throws — the clamp-on is authored content, not free-floating engine behavior", () => {
    const state = arena(bomber(), victim("B"));
    expect(() =>
      resolveActivate({ state, intent: fire("B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });
});
