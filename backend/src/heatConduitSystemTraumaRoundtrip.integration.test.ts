/**
 * **The heat conduit stops dropping `choices`/`interactive`** (`projects/silent-equipment-autopick.md`
 * Phase 3 step 10).
 *
 * Heat has its own cascade (`resolveHeatCascade`) rather than riding `resolveDamageCascade`, because
 * heat is not damage. But a combatant with **no heat track at all** — RAW p.281's Biological
 * signature, *"Some NPCs have no Heat Cap and instead take heat as energy damage"* — re-enters the
 * damage cascade through `heatAsEnergyDamage`, and from there it can reach 0 HP, mark a structure
 * point, and land the Structure Damage table's System Trauma row. That row's *"of your choice"*
 * (Core p.80, `reference/lancer-core-book.txt:4371` — the only occurrence of that phrase in a
 * destruction context in the whole book) belongs to the target's owner.
 *
 * `ResolveHeatCascadeArgs` and `HeatAsEnergyDamageArgs` carried no `choices`/`interactive` at all,
 * so **every caller that had already threaded interactivity lost it at this hop** — the flag was
 * dropped, not withheld. Two callers were live:
 *
 *   - `routeFinalDamage`'s `dtype === "heat"` branch, reached from `refereeGmDamage`, which passes
 *     `interactive: true` and has done since it shipped;
 *   - `refereeIdentityAction`'s Jockey Menu **Shred** option, whose sibling Damage option was
 *     threaded in Phase 3 step 9 while Shred was left explicitly marked for this step.
 *
 * **This is a conduit fix and nothing more.** The Overheating/Stress table itself owes no prompt:
 * the book sweep of all 22,843 lines found no *"of your choice"* row on it. A heat-track-FUL target
 * therefore never reaches this code at all, which is the point the two `noHeatTrack: false` controls
 * below pin — a heat test written against an ordinary mech would pass identically whether or not
 * anything was threaded, and would have read as coverage.
 *
 * **Red witness, measured before the fix (2026-09-01, at `af25edd2`).** With
 * `resolveHeatCascade`/`heatAsEnergyDamage` still dropping the pair, this file ran **3 pass / 4
 * fail**. All four round-trip cases died at their first prompt read, both arms with the same
 * failure:
 *
 *   - the GM-damage arm's two cases — *TypeError: undefined is not an object (evaluating
 *     'alice.last("encounter_prompt").prompt')*;
 *   - the Shred arm's two cases — *TypeError: undefined is not an object (evaluating
 *     'bob.last("encounter_prompt").prompt')*.
 *
 *   The three controls were GREEN before the fix and stay green after it: the SAME intent shape
 *   against the SAME fixture with the damage type switched to `kinetic`, the Jockey **Damage**
 *   option on the same carrier (both reach `resolveDamageCascade` directly rather than through the
 *   heat hop), and the heat-track-ful blindness control below. That is what localizes the red to
 *   the conduit rather than to the fixture, the cascade, the Structure Damage table or the shared
 *   prompt spine.
 *
 * **Sibling files.** `gmDamageInterceptRoundtrip.integration.test.ts` is the transport template
 * (same `FakeSocket`, same trailing-`99` tripwire discipline, same echoed-`recordedDice`
 * assertions); `jockeySystemTraumaRoundtrip.integration.test.ts` is the Shred arm's own sibling and
 * carries the `who`-routing argument in full, which is not re-argued here.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { jockeyAttachSteps, scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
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

const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/** The acting turn's budget, narrowed off the `Turn` union — the same helper the Jockey sibling file uses. */
function actingBudget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}

/**
 * The dice, in draw order, for one lethal hit that lands on System Trauma's system branch:
 *
 *   1. the Structure Damage pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   2. the category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the halt**.
 *
 * Heat-as-energy draws nothing of its own (the conversion is arithmetic — armor off on the heat
 * leg, the target's own armor applied on the energy leg), so the echoed log at the halt is exactly
 * these two faces. The trailing `99`s are the tripwire: a `99` reaching the pool leaves the 2-4
 * band entirely, so a re-submit that re-rolled instead of replaying could not reproduce this row.
 */
