/**
 * **A bulldoze run-over asks the VICTIM which system dies — and the victim is not the rig**
 * (`projects/silent-equipment-autopick.md` Phase 2, owed proof O3).
 *
 * The second of the two third-party proofs; read
 * `backend/src/mineSystemTraumaRoundtrip.integration.test.ts` first — this file makes the same two
 * claims about the fourth and last link on the post-move chain, and only the differences are argued
 * here. A Terraforming rig's run-over victims are always third parties (the rig is excluded from its
 * own sweep by construction), so `prompt.who` being the victim is observable here exactly as it is
 * on the mine caller and cannot be observed at all on dangerous terrain.
 *
 * **What differs from the mine caller — and O3's expected prefix is one draw short per target.**
 * `bulldozeSweep` rolls `RUN_OVER_DICE` (2d6) ONCE for the whole sweep and then loops targets in
 * sorted id order, but the run-over allows **no save** (ruling 2 — a uniform 2d6 kinetic + knockback
 * 2, not a forced save), so each target contributes only its cascade draws. The prefix is therefore
 * `[2d6, V1 pool, V1 category, V2 pool, V2 category]`, not the mine's per-target
 * `save`-then-cascade. The knockback that follows each cascade is `pushDestination`, which is pure
 * geometry and draws nothing.
 *
 * **The geometry is lifted from `packages/rules/src/encounter/bulldoze.test.ts`** rather than
 * re-derived: a Size-4 rig anchored at (0,0) driving to (6,0) sweeps x∈[0,9], y∈[0,3], and the strip
 * x∈[0,5] is swept but outside where the rig ends — the only place a pass-through victim can stand,
 * since `footprintEndpointFits` forbids the rig STOPPING on an occupant.
 *
 * **Measured non-vacuity, not assumed** (2026-09-01) — see the mutation record on the control
 * `describe` at the bottom of this file.
 */
import { describe, expect, test } from "bun:test";
import { TERRAFORMING_STATUS, emptyEncounter, squareCell, type Cell, type Combatant } from "@lancer-vtt/domain";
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

const START: Cell = squareCell(0, 0);
const END: Cell = squareCell(6, 0);
const V1_CELL: Cell = squareCell(4, 1);
const V2_CELL: Cell = squareCell(5, 3);

/** Each victim's System Trauma prompt id at the structure value this fixture lands on (3 → 2). */
const V1_PROMPT = systemTraumaPromptId("V1", 2);
const V2_PROMPT = systemTraumaPromptId("V2", 2);

/**
 * The rig — **alice's**. Size 4 (that footprint is what makes the swept band wide enough to hold
 * two victims outside the destination), Speed 12, 60 HP, and carrying `TERRAFORMING_STATUS`, which
 * is the sole thing that makes `bulldozeSweep` do anything at all.
 */
function rig(): Combatant {
  return {
    id: "rig",
    kind: "mech",
    name: "Groundbreaker",
    controllerSlotId: "alice",
    pos: START,
    base: {
      maxHp: 60, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 12, size: 4, attackBonus: 0, saveTarget: 11, allegiance: "pc",
    },
    current: { hp: 60, heat: 0 },
    statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
  };
}

/**
 * A run-over victim — **bob's**, and exactly 6 HP against the scripted 2d6 = 6 with 0 armor, so the
 * run-over is exactly lethal: 0 HP, one structure point marked, no excess to loop a second row.
 * Three ordinary systems for the same reason as every sibling fixture: a three-option set makes
 * "the chosen one" distinguishable from "the first valid one". No `mechSkills`, and no capped affordance,
 * so no interception window is eligible and the cascade goes straight to the System Trauma pick.
 */
