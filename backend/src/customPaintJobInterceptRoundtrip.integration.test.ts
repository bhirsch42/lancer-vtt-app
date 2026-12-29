/**
 * The **structure-loss interception** prompt round-trip
 * (`projects/track-damage-event-family.md` Phase 2 step 6) — the direct mirror of
 * `systemTraumaPromptRoundtrip.integration.test.ts`, which round-trips a prompt raised from inside
 * this same `resolveDamageCascade`. Same transport, one seam earlier.
 *
 * What this file adds over the engine-tier matrix
 * (`packages/rules/src/encounter/structureIntercept.test.ts`) is the **whole authority loop**: a
 * real `EncounterRoom`, a real attack intent, the `needs_decision` halt, the answered re-submit,
 * the broadcast, and undo. Two things only this tier can prove:
 *
 *   1. **Prompt ORDER over the wire.** Custom Paint Job's prompt reaches the client first; System
 *      Trauma's is raised only on the round-trip after that answer is recorded. That ordering is the
 *      defect the developer hit at the table.
 *   2. **The dice log is not shifted.** Every leg asserts the echoed `recordedDice` prefix, and every
 *      script carries trailing `99` tripwires. `recordingDiceSource` is strictly positional with no
 *      guard of any kind, so an offer that drew its die BEFORE raising its prompt would shift every
 *      later draw one slot and the Structure Damage table would silently replay from the wrong
 *      values. A `99` surfacing in a recorded prefix, or a row resolving off a number the script
 *      never put there, is that failure — loudly, rather than as a wrong table row nobody notices.
 *
 * **The carrier is hand-built here, deliberately.** This tier's subject is the transport, and the
 * neighbour it mirrors hand-builds its System Trauma target the same way. That a REAL `spawnMech`'d
 * Everest carrying the SHIPPED overlay reaches this window — cap frozen from the authored
 * `limitedUses` facet, no hand-stamped resources — is proven at the pack tier by
 * `packs/core-rulebook/entries/systems/custom-paint-job.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, grantedAffordance, type Combatant } from "@lancer-vtt/domain";
import { narrateResolution, scriptedDiceSource, structureInterceptPromptId, systemTraumaPromptId } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const CONSUMED_KEY = PAINT_JOB_ACTION;
/** The interception's prompt id at `remainingStructure = 2` — the value every scenario below lands on. */
const CPJ_PROMPT = structureInterceptPromptId("custom_paint_job", "B", 2);
/** System Trauma's own prompt id at the SAME structure value — the one that must come SECOND. */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/** An unarmed attacker (no loadout — the FALLBACK_WEAPON unarmed strike is enough). */
function attacker(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

/**
 * Fire Horse: a mech carrying Custom Paint Job plus two ordinary systems. The frozen
 * `{grain:"scene", max:1, limited:true}` cap on the overlay-minted `ms_custom_paint_job:0` is what
 * `spawnMech`'s `freezeOverlayAffordances` arm mints from the authored `limitedUses` facet, and
 * it is the ONLY thing that makes the interception eligible — there is no id list in the engine.
 * Custom Paint Job carries `tg_indestructible` exactly as `lancer-data` does, so the two ordinary
 * systems are System Trauma's whole target set.
 */
function fireHorse(id: string, affordanceState?: Record<string, { uses?: number }>): Combatant {
  return {
    id, kind: "mech", name: "Fire Horse",
    base: {
      maxHp: 3, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: PAINT_JOB, instanceId: "system:0", name: "Custom Paint Job", tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }] },
        { id: "ms_type_i_flight_system", instanceId: "system:1", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:2", name: "Expanded Compartment" },
      ],
      affordances: [grantedAffordance(PAINT_JOB, 0, { limited: { max: 1 } })],
    },
    current: { hp: 3, heat: 0, structure: 3, stress: 4, ...(affordanceState ? { affordanceState } : {}) },
    statuses: [],
  };
}

