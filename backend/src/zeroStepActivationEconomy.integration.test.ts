/**
 * **A zero-step activation costs what its class says** — `projects/failed-activation-costs-nothing.md`,
 * `decisions/0162`. An activation whose resolution emits no steps is one of three things: `ran`
 * (the body ran and produced nothing — a grenade at empty ground, a roll that missed), which is
 * charged and broadcast; `declined` (an authored empty `choose` option), which is free; `gated`
 * (every clause's condition false), which is free and rejected with the failed requirement named. Proven at the
 * referee boundary through the real `EncounterRoom.handle`, because the fold's observable is room
 * state after apply.
 *
 * The synthetic entries copy the shipped carriers' authored bodies (`pg_frag_grenades`,
 * `ms_custom_paint_job`, `pg_patch`'s gate, `ms_turret_drones`' condition shape) so the test does not depend on the
 * pack's on-disk format. Every "now costs" pairs with a "costs exactly what it did" or "still free"
 * from the same fixture.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, grantedAffordance, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections() {
    return this.received.filter((m) => m.type === "encounter_command_rejected");
  }
}

const GRENADE = "synth_frag_grenades";
const PAINT = "synth_custom_paint_job";
const GATED = "synth_gated_quick";
const GATE_STATUS = "Synth Gate";
const PATCH = "synth_patch";

const overlay: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  // `pg_frag_grenades`' body: every character in a 1-radius disk at the site saves or takes 2.
  [GRENADE]: {
    id: GRENADE,
    effects: [{
      kind: "action",
      activation: "quick",
      effect: [{
        op: "for_each",
        as: "target",
        in: { origin: "site", select: "character", shape: "disk", size: 1 },
        effect: [{ op: "force_save", stat: "agility", on_fail: [{ op: "extra_damage", amount: 2, dtype: "explosive", target: "target" }] }],
      }],
    }],
  },
  // `ms_custom_paint_job`'s body: spend the charge and roll 1d6 (a 6 sets HP to 1), or save it.
  [PAINT]: {
    id: PAINT,
    effects: [{
      kind: "action",
      activation: "reaction",
      effect: [{
        op: "choose",
        prompt: "custom_paint_job",
        options: [
          { id: "use", label: "Scratch the paint", effect: [{ op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", target: "self", val: 1 }] }] },
          { id: "save", label: "Save it", effect: [] },
        ],
      }],
    }],
  },
  // `pg_patch`'s gate verbatim (heal 5 in place of half max HP): a target-relational condition the
  // bar cannot decide, because no target is bound while it enumerates.
  [PATCH]: {
    id: PATCH,
    effects: [{
      kind: "action",
      activation: "quick",
      condition: {
        op: "and",
        preds: [
          { op: "not", pred: { op: "has_status", status: "Down and Out", who: "target" } },
          { op: "or", preds: [{ op: "target_is", who: "self" }, { op: "adjacent_to", who: "self", relativeTo: "target" }] },
        ],
      },
      effect: [{ op: "heal", amount: 10, target: "target" }],
    }],
  },
  // `ms_turret_drones`' shape: a self-decidable condition gating the whole action.
  [GATED]: {
    id: GATED,
    effects: [{
      kind: "action",
      activation: "quick",
      condition: { op: "not", pred: { op: "has_status", who: "self", status: GATE_STATUS } },
      effect: [{ op: "add_resource", key: "synth_gated_fired", delta: 1, target: "self" }],
    }],
  },
};

function mech(id: string, x: number, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      affordances: [
        grantedAffordance(GRENADE, 0, { cap: { grain: "scene", max: 2 } }),
        grantedAffordance(PAINT, 0, { cap: { grain: "scene", max: 1 } }),
        grantedAffordance(GATED, 0),
        grantedAffordance(PATCH, 0),
      ],
    },
    current: { hp: 20, heat: 0 },
    statuses,
    pos: { grid: "square", x, y: 0 },
  };
}

/** A wounded PC ally at (x, 0), for Patch. */
function ally(id: string, x: number): Combatant {
  return { ...mech(id, x), base: { ...mech(id, x).base, affordances: [] }, current: { hp: 5, heat: 0 } };
}

function foe(x: number): Combatant {
  return { id: "foe", kind: "npc", name: "foe", base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, allegiance: "npc" }, current: { hp: 10, heat: 0 }, statuses: [], pos: { grid: "square", x, y: 0 } };
}

