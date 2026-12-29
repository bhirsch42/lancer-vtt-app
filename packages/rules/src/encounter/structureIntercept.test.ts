/**
 * The **structure-loss interception window**, engine tier
 * (`projects/track-damage-event-family.md` Phase 2 step 6).
 *
 * Subject: `resolveDamageCascade`'s call to `gatherStructureIntercept`, between the structure point
 * being marked and the Structure Damage table being rolled. The claims this file pins:
 *
 *   1. **Ordering.** The interception prompt is raised BEFORE the System Trauma "which system do
 *      you destroy" prompt. That is the defect the developer hit at the table — being asked which
 *      system to lose to a hit Custom Paint Job was about to shrug off — and it is the single thing
 *      here most worth pinning.
 *   2. **The success case.** A 6 returns the carrier to 1 HP, gives the structure point back, and
 *      the Structure Damage table is never rolled at all (no `table_check` step, no System Trauma
 *      prompt).
 *   3. **The failure case.** A roll under 6 still burns the charge, the structure point stands, and
 *      the table follows normally.
 *   4. **The charge gates a second proc**, both across encounters (a spent `affordanceState` count) and
 *      within ONE multi-structure cascade (the cascade-local accumulator).
 *   5. **Eligibility is derived, not hardcoded.** A carrier spawned with no overlay freezes no cap
 *      and is offered nothing — the same combatant, the same system, the same code path.
 *   6. **The record-only `intercept` witness** (`resolution-narration` 3.3). Every RAISED offer
 *      leaves one — fired-and-made-it, fired-and-failed, and offered-then-declined — carrying the
 *      die, the threshold, the face and the verdict, so a reader can say why a structure point stood
 *      or did not without parsing the advisory prose. The non-interactive default decline leaves
 *      NONE (nothing was offered to anybody), and the advisory `warnings` are unchanged: the step is
 *      purely additive, and the last describe block below pins their exact bytes to prove it.
 *
 * **Reachability convention** (`decisions/0083`): every carrier below is a REAL `spawnMech`'d
 * Everest whose loadout equips `ms_custom_paint_job`, never a hand-stamped affordance record and
 * never a `pilotEffectIds` injection — the cap has to travel the real
 * authored-clause → `parseOverlayEntry` → `freezeOverlayAffordances` path or this file proves
 * nothing about whether a real Fire Horse can reach the window.
 *
 * The overlay entry is hand-built here (through the REAL schema gate) rather than read off
 * `packs/`, because `packages/rules` does not depend on the pack workspace. The shipped clause is
 * held against the built-in offer one tier up, by
 * `packs/core-rulebook/entries/systems/custom-paint-job.test.ts`'s drift pin.
 *
 * `scriptedDiceSource` throws on exhaustion, so every test here is its own re-draw tripwire: an
 * extra draw fails loudly rather than silently consuming a later fixture value.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Combatant, PilotData, ResolvedStep, WeaponProfile } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, findAffordance } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, resolve } from "./resolve";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects";
import { parseOverlayEntry } from "./effects/schema";
import { mergeOverlays, type LoadedOverlay } from "./effects/loader";
import { SEED_OVERLAY } from "./effects";
import { spawnMech } from "./spawn";
import { resolveDamageCascade, systemTraumaPromptId } from "./tables";
import { structureInterceptPromptId } from "./structureIntercept";

const EVEREST = "mf_standard_pattern_i_everest";
const PAINT_JOB = "ms_custom_paint_job";
/**
 * A second, ORDINARY system on the carrier — the System Trauma destroy target the ordering proof
 * needs. `ms_custom_paint_job` itself is `tg_indestructible` in `lancer-data`, so it can never be a
 * valid "of your choice" pick; a carrier equipping only it escalates every System Trauma row to a
 * Direct Hit and raises no prompt to be ordered against.
 */
const FLIGHT_SYSTEM = "ms_type_i_flight_system";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const CONSUMED_KEY = PAINT_JOB_ACTION;

const compendium = loadCoreCompendium();

/** Force a hand-authored entry through the REAL schema gate — a fixture that can't pass the gate is a broken fixture. */
function gated(raw: unknown) {
  const r = parseOverlayEntry(raw);
  if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
  return r.data;
}

