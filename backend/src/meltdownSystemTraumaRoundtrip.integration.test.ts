/**
 * **A reactor meltdown asks the BLAST VICTIM which system dies — never the melting mech, which is
 * destroyed unconditionally before any target save is even rolled**
 * (`projects/silent-equipment-autopick.md` Phase 4, the "Room boundary — MELTDOWN" validation
 * bullet).
 *
 * `backend/src/mineSystemTraumaRoundtrip.integration.test.ts` is the sibling this mirrors and
 * should be read first; only the differences are argued here.
 *
 * **Why this is the one Phase 4 hazard that is genuinely cross-actor, unlike burn.** Burn always
 * damages the SAME combatant that is ending its own turn (`burnSystemTraumaRoundtrip`'s own
 * header), so its prompt never leaves the acting socket. A reactor meltdown fires from
 * `request_end_turn` too, but `resolveMeltdownBlast` (`packages/rules/src/encounter/meltdown.ts`)
 * destroys the melting-down mech OUTRIGHT and UNCONDITIONALLY — `steps.push({op:"destroy", ...,
 * vaporized:true})` runs before the per-target loop, with no save and no System Trauma pick of its
 * own (a vaporized mech isn't structure-checked; it's just gone). The System Trauma pick this file
 * pins belongs to a SEPARATE, extra-Structure combatant caught in the BURST 2 blast — a third
 * party in a different player's hands, exactly like the mine caller's blast victim. The fixture
 * below therefore needs TWO mechs, not one: the melter (alice's, `M`) and the blast victim(s)
 * (bob's, `V1`/`V2`) — never the same combatant.
 *
 * **The other structural difference from mine: the whole blast is ONE `apply_resolved`
 * resolution.** `detonateMeltdownInto` (`refereeCommand.ts`) applies `resolveMeltdownBlast`'s
 * entire `steps` array as a single `apply_resolved`, and `resolveDamageCascade` throws its
 * `NeedsDecisionSignal` from INSIDE that call, before the function ever returns. So when a blast
 * victim's cascade halts on System Trauma, the melter's own `resource_set`/`destroy` steps —
 * built into the same local `steps` array — are thrown away with everything else: **the melter is
 * NOT yet destroyed while a blast victim's pick is pending.** Only the fully-answered re-submit
 * commits the whole resolution, melter's vaporization included.
 *
 * **Fixture shape.** `M` (alice's) sits at `(0,0)` with `meltdown_countdown` set directly to `0`
 * (present and exactly zero is all {@link "packages/rules".meltdownDue} requires — how the
 * countdown GOT there, tick or Self-Destruct, is orthogonal to this file, mirroring
 * `meltdown.test.ts`'s own directly-seeded fixtures) and is activated, then ends its own turn.
 * `V1` (`(1,0)`, distance 1) and `V2` (`(0,2)`, distance 2) are both bob's, both inside
 * {@link "packages/rules".MELTDOWN_BLAST_RANGE} (BURST 2), both with exactly enough HP that a
 * failed AGILITY save is exactly lethal (one structure point, no excess) — the same "exactly
 * lethal" discipline the burn/mine/terrain fixtures use, so the assertions stay clean. Three
 * ordinary systems each, none `tg_indestructible`, for the same three-option System Trauma set
 * every sibling file uses.
 *
 * **The dice, in draw order** — `resolveMeltdownBlast` sweeps `Object.keys(state.combatants).sort()`
 * (Phase 1's own `.sort()` fix), so excluding `M` the order is `V1` then `V2`; per target it draws
 * one AGILITY save d20, then four d6 (`MELTDOWN_BLAST_DICE`), then — on a lethal fail — the
 * structure pool d6 and the category d6:
 *
 *   1. `V1` save d20 — `1` (+0 agility bonus) vs DC 10 ⇒ **fail**;
 *   2-5. `V1`'s 4d6 explosive — `2,3,1,4` ⇒ total 10, exactly `V1`'s 10 HP (no halving on a fail);
 *   6. `V1`'s structure pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   7. `V1`'s category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the first halt**;
 *   8. `V2` save d20 — `2` ⇒ fail;
 *   9-12. `V2`'s 4d6 — `1,2,2,3` ⇒ total 8, exactly `V2`'s 8 HP;
 *   13. `V2`'s pool d6 — `4`, 2-4 band ⇒ System Trauma;
 *   14. `V2`'s category d6 — `6`, 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the second halt**.
 *
 * Measured directly against the room before this file's assertions were written (matches exactly,
 * predicted from reading `meltdown.ts` before running anything): the first halt's `recordedDice`
 * is `PREFIX_AT_V1`, the second is `PREFIX_AT_V1` plus `V2`'s own seven draws.
 *
 * **Non-vacuity control, MEASURED.** Deleting the two lines `choices: ctx.choices,` /
 * `interactive: ctx.interactive,` from `detonateMeltdownInto`'s `resolveMeltdownBlast` call
 * (`packages/rules/src/encounter/referee/refereeCommand.ts`) — one site, nothing else touched —
 * takes this file to **1 pass / 5 fail**: all five interactive-path tests (the offer, the
 * multi-target halt, the answered re-submit, the replay pin, and D4's GM-answers test) die on
 * their first `bob.last("encounter_prompt")!.prompt` read with *TypeError: undefined is not an
 * object*, because no prompt was ever raised. This file's own raw `end_turn` COMMAND control
 * stayed GREEN, and so did `burnSystemTraumaRoundtrip.integration.test.ts` (4/4) and the move-path
 * `dangerousTerrainSystemTraumaRoundtrip.integration.test.ts` (4/4) — which localizes the red to
 * this caller's threading rather than to the fixture or the shared cascade. Reverted;
 * `git diff --exit-code` clean on `refereeCommand.ts` before committing this file.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import { MELTDOWN_RESOURCE, scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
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

/** Square grid, BURST 2 measured footprint-to-footprint from the melter, mirroring the mine fixture's geometry. */
const M_CELL: Cell = { grid: "square", x: 0, y: 0 };
const V1_CELL: Cell = { grid: "square", x: 1, y: 0 }; // distance 1
const V2_CELL: Cell = { grid: "square", x: 0, y: 2 }; // distance 2, the edge of BURST 2

