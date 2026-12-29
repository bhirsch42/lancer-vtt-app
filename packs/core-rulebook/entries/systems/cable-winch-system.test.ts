/**
 * Entry test — `ms_cable_winch_system`, Quick action: "These cables can be attached to an adjacent
 * character. If the target is Stunned or willing, you automatically succeed; otherwise, they can
 * resist with a successful Hull save. …"
 *
 * Only the ATTACH mechanizes, and it is this test's whole scope. The tether, towing,
 * removal-on-hit, object interaction and climbing are open demands with no mechanism to exercise
 * (see the module's doc).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, reachableCells, squareCell, type EncounterState, type SaveStep, type StatusAddStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_cable_winch_system";
const MARK = "Cable Winch Attached";

/** The Cable Winch carrier — WHERE A SYSTEM REALLY LIVES: `equippedSystems`, never `pilotEffectIds`. */
function carrier(id: string) {
  return combatant(id, { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Cable Winch System" }] });
}

function statusAddOf(steps: readonly { op: string }[]): StatusAddStep {
  const s = steps.find((s): s is StatusAddStep => s.op === "status_add");
  if (!s) throw new Error("no status_add step in resolved steps");
  return s;
}

describe("ms_cable_winch_system — the attach half only (Stunned-or-willing auto-succeed vs. hostile Hull save)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as: past Size 6 → advisory; else if(Stunned or not-hostile or an object) attach, else force_save(hull)->attach", () => {
    // The attach is clause 0; Tow and Stop Towing (`cable-winch-tow.test.ts`) follow it.
    expect(shipped.effects).toHaveLength(3);
    const attach = { op: "add_status", status: MARK, until: { kind: "until_removed" }, target: "target", partner: "self" };
    const sizeIs = (who: string, cmp: string, value: number) => ({ op: "stat", who, stat: "size", cmp, value });
    const expected: unknown = {
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "if",
              cond: { op: "or", preds: [0.5, 1, 2, 3].map((v) => ({ op: "and", preds: [sizeIs("self", "==", v), sizeIs("target", ">", 6 - v)] })) },
              then: [{ op: "advisory", message: "CABLE WINCH: the two ends sum past Size 6, so the cables can't hold them; nothing attaches." }],
              else: [
                {
                  op: "if",
                  cond: {
                    op: "or",
                    preds: [
                      { op: "has_status", who: "target", status: "Stunned" },
                      { op: "not", pred: { op: "hostile_to", who: "target", relativeTo: "self" } },
                      { op: "not", pred: { op: "has_capability", who: "target", capability: "character" } },
                    ],
                  },
                  then: [attach],
                  else: [{ op: "force_save", stat: "hull", actor: "target", on_fail: [attach] }],
                },
              ],
            },
          ],
        },
      ],
    };
    expect({ id: shipped.id, effects: shipped.effects.slice(0, 1) } as unknown).toEqual(expected);
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("A"), combatant("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = combatant("A", { pilotEffectIds: [ENTITY_ID] });
    const state = arena(hacked, combatant("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("a STUNNED hostile target auto-succeeds — no save die is ever drawn", () => {
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" };
    // dice: [] — a Stunned target never draws a save die; an empty scripted source proves it (would throw "exhausted" otherwise).
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    const add = statusAddOf(r.steps);
    expect(add).toEqual({ op: "status_add", target: "B", status: MARK, expiry: { kind: "until_removed" }, source: "A", partner: "A" });
  });

  test("a WILLING (non-hostile, e.g. allied) target auto-succeeds — no save die is ever drawn", () => {
    const state = arena(carrier("A"), combatant("B", { allegiance: "pc" }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    const add = statusAddOf(r.steps);
    expect(add).toEqual({ op: "status_add", target: "B", status: MARK, expiry: { kind: "until_removed" }, source: "A", partner: "A" });
  });

  test("a HOSTILE, non-Stunned target draws a Hull save; a FAIL attaches the cable", () => {
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", save: 0 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" };
    // defaultSaveDc = A's base.saveTarget ?? 10 = 10; B's save 0; d20=8 -> total 8 < 10 -> fail.
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const saveStep = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(saveStep).toMatchObject({ actor: "B", against: "hull", result: "fail" });
    const add = statusAddOf(r.steps);
    expect(add.target).toBe("B");
  });

  test("a HOSTILE, non-Stunned target draws a Hull save; a PASS resists — the cable never attaches", () => {
    const state = arena(carrier("A"), combatant("B", { allegiance: "npc", save: 0 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" };
    // Same DC 10, save 0; d20=15 -> total 15 >= 10 -> pass.
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const saveStep = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(saveStep).toMatchObject({ result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("a hostile OBJECT is attached outright, with no save (ll1-readiness 2.8)", () => {
    const crate = combatant("CRATE", { allegiance: "npc", kind: "object", size: 1 });
    const state = arena(carrier("A"), crate);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "CRATE" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(statusAddOf(r.steps)).toMatchObject({ target: "CRATE", status: MARK, partner: "A" });
  });

  test("past a combined Size 6 nothing attaches and no save is drawn: a Size 3 carrier and a Size 4 target; Size 3 and Size 3 still attach", () => {
    const fire = (targetSize: number) => {
      const a = carrier("A");
      const state = arena({ ...a, base: { ...a.base, size: 3 } }, combatant("B", { allegiance: "pc", size: targetSize }));
      const intent: RequestActivate = { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" };
      return resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    };
    const tooBig = fire(4);
    expect(tooBig.steps.some((s) => s.op === "status_add" || s.op === "save")).toBe(false);
    expect(tooBig.warnings.some((w) => w.startsWith("CABLE WINCH"))).toBe(true);
    expect(statusAddOf(fire(3).steps)).toMatchObject({ target: "B", status: MARK });
  });

  test("the tether: once attached, neither end may end a move more than 5 spaces from the other", () => {
    /** A (the carrier) at (ax,0) and B (an ally) at (bx,0), the cable attached unless `free`, `mover` on its turn. */
    const tied = (at: [number, number], mover: string, free = false): EncounterState => {
      const [ax, bx] = at;
      const attach = !free;
      let s = emptyEncounter("enc", "Arena", "2d-square");
      for (const c of [{ ...carrier("A"), pos: squareCell(ax, 0) }, { ...combatant("B", { allegiance: "pc" }), pos: squareCell(bx, 0) }]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
      if (attach) {
        const r = resolvedOrThrow(resolveActivate({ state: s, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" }, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
        s = unwrap(applyEncounter(s, r.command)).state;
      }
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: mover })).state;
    };
    const move = (s: EncounterState, id: string, x: number) => applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: id, to: squareCell(x, 0) });
    const refusal = (r: ReturnType<typeof move>) => (r.ok ? "" : r.error.message);

    // B, 2 from A: 3 more east (5 away) is fine, 4 more (6 away) is refused, and the wash leaves (6,0) out.
    expect(move(tied([0, 2], "B"), "B", 5).ok).toBe(true);
    expect(refusal(move(tied([0, 2], "B"), "B", 6))).toContain("tethered to A");
    expect(reachableCells(tied([0, 2], "B"), tied([0, 2], "B").combatants.B!)!.has("6,0")).toBe(false);
    // The carrier is held the same way.
    expect(move(tied([4, 6], "A"), "A", 1).ok).toBe(true);
    expect(refusal(move(tied([4, 6], "A"), "A", 0))).toContain("tethered to B");
    // CONTROL: no cable, no tether.
    expect(move(tied([0, 2], "B", true), "B", 6).ok).toBe(true);
  });
});