/** The shipped shape of `packs/core-rulebook/sidecar/overlay/ms_custom_paint_job.json`, gated. */
const PAINT_JOB_ENTRY = gated({
  id: PAINT_JOB,
  effects: [
    {
      kind: "action",
      activation: "reaction",
      limitedUses: { max: 1 },
      effect: [
        {
          op: "choose",
          prompt: "custom_paint_job",
          options: [
            {
              id: "use",
              label: "Scratch the paint (spend the charge, roll 1d6)",
              effect: [{ op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", val: 1, target: "self" }] }],
            },
            { id: "save", label: "Save it", effect: [] },
          ],
        },
      ],
    },
  ],
});

const OVERLAY: LoadedOverlay = mergeOverlays(SEED_OVERLAY, { [PAINT_JOB]: PAINT_JOB_ENTRY });

/** A real level-2 GMS Everest pilot equipping exactly `systems`. */
function mechPilot(systems: string[]): PilotData {
  return {
    id: "p1",
    callsign: "FIRE HORSE",
    name: "Brin",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Fire Horse",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

/** Spawn the real carrier. `overlay` omitted ⇒ the honest no-cap degrade (the derivation control). */
function carrier(args: { overlay?: LoadedOverlay; affordanceState?: Record<string, { uses?: number }> } = {}): Combatant {
  const r = spawnMech({ combatantId: "A", pilotData: mechPilot([PAINT_JOB, FLIGHT_SYSTEM]), mechIdx: 0, compendium, ...(args.overlay ? { overlay: args.overlay } : {}) });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  const c = r.value;
  if (!args.affordanceState) return c;
  return { ...c, current: { ...c.current, affordanceState: { ...c.current.affordanceState, ...args.affordanceState } } };
}

/** The prompt id the interception raises for `A` at a given remaining-structure value. */
const cpjPromptId = (remainingStructure: number) => structureInterceptPromptId("custom_paint_job", "A", remainingStructure);

/** Run the cascade and return the `NeedsDecisionSignal` it halted on, or throw if it didn't halt. */
function haltedOn(args: { target: Combatant; amount: number; dice: number[]; choices?: Record<string, string> }): NeedsDecisionSignal {
  try {
    resolveDamageCascade({
      target: args.target,
      amount: args.amount,
      dice: scriptedDiceSource(args.dice),
      interactive: true,
      turnOrdinal: 0,
      ...(args.choices ? { choices: args.choices } : {}),
    });
  } catch (e) {
    if (e instanceof NeedsDecisionSignal) return e;
    throw e;
  }
  throw new Error("expected the cascade to halt on a needs_decision, but it resolved");
}

function cascade(args: { target: Combatant; amount: number; dice: number[]; choices?: Record<string, string>; interactive?: boolean }) {
  return resolveDamageCascade({
    target: args.target,
    amount: args.amount,
    dice: scriptedDiceSource(args.dice),
    turnOrdinal: 0,
    ...(args.interactive === false ? {} : { interactive: true }),
    ...(args.choices ? { choices: args.choices } : {}),
  });
}

const opsOf = (steps: ResolvedStep[]) => steps.map((s) => s.op);

describe("the interception window is reached BEFORE the Structure Damage table", () => {
  test("an unanswered cascade halts on the CUSTOM PAINT JOB prompt, not the System Trauma prompt — and has drawn NO dice yet", () => {
    const c = carrier({ overlay: OVERLAY });
    // Zero scripted dice: if anything drew a die before the prompt was raised, `scriptedDiceSource`
    // throws "exhausted" instead of halting — the direct engine-tier witness for the rule that an
    // offer's d6 is rolled only AFTER its answer is known.
    const halt = haltedOn({ target: c, amount: c.base.maxHp, dice: [] });
    expect(halt.promptId).toBe(cpjPromptId(c.base.maxStructure! - 1));
    expect(halt.who).toBe("A");
    expect(halt.options?.map((o) => o.id)).toEqual(["use", "save"]);
  });

  test("the two prompts come in order: Custom Paint Job first, and System Trauma only once that answer is in hand", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    // Leg 1 — nothing answered: the FIRST halt is the interception's.
    expect(haltedOn({ target: c, amount: c.base.maxHp, dice: [] }).promptId).toBe(cpjPromptId(remaining));
    // Leg 2 — that one answered: the NEXT halt is System Trauma's. Structure check pool 1d6 = 3
    // (2-4 ⇒ System Trauma), category 1d6 = 5 (4-6 ⇒ a system).
    const second = haltedOn({ target: c, amount: c.base.maxHp, dice: [3, 5], choices: { [cpjPromptId(remaining)]: "save" } });
    expect(second.promptId).toBe(systemTraumaPromptId("A", remaining));
  });
});

describe("the 6: back to 1 HP, the damage ignored, the table never rolled", () => {
  test("'use' + a 6 restores the structure point, sets HP to 1, spends the charge, and emits NO table_check at all", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    // One die only — the interception's own d6. A structure-check pool draw would exhaust the source.
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [6], choices: { [cpjPromptId(remaining)]: "use" } });

    expect(r.destroyed).toBe(false);
    expect(opsOf(r.steps)).toEqual(["hp_delta", "structure_delta", "affordance_use_set", "intercept", "hp_delta", "structure_delta"]);
    // hp: maxHp → 0, then → 1. structure: -1, then +1 (net zero).
    expect(r.steps[0]).toEqual({ op: "hp_delta", target: "A", delta: -c.base.maxHp });
    expect(r.steps[1]).toEqual({ op: "structure_delta", target: "A", delta: -1 });
    expect(r.steps[4]).toEqual({ op: "hp_delta", target: "A", delta: 1 });
    expect(r.steps[5]).toEqual({ op: "structure_delta", target: "A", delta: 1 });
    // The charge burns from genuine absence — a pristine carrier has no `affordanceState` entry at all,
    // so the step carries no `prev` and its inverse restores absence rather than an explicit 0.
    expect(r.steps[2]).toEqual({ op: "affordance_use_set", target: "A", key: CONSUMED_KEY, uses: 1 });
    // The record-only witness sits between the charge spend and the HP restore, and carries the
    // whole story the advisory warning used to be the only home for.
    expect(r.steps[3]).toEqual({
      op: "intercept", target: "A", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, roll: 6, ignored: true,
    });
    expect(r.steps[3]).not.toHaveProperty("declined");
    // No Structure Damage table row was ever rolled.
    expect(r.steps.some((s) => s.op === "table_check")).toBe(false);
  });

  test("excess damage past the intercepted point is discarded — 'ignore the damage' ends the whole cascade", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    const r = cascade({ target: c, amount: c.base.maxHp * 3, dice: [6], choices: { [cpjPromptId(remaining)]: "use" } });
    expect(opsOf(r.steps)).toEqual(["hp_delta", "structure_delta", "affordance_use_set", "intercept", "hp_delta", "structure_delta"]);
  });
});

