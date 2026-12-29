/**
 * The room-level action-observation seam: `EncounterRoom.fireActionTaken` fires the
 * `on_action_taken` family AFTER the reducer has already committed its action-economy write,
 * beside the FOUR scattered chokepoints in `packages/domain/src/encounter/reducer.ts` — `boost`,
 * `grant_overcharge`, `prepare`'s readied-action stamp, and the generic `spend_action.actionId`
 * bump. Also proves the native action-family `match.actionId` fact (`family.ts`) gates a clause on
 * WHICH action was taken, and that the whole seam replays deterministically.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type LoadedOverlay } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

/** A minimal placed-nowhere mech fixture. */
function mech(id: string, name: string, pilotEffectIds?: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "pc",
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** `mech()`, restamped NPC-side — a plain hostile target for the generic-attack chokepoint. */
function npcMech(id: string, name: string): Combatant {
  const m = mech(id, name);
  return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc" } };
}

type NewRoomArgs = { encounterId: string; overlay: LoadedOverlay; dice?: number[] };
function newRoom(args: NewRoomArgs): { room: EncounterRoom; aid: string } {
  const { encounterId, overlay, dice = [] } = args;
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId),
    dice: scriptedDiceSource(dice),
    overlay,
  });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  return { room, aid };
}

function addAll(room: EncounterRoom, aid: string, combatants: Combatant[]): void {
  for (const c of combatants) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
}

// Each handler is gated by `match.actionId` on a DIFFERENT taken action, and all four are wired
// onto every fixture — so each chokepoint test doubles as a gating proof: the WRONG identity's
// sibling clause must stay dark.
const FX_GATE_BOOST: OverlayEntry = {
  id: "fx_action_taken_gate_boost",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "boost" },
      effect: [{ op: "add_status", status: "Bolster", target: "self" }],
    },
  ],
};
const FX_GATE_OVERCHARGE: OverlayEntry = {
  id: "fx_action_taken_gate_overcharge",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "overcharge" },
      effect: [{ op: "add_status", status: "Shredded", target: "self" }],
    },
  ],
};
const FX_GATE_RAM: OverlayEntry = {
  id: "fx_action_taken_gate_ram",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "ram" },
      effect: [{ op: "add_status", status: "Jammed", target: "self" }],
    },
  ],
};
const FX_GATE_SKIRMISH: OverlayEntry = {
  id: "fx_action_taken_gate_skirmish",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "skirmish" },
      effect: [{ op: "add_status", status: "Exposed", target: "self" }],
    },
  ],
};
const GATE_OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  [FX_GATE_BOOST.id]: FX_GATE_BOOST,
  [FX_GATE_OVERCHARGE.id]: FX_GATE_OVERCHARGE,
  [FX_GATE_RAM.id]: FX_GATE_RAM,
  [FX_GATE_SKIRMISH.id]: FX_GATE_SKIRMISH,
};
const ALL_GATE_IDS = [FX_GATE_BOOST.id, FX_GATE_OVERCHARGE.id, FX_GATE_RAM.id, FX_GATE_SKIRMISH.id];

describe("on_action_taken firing — boost (LL0 DSL Primitives V, P3, decisions/0087)", () => {
  test("Boost fires the on_action_taken point with identity \"boost\" — and match.actionId correctly gates OUT the overcharge-keyed sibling clause", () => {
    const atk = mech("atk", "Booster", ALL_GATE_IDS);
    const { room, aid } = newRoom({ encounterId: "enc-action-taken-boost", overlay: GATE_OVERLAY });
    addAll(room, aid, [atk]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "atk" } });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
    expect(room.retainedLog().map((e) => e.kind)).toContain("action_taken_trigger");
  });
});

describe("on_action_taken firing — grant_overcharge", () => {
  test("Overcharge fires the on_action_taken point with identity \"overcharge\" — the boost-keyed sibling stays dark", () => {
    const atk = mech("atk", "Reactor", ALL_GATE_IDS);
    const { room, aid } = newRoom({ encounterId: "enc-action-taken-overcharge", overlay: GATE_OVERLAY });
    addAll(room, aid, [atk]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "atk" } });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Shredded"]);
  });
});

describe("on_action_taken firing — prepare (the readied action's OWN identity)", () => {
  test("Prepare fires the on_action_taken point with identity = the readied action's catalog id (\"ram\") — RAW's own \"Prepare counts as taking the action\" framing", () => {
    const atk = mech("atk", "Preparer", ALL_GATE_IDS);
    const { room, aid } = newRoom({ encounterId: "enc-action-taken-prepare", overlay: GATE_OVERLAY });
    addAll(room, aid, [atk]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "prepare", actorId: aid, combatantId: "atk", held: { readiedActionId: "ram", triggerText: "when a foe closes, Ram it" } },
    });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Jammed"]);
  });
});

describe("on_action_taken firing — the generic spend_action chokepoint (an ordinary declared attack)", () => {
  test("a plain (unarmed) Skirmish fires the on_action_taken point with identity \"skirmish\" — the SAME catalog id actionIdForIntent/spend_action.actionId use", () => {
    const atk = mech("atk", "Striker", ALL_GATE_IDS);
    const foe = npcMech("foe", "Target");
    const { room, aid } = newRoom({ encounterId: "enc-action-taken-skirmish", overlay: GATE_OVERLAY, dice: [1] }); // guaranteed miss — the spend fires regardless of hit/miss
    addAll(room, aid, [atk, foe]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 0 },
    });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Exposed"]);
  });
});

describe("replay determinism (decisions/0087's own Consequences — the required rider)", () => {
  test("a sequence exercising all FOUR scattered chokepoints (skirmish, boost, overcharge, prepare) replays to the SAME final state", () => {
    const atk = mech("atk", "PC", ALL_GATE_IDS);
    const foe = npcMech("foe", "NPC");
    // d20=1 → guaranteed miss for the mid-sequence Skirmish (no damage draw needed).
    const { room, aid } = newRoom({ encounterId: "enc-action-taken-replay", overlay: GATE_OVERLAY, dice: [1] });
    addAll(room, aid, [atk, foe]);
    const preSequence = room.state; // both full HP, before ANY hook fires

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 0 },
    }); // generic spend_action chokepoint — identity "skirmish"
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "atk" } }); // identity "boost"
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "atk" } }); // identity "overcharge"
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "prepare", actorId: aid, combatantId: "atk", held: { readiedActionId: "ram", triggerText: "when a foe closes, Ram it" } },
    }); // identity "ram"

    // Sanity: every one of the four chokepoints actually left a mark before checking replay.
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Exposed", "Bolster", "Shredded", "Jammed"]);

    // `room.replay(from)` is a rules-free fold of the retained log's `resolution`-tier steps, so a
    // fire only survives replay if it left a log entry: `fireActionTaken` lands its OWN
    // `apply_resolved` entry (`kind: "action_taken_trigger"`) per fire, exactly like
    // `fireLifecycleTrigger`'s `lifecycle_trigger` entries.
    const replayed = room.replay(preSequence);
    expect(replayed.combatants).toEqual(room.state.combatants);
  });
});
