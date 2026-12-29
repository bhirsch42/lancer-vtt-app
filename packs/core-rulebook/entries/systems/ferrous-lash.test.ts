/**
 * Entry test — `ms_ferrous_lash`, Quick action: "Choose a character within range 8 and line of
 * sight. If they are allied, you may pull them 5 spaces in any direction; if they are hostile, they
 * must succeed on an Agility save or be pulled 5 spaces in a direction of your choice. …"
 *
 * Proves live that `forced_move{target:"target", toward:"chosen", chooser:"attacker"}` moves the
 * TARGET in the CASTER's chosen direction while the caster stays put, on both arms (`decisions/0128`,
 * `t_hacker:1`'s shape). The two defects of the old voluntary-atom authoring are pinned here: a
 * Stasis-immune target is not pulled (hostile or allied), and the heading halt is keyed on the
 * caster (`forced_move_toward:A`), not on the target being pulled (`move_toward:B`).
 *
 * The collision→Prone rider is an open demand (`forced_move_collision_destination_fact`) and isn't
 * tested here; there is nothing to simulate.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant, type ForcedMoveStep, type SaveStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_ferrous_lash";

/** The Ferrous Lash carrier — WHERE A SYSTEM REALLY LIVES: `equippedSystems`, never `pilotEffectIds`. */
function carrier(id: string, pos: Combatant["pos"]): Combatant {
  return combatant(id, {
    equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Ferrous Lash" }],
    pos,
  });
}

function moveStepOf(steps: readonly { op: string }[]): ForcedMoveStep {
  const s = steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
  if (!s) throw new Error("no forced_move step in resolved steps");
  return s;
}

describe("ms_ferrous_lash — a hostile-save-gated / allied-unconditional 5-space pull, in a chosen direction, of the TARGET (not the caster)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as if(hostile_to) then force_save(agility)->pull else pull-unconditional", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "if",
              cond: { op: "hostile_to", who: "target", relativeTo: "self" },
              then: [
                {
                  op: "force_save",
                  stat: "agility",
                  actor: "target",
                  on_fail: [{ op: "forced_move", target: "target", dist: 5, toward: "chosen", chooser: "attacker" }],
                },
              ],
              else: [{ op: "forced_move", target: "target", dist: 5, toward: "chosen", chooser: "attacker" }],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0) }));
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

  test("ALLIED target: pulled 5 spaces toward the chosen cell UNCONDITIONALLY — no save die is ever drawn", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "pc" }));
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: ENTITY_ID,
      target: "B",
      toward: { grid: "square", x: 0, y: 0 },
    };
    // dice: [] — an ally never draws a save die; an empty scripted source proves it (would throw "exhausted" otherwise).
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    const move = moveStepOf(r.steps);
    expect(move.target).toBe("B");
    expect(move.to).not.toBeNull();
    // B is pulled TOWARD A's own cell (0,0) — an ally is `noStop` (traversable) but not endable, so
    // the walk stops 1 cell short of landing ON A, at (1,0), 4 spaces travelled. `distance` still
    // reads 5: `ForcedMoveStep.distance` carries two conventions by emitting atom
    // (`packages/domain/src/encounter/steps.ts`), and `forced_move` records the AUTHORED bound even
    // when the push stops short. This entry used to emit through `move_self_toward_target`, which
    // records the travelled figure (4). The change from 4 to 5 is the step crossing from the
    // voluntary convention to the involuntary one; it is NOT a revert of `granted-movement-allowances`
    // Phase 2.3, which fixed the voluntary atom's own figure.
    expect(move.to).toEqual(squareCell(1, 0));
    expect(move.distance).toBe(5);
    // The CASTER never moves — no forced_move step names "A" as the moved combatant.
    expect(r.steps.some((s) => s.op === "forced_move" && (s as ForcedMoveStep).target === "A")).toBe(false);
  });

  test("HOSTILE target, save FAIL: pulled 5 spaces toward the chosen cell", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "npc", save: 0 }));
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: ENTITY_ID,
      target: "B",
      toward: { grid: "square", x: 0, y: 0 },
    };
    // defaultSaveDc = A's base.saveTarget ?? 10 = 10; B's save 0; d20=8 -> total 8 < 10 -> fail.
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const saveStep = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(saveStep).toMatchObject({ actor: "B", against: "agility", result: "fail" });
    const move = moveStepOf(r.steps);
    expect(move.target).toBe("B");
    expect(move.to).not.toBeNull();
  });

  test("HOSTILE target, save PASS: the pull never happens — no forced_move step at all", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "npc", save: 0 }));
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: ENTITY_ID,
      target: "B",
      toward: { grid: "square", x: 0, y: 0 },
    };
    // Same DC 10, save 0; d20=15 -> total 15 >= 10 -> pass.
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const saveStep = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(saveStep).toMatchObject({ result: "pass" });
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  /** The SHIPPED Stasis status entry (`sidecar/overlay/stasis.json`, `{kind:"all"}` — "can't be moved"). */
  const STASIS = loadEntry("Stasis");
  const IMMUNE_OVERLAY = { ...OVERLAY, [STASIS.id]: STASIS };
  const stasisStatus: Combatant["statuses"][number] = { name: "Stasis", expiry: { kind: "until_removed" } };

  test("Stasis-immune HOSTILE target, save FAIL: NOT pulled — the pull is involuntary movement and hits the blanket \"can't be moved\" gate", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "npc", save: 0, statuses: [stasisStatus] }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B", toward: squareCell(5, 5) };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay: IMMUNE_OVERLAY } }));
    expect(r.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ result: "fail" });
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.warnings.some((w) => w.includes("IMMUNE") && w.includes("can't be moved"))).toBe(true);
  });

  test("Stasis-immune ALLIED target: NOT pulled either — a friendly pull is still a pull (RAW involuntary movement is categorical by verb)", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "pc", statuses: [stasisStatus] }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B", toward: squareCell(5, 5) };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: IMMUNE_OVERLAY } }));
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("HOSTILE target, save FAIL, interactive: the heading halt is raised at the CASTER (A), not at the target being pulled", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "npc", save: 0 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay: OVERLAY, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("forced_move_toward:A");
    expect(r.answerKind).toBe("direction");
  });

  test("ALLIED target, interactive: the heading halt is raised at the CASTER too (\"you may pull them\")", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "pc" }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("forced_move_toward:A");
  });

  test("HOSTILE target, save FAIL: the caster's chosen heading is honoured — B walks 5 straight down the column to (5,5)", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "npc", save: 0 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B", toward: squareCell(5, 5) };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([8])), actorId: "authority", effects: { overlay: OVERLAY, interactive: true } }));
    expect(moveStepOf(r.steps)).toEqual({ op: "forced_move", target: "B", from: squareCell(5, 0), to: squareCell(5, 5), distance: 5 });
  });

  test("non-interactive without a chosen destination, the pull is an honest no-op (toward:\"chosen\" with no recorded cell), never a faked destination", () => {
    const state = arena(carrier("A", squareCell(0, 0)), combatant("B", { pos: squareCell(5, 0), allegiance: "pc" }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, target: "B" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const move = moveStepOf(r.steps);
    expect(move.to).toBeNull();
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});
