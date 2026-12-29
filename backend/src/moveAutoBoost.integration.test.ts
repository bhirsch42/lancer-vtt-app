/**
 * `move-auto-boost` 1.1/1.3: a player's `request_move` to a cell only a Boost
 * reaches Boosts and moves in one gesture, through a real gated room. The Boost rides the room's hook chain (a Hidden
 * mover is revealed, RAW p.69, which a bare `boost` in a `batch` would skip), and one undo reverts
 * Boost and move together. A drop that needs a Boost the unit cannot take is refused with the
 * reason, and nothing changes. The drop's `choices` ride the folded Boost, so a Boost opt-in rider
 * (Rapid Burst Jump Jets' flight) fires only when the drop answers it.
 *
 * Geometry (square grid, Chebyshev distance): the mover (Speed 4) starts at (0,0). (3,0) is a
 * standard move, (6,0) needs a Boost (4 + 4 = 8 of move), (10,0) needs a second Boost.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, HIDDEN_STATUS, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { loadOverlay, parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections(): string[] {
    return this.received.flatMap((m) => (m.type === "encounter_command_rejected" ? [m.reason] : []));
  }
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

const MOVER: Combatant = {
  id: "mover",
  kind: "mech",
  name: "Mover",
  pos: sq(0, 0),
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 20, heat: 0 },
  statuses: [],
  controllerSlotId: "brin",
};

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

function table(mover: Combatant = MOVER, overlay?: LoadedOverlay) {
  const room = new EncounterRoom({ encounterId: "e", initial: emptyEncounter("e", "Arena", "2d-square"), roleOf, ...(overlay !== undefined ? { overlay } : {}) });
  const gm = new FakeSocket(), brin = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const brinId = room.join(brin, "brin");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  cmd({ type: "add_combatant", combatant: mover });
  cmd({ type: "activate_unit", combatantId: "mover" });
  // A plain `request_move` (the browser drag, CLI `move`, the AI) folds the Boost; `autoBoost: false` refuses it.
  const drag = (to: Cell, autoBoost = true, choices?: Record<string, string>) =>
    room.handle(brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to, ...(autoBoost ? {} : { autoBoost: false as const }), ...(choices !== undefined ? { choices } : {}) } });
  return { room, brin, gmId, cmd, drag };
}

const budget = (state: EncounterState) => {
  const turn = state.activation.turn;
  if (turn.phase !== "acting") throw new Error("not acting");
  return turn.budget;
};

describe("move-auto-boost: a drop into the Boost ring Boosts and moves", () => {
  test("one drop spends the action, grants the Speed and moves; one undo reverts both", () => {
    const t = table();
    const before = t.room.state;
    t.drag(sq(6, 0));
    expect(t.brin.rejections()).toEqual([]);
    expect(t.room.state.combatants["mover"]!.pos).toEqual(sq(6, 0));
    expect(budget(t.room.state).actions).toBe(1);
    expect(budget(t.room.state).move).toBe(2);
    expect(budget(t.room.state).actionUses?.boost).toBe(1);

    t.room.handle(t.gmId, { type: "encounter_undo" });
    expect(t.room.state.combatants).toEqual(before.combatants);
    expect(t.room.state.activation).toEqual(before.activation);
  });

  test("a move that refuses the Boost (`autoBoost: false`) is rejected past the move left", () => {
    const t = table();
    t.drag(sq(6, 0), false);
    expect(t.brin.rejections()).toHaveLength(1);
    expect(t.brin.rejections()[0]).toMatch(/within move budget 4/);
    expect(t.room.state.combatants["mover"]!.pos).toEqual(sq(0, 0));
    expect(budget(t.room.state).actions).toBe(2);
  });

  test("a standard move does not Boost", () => {
    const t = table();
    t.drag(sq(3, 0));
    expect(t.room.state.combatants["mover"]!.pos).toEqual(sq(3, 0));
    expect(budget(t.room.state).actions).toBe(2);
    expect(budget(t.room.state).actionUses?.boost ?? 0).toBe(0);
  });

  test("the folded Boost runs Boost's own hook chain: a Hidden mover is revealed, and a standard move leaves it Hidden", () => {
    const hidden: Combatant = { ...MOVER, statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] };
    const boosted = table(hidden);
    boosted.drag(sq(6, 0));
    expect(boosted.room.state.combatants["mover"]!.pos).toEqual(sq(6, 0));
    expect(boosted.room.state.combatants["mover"]!.statuses.some((s) => s.name === HIDDEN_STATUS)).toBe(false);

    const walked = table(hidden);
    walked.drag(sq(3, 0));
    expect(walked.room.state.combatants["mover"]!.pos).toEqual(sq(3, 0));
    expect(walked.room.state.combatants["mover"]!.statuses.some((s) => s.name === HIDDEN_STATUS)).toBe(true);
  });
});

const RBJJ = "ms_rapid_burst_jump_jet_system";

/** The real shipped Rapid Burst Jump Jets entry through the schema gate: a Boost opt-in that grants Flying for the movement. */
function rbjjOverlay(): LoadedOverlay {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay", `${RBJJ}.json`), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`${RBJJ} failed the schema gate`);
  return { ...SEED_OVERLAY, ...loadOverlay([gated.data]) };
}

