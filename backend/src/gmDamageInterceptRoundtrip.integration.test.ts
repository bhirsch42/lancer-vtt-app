/**
 * **GM-adjudicated damage offers the structure-loss interception**
 * (`projects/track-damage-event-family.md` Phase 2 step 7).
 *
 * The integration manager ruled that `request_gm_damage` must offer the interception window: a
 * mech that ignores structure damage from a weapon but not from the GM's adjudicated hit is
 * table-visible inconsistency, and making GM damage behave like real damage is that lane's whole
 * point (`projects/gm-adjudicated-damage.md`).
 *
 * **This file exists because the failure mode is SILENT.** `refereeGmDamage` reaches
 * `resolveDamageCascade` through `routeFinalDamage`, and the interception's `choices`/`interactive`
 * parameters are optional the whole way down. Drop either one from that call and the file still
 * compiles, every existing test still passes, and the only symptom is that Custom Paint Job never
 * gets offered when the GM adjudicates the hit. Nothing errors and nothing warns. So the wiring
 * needs a pin at the room boundary, and every negative below carries a positive control in the same
 * test so none of them can pass by the window simply being absent.
 *
 * **The sibling this mirrors** is `customPaintJobInterceptRoundtrip.integration.test.ts`, which
 * proves the same window over the ATTACK spine. Same fixture shape, same trailing-`99` dice
 * tripwire discipline, same echoed-`recordedDice`-prefix assertions — one entry point over.
 */
import { describe, expect, test } from "bun:test";
import { grantedAffordance, emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, structureInterceptPromptId, systemTraumaPromptId } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const CONSUMED_KEY = PAINT_JOB_ACTION;
/** The interception's prompt id at `remainingStructure = 2` — the value every scenario below lands on. */
const CPJ_PROMPT = structureInterceptPromptId("custom_paint_job", "B", 2);
/** System Trauma's own prompt id at the SAME structure value — the one that must come SECOND. */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/**
 * Fire Horse, hand-built at this tier exactly as the attack-spine sibling builds it (the subject
 * here is the transport, not the content chain). `base.affordances` carries the frozen
 * `{grain:"scene", max:1, limited:true}` cap that `spawnMech`'s `freezeOverlayAffordances` arm
 * mints from the authored `limitedUses` facet — it is the ONLY thing that makes the interception
 * eligible, there is no id list in the engine, and `capped: false` is the control that proves it.
 *
 * Custom Paint Job carries `tg_indestructible` exactly as `lancer-data` does, so the two ordinary
 * systems are System Trauma's whole target set — without them the row would escalate to a Direct
 * Hit and raise no prompt at all, and the ordering assertions would pass for the wrong reason.
 */
function fireHorse(args: { capped: boolean; affordanceState?: Record<string, { uses?: number }> }): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "Fire Horse",
    controllerSlotId: "alice",
    base: {
      maxHp: 3, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: PAINT_JOB, instanceId: "system:0", name: "Custom Paint Job", tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }] },
        { id: "ms_type_i_flight_system", instanceId: "system:1", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:2", name: "Expanded Compartment" },
      ],
      ...(args.capped ? { affordances: [grantedAffordance(PAINT_JOB, 0, { limited: { max: 1 } })] } : {}),
    },
    current: { hp: 3, heat: 0, structure: 3, stress: 4, ...(args.affordanceState ? { affordanceState: args.affordanceState } : {}) },
    statuses: [],
  };
}

/** A gated room — GM plus alice, who controls Fire Horse — with Fire Horse already on the board. */
function arena(encounterId: string, dice: number[], target: Combatant) {
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource(dice),
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const gmid = room.join(gm, "gm");
  room.join(alice, "alice");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: target } });
  return { room, gm, alice, gmid };
}