/** Each victim's System Trauma prompt id at the structure value this fixture lands on (3 → 2). */
const V1_PROMPT = systemTraumaPromptId("V1", 2);
const V2_PROMPT = systemTraumaPromptId("V2", 2);

/**
 * The melter — **alice's**. `meltdown_countdown` seeded directly at `0` (present and exactly
 * zero, not merely absent — {@link "packages/rules".meltdownDue}'s own load-bearing distinction).
 * HP/structure are irrelevant to whether it detonates (the blast destroys it unconditionally,
 * no save, no cascade of its own) but are given ordinary values so the fixture reads as a real
 * mech, not a prop.
 */
function melter(): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "Meltdown Mike",
    controllerSlotId: "alice",
    pos: M_CELL,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 4, maxStress: 4,
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4, resources: { [MELTDOWN_RESOURCE]: 0 } },
    statuses: [],
  };
}

/**
 * A blast victim — **bob's**. `hp` is exactly the fail-case 4d6 total scripted for it below, so a
 * failed save is exactly lethal (one structure point, no excess). Three ordinary systems, none
 * `tg_indestructible`, for the standard three-option System Trauma set. No `mechSkills`/
 * `saveBonus`, so `saveBonusFor(c, "agility")` is 0 and the scripted d20 decides the save honestly.
 */