/** A room with A (attacker) and B (Fire Horse) already added. */
function arena(encounterId: string, dice: number[], target: Combatant) {
  const room = new EncounterRoom({ encounterId, initial: emptyEncounter(encounterId, encounterId), dice: scriptedDiceSource(dice) });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  for (const c of [attacker("A"), target]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  return { room, a, aid };
}

const attack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;
/**
 * The record-only `intercept` witnesses on the BROADCAST resolution (`resolution-narration` 3.3).
 * The wire types `steps` as `unknown[]` (`shared` cannot depend on `domain`), so this narrows the
 * same way every other consumer does. Asserting here rather than only at the engine tier is the
 * point: a narrator renders off this broadcast (and off the durable feed built from it), so the
 * question this tier answers is whether the record SURVIVES the round-trip — through the halt, the
 * answered re-run, and the commit — not merely whether the cascade built it.
 */
const interceptsOf = (steps: unknown[] | undefined) =>
  (steps ?? []).filter((s): s is Record<string, unknown> => (s as { op?: string }).op === "intercept");

/**
 * The `PAINT JOB` row a narrator renders off THIS broadcast (`resolution-narration` 3.3b) — the
 * developer's completion bar for the project, asserted here rather than only in the narrator's own
 * goldens because this is the tier that proves the row is built from a record that survived the
 * halt, the answered re-run and the commit. The exact prose of every row is locked in
 * `packages/rules/src/encounter/narrate/narrate.golden.test.ts`, whose three cascade fixtures are
 * copied verbatim off these same three scenarios; this assertion is what keeps those copies tied
 * to the live record instead of drifting into hand-maintained strings.
 */
const paintJobRowOf = (change: { resolution?: { steps?: unknown[]; about?: unknown } }): string | undefined => {
  const narrated = narrateResolution({
    steps: (change.resolution?.steps ?? []) as Parameters<typeof narrateResolution>[0]["steps"],
    about: change.resolution?.about as Parameters<typeof narrateResolution>[0]["about"],
    names: (id) => id,
  });
  return narrated?.receipt.find((row) => row.label === "PAINT JOB")?.text;
};

describe("Custom Paint Job structure-loss interception — prompt round-trip", () => {
  test("the interception prompt is raised BEFORE System Trauma's, and a 6 ignores the damage entirely", () => {
    // d20=8 (hit vs evasion 1), dmg 1d6=4 (3 HP → 0, 1 excess), interception d6=6. Trailing 99s are
    // the re-draw tripwire: the Structure Damage pool is NEVER rolled on this path, so a 99 landing
    // in a recorded prefix would mean the interception failed to cancel the cascade.
    const { room, a, aid } = arena("enc-cpj-six", [8, 4, 6, 99, 99], fireHorse("B"));

    // ── leg 1: the cascade marks the structure point and pauses on the INTERCEPTION ──
    room.handle(aid, { type: "encounter_intent", intent: attack });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe(CPJ_PROMPT);
    expect(prompt!.prompt.promptId).not.toBe(TRAUMA_PROMPT);
    expect(prompt!.prompt.who).toBe("B");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["use", "save"]);
    // The d20 and the damage die are drawn; the interception's own d6 is NOT. Rolling it before
    // raising this prompt would put a third value here and shift every later draw one slot.
    expect(recordedDiceOf(prompt!.prompt)).toEqual([8, 4]);
    // Nothing committed yet.
    expect(room.state.combatants["B"]!.current.hp).toBe(3);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);

    // ── leg 2: answer 'use' — the d6 replays a 6, so the hit scratched the paint ──
    const answered = { ...prompt!.prompt.intent, choices: { [CPJ_PROMPT]: "use" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["B"]!.current.hp).toBe(1); // "you return to 1 HP"
    expect(room.state.combatants["B"]!.current.structure).toBe(3); // "and ignore the damage"
    expect(room.state.combatants["B"]!.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1); // the charge is spent
    // System Trauma was never reached, so nothing was destroyed and no second prompt was raised.
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:system:1"]).toBeUndefined();
    expect(a.last("encounter_prompt")!.prompt.promptId).toBe(CPJ_PROMPT);
    const change = a.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual([CPJ_PROMPT]);
    // The SUCCESS fixture: the broadcast carries one `intercept` witness naming the ability, its
    // die, the face it landed on and the verdict — the d6 that used to live only in advisory prose.
    expect(interceptsOf(change.resolution!.steps)).toEqual([{
      op: "intercept", target: "B", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, roll: 6, ignored: true,
    }]);
    // …and a narrator reading that broadcast prints the SUCCESS branch of the developer's bar.
    expect(paintJobRowOf(change)).toBe("Custom Paint Job   charge spent, d6 rolls 6 (needs 6)   → hit ignored");

    // ── undo reverts the whole resolution, INCLUDING the charge — back to genuine absence ──
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["B"]!.current.hp).toBe(3);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);
    expect(room.state.combatants["B"]!.current.affordanceState?.[CONSUMED_KEY]?.uses).toBeUndefined();
  });

  test("declining the interception hands the SAME structure point on to System Trauma — two prompts, in order, over three round-trips", () => {
    // d20=8, dmg 1d6=4, structure pool 1d6=3 (2-4 ⇒ System Trauma), category 1d6=5 (4-6 ⇒ a system).
    // No interception d6 is ever drawn — 'save' declines before the roll.
    const { room, a, aid } = arena("enc-cpj-order", [8, 4, 3, 5, 99, 99], fireHorse("B"));

    room.handle(aid, { type: "encounter_intent", intent: attack });
    const first = a.last("encounter_prompt")!;
    expect(first.prompt.promptId).toBe(CPJ_PROMPT);
    expect(recordedDiceOf(first.prompt)).toEqual([8, 4]);

    // ── leg 2: 'save' — the cascade runs on and NOW halts on System Trauma ──
    const declined = { ...first.prompt.intent, choices: { [CPJ_PROMPT]: "save" } };
    room.handle(aid, { type: "encounter_intent", intent: declined });
    const second = a.last("encounter_prompt")!;
    expect(second.prompt.promptId).toBe(TRAUMA_PROMPT);
    expect(second.prompt.who).toBe("B");
    // Custom Paint Job is `tg_indestructible`, so it is not among the destroy options.
    expect(second.prompt.options.map((o) => o.id)).toEqual(["system:1", "system:2"]);
    // The prefix grew by exactly the structure pool + category dice — nothing shifted, no 99.
    expect(recordedDiceOf(second.prompt)).toEqual([8, 4, 3, 5]);
    expect(room.state.combatants["B"]!.current.structure).toBe(3); // still uncommitted

    // ── leg 3: answer the System Trauma pick too ──
    const bothAnswered = { ...second.prompt.intent, choices: { [CPJ_PROMPT]: "save", [TRAUMA_PROMPT]: "system:2" } };
    room.handle(aid, { type: "encounter_intent", intent: bothAnswered });
    expect(room.state.combatants["B"]!.current.structure).toBe(2);
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:system:1"]).toBeUndefined();
    // Declining costs nothing: the charge is untouched and still available.
    expect(room.state.combatants["B"]!.current.affordanceState?.[CONSUMED_KEY]?.uses).toBeUndefined();
    // The DECLINE fixture: the offer was raised and answered "save", so it is on the record —
    // `declined: true`, no `roll` (no die was drawn), and no charge spent. Without this a player
    // reading the log could not tell a declined Custom Paint Job from one the mech never had.
    const declinedSteps = interceptsOf(a.last("encounter_change")!.resolution!.steps);
    expect(declinedSteps).toEqual([{
      op: "intercept", target: "B", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, ignored: false, declined: true,
    }]);
    expect(declinedSteps[0]).not.toHaveProperty("roll");
    expect(paintJobRowOf(a.last("encounter_change")!)).toBe("Custom Paint Job   offered, declined");
  });

  test("a failed roll burns the charge anyway, and the structure damage stands", () => {
    // d20=8, dmg 1d6=4, interception d6=3 (a miss), structure pool 1d6=5 ⇒ Glancing Blow (no pick).
    const { room, a, aid } = arena("enc-cpj-miss", [8, 4, 3, 5, 99, 99], fireHorse("B"));

    room.handle(aid, { type: "encounter_intent", intent: attack });
    const prompt = a.last("encounter_prompt")!;
    expect(prompt.prompt.promptId).toBe(CPJ_PROMPT);

    const used = { ...prompt.prompt.intent, choices: { [CPJ_PROMPT]: "use" } };
    room.handle(aid, { type: "encounter_intent", intent: used });
    const b = room.state.combatants["B"]!;
    expect(b.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1); // spent on the roll, not on the success
    expect(b.current.structure).toBe(2); // the point stands
    expect(b.current.hp).toBe(2); // reset to 3, then the 1 point of excess damage
    expect(b.statuses.some((s) => s.name === "Impaired")).toBe(true); // the Glancing Blow row landed
    // The FAILED-ROLL fixture: recorded exactly as loudly as the success, with the face that came
    // up short and `ignored: false`. A reader can say "the charge was spent and the 3 missed"
    // instead of inferring it from a bare `affordance_use_set` next to a structure point that stood.
    expect(interceptsOf(a.last("encounter_change")!.resolution!.steps)).toEqual([{
      op: "intercept", target: "B", source: { name: "Custom Paint Job", id: PAINT_JOB },
      sides: 6, threshold: 6, roll: 3, ignored: false,
    }]);
    expect(paintJobRowOf(a.last("encounter_change")!)).toBe("Custom Paint Job   charge spent, d6 rolls 3 (needs 6)   → no effect, structure damage stands");
  });

  test("the charge gates the second proc: with the affordanceState count already at its cap, no interception prompt is raised at all", () => {
    // The positive control that gives this negative its meaning: the SAME script against an UNSPENT
    // carrier stops at the interception. Without it, "the first prompt is System Trauma's" would
    // also hold in a build where the window does not exist at all.
    const control = arena("enc-cpj-unspent", [8, 4, 3, 5, 99, 99], fireHorse("B"));
    control.room.handle(control.aid, { type: "encounter_intent", intent: attack });
    expect(control.a.last("encounter_prompt")!.prompt.promptId).toBe(CPJ_PROMPT);

    // Same script — with the charge spent, the FIRST prompt is System Trauma's.
    const { room, a, aid } = arena("enc-cpj-spent", [8, 4, 3, 5, 99, 99], fireHorse("B", { [CONSUMED_KEY]: { uses: 1 } }));
    room.handle(aid, { type: "encounter_intent", intent: attack });
    const prompt = a.last("encounter_prompt")!;
    expect(prompt.prompt.promptId).toBe(TRAUMA_PROMPT);
    expect(recordedDiceOf(prompt.prompt)).toEqual([8, 4, 3, 5]);
  });

  test("a pre-declared interception choice resolves in ONE round-trip (no prompt) — same as every other recorded answer", () => {
    const { room, a, aid } = arena("enc-cpj-pre", [8, 4, 6], fireHorse("B"));
    const preDeclared = { ...attack, choices: { [CPJ_PROMPT]: "use" } };
    room.handle(aid, { type: "encounter_intent", intent: preDeclared });
    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["B"]!.current.hp).toBe(1);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);
    expect(room.state.combatants["B"]!.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1);
  });
});