describe("a failed roll: the charge still burns, and the table follows", () => {
  test("'use' + a 3 spends the charge, leaves the structure point marked, and rolls the Structure Damage table", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    // d6 = 3 (the interception, failed), then the structure-check pool 1d6 = 5 ⇒ Glancing Blow.
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [3, 5], choices: { [cpjPromptId(remaining)]: "use" } });

    expect(r.destroyed).toBe(false);
    expect(opsOf(r.steps)).toEqual(["hp_delta", "structure_delta", "affordance_use_set", "intercept", "table_check", "status_add", "hp_delta"]);
    expect(r.steps[2]).toEqual({ op: "affordance_use_set", target: "A", key: CONSUMED_KEY, uses: 1 });
    // The failed roll is on the record just as loudly as a successful one — the charge was spent and
    // the die came up short, and a reader can say so without parsing the advisory warning.
    expect(r.steps[3]).toEqual({
      op: "intercept", target: "A", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, roll: 3, ignored: false,
    });
    expect(r.steps.find((s) => s.op === "table_check")).toMatchObject({ kind: "structure_damage", row: "Glancing Blow" });
    // No compensating structure restore — the point stands.
    expect(r.steps.filter((s) => s.op === "structure_delta")).toEqual([{ op: "structure_delta", target: "A", delta: -1 }]);
  });

  test("'save' costs nothing at all — no ledger write, and the table follows", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    // Positive control: unanswered, this cascade halts on the offer — so "no ledger write" below is
    // a declined offer, not an absent one.
    expect(haltedOn({ target: c, amount: c.base.maxHp, dice: [] }).promptId).toBe(cpjPromptId(remaining));
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [5], choices: { [cpjPromptId(remaining)]: "save" } });
    // "Costs nothing" is about STATE, and it still holds: no ledger write, no HP/structure change of
    // its own. The declined offer does leave a record-only witness — the developer's rule is that a
    // player never wonders whether an ability fired, so a decline logs as loudly as a proc.
    expect(opsOf(r.steps)).toEqual(["hp_delta", "structure_delta", "intercept", "table_check", "status_add", "hp_delta"]);
    expect(r.steps.some((s) => s.op === "affordance_use_set")).toBe(false);
    expect(r.steps[2]).toEqual({
      op: "intercept", target: "A", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, ignored: false, declined: true,
    });
    // No die was drawn, so no face is recorded — an explicit `0` would be indistinguishable from a
    // real roll. The single scripted `5` above is the structure-check pool's, not the offer's:
    // `scriptedDiceSource` would have thrown on exhaustion if the decline had drawn one.
    expect(r.steps[2]).not.toHaveProperty("roll");
  });
});