function victim(id: string, pos: Cell, hp: number): Combatant {
  return {
    id,
    kind: "mech",
    name: `Bystander ${id}`,
    controllerSlotId: "bob",
    pos,
    base: {
      maxHp: hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/**
 * A gated room — GM, alice (the melter) and bob (both blast victims) — everyone pre-placed, the
 * melter activated. Placement is direct (`add_combatant` with `pos` already set), not via
 * `move_token`, so nothing hazard-adjacent fires during setup.
 */
function arena(encounterId: string, dice: number[]) {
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
  add(melter());
  add(victim("V1", V1_CELL, 10));
  add(victim("V2", V2_CELL, 8));
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "M" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

const END_TURN = { type: "request_end_turn", combatantId: "M" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/** The dice, in draw order — see this file's header for the full derivation. */
const SCRIPT = [1, 2, 3, 1, 4, 3, 5, 2, 1, 2, 2, 3, 4, 6, 99, 99];

/** The prefix echoed at the FIRST halt — V1's whole resolution: save + 4d6 + pool + category. */
const PREFIX_AT_V1 = [1, 2, 3, 1, 4, 3, 5];
/** The prefix echoed at the SECOND halt — `PREFIX_AT_V1` plus V2's whole resolution. */
const PREFIX_AT_V2 = [1, 2, 3, 1, 4, 3, 5, 2, 1, 2, 2, 3, 4, 6];

describe("a reactor meltdown raises the System Trauma pick to the BLAST VICTIM's owner, never the melter's", () => {
  test("the prompt's decider is the blast victim, and it reaches the victim's controller + the GM — never the melter's dispatcher", () => {
    const { room, gm, alice, bob, aliceId } = arena("meltdown-trauma-offer", SCRIPT);

    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });

    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("V1");
    expect(prompt.promptId).toBe(V1_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);

    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    // Alice ended M's turn and M IS the melter — she is still not the decider, so her socket sees
    // nothing. This is the genuinely cross-actor case burn's own file cannot exercise (F3): the
    // melter and the blast victim are different combatants in different players' hands.
    expect(alice.count("encounter_prompt")).toBe(0);

    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual(PREFIX_AT_V1);

    // The halt is a `decisions/0094` mode-2 halt: zero entries, so NOTHING applied — including the
    // melter's own destruction. `detonateMeltdownInto` applies the whole blast as ONE
    // `apply_resolved`, and `resolveDamageCascade` throws from inside it before the call ever
    // returns, so M's `resource_set`/`destroy` steps never landed either.
    const m = room.state.combatants["M"]!;
    expect(m.pos).toEqual(M_CELL);
    expect(m.current.resources?.[MELTDOWN_RESOURCE]).toBe(0);
    expect(m.statuses).toEqual([]);
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "M" });
    expect(room.state.combatants["V1"]!.current.structure).toBe(3);
    expect(room.state.combatants["V2"]!.current.hp).toBe(8);
  });

  test("answering the FIRST victim halts on the SECOND, and the echoed prefix replays the first victim's whole resolution", () => {
    const { room, bob, aliceId, bobId } = arena("meltdown-trauma-multi", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const first = bob.last("encounter_prompt")!.prompt;
    expect(recordedDiceOf(first)).toEqual(PREFIX_AT_V1);

    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });

    const second = bob.last("encounter_prompt")!.prompt;
    expect(second.who).toBe("V2");
    expect(second.promptId).toBe(V2_PROMPT);
    // The load-bearing line: the second prompt's recorded log CONTAINS the first victim's ENTIRE
    // resolution — save, all four damage dice, pool, category — as a strict prefix, then V2's own
    // seven draws. Nothing re-rolled, nothing dropped between the two halts.
    expect(recordedDiceOf(second)).toEqual(PREFIX_AT_V2);
    expect(recordedDiceOf(second)!.slice(0, PREFIX_AT_V1.length)).toEqual(PREFIX_AT_V1);

    // Still nothing applied — two halts, still no committed detonation.
    expect(room.state.combatants["M"]!.statuses).toEqual([]);
    expect(room.state.combatants["V1"]!.current.structure).toBe(3);
  });

  test("the fully answered re-submit destroys each victim's CHOSEN system, and the melter is vaporized — the turn completes", () => {
    const { room, bob, aliceId, bobId } = arena("meltdown-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const first = bob.last("encounter_prompt")!.prompt;
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });
    const second = bob.last("encounter_prompt")!.prompt;
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:2", [V2_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredBoth });

    // The whole point of the project, on a third party's mech: each owner's pick, not the engine's.
    const v1 = room.state.combatants["V1"]!;
    const v2 = room.state.combatants["V2"]!;
    expect(v1.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(v1.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(v2.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(v2.current.resources?.["destroyed:system:0"]).toBeUndefined();
    // Both structure points landed and HP reset to full (each hit was exactly lethal, no excess).
    expect(v1.current.structure).toBe(2);
    expect(v1.current.hp).toBe(10);
    expect(v2.current.structure).toBe(2);
    expect(v2.current.hp).toBe(8);

    // The melter — held back across both halts — is now destroyed AND vaporized (RAW-distinct
    // from an ordinary destroy: no wreck, `pos` cleared), and M's turn (the only side present)
    // has completed.
    const m = room.state.combatants["M"]!;
    expect(m.statuses.map((s) => s.name).sort()).toEqual(["Destroyed", "Vaporized"]);
    expect(m.pos).toBeNull();
    expect(room.state.activation.turn.phase).not.toBe("acting");
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the fourteen draws plus tripwires. If a re-submit re-rolled
    // instead of replaying `recordedDice`, V1's save would draw a 99 (a pass, halved damage, no
    // structure point at all) and the assertions below would never land.
    const { room, bob, aliceId, bobId } = arena("meltdown-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const first = bob.last("encounter_prompt")!.prompt;
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });
    const second = bob.last("encounter_prompt")!.prompt;
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:1", [V2_PROMPT]: "system:0" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredBoth });

    expect(room.state.combatants["V1"]!.current.structure).toBe(2); // the failed save replayed, not re-rolled
    expect(room.state.combatants["V1"]!.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(room.state.combatants["V2"]!.current.structure).toBe(2);
    expect(room.state.combatants["V2"]!.current.resources?.["destroyed:system:0"]).toBe(1);
  });
});

/**
 * **D4's escape hatch, pinned on the one Phase 4 fixture with a real third-party decider**
 * (`projects/silent-equipment-autopick.md` D4). An unanswered cross-actor prompt blocks — the
 * room applies nothing until it is answered — and the GM is always an eligible answerer, because
 * `sendDecisionPrompt` fans a cross-actor prompt out to the decider's controlling slots AND every
 * GM slot (`encounterRoomCore.ts`). This is shipped behaviour, not new machinery: if the room
 * refused a GM answering a prompt whose decider is a PLAYER's own unit, that would contradict D4
 * outright, and this test is what would catch it.
 */
describe("D4 — the GM may answer a blast victim's prompt on an absent player's behalf", () => {
  test("the GM sends V1's answered re-submit; the room accepts it and the resolution advances to V2's halt", () => {
    const { room, gm, bob, gmid, aliceId } = arena("meltdown-trauma-gm-answers", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const first = bob.last("encounter_prompt")!.prompt;

    // The GM answers on V1's owner's (bob's) behalf — bob never sends anything here.
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:0" } };
    room.handle(gmid, { type: "encounter_intent", intent: answeredV1 });

    // Accepted: no rejection, and the resolution genuinely ADVANCED (the cascade continued past
    // V1 to V2's own halt) rather than silently no-opping. Nothing is applied yet either way —
    // this is still a mode-2 halt, now on V2 — so V1's pick lands only once the whole resolution
    // (both victims answered) finally commits, pinned below.
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    const second = bob.last("encounter_prompt")!.prompt;
    expect(second.who).toBe("V2");
    expect(second.promptId).toBe(V2_PROMPT);

    // The GM finishes it too, for the same reason — completing the escape hatch end to end.
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:0", [V2_PROMPT]: "system:2" } };
    room.handle(gmid, { type: "encounter_intent", intent: answeredBoth });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants["V2"]!.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(room.state.combatants["M"]!.statuses.map((s) => s.name).sort()).toEqual(["Destroyed", "Vaporized"]);
  });
});

/**
 * **The paired negative — the permanent fallback leg, pinned for THIS caller.**
 *
 * The raw `end_turn` COMMAND is the CLI / AI / test tier (`refereeCommand.ts`'s own `driveEndTurn`,
 * shared with `refereeEndTurn`'s intent path). `applyHookedPlan` passes neither `choices` nor
 * `interactive`, so the identical meltdown resolves deterministically to first-valid on every
 * victim, with no prompt on any socket. `packages/rules`' `tables.ts` calls that pick *"the
 * permanent fallback leg, not a scope cut"*; this is the pin that keeps it one.
 */
describe("the raw end_turn command keeps the deterministic first-valid pick on a reactor meltdown", () => {
  test("no prompt is raised on any socket, the engine destroys each victim's FIRST valid system, and the melter is vaporized", () => {
    const { room, alice, bob, gm, gmid } = arena("meltdown-trauma-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "M" } });

    expect(alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    expect(room.state.activation.turn.phase).not.toBe("acting"); // the end_turn committed in one pass
    const m = room.state.combatants["M"]!;
    expect(m.statuses.map((s) => s.name).sort()).toEqual(["Destroyed", "Vaporized"]);
    for (const id of ["V1", "V2"]) {
      const v = room.state.combatants[id]!;
      expect(v.current.structure).toBe(2);
      expect(v.current.resources?.["destroyed:system:0"]).toBe(1);
      expect(v.current.resources?.["destroyed:system:2"]).toBeUndefined();
    }
  });
});