describe("move-auto-boost: the folded Boost carries the drop's opt-in answers", () => {
  const RBJJ_MOVER: Combatant = { ...MOVER, base: { ...MOVER.base, equippedSystems: [{ id: RBJJ, instanceId: "system:0", name: "Rapid Burst Jump Jet System" }] } };

  // RBJJ's Flying lasts "for the movement", so it is gone once the drop commits: the witness is the
  // forward log, where the grant must land after the Boost and before the move it lifts.
  const flewTheMove = (t: ReturnType<typeof table>): boolean => {
    const kinds = t.room.retainedLog().flatMap((e) => (e.steps.some((s) => s.op === "status_add" && s.target === "mover" && s.status === "Flying") ? ["fly"] : e.kind === "boost" || e.kind === "move_token" ? [e.kind] : []));
    return kinds.join(",") === "boost,fly,move_token";
  };

  test("a Boost-ring drop answering the opt-in flies the move", () => {
    const t = table(RBJJ_MOVER, rbjjOverlay());
    t.drag(sq(6, 0), true, { "optIn:rapid_burst_jump_jet_fly": "true" });
    expect(t.brin.rejections()).toEqual([]);
    expect(t.room.state.combatants["mover"]!.pos).toEqual(sq(6, 0));
    expect(flewTheMove(t)).toBe(true);
  });

  test("the same drop without the answer Boosts and moves grounded", () => {
    const t = table(RBJJ_MOVER, rbjjOverlay());
    t.drag(sq(6, 0));
    expect(t.room.state.combatants["mover"]!.pos).toEqual(sq(6, 0));
    expect(budget(t.room.state).actionUses?.boost).toBe(1);
    expect(flewTheMove(t)).toBe(false);
    expect(JSON.stringify(t.room.retainedLog())).not.toContain("Flying");
  });
});

describe("move-auto-boost: a drop that needs a Boost the unit cannot take is refused", () => {
  const refused = (t: ReturnType<typeof table>, to: Cell, reason: RegExp) => {
    const before = t.room.state;
    t.drag(to);
    expect(t.brin.rejections()).toHaveLength(1);
    expect(t.brin.rejections()[0]).toMatch(/only a Boost reaches there/);
    expect(t.brin.rejections()[0]).toMatch(reason);
    expect(t.room.state.combatants).toEqual(before.combatants);
    expect(t.room.state.activation).toEqual(before.activation);
  };

  test("no action left", () => {
    const t = table();
    t.cmd({ type: "spend_action", points: 2 });
    refused(t, sq(6, 0), /no Quick action left/);
  });

  test("Boost already used this turn", () => {
    const t = table();
    t.cmd({ type: "boost", combatantId: "mover" });
    refused(t, sq(10, 0), /already used Boost this turn/);
  });

  test("a status gate (Slowed)", () => {
    const t = table({ ...MOVER, statuses: [{ name: "Slowed", expiry: { kind: "until_removed" } }] });
    refused(t, sq(6, 0), /Slowed/);
  });

  test("past the Boost ring the move is refused for its own reason, not the Boost's", () => {
    const t = table();
    t.drag(sq(10, 0));
    expect(t.brin.rejections()).toHaveLength(1);
    expect(t.brin.rejections()[0]).not.toMatch(/only a Boost reaches there/);
    expect(budget(t.room.state).actions).toBe(2);
  });
});
