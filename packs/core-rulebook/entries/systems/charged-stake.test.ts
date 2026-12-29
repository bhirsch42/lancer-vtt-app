/**
 * Entry test — `ms_charged_stake`, Full action: "This system fires a charged stake at a character
 * adjacent to you. Your target must succeed on a Hull save or be impaled by the stake, taking 1d6
 * AP energy damage and becoming Immobilized while impaled. At the end of each of their turns, an
 * impaled character takes 1d6 AP energy damage. An impaled character can successfully repeat this
 * save as a full action to remove the stake and free themselves, which is the only way to end the
 * immobilization. You can only affect one character with the stake at a time."
 *
 * Mechanized: the Hull save; on a FAIL the 1d6 AP energy hit (`extra_damage {dice}`, `ap: true`,
 * which ignores Armor and runs the damage cascade) and the seed catalog's
 * own `Immobilized` (`until_removed`). The end-of-turn tick, the full-action release and the
 * one-at-a-time gate reach the GM as advisories.
 *
 * The carrier holds the system in `base.equippedSystems`; the action clause is reached by
 * `resolveActivate`'s direct-by-id `gatherActions` read.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  voluntaryMoveBar,
  type Combatant,
  type DamageStep,
  type HpDeltaStep,
  type SaveStep,
  type StatusAddStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_charged_stake";
const SYSTEM_NAME = "Charged Stake";

/** The Vlad — carries `ms_charged_stake` WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
function carrier(id: string): Combatant {
  return combatant(id, { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }] });
}

const PRE_SAVE_ADVISORY = /only one character can be impaled/;
const IMPALED_ADVISORY = /IMPALED/;

describe("ms_charged_stake — Full action, Hull save-or-(1d6 energy + Immobilized until removed); tick/release/one-at-a-time reach the GM as advisories", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  function activate(state: ReturnType<typeof arena>, dice: number[], action: string = ENTITY_ID) {
    const intent: RequestActivate = { type: "request_activate", actor: "A", action, target: "B" };
    return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } });
  }

  test("the shipped entry schema-validates as ONE full action: advisory gate, then force_save(hull) -> on_fail [1d6 energy, Immobilized until_removed, impaled advisory]", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            { op: "advisory", message: expect.stringMatching(PRE_SAVE_ADVISORY) },
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "impale",
              on_fail: [
                { op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "energy", target: "target", ap: true },
                { op: "add_status", status: "Immobilized", until: { kind: "until_removed" }, target: "target" },
                { op: "advisory", message: expect.stringMatching(IMPALED_ADVISORY) },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("A"), combatant("B"));
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }), combatant("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("FAILED Hull save (d20=8 < DC 10): the TARGET takes the full 1d6 energy (rolled 5) despite 2 armor (AP in effect), becomes Immobilized until removed, and the impaled advisory reaches the GM", () => {
    // B carries armor 2: the entry is AP (`ap: true`), so the full roll lands.
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", save: 0, armor: 2 }));
    // dice: [d20 save, d6 damage] — the save draws first, then the on_fail roll.
    const r = resolvedOrThrow(activate(state, [8, 5]));

    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ actor: "B", against: "hull", d20: 8, total: 8, dc: 10, result: "fail" });

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toMatchObject({ target: "B", dtype: "energy", dice: [5], bonus: 0, preMitigation: 5, armor: 0, final: 5 });
    const hp = r.steps.find((s): s is HpDeltaStep => s.op === "hp_delta");
    expect(hp).toMatchObject({ target: "B", delta: -5 });

    const status = r.steps.find((s): s is StatusAddStep => s.op === "status_add");
    expect(status).toEqual({ op: "status_add", target: "B", status: "Immobilized", expiry: { kind: "until_removed" }, source: "A" });

    // Nothing lands on the Vlad — every recipient is the target.
    expect(r.steps.some((s) => "target" in s && s.target === "A")).toBe(false);

    // The advisory remainders reach the GM: the impaled note (tick + full-action release) and the one-at-a-time gate.
    expect(r.warnings.some((w) => IMPALED_ADVISORY.test(w) && /1d6 AP/.test(w) && /FULL ACTION/.test(w))).toBe(true);
    expect(r.warnings.some((w) => PRE_SAVE_ADVISORY.test(w))).toBe(true);

    // Applied: B is Immobilized and the seed catalog's hard-enforced move bar is live on it.
    const applied = unwrap(applyEncounter(state, r.command)).state;
    const b = applied.combatants["B"]!;
    expect(b.statuses.map((s) => s.name)).toEqual(["Immobilized"]);
    expect(voluntaryMoveBar(b)).toMatch(/Immobilized/);
    expect(b.current.hp).toBe(15);
  });

  test("PASSED Hull save (d20=15 >= DC 10): nothing lands — no damage die drawn, no status, no impaled advisory; only the one-at-a-time gate note fires", () => {
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", save: 0, armor: 2 }));
    // dice: [15] only — a passed save must draw NO damage die (an exhausted scripted source would throw).
    const r = resolvedOrThrow(activate(state, [15]));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 10, result: "pass" }]);
    expect(r.warnings.some((w) => IMPALED_ADVISORY.test(w))).toBe(false);
    expect(r.warnings.some((w) => PRE_SAVE_ADVISORY.test(w))).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["B"]!.statuses).toEqual([]);
    expect(applied.combatants["B"]!.current.hp).toBe(20);
  });

  test("the granted composite id (ms_charged_stake:0) resolves to the same single action via the loader's composite->bare fallback", () => {
    expect(gatherActions({ ownerId: "A", entityId: `${ENTITY_ID}:0`, overlay })).toHaveLength(1);
    expect(gatherActions({ ownerId: "A", entityId: ENTITY_ID, overlay })).toHaveLength(1);
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", save: 0 }));
    const r = resolvedOrThrow(activate(state, [8, 3], `${ENTITY_ID}:0`));
    expect(r.steps.some((s) => s.op === "status_add" && (s as StatusAddStep).status === "Immobilized")).toBe(true);
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const state = arena(carrier("A"), combatant("B"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
