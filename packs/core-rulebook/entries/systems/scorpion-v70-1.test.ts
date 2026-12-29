/**
 * Entry test — `ms___scorpion_v70.1`: "Any time you or any allied character adjacent to you is
 * missed by a tech attack or succeed on a [rules text omitted]
 * : • The attacker becomes IMPAIRED until the end of their next turn and takes 2 Heat.
 * • The attacker becomes JAMMED until the end of their next turn."
 *
 * The entry authors the "YOU are missed by a tech attack" half: one `target_is: self`-gated
 * tech-miss clause whose `choose { actor: "target" }` picks Impaired + 2 Heat or Jammed for the
 * attacker. Every positive test drives the full `resolve()` pipeline with a real tech attack
 * against a carrier holding the system in `base.equippedSystems`.
 *
 * The negatives, each a distinct claim:
 *   - a tech HIT fires nothing (the `hit: false` fact);
 *   - a non-tech weapon MISS fires nothing (the `tech: true` fact);
 *   - the carrier WITHOUT the system fires nothing (the carrier vector);
 *   - the carrier making and missing its OWN tech attack fires nothing — the miss bus also gathers
 *     the ATTACKER's systems, and without `target_is: self` the carrier would Impair/heat ITSELF;
 *   - an adjacent ALLY being missed fires nothing — the un-authored half must not falsely work.
 *
 * Dice: a tech attack rolls to-hit vs E-Defense and skips weapon damage (`skipWeaponDamage =
 * intent.tech`), so every scripted source below is the bare d20 (attack bonus 2, accuracy 0).
 * No unit is activated, so no reaction window (Brace) opens on the hit control.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { EffectsConfig, NeedsDecision, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms___scorpion_v70.1";
const SYSTEM_NAME = "//SCORPION V70.1";
const PROMPT = ENTITY_ID;
const GM = "gm";

/**
 * A fresh, unseeded tech-attack probe id — deliberately NOT `act_invade` (its own seeded on-hit
 * steps would muddy the step list). Kept in the attacker's loadout for legality parity with
 * `ms_scanner_swarm`'s entry test; a tech attack never rolls its damage anyway.
 */
