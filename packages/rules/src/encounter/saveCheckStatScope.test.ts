/**
 * The save-STAT-scope strip has to reach `saves.ts`'s `resolveSaveEnds` and `contest.ts`'s
 * `resolveContest`, the two save/check sites whose GATHER was widened
 * (`pilotModifierSaveCheckGather.test.ts`) while the STAT-scope strip stayed wired only at
 * `interpretForceSaveRoll` (`interpret.ts`). Unstripped, a talent-borne stat-scoped modifier
 * (t_ace:1's "Agility checks and saves +1 Accuracy") applies UNSCOPED at both these sites — a
 * reachable over-grant (a Flying Ace pilot's +1 would apply to a NON-Agility `save_ends` re-save
 * or opposed check too). This file proves both directions at both sites. (The strip is
 * `modifiers.ts`'s single `scopeSaveModifiers`, keyed on
 * `ModifierContribution.saveScope.stat`.)
 *
 * `contest.ts`'s `rollSide` always has a real `axis` to scope against (a contest consumer
 * always resolves one, e.g. Search's `"systems"`/`"agility"`) — so its matching/mismatching
 * tests are both production-reachable as written.
 *
 * `saves.ts`'s `resolveSaveEnds` scopes each re-save against its own instance's `expiry.stat`
 * (the causing `force_save`'s HASE axis, `decisions/0163` D4). An axis-less instance scopes
 * against `ResolveSaveEndsArgs.stat` when a caller passes one, else strips every stat-scoped facet.
 * The last describe drives the production path (`refereeCommand`'s `activate_unit` chain) with the
 * shipped `t_ace:1` entry: a Flying Ace re-saving an Agility `save_ends` status gets its +1.
 *
 * **Red witnesses (measured).** Folding with `foldFor(scopeStat)` instead of `foldFor(stat ??
 * scopeStat)` in `resolveSaveEnds` reddens the per-instance describe (accuracy 0, expected 1). Dropping
 * `overlay: ctx.overlay` from `tickSaveEndsInto` reddens the production-path positive (no
 * `t_ace:1` contribution): the re-save folded only `SEED_OVERLAY`, which carries no talent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveSaveEnds } from "./saves";
import { resolveContest } from "./contest";
import { parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { refereeCommand } from "./referee/refereeCommand";

const ACTOR = "gm";

// The SAME shape t_ace:1's real save/check clause ships (`saveCheckBonus: 1,
// saveScope: { stat: "agility" }`) — this file proves the ENGINE strip, not pack content.
const ACE_STYLE_BOON: OverlayEntry = {
  id: "t_test_ace_style:1",
  effects: [{ kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { stat: "agility" } } }],
};
const OVERLAY = { ...SEED_OVERLAY, [ACE_STYLE_BOON.id]: ACE_STYLE_BOON };

/** A combatant carrying the talent via `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES. */
function mechWithTalent(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      pilotEffectIds: [ACE_STYLE_BOON.id],
      ...over,
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

// ── site: resolveSaveEnds (saves.ts) — axis-less instance, no stat fed ─────────────────

describe("saveScope.stat widening — site: resolveSaveEnds, an AXIS-LESS instance with no `stat` argument", () => {
  test("the t_ace-style Agility-scoped boon is WITHHELD — an unproven stat never over-grants", () => {
    const b = mechWithTalent("B");
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const state = arena(b);
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]), overlay: OVERLAY })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    // Unstripped this reads `1` (the over-grant) — the scripted dice list has
    // only ONE die (no accuracy die) specifically because a scoped-away modifier should draw
    // no extra die; a lingering over-grant would throw (scriptedDiceSource exhausted).
    expect(save?.accuracy).toBe(0);
  });
});

// ── site: resolveSaveEnds (saves.ts) — explicit stat argument (proves the strip is wired) ──

describe("saveScope.stat widening — site: resolveSaveEnds, explicit `stat` argument (proves the MATCHING branch is genuinely wired)", () => {
  test("a MATCHING stat APPLIES the scoped +1 Accuracy", () => {
    const b = mechWithTalent("B");
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const state = arena(b);
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1, 1]), overlay: OVERLAY, stat: "agility" })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(1);
  });

  test("a NON-matching stat WITHHOLDS the scoped +1 Accuracy", () => {
    const b = mechWithTalent("B");
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const state = arena(b);
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]), overlay: OVERLAY, stat: "hull" })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(0);
  });
});

// ── site: resolveSaveEnds (saves.ts) — each re-save scoped to its OWN instance's stat ──

