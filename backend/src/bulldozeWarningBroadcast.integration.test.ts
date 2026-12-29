/**
 * **A bulldoze sweep's warnings reach the table** (`projects/rig-stop-in-occupied.md`, developer
 * ruling 3: an endpoint occupant with no free space stays put "with a visible warning").
 *
 * The sweep is a non-primary plan entry (the rig's own `move_token` comes first), and the room used
 * to broadcast every non-primary entry as a plain change, so `bulldozeSweep`'s `warnings` never left
 * the referee. `bulldozeInto` now puts a resolution rider on the sweep entry when it has warnings,
 * and `applyRefereePlanEntry` sends a rider-bearing entry through `broadcastResolution`. That one
 * call feeds both sinks: the socket's `encounter_change.resolution.warnings` (what the CLI prints as
 * `! …`) and the game-feed bridge's `resolution({ warnings })` (the COMMS card).
 *
 * The geometry is `packages/rules/src/encounter/bulldoze.test.ts`'s: a Size-4 rig at (0,0) driving
 * to (6,0). An occupant standing ON the destination anchor (6,0) has no away-from-the-rig direction,
 * so its knockback has no map answer and warns (it is still moved clear afterwards). The
 * no-free-space warning itself needs a packed map no legal move reaches; the rules tier proves it
 * rides the same rider.
 */
import { describe, expect, test } from "bun:test";
import { TERRAFORMING_STATUS, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";
import type { EncounterFeedBridge } from "./encounterRoomSeams";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  resolutions() {
    return this.received.flatMap((m) => (m.type === "encounter_change" && m.resolution !== undefined ? [m.resolution] : []));
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const KNOCKBACK_WARNING = "bulldoze: could not place occ's 2-space knockback (no map answer — recorded as a no-op)";

function rig(): Combatant {
  return {
    id: "rig",
    kind: "mech",
    name: "Groundbreaker",
    pos: squareCell(0, 0),
    base: { maxHp: 60, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 12, size: 4, attackBonus: 0, allegiance: "pc" },
    current: { hp: 60, heat: 0 },
    statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
  };
}

function occupant(pos: Cell): Combatant {
  return {
    id: "occ",
    kind: "mech",
    name: "Bystander",
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A GM-only room with a recording feed bridge, `mapRadius: 20` so the rig's destination footprint is in bounds. */
function arena(encounterId: string, occupantAt: Cell) {
  const fed: Parameters<EncounterFeedBridge["resolution"]>[0][] = [];
  const feed: EncounterFeedBridge = {
    resolution: (r) => void fed.push(r),
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: () => {},
  };
  const room = new EncounterRoom({
    encounterId,
    initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), mapRadius: 20 },
    roleOf,
    dice: scriptedDiceSource([4, 5]),
    feed,
  });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  for (const combatant of [rig(), occupant(occupantAt)]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "rig" } });
  return { room, gm, gmid, fed };
}

const MOVE_TOKEN = (actorId: string): EncounterCommand => ({ type: "move_token", actorId, combatantId: "rig", to: squareCell(6, 0) });

describe("a bulldoze sweep's warnings reach the socket and the COMMS feed", () => {
  test("request_move onto an occupant standing on the destination anchor: the warning rides a bulldoze_sweep resolution", () => {
    const { room, gm, gmid, fed } = arena("bulldoze-warn-intent", squareCell(6, 0));
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));

    const sweep = gm.resolutions().filter((r) => r.kind === "bulldoze_sweep");
    expect(sweep).toHaveLength(1);
    expect(sweep[0]!.warnings).toEqual([KNOCKBACK_WARNING]);

    const card = fed.filter((r) => r.kind === "bulldoze_sweep");
    expect(card).toHaveLength(1);
    expect(card[0]!.warnings).toEqual([KNOCKBACK_WARNING]);
  });

  test("the raw move_token command path surfaces the same warning (same tail walk)", () => {
    const { gm, gmid, fed, room } = arena("bulldoze-warn-command", squareCell(6, 0));
    room.handle(gmid, { type: "encounter_command", seq: 2, command: MOVE_TOKEN(gmid) });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));
    expect(gm.resolutions().find((r) => r.kind === "bulldoze_sweep")?.warnings).toEqual([KNOCKBACK_WARNING]);
    expect(fed.find((r) => r.kind === "bulldoze_sweep")?.warnings).toEqual([KNOCKBACK_WARNING]);
  });

  test("control: an ordinary bulldoze with nothing to warn about produces no resolution card", () => {
    const { room, gm, gmid, fed } = arena("bulldoze-warn-control", squareCell(7, 1));
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });
    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));
    expect(room.state.combatants["occ"]!.current.hp).toBe(11);
    expect(gm.resolutions()).toEqual([]);
    expect(fed).toEqual([]);
  });
});
