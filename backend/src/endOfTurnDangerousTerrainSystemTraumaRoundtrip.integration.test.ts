/**
 * **Ending your turn while standing on dangerous terrain asks you which system dies**
 * (`projects/silent-equipment-autopick.md` Phase 4, the "Room boundary — END-OF-TURN DANGEROUS
 * TERRAIN" validation bullet).
 *
 * `backend/src/dangerousTerrainSystemTraumaRoundtrip.integration.test.ts` (the MOVE-path proof) is
 * the template this mirrors exactly; only the trigger point differs. `tickDangerousTerrainInto`
 * (`packages/rules/src/encounter/referee/moveFollowups.ts`) is called from TWO sites —
 * `driveMoveToken`/`driveMoveAndFollowups` after a resolved move lands the mover on a dangerous
 * cell, and `driveEndTurn` (`refereeCommand.ts:408`, right after the burn tick) for the combatant
 * ending its turn — and its own doc says so explicitly: *"Also the `end_turn` trigger point's own
 * check ... which shares this SAME once-per-round cap."* Same function, same
 * `resolveDangerousTerrainCheck`, same System Trauma pick; the only change from the move-path file
 * is HOW the check gets triggered (already standing there at end of turn, not moving there).
 *
 * **The once-per-round cap is the trap this file exists to avoid (F3).**
 * `resolveDangerousTerrainCheck`'s `DANGEROUS_TERRAIN_RESOURCE_KEY` records the ROUND a check was
 * last resolved, and a second trigger later the SAME round short-circuits to `null` before any
 * dice are drawn — regardless of which of the two call sites asks. So the fixture places the
 * mover directly on the dangerous cell via `add_combatant` (never via `move_token`), which never
 * writes that resource key at all: the end-of-turn check is genuinely the FIRST check this round,
 * not a second trigger racing (and losing to) an entry check that already fired. The vacuity
 * control at the bottom of this file proves the converse — an already-spent round-cap makes the
 * end-of-turn arm a true no-op, which is exactly the failure mode a fixture built the wrong way
 * would silently exercise instead of the real thing.
 *
 * **Non-vacuity control, MEASURED — and it localizes to the SHARED function, not this caller
 * alone.** Deleting the two lines `choices: ctx.choices,` / `interactive: ctx.interactive,` from
 * `tickDangerousTerrainInto`'s `resolveDangerousTerrainCheck` call
 * (`packages/rules/src/encounter/referee/moveFollowups.ts`) — one site, nothing else touched —
 * takes THIS file to **2 pass / 3 fail** (the three interactive-path tests die on their first
 * `alice.last("encounter_prompt")!.prompt` read; the vacuity control and the raw-command control
 * stay green, since neither expects a prompt anyway) AND, in the SAME run,
 * `dangerousTerrainSystemTraumaRoundtrip.integration.test.ts` (the move-path sibling) to **1 pass /
 * 3 fail**, identical failure shape. `burnSystemTraumaRoundtrip` (4/4) and
 * `meltdownSystemTraumaRoundtrip` (6/6) stay green — they thread through different functions
 * entirely. Both terrain files going red from ONE mutation is expected, not a scope leak: both
 * callers share this one function, so there is no dedicated end-of-turn threading site to break in
 * isolation (the tracker's own item 5(b) instruction). Reverted; `git diff --exit-code` clean on
 * `moveFollowups.ts` before committing this file.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import { DANGEROUS_TERRAIN_RESOURCE_KEY, scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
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

/** The lava cell the mover STARTS on — never moved into, so the round-cap is untouched at spawn. */
const LAVA: Cell = { grid: "square", x: 1, y: 0 };

/** System Trauma's prompt id at the structure value this fixture lands on (3 → 2). */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/**
 * The mover, standing on {@link LAVA} from spawn. Numbers copied verbatim from the move-path
 * sibling (5 HP against dangerous terrain's flat 5 damage, 0 armor — exactly lethal; three
 * ordinary systems, none `tg_indestructible`, for the three-option set; no `mechSkills`/
 * `saveBonus`, so the ENGINEERING save is honest) so the dice script and assertions line up
 * one-for-one with a proof this project has already validated.
 */
function mover(): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "Steve",
    controllerSlotId: "alice",
    pos: LAVA,
    base: {
      maxHp: 5, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp: 5, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/** A gated room — GM plus alice, who controls the mover — with the mover mid-turn, standing on lava. */
function arena(encounterId: string, dice: number[], opts?: { roundCapAlreadySpent?: boolean }) {
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource(dice),
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const combatant = mover();
  room.handle(gmid, {
    type: "encounter_command", seq: 1,
    command: {
      type: "add_combatant", actorId: gmid,
      combatant: opts?.roundCapAlreadySpent === true
        ? { ...combatant, current: { ...combatant.current, resources: { [DANGEROUS_TERRAIN_RESOURCE_KEY]: 1 } } }
        : combatant,
    },
  });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: gmid, cell: LAVA, terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) } });
  // B must already be mid-turn — RAW ends only your OWN, currently-active turn, on BOTH the intent
  // and the command tier (mirrors `burnSystemTraumaRoundtrip`'s own arena()).
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "B" } });
  return { room, gm, alice, gmid, aliceId };
}

