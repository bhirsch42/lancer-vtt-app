/**
 * Entry test — `t_hacker:1` (Hacker rank 1): "When you hit with a tech attack that consumes
 * Lock On, your target must choose to either take 2 Heat or be pushed 3 spaces in a
 * direction of your choice."
 *
 * **The two original demands mechanize via the engine half shipped in LL0 DSL Primitives VI, P1
 * (2026-07-22)** — that pass cleared the entry WITH a residual, which Primitives VIII then
 * drained (see below):
 *   - **`tech_attack`** — `ctx.techAttack`, set from `intent.tech === true`, threaded into
 *     `PredicateContext` at every fire site (mirrors `rangedAttack`/`weaponType`).
 *   - **`choose`'s `actor: "target"`** — routes an unanswered choice's `NeedsDecisionSignal.who`
 *     to the resolution's target (byte-compatible default for every pre-existing `choose` site).
 *
 * "Consumes Lock On" is `match.consumes: "Lock On"`, the wielder's pre-roll consume answer
 * (`settleConsumeChoice`). It was `has_status(target, "Lock On")` until `pc-content-sweep`
 * (2026-09-25), which fired on a hit whose attacker answered "keep"; the keep/consume pair below
 * pins the fix.
 *
 * **FULLY CLEARED as of `ll0-dsl-primitives-8` Phase 1 (2026-08-05) — the push now mechanizes
 * RAW exactly, and `demands` is empty.** The push rides **`forced_move{ target:"target",
 * dist:3, toward:"chosen", chooser:"attacker" }`**: `forced_move`'s chosen-direction mode
 * (`decisions/0128`) raises an interactive direction halt whose `who` AND `promptId`
 * (`forced_move_toward:<chooserId>`) key on the **CHOOSER — the attacker** — while the
 * combatant actually displaced stays the `target`. Mover and chooser are two separate control
 * axes, which is exactly what RAW's "your target must choose to… be pushed 3 spaces in a
 * direction of **your** choice" requires.
 *
 * **Two prior authorings were wrong in instructive ways, and this file's history shows both.**
 * (1) The original, `move_self_toward_target{who:"target", toward:"chosen"}`, had a
 * mover-vs-chooser defect: that primitive's direction halt always prompts the combatant that
 * MOVES, so `who:"target"` handed the escape heading to the TARGET's own controller —
 * defanging the ability. (2) Primitives VI then shipped `forced_move{ dist:3,
 * away_from:"attacker" }`: deterministic, attacker-favoring, no prompt to anyone — better, but
 * still only an approximation of RAW's free heading, recorded as the
 * `attacker_directed_forced_move` demand. **That demand is now drained.**
 *
 * **What changed in this file, and why (`ll0-dsl-primitives-8`).** Three assertions asserted
 * approximation (2) and are now false, so they were REWRITTEN to the shipped behaviour rather
 * than relaxed: the `demands` length (1 → 0, plus the entry's push-branch shape); the
 * non-interactive push destination (`(13,13)` → `to: null`, since a chosen-direction push with
 * no recorded heading has no honest destination to compute — the atom records a no-op, it
 * never fakes a cell); and — the load-bearing one — the old test asserting that interactive
 * mode "resolves deterministically with NO decision prompt to anyone." **That assertion was a
 * precise statement of the defanging-adjacent gap this project closed**: RAW says the attacker
 * picks, so a resolution that asks NOBODY is wrong, and its replacement asserts that the
 * attacker IS asked. It is replaced by four tests (the halt's identity, the answered re-run,
 * and two blanket-immunity controls), not deleted to reach green.
 *
 * **Reachability convention** (`decisions/0083`): the fixture carries the entry via
 * `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES — verified by `verifyEntryCarrier`.
 *
 * **This entry test proves, off the SHIPPED sidecar entry:** (1) the tech-only gate — an
 * ordinary weapon hit never fires the clause; (2) the Lock-On composition — a tech hit with NO
 * Lock On never fires it either; (3) the target-routed heat branch — a recorded "heat" answer
 * deals 2 Heat to the TARGET; (4) the push branch on the REAL on-hit path, interactive: the
 * direction halt is raised **at the ATTACKER** (`who === "A"`, promptId `forced_move_toward:A`,
 * `answerKind: "direction"`) — the discriminating assertion, since a test that only checks
 * "some direction was asked for" passes against the mover-keyed bug just as happily; (5) the
 * answered re-run — `intent.reactionToward` completes the resolution and displaces the TARGET
 * to the ATTACKER's chosen cell, a cell the old `away_from` walk could never produce; (6) the
 * blanket-immunity controls — a Stasis-immune target raises NO halt, and is NOT displaced even
 * when a heading IS recorded (two tests, so each claim is independently reachable); this is the
 * gate `decisions/0128` D1 put this mode on `forced_move` to inherit; (7) non-interactive
 * replay records an honest `to: null` no-op; (8) the silent default (no recorded choice) takes
 * "heat", the first option.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ForcedMoveStep, type HeatDeltaStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type NeedsDecision, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_hacker:1";
const PROMPT = "t_hacker:1:heat_or_push";
const GM = "gm";

/** A plain, non-tech ranged weapon — used to prove the tech-only gate excludes an ordinary hit. */
const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

