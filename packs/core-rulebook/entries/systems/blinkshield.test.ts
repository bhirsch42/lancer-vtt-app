/**
 * Entry test — `ms_blinkshield`, Full action, Heat 4 (Self): "This system generates a burst 4
 * bubble around your mech … When the Blinkshield is activated, characters partially within the
 * affected area must make an Agility save … This effect remains stationary even if you move, and
 * lasts until the end of your next turn."
 *
 * Proves the one full-action clause: a self-applied `Blinkshield Active` marker that expires at the
 * end of the activator's genuinely-next turn (checked against its cleanup listener, `statusCleanupSteps`,
 * first-turn punt included), the Heat 4 (Self) cost on the activator, and the advisory carrying the
 * un-automated bubble rules to the GM through `warnings`.
 *
 * A `kind:"action"` clause is reached by `resolveActivate` off the intent's own action id
 * (`gatherActions`, composite `:0` → bare fallback), so the carrier check only proves the fixture
 * is a legitimate system-carrier shape.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, type StatusRemoveStep } from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
  gatherActions,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_blinkshield";
const SYSTEM_NAME = "Blinkshield";
const MARKER = "Blinkshield Active";
const COMPOSITE_ID = `${ENTITY_ID}:0`; // the id `freezeActionIds` mints for a system's actions[0]

/** The activator — carries `ms_blinkshield` WHERE A SYSTEM REALLY LIVES: `base.equippedSystems`. */
const carrier = (id: string) =>
  combatant(id, { maxHp: 10, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }] });

/** A bystander with no system of its own — the recipient-direction control. */
const bystander = (id: string) => combatant(id, { maxHp: 10 });

const ACTIVATE: RequestActivate = { type: "request_activate", actor: "A", action: COMPOSITE_ID };

describe("ms_blinkshield — Full action: self duration marker (next turn end) + Heat 4 (Self) + the bubble's rules as a GM advisory", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as ONE full-action clause: self marker, self heat 4, advisory", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            { op: "add_status", status: MARKER, until: { kind: "turn", edge: "end", who: "source" }, target: "self" },
            { op: "add_heat", amount: 4, target: "self" },
            { op: "advisory", message: expect.stringContaining("Blinkshield is UP") },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(carrier("A"), bystander("B"));
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const state = arena(combatant("A", { maxHp: 10, pilotEffectIds: [ENTITY_ID] }), bystander("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("activating (composite id) lands the marker on SELF with the next-turn-end expiry and 4 heat on SELF — the bystander is untouched", () => {
    const state = arena(carrier("A"), bystander("B"));
    // Baseline: nothing before the activation.
    expect(state.combatants.A!.statuses).toEqual([]);
    expect(state.combatants.A!.current.heat).toBe(0);

    // dice: [] — no roll of any kind is drawn (an empty scripted source would throw "exhausted" otherwise).
    const r = resolvedOrThrow(resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    expect(r.steps).toEqual([
      { op: "status_add", target: "A", status: MARKER, expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, source: "A" },
      { op: "heat_delta", target: "A", delta: 4 },
    ]);
    // Recipient direction: "the user takes X heat" — nothing in the resolution names B.
    expect(r.steps.some((s) => "target" in s && s.target === "B")).toBe(false);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.A!.current.heat).toBe(4);
    expect(applied.combatants.A!.statuses.map((s) => s.name)).toEqual([MARKER]);
    expect(applied.combatants.B!.current.heat).toBe(0);
    expect(applied.combatants.B!.statuses).toEqual([]);
  });

  test("recipient direction: with a target bound on the intent, the marker and the heat STILL land on the activator, never on the bound target", () => {
    // A targetless activation resolves `target` to self, so only a target-bound intent can tell
    // `target:"self"` from `target:"target"` — this is the discriminating witness for the RAW verb
    // ("the user TAKES X heat"; the bubble is around YOUR mech).
    const state = arena(carrier("A"), bystander("B"));
    const intent: RequestActivate = { ...ACTIVATE, target: "B" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.A!.current.heat).toBe(4);
    expect(applied.combatants.A!.statuses.map((s) => s.name)).toEqual([MARKER]);
    expect(applied.combatants.B!.current.heat).toBe(0);
    expect(applied.combatants.B!.statuses).toEqual([]);
  });

  test("the un-automated bubble rules REACH THE GM as a resolution warning (never a silent no-op)", () => {
    const state = arena(carrier("A"), bystander("B"));
    const r = resolvedOrThrow(resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    const advisory = r.warnings.find((w) => w.includes("Blinkshield is UP"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("Burst 4");
    expect(advisory).toContain("STATIONARY");
    expect(advisory).toContain("line of sight");
    expect(advisory).toContain("AGILITY save");
    expect(advisory).toContain("nearest free space");
    // The advisory is a note, not a mechanism: no save was rolled and no one but A was touched.
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("duration window: the marker survives the turn it was raised on and every other edge, and comes off ONLY at the end of A's genuinely-next turn", () => {
    const state = arena(carrier("A"), bystander("B"));
    const r = resolvedOrThrow(resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    const applied = unwrap(applyEncounter(state, r.command)).state;

    // The turn it was raised on (turnOrdinal 0 === appliedTurn 0): the first-turn punt keeps it up.
    expect(statusCleanupSteps(applied, { kind: "turn_end", combatant: "A", turnOrdinal: 0 })).toHaveLength(0);
    // Someone else's turn ending never touches a source-keyed self marker.
    expect(statusCleanupSteps(applied, { kind: "turn_end", combatant: "B", turnOrdinal: 1 })).toHaveLength(0);
    // Wrong edge: RAW says the END of your next turn, not the start.
    expect(statusCleanupSteps(applied, { kind: "turn_start", combatant: "A", turnOrdinal: 1 })).toHaveLength(0);
    // The real moment: the end of A's own genuinely-next turn.
    const removed = statusCleanupSteps(applied, { kind: "turn_end", combatant: "A", turnOrdinal: 1 }) as StatusRemoveStep[];
    expect(removed).toHaveLength(1);
    expect(removed[0]!.target).toBe("A");
    expect(removed[0]!.status).toBe(MARKER);
  });

  test("REGRESSION NET: the loader's composite->bare fallback resolves ms_blinkshield:0 (the real frozen granted-action id) against this bare-keyed entry", () => {
    expect(gatherActions({ ownerId: "c1", entityId: COMPOSITE_ID, overlay })).toHaveLength(1);
    expect(gatherActions({ ownerId: "c1", entityId: ENTITY_ID, overlay })).toHaveLength(1);
  });

  test("control: the SAME arena/intent with NO ms_blinkshield overlay entry throws (not free-floating engine behavior)", () => {
    const state = arena(carrier("A"), bystander("B"));
    expect(() =>
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });
});