const END_TURN = { type: "request_end_turn", combatantId: "B" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one end-of-turn check on lava — identical shape to the move-path
 * sibling's script, since it is the SAME check:
 *   1. the ENGINEERING check d20 — `1`, so `1 + 0 < DC 10` and the check fails;
 *   2. the structure pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   3. System Trauma's category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed.
 * The trailing `99`s are the tripwire: any of them showing up means a draw happened where none
 * was expected.
 */
const SCRIPT = [1, 3, 5, 99, 99];

describe("ending your turn on dangerous terrain raises the System Trauma pick to the mover's own dispatcher", () => {
  test("the failed check halts end_turn and prompts — nothing applied, the turn has not advanced", () => {
    const { room, alice, gm, aliceId } = arena("eot-terrain-offer", SCRIPT);
    const beforeAlice = alice.count("encounter_prompt");
    const beforeGm = gm.count("encounter_prompt");

    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });

    const prompt = alice.last("encounter_prompt");
    expect(alice.count("encounter_prompt")).toBe(beforeAlice + 1);
    expect(prompt!.prompt.promptId).toBe(TRAUMA_PROMPT);
    expect(prompt!.prompt.who).toBe("B");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt!.prompt)).toEqual([1, 3, 5]);
    // Same-actor routing, like burn: the combatant checking is the one ending its own turn, so the
    // prompt reaches only alice's socket — never a separately-notified GM.
    expect(gm.count("encounter_prompt")).toBe(beforeGm);

    // The halt is real, not decorative: nothing landed, including the once-per-round spend itself
    // — a re-run from the top must be free to draw the SAME check again on the re-submit.
    const b = room.state.combatants["B"]!;
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "B" });
    expect(b.pos).toEqual(LAVA);
    expect(b.current.hp).toBe(5);
    expect(b.current.structure).toBe(3);
    expect(b.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY]).toBeUndefined();
    expect(Object.keys(b.current.resources ?? {}).some((k) => k.startsWith("destroyed:"))).toBe(false);
  });

  test("the answered re-submit destroys the CHOSEN system, not the first valid one — and the turn completes", () => {
    const { room, alice, aliceId } = arena("eot-terrain-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const prompt = alice.last("encounter_prompt")!.prompt;

    // Hoisted rather than inlined — an inline literal loses to excess-property checking against
    // the `EncounterIntent` union.
    const answered = { ...prompt.intent, choices: { [TRAUMA_PROMPT]: "system:2" } };
    room.handle(aliceId, { type: "encounter_intent", intent: answered });

    const b = room.state.combatants["B"]!;
    expect(b.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(b.current.resources?.["destroyed:system:1"]).toBeUndefined();
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    // The once-per-round spend landed too, on the same fully-committed re-submit.
    expect(b.current.resources?.[DANGEROUS_TERRAIN_RESOURCE_KEY]).toBe(1);
    expect(room.state.activation.turn.phase).not.toBe("acting");
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    const { room, alice, aliceId } = arena("eot-terrain-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const prompt = alice.last("encounter_prompt")!.prompt;
    expect(recordedDiceOf(prompt)).toEqual([1, 3, 5]);

    const answered = { ...prompt.intent, choices: { [TRAUMA_PROMPT]: "system:1" } };
    room.handle(aliceId, { type: "encounter_intent", intent: answered });

    const b = room.state.combatants["B"]!;
    expect(b.current.structure).toBe(2); // the failed save replayed, not re-rolled
    expect(b.current.resources?.["destroyed:system:1"]).toBe(1);
  });
});

/**
 * **The vacuity control (F3): if the round's one check was already spent, ending the turn asks
 * NOTHING.** This is what proves the tests above exercise the real once-per-round-shared gate
 * rather than a fixture that would raise a prompt regardless of it. Built by seeding
 * `DANGEROUS_TERRAIN_RESOURCE_KEY` to the current round (`1`, `emptyEncounter`'s starting round)
 * directly on the combatant — the same effect an entry check earlier this round would have had,
 * without needing to actually drive one.
 */
describe("the once-per-round cap is genuinely SHARED with the move-path entry check (F3)", () => {
  test("a round-cap already spent this round makes end_turn's check a no-op — no draw, no prompt", () => {
    const { room, alice, gm, aliceId } = arena("eot-terrain-cap-spent", [99, 99], { roundCapAlreadySpent: true });
    const before = alice.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });

    // No prompt anywhere, and — since a `99` would have shown up in any drawn save — no dice drawn
    // either: the SCRIPT here is pure tripwire, so a real draw would have surfaced as `99` in a
    // recorded log or a rejected turn, not merely as "no prompt".
    expect(alice.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    const b = room.state.combatants["B"]!;
    expect(b.current.structure).toBe(3); // untouched — the check never ran
    expect(b.current.hp).toBe(5);
    expect(room.state.activation.turn.phase).not.toBe("acting"); // end_turn still completed normally
  });
});

/**
 * **The paired negative — the permanent fallback leg, pinned (D2).**
 *
 * The raw `end_turn` COMMAND is the CLI / AI / test tier (`refereeCommand.ts`'s own `driveEndTurn`,
 * shared with `refereeEndTurn`'s intent path). `applyHookedPlan` passes neither `choices` nor
 * `interactive`, so the identical hazard resolves deterministically to first-valid with no prompt
 * and no round-trip — the command tier stays on the deterministic leg by construction.
 */
describe("the raw end_turn command keeps the deterministic first-valid pick", () => {
  test("no prompt is raised, and the engine destroys the FIRST valid system, and the turn advances", () => {
    const { room, alice, gm, gmid } = arena("eot-terrain-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "B" } });

    expect(alice.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    const b = room.state.combatants["B"]!;
    expect(room.state.activation.turn.phase).not.toBe("acting");
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    expect(b.current.resources?.["destroyed:system:0"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:2"]).toBeUndefined();
  });
});