/**
 * A FRESH, unseeded tech-attack weapon id — deliberately NOT `"act_invade"`: that id is the
 * real seeded `INVADE` overlay entry (`seedEntries.ts`), which unconditionally deals its OWN
 * 2 Heat + `choose` menu on every hit. Using it here would contaminate every assertion below
 * with INVADE's own heat/choose steps, indistinguishable from t_hacker:1's. A tech attack's
 * `intent.weapon` only needs to be a handler-gather key (`resolve.ts`'s `handlerId`); it need
 * not resolve to any real weapon or overlay entry — tech attacks skip weapon damage entirely
 * (`skipWeaponDamage = intent.tech || …`), so no damage dice are drawn either.
 */
const TECH_WEAPON_ID = "mw_test_tech_probe";

/** The talent carrier — carries t_hacker:1 WHERE A TALENT REALLY LIVES: `base.pilotEffectIds`. */
function attacker(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(0, 0),
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 3,
      weapons: [PLAIN_WEAPON],
      pilotEffectIds: [ENTITY_ID],
      ...over,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function target(id: string, over: Partial<Combatant["base"]> = {}, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(10, 10),
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 0, speed: 4, size: 1, attackBonus: 0, weapons: [], ...over },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

const lockOnStatus: Combatant["statuses"] = [{ name: "Lock On", expiry: { kind: "until_removed" } }];

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

/**
 * A blanket-immunity carrier for the control below — the `{kind:"all"}` scope
 * `ms_stasis_generator` grants ("can't be moved", `ll0-dsl-primitives-7`), mirroring
 * `packages/rules/src/encounter/effects/immunity.test.ts`'s own fixture exactly. The entry
 * under test is still the real shipped entry; this is only the status that makes the
 * target immune.
 */
const STASIS_ENTRY: OverlayEntry = { id: "Stasis", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }] };
const stasisStatus: Combatant["statuses"][number] = { name: "Stasis", expiry: { kind: "until_removed" } };

/** Lock On's own "consume?" halt is a SEPARATE, EARLIER interactive decision — pre-answer it. */
const CONSUME_LOCK_ON = { "consume:Lock On": "consume" } as const;