/** Exactly lethal against the 3-HP fixture: reaches 0 HP and marks one structure point, no excess. */
const LETHAL = { type: "request_gm_damage", target: "B", amount: 3, damageType: "kinetic" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

describe("GM-adjudicated damage offers the structure-loss interception", () => {
  test("the GM's adjudicated hit raises the INTERCEPTION prompt first, to the target's owner, having drawn no dice — and applies nothing", () => {
    const { room, alice, gmid } = arena("gmd-cpj-offer", [6, 99, 99], fireHorse({ capped: true }));
    const before = alice.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_intent", intent: LETHAL });

    const prompt = alice.last("encounter_prompt");
    expect(alice.count("encounter_prompt")).toBe(before + 1);
    expect(prompt!.prompt.promptId).toBe(CPJ_PROMPT);
    expect(prompt!.prompt.promptId).not.toBe(TRAUMA_PROMPT);
    // Routed to the TARGET's owner — it is Fire Horse's own charge being spent, not the GM's.
    expect(prompt!.prompt.who).toBe("B");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["use", "save"]);
    // GM damage rolls nothing of its own (the amount is fiat), and the interception's d6 is drawn
    // only AFTER an answer — so the echoed log is empty. A value here would mean the die was rolled
    // before the prompt, which shifts every later draw one slot in the positional replay log.
    expect(recordedDiceOf(prompt!.prompt)).toEqual([]);

    // Nothing committed — the halt is real, not decorative.
    expect(room.state.combatants["B"]!.current.hp).toBe(3);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);

    // ── the positive control, in the same test ──
    // The SAME adjudication against a carrier with NO frozen cap raises System Trauma's prompt
    // instead. Without this, "the first prompt is Custom Paint Job's" could not distinguish a wired
    // interception from an unwired one that happened to prompt for something else.
    const control = arena("gmd-cpj-uncapped", [3, 1, 99, 99], fireHorse({ capped: false }));
    control.room.handle(control.gmid, { type: "encounter_intent", intent: LETHAL });
    expect(control.alice.last("encounter_prompt")!.prompt.promptId).toBe(TRAUMA_PROMPT);
  });

  test("answering 'use' on a 6 ignores the GM's damage entirely — 1 HP, structure restored, charge burned, stale modals dismissed", () => {
    const { room, alice, gm, gmid } = arena("gmd-cpj-six", [6, 99, 99], fireHorse({ capped: true }));
    room.handle(gmid, { type: "encounter_intent", intent: LETHAL });
    const prompt = alice.last("encounter_prompt")!.prompt;

    // Hoisted to a const rather than inlined: an inline object literal loses to excess-property
    // checking against the `EncounterIntent` union (`choices` is not on every member).
    const answered = { ...prompt.intent, choices: { [CPJ_PROMPT]: "use" } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    const b = room.state.combatants["B"]!;
    expect(b.current.hp).toBe(1); // "you return to 1 HP"
    expect(b.current.structure).toBe(3); // "and ignore the damage"
    expect(b.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1); // the charge is spent
    // System Trauma was never reached, so nothing was destroyed and no second prompt was raised.
    expect(Object.keys(b.current.resources ?? {}).some((k) => k.startsWith("destroyed:"))).toBe(false);
    expect(alice.last("encounter_prompt")!.prompt.promptId).toBe(CPJ_PROMPT);

    // The answered prompt id rides the resolution broadcast, so the OTHER recipient's stale modal
    // auto-dismisses (`isStructureInterceptPromptId` → `isCrossActorAnsweredPrompt`). Both the GM
    // and alice hold a copy of a cross-actor prompt; only one of them answered it.
    for (const s of [gm, alice]) {
      expect(s.last("encounter_change")!.resolution!.promptIds).toEqual([CPJ_PROMPT]);
    }
  });

  test("answering 'save' hands the same structure point on to System Trauma — two prompts, in order, over three round-trips", () => {
    // No interception d6 is drawn — 'save' declines before the roll. The structure pool 1d6=3
    // (2-4 ⇒ System Trauma) and the category 1d6=5 (4-6 ⇒ a system) are the only draws.
    const { room, alice, gmid } = arena("gmd-cpj-save", [3, 5, 99, 99], fireHorse({ capped: true }));

    room.handle(gmid, { type: "encounter_intent", intent: LETHAL });
    const first = alice.last("encounter_prompt")!.prompt;
    expect(first.promptId).toBe(CPJ_PROMPT);
    expect(recordedDiceOf(first)).toEqual([]);

    const declined = { ...first.intent, choices: { [CPJ_PROMPT]: "save" } };
    room.handle(gmid, { type: "encounter_intent", intent: declined });
    const second = alice.last("encounter_prompt")!.prompt;
    expect(second.promptId).toBe(TRAUMA_PROMPT);
    expect(second.who).toBe("B");
    // Custom Paint Job is `tg_indestructible`, so it is not among the destroy options.
    expect(second.options.map((o) => o.id)).toEqual(["system:1", "system:2"]);
    // The prefix grew by exactly the structure pool + category dice — nothing shifted, no 99.
    expect(recordedDiceOf(second)).toEqual([3, 5]);
    expect(room.state.combatants["B"]!.current.structure).toBe(3); // still uncommitted

    const bothAnswered = { ...second.intent, choices: { [CPJ_PROMPT]: "save", [TRAUMA_PROMPT]: "system:2" } };
    room.handle(gmid, { type: "encounter_intent", intent: bothAnswered });
    const b = room.state.combatants["B"]!;
    expect(b.current.structure).toBe(2);
    expect(b.current.resources?.["destroyed:system:2"]).toBe(1);
    // Declining costs nothing: the charge is untouched and still available for a later hit.
    expect(b.current.affordanceState?.[CONSUMED_KEY]?.uses).toBeUndefined();
  });

  test("a failed roll burns the charge anyway, and the GM's structure damage stands", () => {
    // Interception d6=3 (a miss), then structure pool 1d6=5 ⇒ Glancing Blow (no pick to make).
    const { room, alice, gmid } = arena("gmd-cpj-miss", [3, 5, 99, 99], fireHorse({ capped: true }));
    room.handle(gmid, { type: "encounter_intent", intent: LETHAL });
    const prompt = alice.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe(CPJ_PROMPT);

    const used = { ...prompt.intent, choices: { [CPJ_PROMPT]: "use" } };
    room.handle(gmid, { type: "encounter_intent", intent: used });

    const b = room.state.combatants["B"]!;
    // The spend is a step in the cascade's own list, so it never reaches `refereeIntent`'s
    // zero-step early return — the charge burns on the roll, which is RAW.
    expect(b.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1);
    expect(b.current.structure).toBe(2); // the point stands
    expect(b.current.hp).toBe(3); // structure damage resets HP to full; the hit was exactly lethal, no excess
    expect(b.statuses.some((s) => s.name === "Impaired")).toBe(true); // the Glancing Blow row landed
  });

  test("the charge gates the second proc: with the affordanceState count already at its cap, the GM's hit raises System Trauma directly", () => {
    // The positive control that gives this negative its meaning: the SAME script against an UNSPENT
    // carrier stops at the interception first.
    const control = arena("gmd-cpj-unspent", [3, 5, 99, 99], fireHorse({ capped: true }));
    control.room.handle(control.gmid, { type: "encounter_intent", intent: LETHAL });
    expect(control.alice.last("encounter_prompt")!.prompt.promptId).toBe(CPJ_PROMPT);

    const { room, alice, gmid } = arena("gmd-cpj-spent", [3, 5, 99, 99], fireHorse({ capped: true, affordanceState: { [CONSUMED_KEY]: { uses: 1 } } }));
    room.handle(gmid, { type: "encounter_intent", intent: LETHAL });
    const prompt = alice.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe(TRAUMA_PROMPT);
    expect(recordedDiceOf(prompt)).toEqual([3, 5]);
    expect(room.state.combatants["B"]!.current.structure).toBe(3); // still uncommitted
  });
});