const SCRIPT = [3, 5, 99, 99];

// ── ARM 1: GM-adjudicated HEAT damage ─────────────────────────────────────────────────────────

/** The System Trauma prompt id the GM-damage fixture lands on (structure 3 → 2). */
const BIO_PROMPT = systemTraumaPromptId("bio", 2);

/**
 * A **Biological** NPC — `maxHeat` absent, which per RAW p.281 *is* the signature (no separate tag;
 * `spawn/npc.ts` mints the same frozen absence). `maxStructure: 3` clears the 1-Structure
 * short-circuit that destroys most NPCs outright before the table is rolled, and two ordinary
 * equipped systems give System Trauma's system branch a real two-option pick — so "the chosen one"
 * is distinguishable from "the first valid one".
 *
 * `noHeatTrack: false` builds the SAME combatant with a `maxHeat`/`maxStress` pair, which is the
 * control that shows why this fixture had to be Biological at all: heat into a heat-track-ful
 * target stops at the Overheating/Stress table and never reaches the damage cascade, so it can
 * observe nothing about this conduit either way.
 *
 * Exactly 3 HP against 3 heat with 0 armor: the conversion is exactly lethal, so one structure
 * point is marked with no excess to loop a second row.
 */
function bio(args: { noHeatTrack: boolean }): Combatant {
  return {
    id: "bio",
    kind: "npc",
    name: "Bloodhound",
    controllerSlotId: "alice",
    base: {
      maxHp: 3, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc",
      maxStructure: 3,
      ...(args.noHeatTrack ? {} : { maxHeat: 6, maxStress: 4 }),
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
      ],
    },
    current: { hp: 3, heat: 0, structure: 3, stress: args.noHeatTrack ? 0 : 4 },
    statuses: [],
  };
}