describe("saveScope.stat — site: resolveSaveEnds, scoped per instance by `expiry.stat` (no `stat` argument)", () => {
  test("an AGILITY save_ends instance gets the Agility-scoped +1 Accuracy", () => {
    const b = mechWithTalent("B");
    b.statuses = [{ name: "Test Agility Marker", expiry: { kind: "save_ends", stat: "agility" } }];
    const r = resolveSaveEnds({ state: arena(b), combatantId: "B", dice: scriptedDiceSource([1, 1]), overlay: OVERLAY })!;
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(1);
  });

  test("a HULL instance and an AGILITY instance in one turn-start: only the Agility re-save gets the +1", () => {
    const b = mechWithTalent("B");
    b.statuses = [
      { name: "Test Hull Marker", expiry: { kind: "save_ends", stat: "hull" } },
      { name: "Test Agility Marker", expiry: { kind: "save_ends", stat: "agility" } },
    ];
    // Hull: one d20 and no accuracy die; Agility: d20 + one accuracy die. A stray accuracy die on
    // the Hull save would shift every later draw and exhaust the list.
    const r = resolveSaveEnds({ state: arena(b), combatantId: "B", dice: scriptedDiceSource([1, 1, 1]), overlay: OVERLAY })!;
    const saves = r.steps.filter((s) => s.op === "save") as { against?: string; accuracy: number }[];
    expect(saves.map((s) => [s.against, s.accuracy])).toEqual([
      ["hull", 0],
      ["agility", 1],
    ]);
  });
});

// ── site: resolveContest (contest.ts) — axis is always real, so both directions are production-reachable ──

describe("saveScope.stat widening — site: resolveContest (opposed check, `axis` is a real production value)", () => {
  test("a MATCHING axis APPLIES the scoped +1 Accuracy to that side's roll", () => {
    const a = mechWithTalent("A");
    const bystander = mechWithTalent("B", { pilotEffectIds: [] });
    const state = arena(a, bystander);
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "agility", // matches the boon's saveScope.stat
      defenderAxis: "hull",
      dice: scriptedDiceSource([10, 1, 5]), // A: d20=10 + accuracy die -> 11; B: d20=5 -> 5
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(1);
    expect(outcome.step.challengerRoll.total).toBe(11);
  });

  test("a NON-matching axis WITHHOLDS the scoped +1 Accuracy — the over-grant, now pinned closed", () => {
    const a = mechWithTalent("A");
    const bystander = mechWithTalent("B", { pilotEffectIds: [] });
    const state = arena(a, bystander);
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "hull", // does NOT match the boon's saveScope.stat ("agility")
      defenderAxis: "agility",
      // A's list has only ONE die (no accuracy die) — a lingering over-grant would draw a
      // second die and throw (scriptedDiceSource exhausted).
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });
});

// ── the production path: refereeCommand's turn-start re-save, with the SHIPPED t_ace:1 ──

describe("t_ace:1 Acrobatics on a save_ends re-save — production path (refereeCommand activate_unit, shipped entry)", () => {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay/t_ace-1.json");
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")));
  if (!gated.success) throw new Error(`shipped t_ace-1 failed the schema gate: ${gated.error}`);
  const overlay = { ...SEED_OVERLAY, "t_ace:1": gated.data };

  function turnStartSave(flying: boolean, dice: number[]) {
    const ace = mechWithTalent("ace", { pilotEffectIds: ["t_ace:1"] });
    ace.statuses = [
      ...(flying ? [{ name: "Flying", expiry: { kind: "until_removed" as const } }] : []),
      { name: "Test Agility Marker", expiry: { kind: "save_ends", stat: "agility" } },
    ];
    const plan = refereeCommand(arena(ace), { type: "activate_unit", actorId: ACTOR, combatantId: "ace" }, { actorId: ACTOR, dice: scriptedDiceSource(dice), overlay });
    if (plan.rejection) throw new Error(plan.rejection.message);
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    return steps.find((st) => st.op === "save") as { against?: string; accuracy: number; accuracyContributions?: { name: string; value: number }[] } | undefined;
  }

  test("a Flying Ace re-saving an Agility save_ends status rolls with +1 Accuracy", () => {
    const save = turnStartSave(true, [5, 3]);
    expect(save?.against).toBe("agility");
    expect(save?.accuracy).toBe(3); // the one accuracy d6
    expect(save?.accuracyContributions?.map((c) => [c.name, c.value])).toEqual([["t_ace:1", 1]]);
  });

  test("control: the same Ace, not Flying, rolls the re-save flat", () => {
    const save = turnStartSave(false, [5]);
    expect(save?.accuracy).toBe(0);
    expect(save?.accuracyContributions ?? []).toEqual([]);
  });
});
