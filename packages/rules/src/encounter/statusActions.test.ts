/**
 * `ll1-invade-options` 3.1: the `skill_check` atom and the status action vector. A status whose
 * entry authors a `kind:"action"` clause gives its carrier, and only its carrier, a bar row and a
 * legal `request_activate`; the clause's `skill_check` rolls `d20 + saveBonusFor(self, skill)` vs 10.
 * The status entry is synthetic; Hack/Slash, the first real one, is `talents/hacker.2.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type SaveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { enumerateActions } from "./actionRegistry";
import { isActivateActionLegal } from "./economy";
import { SEED_OVERLAY, interpretEffect, parseOverlayEntry, type LoadedOverlay, type OverlayEntry, type SkillCheckAtom } from "./effects";
import { refereeIntent } from "./referee/refereeIntent";

const compendium = loadCoreCompendium();
const HEX = "Test Hex";

const HEX_ENTRY: OverlayEntry = {
  id: HEX,
  effects: [
    {
      kind: "action",
      activation: "quick",
      name: "Shake it off",
      effect: [{ op: "skill_check", skill: "systems", on_pass: [{ op: "remove_status", status: HEX, target: "self" }] }],
    },
  ],
};

const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [HEX]: HEX_ENTRY };
/** The clause's activation id, `<status>#<name>`. */
const SHAKE = `${HEX}#Shake it off`;

function mech(id: string, over: Partial<Combatant["base"]> = {}, hexed = false): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: hexed ? [{ name: HEX, source: "B", expiry: { kind: "until_removed" } }] : [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  cs.forEach((c, i) => {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: c.id, to: squareCell(i * 3, 0) })).state;
  });
  return s;
}

describe("skill_check", () => {
  const CHECK: SkillCheckAtom = {
    op: "skill_check",
    skill: "systems",
    on_pass: [{ op: "add_status", status: "Passed", target: "self" }],
    on_fail: [{ op: "add_status", status: "Failed", target: "self" }],
  };

  /** A rolls with Systems 2; B, the target, has Systems 6, which must not count. */
  const run = (d20: number) => {
    const state = arena(mech("A", { systems: 2 }), mech("B", { systems: 6 }));
    return interpretEffect([CHECK], { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([d20]) });
  };

  test("the schema accepts it", () => {
    expect(parseOverlayEntry(HEX_ENTRY).success).toBe(true);
  });

  test("self rolls d20 + its own skill vs 10; 8 + 2 passes and runs on_pass", () => {
    const r = run(8);
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ actor: "A", against: "systems", d20: 8, bonus: 2, total: 10, dc: 10, result: "pass" });
    expect(r.steps.filter((s) => s.op === "status_add").map((s) => (s as { status: string }).status)).toEqual(["Passed"]);
  });

  test("7 + 2 fails and runs on_fail", () => {
    const r = run(7);
    expect(r.steps.find((s): s is SaveStep => s.op === "save")?.result).toBe("fail");
    expect(r.steps.filter((s) => s.op === "status_add").map((s) => (s as { status: string }).status)).toEqual(["Failed"]);
  });
});

describe("the status action vector", () => {
  const rows = (c: Combatant) => enumerateActions({ combatant: c, compendium, overlay: OVERLAY, state: arena(c) });

  test("the status's carrier gets one row, named by its clause", () => {
    const row = rows(mech("A", {}, true)).find((d) => d.id === SHAKE);
    expect(row).toMatchObject({ name: "Shake it off", sourceName: HEX, cost: "Quick", category: "STATUS", route: "activate", resolvable: true, targeting: "self" });
  });

  test("a combatant without the status gets no row", () => {
    expect(rows(mech("A")).some((d) => d.id === SHAKE)).toBe(false);
  });

  test("only the carrier may activate it", () => {
    const state = arena(mech("A", {}, true), mech("B"));
    expect(isActivateActionLegal({ state, actorId: "A", queriedId: SHAKE, overlay: OVERLAY })).toBe(true);
    expect(isActivateActionLegal({ state, actorId: "B", queriedId: SHAKE, overlay: OVERLAY })).toBe(false);
  });

  /** The carrier's activate through the referee: a pass clears the status, a fail keeps it. */
  const activate = (actor: string, d20: number) => {
    const state = arena(mech("A", { systems: 1 }, true), mech("B"));
    const plan = refereeIntent(state, { type: "request_activate", actor, action: SHAKE }, { actorId: actor, dice: scriptedDiceSource([d20]), overlay: OVERLAY, checkpointConsumers: [] });
    return { plan, hexed: plan.finalState.combatants.A!.statuses.some((s) => s.name === HEX) };
  };

  test("a passed check clears the status; a failed one keeps it", () => {
    expect(activate("A", 9).hexed).toBe(false);
    expect(activate("A", 8).hexed).toBe(true);
  });

  test("another combatant's activate is refused", () => {
    expect(activate("B", 20).plan.rejection?.message).toContain(`does not carry "${SHAKE}"`);
  });
});
