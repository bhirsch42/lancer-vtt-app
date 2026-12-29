/**
 * **Dangerous terrain asks you which system dies**
 * (`projects/silent-equipment-autopick.md` Phase 2 steps 6-7).
 *
 * RAW hands the System Trauma pick to the mech's owner — Structure Damage Table, Core p.80:
 * *"on a 4-6, a system **of your choice** is destroyed."* Seven of `resolveDamageCascade`'s eight
 * callers were answering that for the player. This file pins the first of them at the room
 * boundary: a `request_move` onto a dangerous cell whose ENGINEERING check fails, whose damage
 * blows a structure point, now halts the move and round-trips the pick.
 *
 * **Why the room boundary and not the rules tier.** Two things only exist here. The halt has to
 * escape `refereeMove`'s catch as a `needsDecision` plan and be routed by `applyMoveIntent` into a
 * real `encounter_prompt` frame (step 6); and the answered re-submit has to come back in as an
 * ordinary `encounter_intent` carrying `choices` + the echoed `recordedDice` and replay to the
 * same dice (step 7). A rules-tier test can see `resolveDangerousTerrainCheck` throw; it cannot
 * see either of those.
 *
 * **The sibling this mirrors** is `gmDamageInterceptRoundtrip.integration.test.ts` — the shipped
 * precedent for a prompt raised inside the cascade and round-tripped over the real transport. Same
 * `FakeSocket`, same trailing-`99` dice tripwire discipline, same echoed-`recordedDice` prefix
 * assertions. One caller over.
 *
 * **The non-vacuity control is the raw `move_token` COMMAND, in the same file.** `choices` and
 * `interactive` are optional the whole way down, so dropping either from
 * `tickDangerousTerrainInto`'s call still compiles and every other test still passes — the only
 * symptom is that the engine silently picks for you again. The command path is the same hazard,
 * the same dice, and no prompt at all, which is what makes "the intent path prompts" mean
 * something. It is also the permanent fallback leg (`packages/rules`' `tables.ts`), so pinning it
 * is a feature pin, not just a control.
 *
 * **Measured, not assumed** (2026-09-01). Deleting the two lines `choices: ctx.choices,` and
 * `interactive: ctx.interactive,` from `tickDangerousTerrainInto`'s `resolveDangerousTerrainCheck`
 * call — one site, nothing else touched — takes this file to **1 pass / 3 fail**:
 *
 *   - *the failed check halts the move and prompts* fails at
 *     `expect(alice.count("encounter_prompt")).toBe(before + 1)` — **Expected: 1, Received: 0**;
 *   - both round-trip cases then fail at `alice.last("encounter_prompt")!.prompt` with
 *     *TypeError: undefined is not an object*, because no prompt was ever raised to answer.
 *
 * The `move_token` control below stayed GREEN under that mutation, which is what localizes the
 * red to the intent path's threading rather than to the fixture or the hazard itself.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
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

const SAFE: Cell = { grid: "square", x: 0, y: 0 };
/** The lava cell. One step east of {@link SAFE}, well inside the mover's Speed 4. */
const LAVA: Cell = { grid: "square", x: 1, y: 0 };

/** System Trauma's prompt id at the structure value this fixture lands on (3 → 2). */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/**
 * The mover. **Exactly 5 HP against dangerous terrain's flat 5 damage and 0 armor**, so a failed
 * check is exactly lethal: 0 HP, one structure point marked, no excess to loop a second row.
 *
 * Three ordinary systems, none `tg_indestructible`, so System Trauma's system branch has a
 * THREE-option target set. Two would be enough to distinguish a chosen pick from the first-valid
 * one; three leaves the assertion readable when the chosen index is last.
 *
 * No capped affordance record, so no structure-loss interception window is eligible and the cascade goes
 * straight to System Trauma — `gmDamageInterceptRoundtrip.integration.test.ts` is what pins the
 * interception's own ordering, and reproducing it here would only add a prompt in front of the one
 * under test.
 *
 * No `mechSkills`/`saveBonus`, so `saveBonusFor(c, "engineering")` is 0 and a scripted d20 of 1
 * fails DC 10 honestly. Do not pin the save to force the failure — `decisions/0163` records why an
 * unfailable check hid this hazard for a whole phase, and `cli/proofs/dangerous-terrain.test.ts`'s
 * header notes it fails on the real skill for the same reason.
 */
function mover(): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "Steve",
    controllerSlotId: "alice",
    pos: SAFE,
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

/**
 * A gated room — GM plus alice, who controls the mover — with the mover on safe ground and
 * {@link LAVA} painted dangerous.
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
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mover() } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: gmid, cell: LAVA, terrain: customTerrainCell({ dangerous: true, hazard: "kinetic" }) } });
  // B is put mid-turn for real, because the two tiers below disagree about needing it and the
  // control is only a control if both run on the SAME state. The `request_move` INTENT path does
  // not need it — `applyMoveIntent` resolves against `previewActivation(...)`, which folds the
  // mover's activation in for the pre-apply pass — but the raw `move_token` COMMAND path hits the
  // reducer's activation wall directly ("only the active unit moves", `handlers/placement.ts`) and
  // is rejected before the hazard chain is ever reached.
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "B" } });
  return { room, gm, alice, gmid, aliceId };
}

const MOVE = { type: "request_move", combatantId: "B", to: LAVA } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one walk into the lava:
 *   1. the ENGINEERING check d20 — `1`, so `1 + 0 < DC 10` and the check fails;
 *   2. the structure pool d6 (`marked` = 1 die, lowest) — `3`, in the 2-4 band ⇒ System Trauma;
 *   3. System Trauma's category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed.
 * The trailing `99`s are the tripwire: any of them showing up in an echoed log or a save total
 * means a draw happened where none was expected.
 */