/** A gated room — GM plus alice, who controls the Biological NPC — with it already on the board. */
function gmArena(encounterId: string, dice: number[], target: Combatant) {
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

const HEAT = { type: "request_gm_damage", target: "bio", amount: 3, damageType: "heat" } as const;
const KINETIC = { type: "request_gm_damage", target: "bio", amount: 3, damageType: "kinetic" } as const;

describe("GM-adjudicated HEAT into a heat-track-less target raises the System Trauma pick to its owner", () => {
  test("the heat arm halts, routes to the target's owner + the GM, echoes the two draws, and applies nothing", () => {
    const { room, gm, alice, gmid } = gmArena("heat-conduit-offer", SCRIPT, bio({ noHeatTrack: true }));

    room.handle(gmid, { type: "encounter_intent", intent: HEAT });

    const prompt = alice.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toBe(BIO_PROMPT);
    expect(prompt.who).toBe("bio");
    expect(prompt.whoSlotIds).toEqual(["alice"]);
    expect(alice.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    // Both systems are valid, in frozen index order — "system:1" is deliberately NOT the head, so
    // the answered re-submit below can tell an honoured pick from the silent auto-pick.
    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1"]);
    expect(recordedDiceOf(prompt)).toEqual([3, 5]);

    // A `decisions/0094` mode-2 halt: zero entries, nothing committed.
    const b = room.state.combatants["bio"]!;
    expect(b.current.hp).toBe(3);
    expect(b.current.structure).toBe(3);
  });

  test("the answered re-submit destroys the CHOSEN system and replays rather than re-rolling", () => {
    const { room, alice, gmid } = gmArena("heat-conduit-answer", SCRIPT, bio({ noHeatTrack: true }));
    room.handle(gmid, { type: "encounter_intent", intent: HEAT });
    const prompt = alice.last("encounter_prompt")!.prompt;
    // Hoisted to a typed local rather than inlined: an inline object literal at the `room.handle`
    // call site loses to excess-property checking against the `EncounterIntent` union, and `bun
    // test` alone would not catch it — only the pre-push `tsc` gate would.
    const answered = { ...prompt.intent, choices: { [BIO_PROMPT]: "system:1" } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    const b = room.state.combatants["bio"]!;
    expect(b.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:0"]).toBeUndefined(); // never the auto-pick
    // The structure point landed and HP reset to full — the conversion was exactly lethal. Only a
    // replay of the recorded `[3, 5]` reaches this row at all; a re-roll would draw the `99`
    // tripwire for the pool and leave the 2-4 band.
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(3);
  });

  test("the positive control: the SAME adjudication typed KINETIC prompts identically — it never takes the heat hop", () => {
    // This control is what gives the two cases above their meaning. It reaches
    // `resolveDamageCascade` straight off `routeFinalDamage`'s physical branch, so it was GREEN
    // before the conduit was threaded and stays green after. Same fixture, same dice, same amount;
    // the only difference is which branch of the damage-type router the instance takes.
    const { room, alice, gmid } = gmArena("heat-conduit-kinetic", SCRIPT, bio({ noHeatTrack: true }));
    room.handle(gmid, { type: "encounter_intent", intent: KINETIC });
    expect(alice.last("encounter_prompt")!.prompt.promptId).toBe(BIO_PROMPT);
  });

  test("the blindness control: the same HEAT against a heat-track-FUL target cannot observe this conduit at all", () => {
    // `resolveHeatCascade` routes to `heatAsEnergyDamage` ONLY when `maxHeat` is absent. With a heat
    // track present, 3 heat under a 6 cap is a plain `heat_delta` — no stress point, no damage
    // cascade, no table, no prompt, and no `choices`/`interactive` read anywhere on the path. A
    // conduit test written against this fixture would pass whether or not anything was threaded.
    const { room, gm, alice, gmid } = gmArena("heat-conduit-hasheat", SCRIPT, bio({ noHeatTrack: false }));
    room.handle(gmid, { type: "encounter_intent", intent: HEAT });

    expect(alice.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(0);
    const b = room.state.combatants["bio"]!;
    expect(b.current.heat).toBe(3);
    expect(b.current.hp).toBe(3);
    expect(b.current.structure).toBe(3);
  });
});

// ── ARM 2: the Jockey Menu's Shred option ─────────────────────────────────────────────────────

const RIDER_CELL: Cell = { grid: "square", x: 0, y: 0 };
const CARRIER_CELL: Cell = { grid: "square", x: 1, y: 0 };
/** The carrier's System Trauma prompt id at the structure value this fixture lands on (3 → 2). */
const CARRIER_PROMPT = systemTraumaPromptId("carrier", 2);

/** The jockeying rider — an on-foot pilot, **alice's**. It dispatches the intent and pays the Full action. */
function rider(): Combatant {
  return {
    id: "rider",
    kind: "pilot",
    name: "Sparrow",
    controllerSlotId: "alice",
    pos: RIDER_CELL,
    base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 3, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
    current: { hp: 7, heat: 0, structure: 0, stress: 0 },
    statuses: [],
  };
}

/**
 * The jockeyed carrier — **bob's**, and Biological (`maxHeat` absent), which is what puts Shred's 2
 * heat onto the energy-damage leg. Exactly 2 HP against that 2 with 0 armor, so the conversion is
 * exactly lethal and one structure point is marked with no excess.
 *
 * `kind: "npc"` is not a fixture convenience — `checkJockeyLegality` accepts `"mech"` **or**
 * `"npc"` as a carrier, and Biological is an NPC-only signature, so an on-foot pilot climbing a
 * Biological monster is the real shape of this path rather than a contrived one.
 */
function carrier(): Combatant {
  return {
    id: "carrier",
    kind: "npc",
    name: "Kraul",
    controllerSlotId: "bob",
    pos: CARRIER_CELL,
    base: {
      maxHp: 2, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, hull: 1, allegiance: "npc",
      maxStructure: 3,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp: 2, heat: 0, structure: 3, stress: 0 },
    statuses: [],
  };
}

/**
 * A gated room — GM, alice (the rider) and bob (the carrier) — with the Jockeying/Jockeyed pair
 * seeded by a raw `apply_resolved` of `jockeyAttachSteps` (so the scripted dice are free for the
 * resolution under test) and the rider activated. The same shortcut
 * `jockeySystemTraumaRoundtrip.integration.test.ts` takes, for the same reason.
 */
function jockeyArena(encounterId: string, dice: number[]) {
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource(dice),
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  const add = (combatant: Combatant): void => {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  };
  add(rider());
  add(carrier());
  const steps = jockeyAttachSteps(room.state, "rider", "carrier");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: gmid, steps, kind: "jockey" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "rider" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

const SHRED = { type: "request_jockey_menu", actor: "rider", choice: "shred" } as const;
const JOCKEY_DAMAGE = { type: "request_jockey_menu", actor: "rider", choice: "damage" } as const;

describe("a Jockey Menu SHRED that cooks a heat-track-less carrier raises the pick to the CARRIER's owner", () => {
  test("Shred halts, and the decider is the carrier — never the rider that dispatched it", () => {
    const { room, gm, alice, bob, aliceId } = jockeyArena("shred-conduit-offer", SCRIPT);

    room.handle(aliceId, { type: "encounter_intent", intent: SHRED });

    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("carrier");
    expect(prompt.who).not.toBe("rider");
    expect(prompt.promptId).toBe(CARRIER_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);
    // The negative arm: the prompt reached the decider's slot and the GM, and did NOT leak to the
    // slot that issued the intent and whose pilot is standing on the carrier's own cell.
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    expect(alice.count("encounter_prompt")).toBe(0);
    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual([3, 5]);

    // A `decisions/0094` mode-2 halt: zero entries, so nothing applied — not the heat-as-energy
    // damage, not the structure point, and not the rider's Full action.
    const c = room.state.combatants["carrier"]!;
    expect(c.current.hp).toBe(2);
    expect(c.current.structure).toBe(3);
    expect(actingBudget(room.state)?.actions).toBe(2);
  });

  test("bob's answered re-submit destroys the chosen system, and the rider's Full action lands on the committing pass", () => {
    const { room, bob, aliceId, bobId } = jockeyArena("shred-conduit-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: SHRED });
    const prompt = bob.last("encounter_prompt")!.prompt;
    const answered = { ...prompt.intent, choices: { [CARRIER_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const c = room.state.combatants["carrier"]!;
    expect(c.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(c.current.resources?.["destroyed:system:0"]).toBeUndefined(); // never the auto-pick
    // The structure point landed and HP reset to full — only a replay of the recorded `[3, 5]`
    // reaches this row; a re-roll would draw the `99` tripwire for the pool and leave the 2-4 band.
    expect(c.current.structure).toBe(2);
    expect(c.current.hp).toBe(2);
    // The Full action the halt withheld is spent on the committing pass, not twice and not never.
    // Asserted because the test's own name claims it — the inherited draft named it and did not
    // check it.
    expect(actingBudget(room.state)?.actions).toBe(0);
  });

  test("the positive control: the Jockey DAMAGE option on the identical carrier prompts too — it was threaded in step 9 and never takes the heat hop", () => {
    // Damage runs 4 kinetic straight into `resolveDamageCascade`, so this case was GREEN before the
    // conduit was threaded. Same fixture, same dice, same rider: only the menu option differs.
    const { room, bob, aliceId } = jockeyArena("shred-conduit-damage-control", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: JOCKEY_DAMAGE });
    expect(bob.last("encounter_prompt")!.prompt.promptId).toBe(CARRIER_PROMPT);
  });
});
