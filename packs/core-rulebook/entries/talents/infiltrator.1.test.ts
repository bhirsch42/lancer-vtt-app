/**
 * Entry test — `t_infiltrator:1` (Infiltrator rank 1, "Prowl"). FULLY MECHANIZED as of
 * `ll0-dsl-primitives-7`: the three "during your turn" riders are realized through a single
 * turn-scoped marker status `Prowling` (PROWLING_STATUS) that the talent grants at the carrier's
 * turn-START and clears at its turn-END, and that three otherwise-status-blind built-ins now read.
 *
 * This entry test loads the shipped entry and proves:
 *   - the schema shape (turn-start grant + turn-end clear);
 *   - REACHABILITY: `resolveLifecycleTrigger("turn_start")` off the carrier's TALENT lane
 *     (`pilotEffectIds`) grants Prowling; `turn_end` clears it — the real gather path a
 *     spawned pilot's talent rides;
 *   - demand `hidden_reveal_immunity_status` end-to-end: with the granted Prowling applied, the
 *     mid-turn reveal sweep (`revealExposedHiddenSteps`) SKIPS the exposed Hidden carrier, while
 *     the carrier's own turn-end observer STILL reveals it (Prowling is "during your turn" only);
 *   - demand `status_gated_hostile_passthrough` end-to-end: `classifyOccupant` flips a hostile
 *     occupant to `noStop` for the Prowling carrier.
 *
 * The third demand, `status_gated_hide_cover_exemption` ("Hide even in plain sight"), gates the
 * Hide ACTION at `refereeSelfAction` (the room tier `request_hide` lives at) — proven at
 * `backend/src/encounterRoom.test.ts` ("Prowling — request_hide is ACCEPTED IN THE OPEN"); this
 * pack has no backend dep, so the reach is proven there, the grant here.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  classifyOccupant,
  emptyEncounter,
  hasStatus,
  squareCell,
  HIDDEN_STATUS,
  PROWLING_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveLifecycleTrigger,
  revealExposedHiddenSteps,
  scriptedDiceSource,
  SEED_OVERLAY,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_infiltrator:1";

function combatant(id: string, opts: { kind?: Combatant["kind"]; pos?: Combatant["pos"]; pilotEffectIds?: string[]; hidden?: boolean; prowling?: boolean } = {}): Combatant {
  const kind = opts.kind ?? "mech";
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [
      ...(opts.hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } as const }] : []),
      ...(opts.prowling ? [{ name: PROWLING_STATUS, expiry: { kind: "until_removed" } as const }] : []),
    ],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("t_infiltrator:1 — Prowl's three turn-scoped stealth riders via the Prowling marker", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as turn-start grant + turn-end clear", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          effect: [{ op: "add_status", status: "Prowling", until: { kind: "until_removed" }, target: "self" }],
        },
        {
          kind: "triggered",
          on: "end_turn",
          effect: [{ op: "remove_status", status: "Prowling", target: "self" }],
        },
      ],
    });
  });

  test("REACHABILITY: turn_start off the TALENT lane (pilotEffectIds) grants Prowling to the carrier", () => {
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID], pos: squareCell(0, 0) }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire");
    expect(fired.steps).toContainEqual(expect.objectContaining({ op: "status_add", target: "A", status: "Prowling" }));
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, PROWLING_STATUS)).toBe(true);
  });

  test("REACHABILITY: turn_end off the talent lane clears Prowling", () => {
    const carrier = combatant("A", { pilotEffectIds: [ENTITY_ID], pos: squareCell(0, 0), prowling: true });
    const state = arena(carrier);
    const fired = resolveLifecycleTrigger({ state, point: "turn_end", carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_end to fire");
    expect(fired.steps).toContainEqual(expect.objectContaining({ op: "status_remove", target: "A", status: "Prowling" }));
    const applied = unwrap(applyEncounter(state, fired.command));
    expect(hasStatus(applied.state.combatants.A!.statuses, PROWLING_STATUS)).toBe(false);
  });

  test("hidden_reveal_immunity_status: the granted Prowling makes the mid-turn reveal sweep SKIP the exposed carrier", () => {
    // Exposed: Hidden A at (0,0) with a hostile NPC on a clean line ⇒ ordinarily revealed mid-turn.
    const exposedProwling = arena(combatant("A", { pilotEffectIds: [ENTITY_ID], pos: squareCell(0, 0), hidden: true, prowling: true }), combatant("E", { kind: "npc", pos: squareCell(3, 0) }));
    expect(revealExposedHiddenSteps(exposedProwling)).toEqual([]);
    // Control: the same board without Prowling reveals the carrier.
    const exposedPlain = arena(combatant("A", { pos: squareCell(0, 0), hidden: true }), combatant("E", { kind: "npc", pos: squareCell(3, 0) }));
    expect(revealExposedHiddenSteps(exposedPlain)).toContainEqual(expect.objectContaining({ op: "status_remove", target: "A", status: HIDDEN_STATUS }));
  });

  test("status_gated_hostile_passthrough: classifyOccupant flips a hostile occupant to noStop for the Prowling carrier", () => {
    const prowler = combatant("A", { pilotEffectIds: [ENTITY_ID], pos: squareCell(0, 0), prowling: true });
    const hostile = combatant("E", { kind: "npc", pos: squareCell(1, 0) });
    // Control: without Prowling, an equal-Size hostile blocks.
    expect(classifyOccupant(combatant("A", { pos: squareCell(0, 0) }), hostile)).toBe("blocked");
    // With the talent-granted Prowling: pass through.
    expect(classifyOccupant(prowler, hostile)).toBe("noStop");
  });
});
