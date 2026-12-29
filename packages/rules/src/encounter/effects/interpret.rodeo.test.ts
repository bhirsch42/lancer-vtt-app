/**
 * The four atoms Black Thumb's Rodeo added (`t_black_thumb:2`): `overshield` (keep-highest),
 * `clear_burn`, and `begin_rodeo` / `end_rodeo` (`rodeo.ts`), plus the ungated `forced_move`
 * immunity the rider carries. Interpreter-level, against synthetic atoms; each step list is played
 * back and undone so the inverse round-trips. The golden through the real carrier is
 * `packs/core-rulebook/entries/talents/black-thumb.2.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState, FrozenPilotBlock, ResolvedStep } from "@lancer-vtt/domain";
import { applyEncounter, applyResolved, emptyEncounter, invertSteps, squareCell } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { EffectAtom, OverlayEntry } from "./atoms";
import { SEED_OVERLAY } from "./seed";

const PILOT_BLOCK: FrozenPilotBlock = {
  callsign: "Blue Fox", name: "Aleera", size: 0.5, hp: 6, armor: 0, evasion: 10, edef: 10, speed: 4, sensorRange: 5, save: 11, attackBonus: 1, weapons: [],
};

function unit(id: string, extra: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, pilotBlock: PILOT_BLOCK },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(2, 2),
    ...extra,
  };
}

function field(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function run(state: EncounterState, atoms: EffectAtom[], self = "M") {
  const ctx: EffectContext = { state, actors: { self, attacker: self, target: self }, dice: scriptedDiceSource([]), overlay: SEED_OVERLAY };
  const r = interpretEffect(atoms, ctx);
  return { ...r, after: applyResolved(state, r.steps) };
}

/** Playing `steps` then their inverse restores `state` exactly. */
function roundTrips(state: EncounterState, steps: ResolvedStep[]): void {
  expect(applyResolved(applyResolved(state, steps), invertSteps(steps))).toEqual(state);
}

describe("overshield", () => {
  test("grants, keeps the highest, never stacks", () => {
    const s = field(unit("M"));
    const first = run(s, [{ op: "overshield", value: 2, target: "self" }]);
    expect(first.after.combatants["M"]!.current.resources?.["overshield"]).toBe(2);
    // Undo restores 0, which the resource bag reads the same as absent (`overshield.ts`).
    expect(applyResolved(first.after, invertSteps(first.steps)).combatants["M"]!.current.resources?.["overshield"] ?? 0).toBe(0);
    expect(run(first.after, [{ op: "overshield", value: 1, target: "self" }]).steps).toEqual([]);
  });
});

describe("clear_burn", () => {
  test("zeroes marked Burn and undoes to the old mark; nothing on a clean unit", () => {
    const s = field(unit("M", { current: { hp: 10, heat: 0, burn: 3 } }));
    const r = run(s, [{ op: "clear_burn", target: "self" }]);
    expect(r.after.combatants["M"]!.current.burn).toBe(0);
    roundTrips(s, r.steps);
    expect(run(field(unit("M")), [{ op: "clear_burn", target: "self" }]).steps).toEqual([]);
  });
});

describe("begin_rodeo / end_rodeo", () => {
  const shield = [{ status: "Personal Shield", until: { kind: "scene" } as const }];

  test("begin mints the rider on the mech's cell, pairs the markers, lands the rider statuses, and undoes", () => {
    const s = field(unit("M"));
    const r = run(s, [{ op: "begin_rodeo", rider_statuses: shield }]);
    const rider = r.after.combatants["M:pilot"]!;
    expect(rider.pos).toEqual(squareCell(2, 2));
    expect(rider.statuses.map((x) => x.name)).toEqual(expect.arrayContaining(["Rodeo Rider", "Personal Shield"]));
    expect(r.after.combatants["M"]!.statuses.find((x) => x.name === "Black Thumb Rodeo")?.partner).toBe("M:pilot");
    expect(r.after.order).not.toContain("M:pilot");
    roundTrips(s, r.steps);
  });

  test("begin refuses with a warning: no pilot block, already riding, Unpiloted", () => {
    for (const m of [
      unit("M", { base: { ...unit("M").base, pilotBlock: undefined } }),
      unit("M", { statuses: [{ name: "Unpiloted", expiry: { kind: "until_removed" } }] }),
    ]) {
      const r = run(field(m), [{ op: "begin_rodeo" }]);
      expect(r.steps).toEqual([]);
      expect(r.warnings.length).toBe(1);
    }
    const riding = run(field(unit("M")), [{ op: "begin_rodeo" }]).after;
    expect(run(riding, [{ op: "begin_rodeo" }]).steps).toEqual([]);
  });

  test("end from either side despawns the rider and clears the mech; a lockout lands only when asked", () => {
    const riding = run(field(unit("M")), [{ op: "begin_rodeo" }]).after;
    for (const self of ["M", "M:pilot"]) {
      const r = run(riding, [{ op: "end_rodeo" }], self);
      expect(r.after.combatants["M:pilot"]).toBeUndefined();
      expect(r.after.combatants["M"]!.statuses.some((x) => x.name === "Black Thumb Rodeo")).toBe(false);
      expect(r.after.combatants["M"]!.statuses.some((x) => x.name === "Rodeo Lockout")).toBe(false);
      roundTrips(riding, r.steps);
    }
    const forced = run(riding, [{ op: "end_rodeo", lockout: { status: "Rodeo Lockout", until: { kind: "turn", edge: "end", who: "target" } } }], "M:pilot");
    expect(forced.after.combatants["M"]!.statuses.find((x) => x.name === "Rodeo Lockout")?.appliedTurn).toBe(riding.activation.turnOrdinal);
  });

  test("end outside a rodeo emits nothing", () => {
    expect(run(field(unit("M")), [{ op: "end_rodeo" }]).steps).toEqual([]);
  });
});

describe("ungated forced_move immunity", () => {
  const immune: OverlayEntry = { id: "Unmovable", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "forced_move" }] } }] };
  const overlay = { ...SEED_OVERLAY, Unmovable: immune };
  const push: EffectAtom = { op: "forced_move", dist: 2, target: "target", away_from: "attacker" };

  test("blocks a push on the carrier, from a character of any size", () => {
    const s = field(unit("A", { pos: squareCell(1, 2) }), unit("T", { statuses: [{ name: "Unmovable", expiry: { kind: "until_removed" } }] }));
    const ctx: EffectContext = { state: s, actors: { self: "A", attacker: "A", target: "T" }, dice: scriptedDiceSource([]), overlay };
    const r = interpretEffect([push], ctx);
    expect(r.steps).toEqual([]);
    expect(r.warnings.join(" ")).toContain("can't be moved involuntarily");
  });

  test("CONTROL: without it the same push lands", () => {
    const s = field(unit("A", { pos: squareCell(1, 2) }), unit("T"));
    const ctx: EffectContext = { state: s, actors: { self: "A", attacker: "A", target: "T" }, dice: scriptedDiceSource([]), overlay };
    expect(interpretEffect([push], ctx).steps.some((st) => st.op === "forced_move" && st.to !== null)).toBe(true);
  });
});