function seed(dice: number[], atk: Combatant = mech("atk", 0)) {
  const room = new EncounterRoom({ encounterId: `zero-step-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc", "enc"), dice: scriptedDiceSource(dice), overlay });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  for (const combatant of [atk, foe(10)]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
  const activate = (action: string, extra: Record<string, unknown> = {}) =>
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action, ...extra } as never });
  const add = (combatant: Combatant) => room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  return { room, gm, activate, add };
}

function budget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}
const resolutions = (room: EncounterRoom) => room.retainedLog().filter((e) => e.tier === "resolution");
const uses = (room: EncounterRoom, key: string) => room.state.combatants["atk"]!.current.affordanceState?.[key]?.uses ?? 0;

describe("a zero-step activation that RAN is charged and broadcast (decisions/0162)", () => {
  test("a grenade at empty ground spends the Quick action, the charge and the once-per-turn slot, and logs a zero-step resolution", () => {
    const { room, gm, activate } = seed([]);
    activate(`${GRENADE}:0`, { site: { grid: "square", x: 5, y: 5 } });

    expect(gm.rejections()).toHaveLength(0);
    expect(budget(room.state).actions).toBe(1);
    expect(budget(room.state).actionUses).toEqual({ [`${GRENADE}:0`]: 1 });
    expect(uses(room, `${GRENADE}:0`)).toBe(1);
    const logged = resolutions(room);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.steps).toEqual([]);
    // Transient: the discriminator never reaches the entry the log retains.
    expect("disposition" in logged[0]!).toBe(false);
  });

  test("paired: a grenade at an occupied cell costs exactly the same, once", () => {
    const { room, gm, activate } = seed([20]); // the foe's agility save
    activate(`${GRENADE}:0`, { site: { grid: "square", x: 10, y: 0 } });

    expect(gm.rejections()).toHaveLength(0);
    expect(budget(room.state).actions).toBe(1);
    expect(budget(room.state).actionUses).toEqual({ [`${GRENADE}:0`]: 1 });
    expect(uses(room, `${GRENADE}:0`)).toBe(1);
    expect(resolutions(room)).toHaveLength(1);
    expect(resolutions(room)[0]!.steps.length).toBeGreaterThan(0);
  });

  test("a whiffed grenade holds the once-per-turn slot: a second throw this turn is refused", () => {
    const { room, gm, activate } = seed([]);
    activate(`${GRENADE}:0`, { site: { grid: "square", x: 5, y: 5 } });
    activate(`${GRENADE}:0`, { site: { grid: "square", x: 6, y: 6 } });

    expect(gm.rejections()).toHaveLength(1);
    expect(uses(room, `${GRENADE}:0`)).toBe(1);
    expect(resolutions(room)).toHaveLength(1);
  });
});

describe("a DECLINED activation stays free; the same prompt's miss now costs (decisions/0162 D2)", () => {
  test("Custom Paint Job, 'Save it': no reaction spent, no charge, nothing logged", () => {
    const { room, gm, activate } = seed([]);
    activate(`${PAINT}:0`, { choices: { custom_paint_job: "save" } });

    expect(gm.rejections()).toHaveLength(0);
    expect(room.state.activation.reactionUses["atk"] ?? {}).toEqual({});
    expect(uses(room, `${PAINT}:0`)).toBe(0);
    expect(resolutions(room)).toHaveLength(0);
  });

  test("paired: 'Scratch the paint' and miss spends the reaction and the charge, and logs the resolution", () => {
    const { room, gm, activate } = seed([3]); // the 1d6, not a 6
    activate(`${PAINT}:0`, { choices: { custom_paint_job: "use" } });

    expect(gm.rejections()).toHaveLength(0);
    expect(room.state.combatants["atk"]!.current.hp).toBe(20);
    expect(Object.keys(room.state.activation.reactionUses["atk"] ?? {})).not.toHaveLength(0);
    expect(uses(room, `${PAINT}:0`)).toBe(1);
    expect(resolutions(room)).toHaveLength(1);
  });
});

describe("a GATED activation is refused, free, with the unmet requirement named (decisions/0162, Phase 2)", () => {
  test("a self-decidable gate (the turret-drones shape) rejects, so the wall does not depend on the bar's greying", () => {
    const { room, gm, activate } = seed([], mech("atk", 0, [{ name: GATE_STATUS, expiry: { kind: "until_removed" } }]));
    activate(`${GATED}:0`);

    const rejections = gm.rejections();
    expect(rejections).toHaveLength(1);
    expect(rejections[0]!.type === "encounter_command_rejected" && rejections[0]!.reason).toBe(`${GATED}:0: atk can't use this now (requires: atk is not ${GATE_STATUS})`);
    expect(budget(room.state).actions).toBe(2);
    expect(budget(room.state).actionUses ?? {}).toEqual({});
    expect(resolutions(room)).toHaveLength(0);
  });

  test("paired: condition met, the same action costs and fires", () => {
    const { room, gm, activate } = seed([]);
    activate(`${GATED}:0`);

    expect(gm.rejections()).toHaveLength(0);
    expect(budget(room.state).actions).toBe(1);
    expect(room.state.combatants["atk"]!.current.resources?.["synth_gated_fired"]).toBe(1);
    expect(resolutions(room)).toHaveLength(1);
  });

  test("Patch on a non-adjacent ally rejects and names the adjacency; the bar cannot grey this one", () => {
    const { room, gm, activate, add } = seed([]);
    add(ally("far", 5));
    activate(`${PATCH}:0`, { target: "far" });

    const rejections = gm.rejections();
    expect(rejections).toHaveLength(1);
    expect(rejections[0]!.type === "encounter_command_rejected" && rejections[0]!.reason).toBe(`${PATCH}:0: atk can't use this now (requires: the target is atk or atk is adjacent to far)`);
    expect(room.state.combatants["far"]!.current.hp).toBe(5);
    expect(budget(room.state).actions).toBe(2);
    expect(resolutions(room)).toHaveLength(0);
  });

  test("paired: Patch on an adjacent ally resolves normally", () => {
    const { room, gm, activate, add } = seed([]);
    add(ally("near", 1));
    activate(`${PATCH}:0`, { target: "near" });

    expect(gm.rejections()).toHaveLength(0);
    expect(room.state.combatants["near"]!.current.hp).toBe(15);
    expect(budget(room.state).actions).toBe(1);
    expect(resolutions(room)).toHaveLength(1);
  });

  test("Patch on a Down and Out ally names the first failing requirement only", () => {
    const { gm, activate, add } = seed([]);
    add({ ...ally("down", 1), statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }] });
    activate(`${PATCH}:0`, { target: "down" });

    const rejections = gm.rejections();
    expect(rejections[0]!.type === "encounter_command_rejected" && rejections[0]!.reason).toBe(`${PATCH}:0: atk can't use this now (requires: down is not Down and Out)`);
  });
});