describe("the charge gates a second proc", () => {
  test("a carrier whose affordanceState count is already spent is never offered the interception — the cascade halts on System Trauma instead", () => {
    const remaining = carrier().base.maxStructure! - 1;
    // The positive control that gives the negative its meaning: the SAME carrier with the charge
    // unspent is offered the interception first. Without it, "halts on System Trauma" would also be
    // true of a build where the window does not exist at all.
    expect(haltedOn({ target: carrier({ overlay: OVERLAY }), amount: 15, dice: [] }).promptId).toBe(cpjPromptId(remaining));
    const spent = carrier({ overlay: OVERLAY, affordanceState: { [CONSUMED_KEY]: { uses: 1 } } });
    expect(haltedOn({ target: spent, amount: spent.base.maxHp, dice: [3, 5] }).promptId).toBe(systemTraumaPromptId("A", remaining));
  });

  test("WITHIN one multi-structure cascade the offer is raised ONCE: the second structure point sees the cascade-local spend, not a second charge", () => {
    const c = carrier({ overlay: OVERLAY });
    const first = c.base.maxStructure! - 1;
    // Two structure points in one hit. Point 1: interception answered 'use', d6 = 2 (failed) ⇒ the
    // charge burns; structure pool 1d6 = 5 ⇒ Glancing Blow. Point 2: NO interception draw at all
    // (the offer is gone), structure pool 2d6 = 5,5 ⇒ Glancing Blow. Six values would over-script;
    // five is the exact budget, so a re-offered second proc exhausts the source and fails loudly.
    const r = cascade({
      target: c,
      amount: c.base.maxHp * 2,
      dice: [2, 5, 5, 5],
      choices: { [cpjPromptId(first)]: "use" },
    });
    expect(r.steps.filter((s) => s.op === "affordance_use_set")).toEqual([
      { op: "affordance_use_set", target: "A", key: CONSUMED_KEY, uses: 1 },
    ]);
    expect(r.steps.filter((s) => s.op === "table_check")).toHaveLength(2);
    // Exactly ONE record too — the witness follows the offer, so a re-offered second proc would
    // show up here as a second `intercept` even if it somehow drew no die.
    expect(r.steps.filter((s) => s.op === "intercept")).toHaveLength(1);
  });

  test("a DECLINED offer is not re-raised for the remaining points of the same hit either", () => {
    const c = carrier({ overlay: OVERLAY });
    const first = c.base.maxStructure! - 1;
    // The positive control first: with NOTHING answered, point 1 does raise the offer.
    expect(haltedOn({ target: c, amount: c.base.maxHp * 2, dice: [] }).promptId).toBe(cpjPromptId(first));
    // Point 1: 'save' (no draw). Structure pool 1d6 = 5. Point 2: structure pool 2d6 = 5,5. If the
    // offer were re-raised at point 2 the cascade would halt on a prompt instead of resolving.
    const r = cascade({ target: c, amount: c.base.maxHp * 2, dice: [5, 5, 5], choices: { [cpjPromptId(first)]: "save" } });
    expect(r.steps.some((s) => s.op === "affordance_use_set")).toBe(false);
    expect(r.steps.filter((s) => s.op === "table_check")).toHaveLength(2);
    // One declined record, for the one offer that was actually raised.
    expect(r.steps.filter((s) => s.op === "intercept")).toHaveLength(1);
  });
});

describe("eligibility is DERIVED from the frozen authored data, never a hardcoded id", () => {
  test("the same carrier spawned with NO overlay freezes no cap and is offered nothing — it halts straight on System Trauma", () => {
    const c = carrier();
    const remaining = c.base.maxStructure! - 1;
    // Positive control: the identical loadout WITH the overlay is offered the interception, so the
    // negative below isolates the frozen cap and nothing else.
    expect(haltedOn({ target: carrier({ overlay: OVERLAY }), amount: c.base.maxHp, dice: [] }).promptId).toBe(cpjPromptId(remaining));
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.cap).toBeUndefined();
    expect(haltedOn({ target: c, amount: c.base.maxHp, dice: [3, 5] }).promptId).toBe(systemTraumaPromptId("A", remaining));
  });

  test("the cap the offer reads is the one the authored `limitedUses` facet froze", () => {
    expect(findAffordance(carrier({ overlay: OVERLAY }).base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
  });

  test("a NON-interactive cascade is byte-identical to no window at all — default decline, no steps, no draw", () => {
    const c = carrier({ overlay: OVERLAY });
    // Positive control: the SAME carrier, the SAME damage, `interactive: true` ⇒ the offer is raised.
    expect(haltedOn({ target: c, amount: c.base.maxHp, dice: [] }).promptId).toBe(cpjPromptId(c.base.maxStructure! - 1));
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [5], interactive: false });
    expect(opsOf(r.steps)).toEqual(["hp_delta", "structure_delta", "table_check", "status_add", "hp_delta"]);
    expect(r.steps.some((s) => s.op === "affordance_use_set")).toBe(false);
    // Not even the record-only witness: nothing was OFFERED to anybody here (no prompt was raised),
    // so "offered, declined" would be a lie. This is the assertion that keeps a non-interactive
    // cascade byte-identical to one with no interception window at all.
    expect(r.steps.some((s) => s.op === "intercept")).toBe(false);
  });
});

