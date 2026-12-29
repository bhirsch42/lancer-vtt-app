/**
 * The broadcast/wire proof for the server-side action-family `requiresOptIn` rider discovery
 * projection (`encounterPreRollProjection.ts`'s `projectWithPreRollChoices`, `optInActionRiders` sidecar). Shaped
 * like `optInRidersProjection.integration.test.ts` — asserting on the DECODED wire payload a
 * viewer's socket receives, never on internal server state — but driven against a SYNTHETIC
 * overlay entry rather than a real pack entry, so nothing under `packs/` is involved.
 *
 * Deliberately does NOT exercise firing the rider through a real `resolveActionTakenTrigger`
 * (that's `resolve.optIn.test.ts`). This file stays at the ENUMERATION boundary only, so that a
 * projection that enumerates correctly while the engine gate ignores the key — or vice versa —
 * can't pass as one green.
 */
import { describe, expect, test } from "bun:test";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { emptyEncounter, type Combatant, type ProjectedEncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

const TALENT_ID = "t_test_optin_action_talent:1";
const RIDER_NAME = "test_optin_boost_rider";
const TALENT_ENTRY: OverlayEntry = {
  id: TALENT_ID,
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "boost" },
      requiresOptIn: true,
      optInDefault: true,
      name: RIDER_NAME,
      effect: [{ op: "add_status", status: "Prone", target: "self" }],
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [TALENT_ID]: TALENT_ENTRY };

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

/** A carrier of the synthetic Boost-Flying-shaped talent — no weapons at all, proving this sidecar doesn't need any. */
function riderMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      weapons: [],
      pilotEffectIds: [TALENT_ID],
    },
    pos: { grid: "square", x: 0, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

/** A combatant with NO pilot effects at all — the negative-space carrier. */
function plainMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [] },
    pos: { grid: "square", x: 5, y: 5 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

describe("requiresOptIn action-family rider discovery projection (optional-effect-prompts Phase 4 Slice 2a)", () => {
  test("an eligible combatant's boost rider is projected under the boost key; a non-carrier gets nothing", () => {
    const room = new EncounterRoom({
      encounterId: "opt-in-action-riders",
      initial: emptyEncounter("opt-in-action-riders", "opt-in-action-riders"),
      dice: scriptedDiceSource([]),
      overlay: OVERLAY,
      roleOf: (id) => (id === "gm" ? "gm" : "player"),
    });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const gmId = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: riderMech("A") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainMech("P") } });

    const aliceState = alice.last("encounter_change")!.state as ProjectedEncounterState;

    // The eligible carrier: the rider is projected under its OWN actionId key, "boost" — not
    // "mw_test_launcher"-shaped, not any weapon key at all (this carrier has no weapons).
    const boostRiders = aliceState.optInActionRiders?.["A"]?.["boost"];
    expect(boostRiders).toBeDefined();
    // `default: true` is the fixture's authored `optInDefault`, carried through end to end —
    // pins the same authored-default provenance `optInRidersProjection.integration.test.ts`
    // pins for the weapon-keyed sidecar.
    expect(boostRiders).toEqual([{ key: "optIn:test_optin_boost_rider", name: "test_optin_boost_rider", label: "Test Optin Boost Rider", default: true }]);

    // NEGATIVE CONTROL: a nonexistent actionId key on the SAME eligible carrier gets nothing —
    // proves the projection keys by actionId rather than dumping every rider under every key.
    expect(aliceState.optInActionRiders?.["A"]?.["overcharge"]).toBeUndefined();

    // A combatant with no pilot effects at all gets no entry.
    expect(aliceState.optInActionRiders?.["P"]).toBeUndefined();

    // The GM's own broadcast sees the same projection (GM visibility is a superset, never less).
    const gmState = gm.last("encounter_change")!.state as ProjectedEncounterState;
    expect(gmState.optInActionRiders?.["A"]?.["boost"]).toEqual(boostRiders);
  });
});