describe("t_hacker:1 — a tech hit consuming Lock On gates a target-routed heat-or-push choice whose push heading is the ATTACKER's (LL0 DSL Primitives VIII, Phase 1)", () => {
  const entry = loadEntry(ENTITY_ID);
  const EFFECTS = (interactive = false): EffectsConfig => ({ overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry }, interactive });

  test("the shipped entry schema-validates as the tech+LockOn-gated target-routed choose whose push is an ATTACKER-chosen forced move", () => {
    expect(entry).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, tech: true, consumes: "Lock On" },
          effect: [
            {
              op: "choose",
              prompt: PROMPT,
              actor: "target",
              options: [
                { id: "heat", label: "Take 2 Heat", effect: [{ op: "add_heat", amount: 2, target: "target" }] },
                { id: "push", label: "Be pushed 3 spaces", effect: [{ op: "forced_move", target: "target", dist: 3, toward: "chosen", chooser: "attacker" }] },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("tech-only gate: an ORDINARY weapon hit (tech omitted) never fires the clause, even against a Lock-On'd target", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: PLAIN_WEAPON.id, accuracy: 0 } as RequestAttack,
        // Lock On's own `targetAccuracy: 1` draws ONE extra accuracy d6 (`roll()`'s accuracy
        // facet — NOT an extra d20; that's `grant_attack_advantage`'s own separate mechanism),
        // plus the weapon's 1d6 damage die — 3 draws total: d20, accuracy d6, damage d6.
        // Kept well below 20 total (13+3+2=18) so this stays a plain hit, never a crit.
        input: diceInputSource(scriptedDiceSource([13, 2, 3])),
        actorId: "atk",
        effects: EFFECTS(),
      }),
    );
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("Lock-On composition gate: a TECH hit against a target with NO Lock On never fires the clause", () => {
    const state = arena(attacker("A"), target("B")); // no statuses at all
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, tech: true, weapon: TECH_WEAPON_ID, accuracy: 0 } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 10])),
        actorId: "atk",
        effects: EFFECTS(),
      }),
    );
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit", vs: "edef" });
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("KEEP gate: a tech hit whose attacker KEEPS Lock On fires nothing — no heat-or-push prompt, and the lock stays", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          choices: { "consume:Lock On": "keep" },
        } as RequestAttack,
        // Keeping forgoes Lock On's +1, so only the d20 is drawn (E-Defense 0: a hit).
        input: diceInputSource(scriptedDiceSource([13])),
        actorId: "atk",
        // Interactive: an unanswered heat-or-push choose would halt, so `resolved()` proves none fired.
        effects: EFFECTS(true),
      }),
    );
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit", vs: "edef" });
    expect(r.steps.some((s) => s.op === "heat_delta" || s.op === "forced_move" || s.op === "status_remove")).toBe(false);
  });

  test("CONSUME gate: the same tech hit whose attacker CONSUMES Lock On halts for the TARGET's heat-or-push choice", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = needsDecision(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, tech: true, weapon: TECH_WEAPON_ID, accuracy: 0, choices: { ...CONSUME_LOCK_ON } } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(true),
      }),
    );
    expect(r.promptId).toBe(PROMPT);
    expect(r.who).toBe("B");
  });

  test("target-routed HEAT branch: a recorded \"heat\" answer deals 2 Heat to the TARGET (B), not the attacker", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          choices: { [PROMPT]: "heat" },
        } as RequestAttack,
        // Lock On's `targetAccuracy: 1` draws one extra accuracy d6 alongside the d20 (tech
        // attacks skip weapon damage, so no third draw). Non-interactive, so Lock On's OWN
        // "consume?" decision auto-defaults (no separate answer needed here).
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(),
      }),
    );
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit", vs: "edef" });
    const heat = r.steps.find((s) => s.op === "heat_delta") as HeatDeltaStep;
    expect(heat).toEqual({ op: "heat_delta", target: "B", delta: 2 });
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("PUSH branch, non-interactive replay: with no recorded heading the chosen-direction push records an HONEST no-op (to: null) rather than faking a destination", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          choices: { [PROMPT]: "push" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(),
      }),
    );
    // Non-interactive (a scripted fixture, a replay, the CLI default) never raises the halt, so
    // `ctx.toward` is unset and there is no heading to walk. `interpretForcedMove` records the
    // step with `to: null` and a deferral warning — the SAME discipline
    // `move_self_toward_target{toward:"chosen"}` already follows. Before the re-author this
    // asserted `to: (13,13)`, the `away_from` collinear walk; that destination is gone because
    // the atom no longer derives a heading from the attacker's position.
    const push = r.steps.find((s) => s.op === "forced_move") as ForcedMoveStep;
    expect(push).toEqual({ op: "forced_move", target: "B", from: squareCell(10, 10), to: null, distance: 3 });
    expect(r.warnings.some((w) => w.includes("chosen-direction push"))).toBe(true);
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });

  test("PUSH branch, interactive, the DISCRIMINATING assertion: the direction halt is raised at the ATTACKER (A), not at the target being pushed", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = needsDecision(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          // Only the two EARLIER halts are pre-answered (Lock On's consume, then the target's
          // own heat-vs-push choose). The heading is deliberately left unanswered — it is the
          // one this test exists to catch.
          choices: { ...CONSUME_LOCK_ON, [PROMPT]: "push" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(true),
      }),
    );
    // THE assertion. "A direction was asked for" is satisfied by the mover-keyed bug too — the
    // identity of who is asked is the whole fix, so it is what's pinned. The backend routes an
    // answered cross-actor prompt by the id embedded in the promptId
    // (`resolutionAttribution`/`isVerifiedAnswer`), so BOTH the `who` and the id inside the
    // promptId have to name the chooser or the prompt lands on the wrong client.
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("forced_move_toward:A");
    expect(r.promptId).not.toContain("B");
    expect(r.answerKind).toBe("direction");
  });

  test("PUSH branch, interactive: the ATTACKER's answered heading (intent.reactionToward) completes the re-run and displaces the TARGET to the chosen cell", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          choices: { ...CONSUME_LOCK_ON, [PROMPT]: "push" },
          // The attacker's answer to the halt above, carried on the SAME intent as `choices` —
          // two independent fields, so the target's answer and the attacker's accumulate across
          // re-runs rather than fight (D3, `decisions/0094` mode 2).
          reactionToward: squareCell(10, 0),
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(true),
      }),
    );
    // B sits at (10,10); the attacker points STRAIGHT UP the column, so B walks 3 toward (10,0)
    // and lands on (10,7). This cell is the proof that the heading is the chooser's free pick
    // and not a derived one: the old `away_from:"attacker"` walk (A at (0,0)) could only ever
    // produce the diagonal continuation (13,13), and nothing about A's position points here.
    const push = r.steps.find((s) => s.op === "forced_move") as ForcedMoveStep;
    expect(push).toEqual({ op: "forced_move", target: "B", from: squareCell(10, 10), to: squareCell(10, 7), distance: 3 });
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });

  test("CONTROL: a blanket-immune target (Stasis, \"can't be moved\") raises NO direction halt and is NOT displaced", () => {
    const state = arena(attacker("A"), target("B", {}, [...lockOnStatus, stasisStatus]));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          // No `reactionToward`: interactive mode is ON, so if the immunity gate did NOT run
          // first this resolution would halt for a heading and `resolved()` would throw. The
          // absence of a halt is therefore witnessed inside a window where a halt was genuinely
          // possible — the identical intent one test up produced exactly that halt.
          choices: { ...CONSUME_LOCK_ON, [PROMPT]: "push" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: {
          overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry, [STASIS_ENTRY.id]: STASIS_ENTRY },
          interactive: true,
        },
      }),
    );
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("CONTROL: a blanket-immune target is NOT displaced even when the attacker's heading IS recorded — the gate runs before either forced_move mode", () => {
    const state = arena(attacker("A"), target("B", {}, [...lockOnStatus, stasisStatus]));
    const r = resolved(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          tech: true,
          weapon: TECH_WEAPON_ID,
          accuracy: 0,
          choices: { ...CONSUME_LOCK_ON, [PROMPT]: "push" },
          // A separate test from the no-halt one deliberately: there the halt itself aborts the
          // resolution, so "no displacement" could never witness its own red. Here the heading
          // IS supplied, so a resolution that skipped the immunity gate would walk B to (10,7)
          // exactly as the non-immune test above does — the displacement claim is reachable.
          reactionToward: squareCell(10, 0),
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: {
          overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry, [STASIS_ENTRY.id]: STASIS_ENTRY },
          interactive: true,
        },
      }),
    );
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.warnings.some((w) => w.includes("IMMUNE") && w.includes("can't be moved"))).toBe(true);
  });

  test("no recorded choice at all — the choose silently defaults to HEAT (the first option)", () => {
    const state = arena(attacker("A"), target("B", {}, lockOnStatus));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, tech: true, weapon: TECH_WEAPON_ID, accuracy: 0 } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([13, 2])),
        actorId: "atk",
        effects: EFFECTS(),
      }),
    );
    const heat = r.steps.find((s) => s.op === "heat_delta") as HeatDeltaStep;
    expect(heat).toEqual({ op: "heat_delta", target: "B", delta: 2 });
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