const TECH_PROBE: WeaponProfile = {
  id: "mw_test_scorpion_probe",
  name: "Test Tech Probe",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

const SCORPION = { id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME };

type MechArgs = { id: string; pos: Combatant["pos"]; scorpion?: boolean; over?: Partial<Combatant["base"]> };

/** A mech; `scorpion: true` carries the entry in `base.equippedSystems` — WHERE A SYSTEM REALLY LIVES. */
function mech(args: MechArgs): Combatant {
  const { id, pos, scorpion = false, over = {} } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [TECH_PROBE],
      ...(scorpion ? { equippedSystems: [SCORPION] } : {}),
      ...over,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** The hostile hacker A (edef 20 → unhittable, so A's own misses are provable) and the Scorpion carrier B (edef 20 → d20=1 misses). */
function scorpionArena(opts: { carrierHasScorpion?: boolean; edefB?: number } = {}): EncounterState {
  const { carrierHasScorpion = true, edefB = 20 } = opts;
  return arena(
    mech({ id: "A", pos: squareCell(5, 5), over: { allegiance: "npc", edef: 20 } }),
    mech({ id: "B", pos: squareCell(0, 0), scorpion: carrierHasScorpion, over: { edef: edefB } }),
  );
}

const TECH_AT = (attacker: string, target: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: target },
  weapon: TECH_PROBE.id,
  accuracy: 0,
  tech: true,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

const IMPAIRED_EXPIRY = { kind: "turn", edge: "end", who: "target" } as const;

describe("ms___scorpion_v70.1 — //SCORPION V70.1: when the carrier is missed by a tech attack, the carrier chooses Impaired+2 Heat or Jammed for the ATTACKER", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  const EFFECTS = (interactive = false): EffectsConfig => ({ overlay, interactive });

  test("the shipped entry schema-validates as ONE target_is-gated tech-miss clause carrying a target-routed two-option choose", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: false, tech: true },
          condition: { op: "target_is", who: "self" },
          effect: [
            {
              op: "choose",
              prompt: PROMPT,
              actor: "target",
              options: [
                {
                  id: "impair",
                  label: "The attacker becomes IMPAIRED until the end of their next turn and takes 2 Heat",
                  effect: [
                    { op: "add_status", status: "Impaired", until: IMPAIRED_EXPIRY, target: "attacker" },
                    { op: "add_heat", amount: 2, target: "attacker" },
                  ],
                },
                {
                  id: "jam",
                  label: "The attacker becomes JAMMED until the end of their next turn",
                  effect: [{ op: "add_status", status: "Jammed", until: IMPAIRED_EXPIRY, target: "attacker" }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability convention: the carrier holds the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const verdict = verifyEntryCarrier({ state: scorpionArena(), combatantId: "B", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked = arena(
      mech({ id: "A", pos: squareCell(5, 5), over: { allegiance: "npc" } }),
      mech({ id: "B", pos: squareCell(0, 0), over: { pilotEffectIds: [ENTITY_ID] } }),
    );
    const verdict = verifyEntryCarrier({ state: hacked, combatantId: "B", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("POSITIVE, non-interactive default: A's tech attack MISSES the carrier B → the first option lands — A is Impaired until the end of A's next turn AND takes 2 Heat; B takes nothing", () => {
    const s = scorpionArena();
    const r = resolved(resolve({ state: s, intent: TECH_AT("A", "B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS() }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss", vs: "edef" });
    expect(r.steps.filter((x) => x.op === "status_add")).toEqual([
      // `cause: "tech"` is engine-stamped off the resolution's own `intent.tech` (`fireMissTriggers`
      // threads `statusCause: "tech"`), not authored — pinned so a drift here is seen, not hidden.
      { op: "status_add", target: "A", status: "Impaired", expiry: IMPAIRED_EXPIRY, appliedTurn: 0, source: "B", cause: "tech" },
    ]);
    expect(r.steps.filter((x) => x.op === "heat_delta")).toEqual([{ op: "heat_delta", target: "A", delta: 2 }]);

    const applied = unwrap(applyEncounter(s, r.command)).state;
    expect(applied.combatants.A!.statuses.map((st) => st.name)).toEqual(["Impaired"]);
    expect(applied.combatants.A!.current.heat).toBe(2);
    expect(applied.combatants.B!.statuses).toEqual([]);
    expect(applied.combatants.B!.current.heat).toBe(0);
  });

  test("recorded \"jam\" answer: A becomes JAMMED until the end of A's next turn — and takes NO heat (the heat rides the impair branch only)", () => {
    const s = scorpionArena();
    const r = resolved(
      resolve({ state: s, intent: TECH_AT("A", "B", { choices: { [PROMPT]: "jam" } }), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS() }),
    );
    expect(r.steps.filter((x) => x.op === "status_add")).toEqual([
      { op: "status_add", target: "A", status: "Jammed", expiry: IMPAIRED_EXPIRY, appliedTurn: 0, source: "B", cause: "tech" },
    ]);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
    const applied = unwrap(applyEncounter(s, r.command)).state;
    expect(applied.combatants.A!.statuses.map((st) => st.name)).toEqual(["Jammed"]);
    expect(applied.combatants.A!.current.heat).toBe(0);
  });

  test("interactive + unanswered: halts on the choose, routed to the CARRIER (who = B, the missed defender — never the attacker), with both RAW options", () => {
    const r = needsDecision(resolve({ state: scorpionArena(), intent: TECH_AT("A", "B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.who).toBe("B");
    expect(r.promptId).toBe(PROMPT);
    expect(r.options.map((o) => o.id)).toEqual(["impair", "jam"]);
  });

  test("interactive + answered \"impair\": the recorded answer completes the resolution with the impair branch", () => {
    const s = scorpionArena();
    const r = resolved(
      resolve({ state: s, intent: TECH_AT("A", "B", { choices: { [PROMPT]: "impair" } }), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.steps.filter((x) => x.op === "status_add").map((x) => (x as { status: string }).status)).toEqual(["Impaired"]);
    expect(r.steps.filter((x) => x.op === "heat_delta")).toEqual([{ op: "heat_delta", target: "A", delta: 2 }]);
  });

  test("NEGATIVE (hit fact): A's tech attack HITS the carrier → nothing fires (no status, no heat on A)", () => {
    // edef 5, d20 15 → 17 ≥ 5 → hit.
    const s = scorpionArena({ edefB: 5 });
    const r = resolved(resolve({ state: s, intent: TECH_AT("A", "B"), input: diceInputSource(scriptedDiceSource([15])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit", vs: "edef" });
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });

  test("NEGATIVE (tech fact): an ordinary WEAPON attack that misses the carrier → nothing fires (RAW: a TECH attack)", () => {
    const s = scorpionArena({ edefB: 5 });
    // evasion 8, d20 1 → 3 < 8 → miss; not tech, so no to_hit vs edef and no Scorpion.
    const r = resolved(resolve({ state: s, intent: TECH_AT("A", "B", { tech: false }), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });

  test("NEGATIVE (carrier vector): the SAME tech miss against B WITHOUT the system equipped → nothing fires", () => {
    const s = scorpionArena({ carrierHasScorpion: false });
    const r = resolved(resolve({ state: s, intent: TECH_AT("A", "B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss", vs: "edef" });
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });

  test("NEGATIVE (target_is self gate): the CARRIER B makes and MISSES its own tech attack on A → nothing fires — the attacker-side system gather must never Impair/heat the carrier itself", () => {
    const s = scorpionArena();
    // A edef 20, d20 1 → miss. The miss bus gathers B's equipped systems as the ATTACKER too.
    const r = resolved(resolve({ state: s, intent: TECH_AT("B", "A"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss", vs: "edef" });
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });

  test("HONEST NON-CLEAR (ally half, filed demand): an ally C ADJACENT to the carrier B is missed by A's tech attack → nothing fires today, and it does not falsely fire either", () => {
    const s = arena(
      mech({ id: "A", pos: squareCell(5, 5), over: { allegiance: "npc", edef: 20 } }),
      mech({ id: "B", pos: squareCell(0, 0), scorpion: true }),
      mech({ id: "C", pos: squareCell(1, 0), over: { edef: 20 } }),
    );
    const r = resolved(resolve({ state: s, intent: TECH_AT("A", "C"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss", vs: "edef" });
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });

  test("control: the SAME tech miss against the carrier with the entity absent from the overlay fires nothing (the effect is this entry's, not incidental)", () => {
    const r = resolved(resolve({ state: scorpionArena(), intent: TECH_AT("A", "B"), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
    expect(r.steps.some((x) => x.op === "heat_delta")).toBe(false);
  });
});