/**
 * The `intercept` step is **ADDITIVE**: it records a fact that previously lived only in the advisory
 * `warnings` prose, and removes nothing. A `--json`-tier consumer of `warnings` — the CLI, the GM
 * log — keeps seeing exactly the bytes it saw before. Pinned rather than asserted in a doc comment,
 * because "nothing is removed" is the kind of claim that quietly stops being true.
 */
describe("the advisory warnings are unchanged by the record", () => {
  test("a successful interception still emits its exact prose warning, alongside the record", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [6], choices: { [cpjPromptId(remaining)]: "use" } });
    expect(r.warnings).toEqual([
      "Custom Paint Job: Fire Horse rolled a 6 — the hit simply scratched the paint. Back to 1 HP, and the structure damage is ignored.",
    ]);
  });

  test("a failed roll still emits its exact prose warning, alongside the record", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [3, 5], choices: { [cpjPromptId(remaining)]: "use" } });
    expect(r.warnings).toContain(
      "Custom Paint Job: Fire Horse spent its charge and rolled 3 — no good. The structure damage stands.",
    );
  });

  test("a decline emitted no warning before and still emits none — the record is the only place it is said", () => {
    const c = carrier({ overlay: OVERLAY });
    const remaining = c.base.maxStructure! - 1;
    const r = cascade({ target: c, amount: c.base.maxHp, dice: [5], choices: { [cpjPromptId(remaining)]: "save" } });
    expect(r.warnings.filter((w) => w.startsWith("Custom Paint Job:"))).toEqual([]);
    expect(r.steps.filter((s) => s.op === "intercept")).toHaveLength(1);
  });
});

// ll1-readiness 1.13: Brace and Custom Paint Job on one hit. Brace's window opens when the damage is
// rolled, before mitigation; Custom Paint Job's when the mitigated damage would take structure. So
// Brace is asked first, and Custom Paint Job is asked against the halved damage, or not at all
// when the halved hit no longer reaches structure.
describe("Brace, then Custom Paint Job, on one hit", () => {
  const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 0, sides: 6, bonus: 10, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const shooter: Combatant = {
    id: "X", kind: "mech", name: "X", base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [GUN] }, current: { hp: 20, heat: 0 }, statuses: [],
  };
  function hitAt(hp: number, choices: Record<string, string>) {
    const target = carrier({ overlay: OVERLAY });
    let state = emptyEncounter("enc", "Arena");
    for (const c of [shooter, { ...target, base: { ...target.base, armor: 0 }, current: { ...target.current, hp } }]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "X" })).state;
    return resolve({ state, intent: { type: "request_attack", attacker: "X", target: { kind: "unit", id: "A" }, accuracy: 0, choices }, input: diceInputSource(scriptedDiceSource([20, 3, 5])), effects: { overlay: OVERLAY, interactive: true } });
  }

  test("Brace is asked first, showing the rolled damage", () => {
    const r = hitAt(4, {});
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe("brace:A");
    expect(r.incomingDamage).toBeDefined();
  });

  test("braced, the halved 5 still breaks 4 HP: Custom Paint Job is asked next", () => {
    const r = hitAt(4, { "brace:A": "brace" });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(cpjPromptId(carrier({ overlay: OVERLAY }).base.maxStructure! - 1));
  });

  test("braced, the halved 5 leaves 6 HP standing: Custom Paint Job is never asked, and the hit lands as 5", () => {
    const r = hitAt(6, { "brace:A": "brace" });
    if (r.kind !== "resolved") throw new Error(r.kind);
    expect(r.steps.find((st) => st.op === "hp_delta" && st.target === "A")).toMatchObject({ delta: -5 });
    expect(r.steps.some((st) => st.op === "status_add" && st.status === "Braced")).toBe(true);
  });
});