const SCRIPT = [1, 3, 5, 99, 99];

describe("a move onto dangerous terrain raises the System Trauma pick to the mover's owner", () => {
  test("the failed check halts the move and prompts — nothing applied, the mover has not moved", () => {
    const { room, alice, aliceId } = arena("dt-trauma-offer", SCRIPT);
    const before = alice.count("encounter_prompt");

    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });

    const prompt = alice.last("encounter_prompt");
    expect(alice.count("encounter_prompt")).toBe(before + 1);
    expect(prompt!.prompt.promptId).toBe(TRAUMA_PROMPT);
    // The pick belongs to the DAMAGED combatant's owner. On this caller the damaged combatant is
    // the mover itself; on the bulldoze/mine callers it is a run-over victim instead, which is why
    // `refereeMove`'s halt never substitutes the mover for the signal's own `who`.
    expect(prompt!.prompt.who).toBe("B");
    // All three systems are valid targets, in frozen index order — the head of this list is the
    // first-valid auto-pick the non-interactive leg below takes, and "system:2" is deliberately
    // not it.
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    // The echoed prefix is exactly the three draws above: the save d20, the structure pool, the
    // category. No 99 — a fourth value here would mean something drew past the halt point.
    expect(recordedDiceOf(prompt!.prompt)).toEqual([1, 3, 5]);

    // The halt is real, not decorative: `refereeMove` returned zero entries, so the move itself
    // did not commit either. This is what makes the hazard halt a `decisions/0094` mode-2 halt
    // rather than a partial apply.
    const b = room.state.combatants["B"]!;
    expect(b.pos).toEqual(SAFE);
    expect(b.current.hp).toBe(5);
    expect(b.current.structure).toBe(3);
    expect(Object.keys(b.current.resources ?? {}).some((k) => k.startsWith("destroyed:"))).toBe(false);
  });

  test("the answered re-submit destroys the CHOSEN system, not the first valid one — and the move lands", () => {
    const { room, alice, aliceId } = arena("dt-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const prompt = alice.last("encounter_prompt")!.prompt;

    // Hoisted rather than inlined: an inline literal loses to excess-property checking against the
    // `EncounterIntent` union (`choices` is not on every member).
    const answered = { ...prompt.intent, choices: { [TRAUMA_PROMPT]: "system:2" } };
    room.handle(aliceId, { type: "encounter_intent", intent: answered });

    const b = room.state.combatants["B"]!;
    // The whole point of the project: the player's pick, not the engine's.
    expect(b.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(b.current.resources?.["destroyed:system:1"]).toBeUndefined();
    // The structure point landed and HP reset to full (the hit was exactly lethal, no excess).
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    // And the move it halted actually commits on the re-submit — the halt deferred the whole
    // resolution, it did not cancel it.
    expect(b.pos).toEqual(LAVA);
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the three draws plus tripwires. If the re-submit re-rolled
    // instead of replaying `recordedDice`, the save would draw a 99 (a pass, no damage at all) and
    // the structure point below would never land. This is `decisions/0164` Decision 1's whole
    // claim, observed at the room boundary.
    const { room, alice, aliceId } = arena("dt-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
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
 * **The paired negative — the permanent fallback leg, pinned.**
 *
 * The raw `move_token` COMMAND is the CLI / AI / test tier (`refereeCommand.ts`'s own copy of the
 * post-move chain, sharing `moveFollowups.ts` with the intent path). It passes neither `choices`
 * nor `interactive`, so the identical hazard resolves deterministically to first-valid with no
 * prompt and no round-trip. `packages/rules`' `tables.ts` calls that pick *"the permanent fallback
 * leg, not a scope cut"*; this is the pin that keeps it one.
 *
 * It doubles as the control that gives the three tests above their meaning: same fixture, same
 * dice, same cell, and the ONLY difference is which tier issued the move.
 */
describe("the raw move_token command keeps the deterministic first-valid pick", () => {
  test("no prompt is raised, and the engine destroys the FIRST valid system", () => {
    const { room, alice, gm, gmid } = arena("dt-trauma-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "move_token", actorId: gmid, combatantId: "B", to: LAVA } });

    expect(alice.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    const b = room.state.combatants["B"]!;
    expect(b.pos).toEqual(LAVA); // the move committed in one pass — nothing halted
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    // First valid by index, which is exactly the head of the option list the interactive path
    // offered — the AI tier answers with the same one (`packages/ai`'s `decidePromptAnswer`), so
    // the three tiers agree by construction rather than by coincidence.
    expect(b.current.resources?.["destroyed:system:0"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:2"]).toBeUndefined();
  });
});
