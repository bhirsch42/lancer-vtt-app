/**
 * `overwatchReach.ts` and the Overwatch offer that reads it (`projects/overwatch-mid-move.md` 3.1):
 * the offer says how far the mover is and which of the watcher's weapons reach it. The loadouts are
 * game night 2026-09-23's (Ronin's Carbon Fiber Sword, Little Red Bus's Shotgun + Charged Blade).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import { OVERWATCH_CHECKPOINT_CONSUMER, gatherMoveCheckpoint, type MoveCheckpointContext } from "./checkpointRegistry";
import { formatOverwatchReach, overwatchReachOf, overwatchWeaponThreats } from "./overwatchReach";

const at = (x: number, y: number): Cell => ({ grid: "square", x, y });

function weapon(w: { id: string; name: string; threat: number } & Partial<WeaponProfile>): WeaponProfile {
  const { id, name, threat, ...extra } = w;
  return { id, name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: threat }], ...extra };
}
const SWORD = weapon({ id: "sword", name: "Carbon Fiber Sword", threat: 2 });
const SHOTGUN = weapon({ id: "shotgun", name: "Shotgun", threat: 3 });
const BLADE = weapon({ id: "charged_blade", name: "Charged Blade", threat: 1 });
const HOWITZER = weapon({ id: "howitzer", name: "Howitzer", threat: 5, ordnance: true });
const HAMMER = weapon({ id: "hammer", name: "Demolition Hammer", threat: 2, mount: "Superheavy" });

function unit(id: string, opts: { side: "pc" | "npc"; pos: Cell; weapons?: WeaponProfile[]; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "mech",
    name: id === "lrb" ? "Little Red Bus" : id === "ronin" ? "Ronin" : id,
    pos: opts.pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: opts.side, ...(opts.weapons ? { weapons: opts.weapons } : {}) },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
  };
}

function encounterWith(combatants: Combatant[], activeId?: string): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (activeId === undefined) return s;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

function moveCtx(state: EncounterState, from: Cell): MoveCheckpointContext {
  return { state, declaredMove: { moverId: "lrb", from, to: at(20, 20) }, choices: undefined, interactive: true, dice: scriptedDiceSource([]) };
}

describe("overwatchWeaponThreats", () => {
  test("lists live, non-Ordnance weapons with their THREAT, in loadout order", () => {
    const c = unit("w", { side: "npc", pos: at(0, 0), weapons: [SHOTGUN, HOWITZER, BLADE] });
    expect(overwatchWeaponThreats(c)).toEqual([
      { weaponRef: "shotgun", name: "Shotgun", threat: 3 },
      { weaponRef: "charged_blade", name: "Charged Blade", threat: 1 },
    ]);
  });

  test("a destroyed weapon is left out; an all-Ordnance loadout threatens nothing (no unarmed fallback while armed)", () => {
    expect(overwatchWeaponThreats(unit("w", { side: "npc", pos: at(0, 0), weapons: [SHOTGUN, BLADE], resources: { "destroyed:shotgun": 1 } }))).toEqual([
      { weaponRef: "charged_blade", name: "Charged Blade", threat: 1 },
    ]);
    expect(overwatchWeaponThreats(unit("w", { side: "npc", pos: at(0, 0), weapons: [HOWITZER] }))).toEqual([]);
  });

  test("a Superheavy weapon is left out (Core p.70: Barrage only); a Superheavy-only loadout threatens nothing", () => {
    expect(overwatchWeaponThreats(unit("w", { side: "npc", pos: at(0, 0), weapons: [HAMMER, BLADE] }))).toEqual([
      { weaponRef: "charged_blade", name: "Charged Blade", threat: 1 },
    ]);
    expect(overwatchWeaponThreats(unit("w", { side: "npc", pos: at(0, 0), weapons: [HAMMER] }))).toEqual([]);
  });

  test("an empty loadout threatens 1 with the unarmed strike", () => {
    expect(overwatchWeaponThreats(unit("w", { side: "npc", pos: at(0, 0) }))).toEqual([{ weaponRef: undefined, name: "Unarmed strike", threat: 1 }]);
  });
});

describe("overwatchReachOf / formatOverwatchReach", () => {
  test("3 away: the Shotgun reaches, the Charged Blade does not", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(0, 0), weapons: [SHOTGUN, BLADE] }), unit("assault", { side: "npc", pos: at(3, 0) })]);
    const reach = overwatchReachOf(state, { watcherId: "lrb", targetId: "assault" });
    expect(reach).toEqual({ distance: 3, weapons: [{ weaponRef: "shotgun", name: "Shotgun", threat: 3 }] });
    expect(formatOverwatchReach(reach!)).toBe("(3 away; Shotgun, Threat 3)");
  });

  test("adjacent: both reach, joined with '; '", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(0, 0), weapons: [SHOTGUN, BLADE] }), unit("assault", { side: "npc", pos: at(1, 0) })]);
    expect(formatOverwatchReach(overwatchReachOf(state, { watcherId: "lrb", targetId: "assault" })!)).toBe("(1 away; Shotgun, Threat 3; Charged Blade, Threat 1)");
  });

  test("an unplaced target has no reach", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(0, 0), weapons: [SHOTGUN] })]);
    expect(overwatchReachOf(state, { watcherId: "lrb", targetId: "nobody" })).toBeUndefined();
  });
});

describe("the Overwatch offer names what reaches", () => {
  test("Ronin 2 from Little Red Bus's start square: the offer carries the reach and the prompt names it", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(8, 2), weapons: [SHOTGUN, BLADE] }), unit("ronin", { side: "npc", pos: at(10, 0), weapons: [SWORD] })], "lrb");
    const c = moveCtx(state, at(8, 2));
    const [offer, ...rest] = OVERWATCH_CHECKPOINT_CONSUMER.compile(c);
    expect(rest).toEqual([]);
    expect(offer!.overwatchReach).toEqual({ distance: 2, weapons: [{ weaponRef: "sword", name: "Carbon Fiber Sword", threat: 2 }] });
    expect(offer!.prompt(c)).toBe("Ronin may fire Overwatch at Little Red Bus (2 away; Carbon Fiber Sword, Threat 2) before it moves — take the shot?");
    // The halt the room routes carries the same text (the feed's decision line is built from it).
    let thrown: unknown;
    try {
      gatherMoveCheckpoint(c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    expect((thrown as NeedsDecisionSignal).prompt).toContain("(2 away; Carbon Fiber Sword, Threat 2)");
  });

  test("reach is measured from the declared `from`, not the mover's live `pos`", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(0, 5), weapons: [SHOTGUN] }), unit("ronin", { side: "npc", pos: at(10, 0), weapons: [SWORD] })], "lrb");
    const [offer] = OVERWATCH_CHECKPOINT_CONSUMER.compile(moveCtx(state, at(9, 0)));
    expect(offer!.overwatchReach?.distance).toBe(1);
  });

  test("a watcher armed only with a Superheavy weapon raises no offer (the take path would refuse it)", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(8, 2), weapons: [SHOTGUN] }), unit("demolisher", { side: "npc", pos: at(10, 0), weapons: [HAMMER] })], "lrb");
    expect(OVERWATCH_CHECKPOINT_CONSUMER.compile(moveCtx(state, at(8, 2)))).toEqual([]);
  });

  test("a watcher whose weapons all fall short raises no offer", () => {
    const state = encounterWith([unit("lrb", { side: "pc", pos: at(7, 0), weapons: [SHOTGUN] }), unit("ronin", { side: "npc", pos: at(10, 0), weapons: [SWORD] })], "lrb");
    expect(OVERWATCH_CHECKPOINT_CONSUMER.compile(moveCtx(state, at(7, 0)))).toEqual([]);
  });
});