function victim(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: `Bystander ${id}`,
    controllerSlotId: "bob",
    pos,
    base: {
      maxHp: 6, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp: 6, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/**
 * A gated room — GM, alice (the rig) and bob (both victims) — with `mapRadius: 20` so the swept band
 * (x up to 9) and the knockback destinations are all in bounds; the default radius-8 extent would
 * clip the rig's own destination footprint.
 *
 * **The `activate_unit` is not decoration**, for the same reason it is not on the sibling files: the
 * `request_move` INTENT path resolves against `previewActivation(...)` and needs no activation,
 * while the raw `move_token` COMMAND path hits the reducer's activation wall and would be rejected
 * before the sweep ever ran. Both tiers must run on identical state or the control at the bottom of
 * this file passes for the wrong reason.
 */
function arena(encounterId: string, dice: number[]) {
  const room = new EncounterRoom({
    encounterId,
    initial: { ...emptyEncounter(encounterId, encounterId, "2d-square"), mapRadius: 20 },
    roleOf,
    dice: scriptedDiceSource(dice),
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  for (const combatant of [rig(), victim("V1", V1_CELL), victim("V2", V2_CELL)]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "rig" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

const MOVE = { type: "request_move", combatantId: "rig", to: END } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one bulldozing drive. The sweep rolls its run-over ONCE and then
 * loops targets in sorted id order — `V1`, `V2` (the rig excludes itself):
 *
 *   1-2. `RUN_OVER_DICE` 2d6 — `2` + `4` = 6 pre-mitigation, shared by every target in the band;
 *   3. `V1`'s structure pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   4. `V1`'s category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the first halt**;
 *   5-6. the same two draws for `V2` ⇒ **the second halt**.
 *
 * There is deliberately no save draw between them: the run-over allows none (ruling 2). The
 * trailing `99`s are the tripwire — one showing up in an echoed log means a draw happened where
 * none was expected.
 */
const SCRIPT = [2, 4, 3, 5, 3, 5, 99, 99];

/** The prefix echoed at the FIRST halt — the shared 2d6 plus `V1`'s two cascade draws. */
const PREFIX_AT_V1 = [2, 4, 3, 5];
/** The prefix echoed at the SECOND halt — `PREFIX_AT_V1` plus `V2`'s whole resolution. */
const PREFIX_AT_V2 = [2, 4, 3, 5, 3, 5];

describe("a bulldoze run-over raises the System Trauma pick to the VICTIM's owner, not the rig's", () => {
  test("the prompt's decider is the run-over victim, and it reaches the victim's controller + the GM — never the rig's controller", () => {
    const { room, gm, alice, bob, aliceId } = arena("bulldoze-trauma-offer", SCRIPT);

    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });

    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("V1");
    expect(prompt.promptId).toBe(V1_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);

    // The wire routing that follows from `who`: the decider's controlling slot + every GM slot.
    // Alice drove the rig; she is not the decider and her socket sees nothing, which is why bob
    // sends the answered re-submits below.
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    expect(alice.count("encounter_prompt")).toBe(0);

    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual(PREFIX_AT_V1);

    // A `decisions/0094` mode-2 halt: zero entries, so nothing applied — the rig has not moved, no
    // terrain was smoothed, nobody was run over or knocked back.
    expect(room.state.combatants["rig"]!.pos).toEqual(START);
    expect(room.state.combatants["V1"]!.current.hp).toBe(6);
    expect(room.state.combatants["V1"]!.pos).toEqual(V1_CELL);
    expect(room.state.combatants["V2"]!.current.structure).toBe(3);
  });

  test("answering the FIRST victim halts on the SECOND, and the echoed prefix replays the first victim's whole resolution", () => {
    const { room, bob, aliceId, bobId } = arena("bulldoze-trauma-multi", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const first = bob.last("encounter_prompt")!.prompt;
    expect(recordedDiceOf(first)).toEqual(PREFIX_AT_V1);

    // Hoisted rather than inlined: an inline literal loses to excess-property checking against the
    // `EncounterIntent` union (`choices` is not on every member).
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });

    const second = bob.last("encounter_prompt")!.prompt;
    expect(second.who).toBe("V2");
    expect(second.promptId).toBe(V2_PROMPT);
    // The load-bearing line: the second prompt's recorded log CONTAINS the first victim's entire
    // resolution as a prefix — the shared 2d6 was not re-rolled between the two halts, and V1's
    // pool/category draws were replayed rather than redrawn.
    expect(recordedDiceOf(second)).toEqual(PREFIX_AT_V2);
    expect(recordedDiceOf(second)!.slice(0, PREFIX_AT_V1.length)).toEqual(PREFIX_AT_V1);

    expect(room.state.combatants["rig"]!.pos).toEqual(START);
  });

  test("the fully answered re-submit destroys each victim's CHOSEN system, knocks them back, and the drive lands", () => {
    const { room, bob, aliceId, bobId } = arena("bulldoze-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const first = bob.last("encounter_prompt")!.prompt;
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });
    const second = bob.last("encounter_prompt")!.prompt;
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:2", [V2_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredBoth });

    const v1 = room.state.combatants["V1"]!;
    const v2 = room.state.combatants["V2"]!;
    expect(v1.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(v1.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(v2.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(v2.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(v1.current.structure).toBe(2);
    expect(v1.current.hp).toBe(6);
    expect(v2.current.structure).toBe(2);
    expect(v2.current.hp).toBe(6);

    // The rest of the sweep committed with the picks, not instead of them: the drive lands and each
    // victim was knocked back off the cell it was standing on.
    expect(room.state.combatants["rig"]!.pos).toEqual(END);
    expect(v1.pos).not.toEqual(V1_CELL);
    expect(v2.pos).not.toEqual(V2_CELL);
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the six draws plus tripwires. If a re-submit re-rolled instead
    // of replaying `recordedDice`, the run-over would draw 99+99 = 198 and both victims would be
    // destroyed outright rather than landing on exactly one structure point each.
    const { room, bob, aliceId, bobId } = arena("bulldoze-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const first = bob.last("encounter_prompt")!.prompt;
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });
    const second = bob.last("encounter_prompt")!.prompt;
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:1", [V2_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredBoth });

    expect(room.state.combatants["V1"]!.current.structure).toBe(2);
    expect(room.state.combatants["V1"]!.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(room.state.combatants["V2"]!.current.structure).toBe(2);
    expect(room.state.combatants["V2"]!.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(room.state.combatants["V1"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });
});

/**
 * **The paired negative — the permanent fallback leg, pinned for THIS caller.**
 *
 * The raw `move_token` COMMAND passes neither `choices` nor `interactive`, so the identical sweep
 * resolves deterministically to first-valid with no prompt on any socket. It doubles as the control
 * that gives the four tests above their meaning: same fixture, same dice, same drive, and the ONLY
 * difference is which tier issued the move.
 *
 * **Measured non-vacuity** (2026-09-01). Deleting `choices` and `interactive` from `bulldozeInto`'s
 * `bulldozeSweep` call in `packages/rules/src/encounter/referee/moveFollowups.ts` — one site,
 * nothing else touched — takes this file to **1 pass / 4 fail**:
 *
 *   - *the prompt's decider is the run-over victim…* fails at `bob.last("encounter_prompt")!.prompt`
 *     with *TypeError: undefined is not an object (evaluating 'bob.last("encounter_prompt").prompt')*;
 *   - the other three round-trip cases fail identically on their own first `bob.last(...)` read,
 *     because no prompt was ever raised to answer.
 *
 * The `move_token` control below stayed GREEN under that mutation, as did the whole dangerous-terrain
 * and mine files — which localizes the red to the bulldoze link's own threading.
 */
describe("the raw move_token command keeps the deterministic first-valid pick on a bulldoze run-over", () => {
  test("no prompt is raised on any socket, and the engine destroys each victim's FIRST valid system", () => {
    const { room, gm, alice, bob, gmid } = arena("bulldoze-trauma-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "move_token", actorId: gmid, combatantId: "rig", to: END } });

    expect(alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    expect(room.state.combatants["rig"]!.pos).toEqual(END); // the drive committed in one pass — nothing halted
    for (const id of ["V1", "V2"]) {
      const v = room.state.combatants[id]!;
      expect(v.current.structure).toBe(2);
      expect(v.current.resources?.["destroyed:system:0"]).toBe(1);
      expect(v.current.resources?.["destroyed:system:2"]).toBeUndefined();
    }
  });
});
