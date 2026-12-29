/**
 * **A mine detonation asks the VICTIM which system dies — and the victim is not the mover**
 * (`projects/silent-equipment-autopick.md` Phase 2, owed proof O3).
 *
 * `backend/src/dangerousTerrainSystemTraumaRoundtrip.integration.test.ts` is the sibling this
 * mirrors and should be read first; only the differences are argued here. Dangerous terrain damages
 * the mover itself, so that file **structurally cannot** distinguish "the prompt routes to the
 * damaged combatant" from "the prompt routes to whoever moved". A mine's burst catches third
 * parties, so this file can, and does:
 *
 *   - the blast victims are `V1`/`V2`, controlled by **bob**; the mover `B` is **alice**'s;
 *   - `B` is itself inside the burst and takes damage, so "the mover is in the blast" is true and
 *     still does not make the mover the decider;
 *   - the `encounter_prompt` reaches **bob and the GM only** — never alice, whose intent it was
 *     (`sendDecisionPrompt`'s cross-actor fan-out: decider's controlling slots + every GM slot);
 *   - `prompt.who` is `V1`, and **bob answers it**, not alice — alice's client never saw it.
 *
 * `refereeMove`'s `haltedMovePlan` falls back to the mover for `who` only when the signal carries
 * none; `resolveStructureDamage` always throws with `who: target.id`. That fallback never firing on
 * this path is the line under test.
 *
 * **The second difference: a multi-target replay prefix, which terrain cannot exercise.**
 * `resolveMineDetonation` rolls its burst damage ONCE and then loops targets in sorted id order,
 * drawing a per-target save then that target's cascade. So the recorded prefix grows
 * `[burst, B save, V1 save, V1 pool, V1 category, V2 save, V2 pool, V2 category]`, and the halt on
 * the SECOND victim echoes the first victim's whole resolution. That is what `decisions/0164`
 * Decision 1's one-recording-source-per-chain rule was bought for, observed at the room boundary.
 *
 * **Measured non-vacuity, not assumed** (2026-09-01) — see the mutation record on the control
 * `describe` at the bottom of this file.
 */
import { describe, expect, test } from "bun:test";
import { grantedAffordance, emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnMine, structureInterceptPromptId, systemTraumaPromptId } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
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

/**
 * The geometry, stated once. Square grid, BURST 2 measured footprint-to-footprint from the mine.
 *
 *   - `START` (0,0) — the mover's cell. Distance 2 from the mine, so it is NOT adjacent here and
 *     the mine has not triggered.
 *   - `STEP` (1,0) — where the mover walks. Distance 1 ⇒ inside `MINE_TRIGGER_RANGE` (1) ⇒ the
 *     mine triggers; also inside BURST 2, so the mover is caught in its own detonation.
 *   - `MINE_CELL` (2,0), `V1_CELL` (3,0) (distance 1), `V2_CELL` (2,2) (distance 2) — both victims
 *     inside the burst, neither in the mover's way.
 */
const START: Cell = { grid: "square", x: 0, y: 0 };
const STEP: Cell = { grid: "square", x: 1, y: 0 };
const MINE_CELL: Cell = { grid: "square", x: 2, y: 0 };
const V1_CELL: Cell = { grid: "square", x: 3, y: 0 };
const V2_CELL: Cell = { grid: "square", x: 2, y: 2 };

/** Each victim's System Trauma prompt id at the structure value this fixture lands on (3 → 2). */
const V1_PROMPT = systemTraumaPromptId("V1", 2);
const V2_PROMPT = systemTraumaPromptId("V2", 2);

/** Custom Paint Job's carrier item, its frozen granted-action id, and the scene-usage ledger key the charge burns into. */
const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const PAINT_JOB_CONSUMED_KEY = PAINT_JOB_ACTION;
/** The structure-loss interception's prompt id on `V1`, at the SAME structure value {@link V1_PROMPT} keys on — the one that must come FIRST. */
const V1_INTERCEPT_PROMPT = structureInterceptPromptId("custom_paint_job", "V1", 2);

/**
 * The mover — **alice's**, and deliberately fat: 20 HP against a 5-damage burst it half-saves, so
 * it never reaches 0 HP, never cascades, and never raises a prompt of its own. It is in the blast
 * and takes damage; what it does not get is the pick. It still draws its own save d20, which is
 * why that draw sits second in every echoed prefix below.
 */
function mover(): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "Steve",
    controllerSlotId: "alice",
    pos: START,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [{ id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" }],
    },
    current: { hp: 20, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/**
 * A blast victim — **bob's**, and exactly 5 HP against the burst's 5 damage with 0 armor, so a
 * failed save is exactly lethal: 0 HP, one structure point marked, no excess to loop a second row.
 * Three ordinary systems, none `tg_indestructible`, so System Trauma's system branch offers a
 * three-option set and "the chosen one" is distinguishable from "the first valid one".
 *
 * No `mechSkills`/`saveBonus`, so `saveBonusFor(c, "systems")` is 0 and the scripted d20 decides
 * the save honestly. By default no capped affordance record, so no structure-loss interception window is
 * eligible and the cascade goes straight to the System Trauma pick; `paintJob: true` adds the one
 * frozen cap that makes Custom Paint Job eligible — see the interception `describe` at the bottom.
 *
 * Custom Paint Job goes on as `system:3` carrying `tg_indestructible`, exactly as `lancer-data`
 * authors it, so it is NOT a valid System Trauma target and the three-option set above is
 * unchanged. Without that tag the two prompts' option lists would differ and "the interception
 * came first" could be confused with "a different prompt came first".
 */
function victim(id: string, pos: Cell, opts?: { paintJob?: boolean }): Combatant {
  const paintJob = opts?.paintJob === true;
  return {
    id,
    kind: "mech",
    name: `Bystander ${id}`,
    controllerSlotId: "bob",
    pos,
    base: {
      maxHp: 5, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
        ...(paintJob ? [{ id: PAINT_JOB, instanceId: "system:3", name: "Custom Paint Job", tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }] }] : []),
      ],
      // The frozen `{grain:"scene", max:1, limited:true}` cap `spawnMech`'s
      // `freezeOverlayAffordances` arm mints from the authored `limitedUses` facet. It is the
      // ONLY thing that makes the offer eligible — the engine holds no id list — which is why the
      // four tests above, built without it, raise System Trauma directly and act as the control.
      ...(paintJob ? { affordances: [grantedAffordance(PAINT_JOB, 0, { limited: { max: 1 } })] } : {}),
    },
    current: { hp: 5, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/**
 * A gated room — GM, alice (the mover) and bob (both victims) — with an armed mine on the board
 * and everyone pre-placed, then the mover activated.
 *
 * **The `activate_unit` is not decoration.** The `request_move` INTENT path resolves against
 * `previewActivation(...)` and needs no activation; the raw `move_token` COMMAND path hits the
 * reducer's activation wall (*"only the active unit moves"*, `handlers/placement.ts`) and would be
 * rejected before the hazard chain ever ran. Both tiers must run on identical state or the control
 * at the bottom of this file passes for the wrong reason.
 *
 * Every combatant is added with its `pos` already set rather than deployed with `move_token`,
 * because a `move_token` deploy runs the full post-move chain — including the mine trigger sweep —
 * and would detonate the mine during setup.
 */
function arena(encounterId: string, dice: number[], opts?: { paintJobOnV1?: boolean }) {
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
  add(mover());
  add(victim("V1", V1_CELL, { paintJob: opts?.paintJobOnV1 === true }));
  add(victim("V2", V2_CELL));
  // No `deployedBy`: a GM-setup mine arms immediately (Core p.106 — there is no future turn-end to
  // wait for). `damage` is a DICE spec, not a flat number, so the burst rolls once and that draw
  // heads every echoed prefix below — a flat number would take neither the roll nor the step.
  const mine = unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 2, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 }));
  add({ ...mine, pos: MINE_CELL });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "B" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

const MOVE = { type: "request_move", combatantId: "B", to: STEP } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one walk into the minefield. `resolveMineDetonation` rolls the burst
 * ONCE and then loops targets in sorted id order — `B`, `V1`, `V2` (the mine itself is skipped):
 *
 *   1. the burst damage `1d6` — `5`, shared by every target in range;
 *   2. `B`'s SYSTEMS save d20 — `20` (+0) vs DC 10 ⇒ pass ⇒ halved to 3 ⇒ 20 HP → 17, no cascade;
 *   3. `V1`'s save d20 — `1` ⇒ fail ⇒ the full 5 ⇒ 5 HP → 0 ⇒ a structure point;
 *   4. `V1`'s structure pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   5. `V1`'s category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the first halt**;
 *   6-8. the same three draws for `V2` ⇒ **the second halt**.
 *
 * The trailing `99`s are the tripwire: one showing up in an echoed log or a save total means a draw
 * happened where none was expected.
 */
const SCRIPT = [5, 20, 1, 3, 5, 1, 3, 5, 99, 99];

/** The prefix echoed at the FIRST halt — everything up to and including `V1`'s category roll. */
const PREFIX_AT_V1 = [5, 20, 1, 3, 5];
/** The prefix echoed at the SECOND halt — `PREFIX_AT_V1` plus `V2`'s whole resolution. */
const PREFIX_AT_V2 = [5, 20, 1, 3, 5, 1, 3, 5];

describe("a mine detonation raises the System Trauma pick to the VICTIM's owner, not the mover's", () => {
  test("the prompt's decider is the blast victim, and it reaches the victim's controller + the GM — never the mover's controller", () => {
    const { room, gm, alice, bob, aliceId } = arena("mine-trauma-offer", SCRIPT);

    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });

    // THE assertion this file exists for. `resolveStructureDamage` throws `who: target.id`; the
    // mover is `B` and it is in the blast and it took damage, so a `who` of `B` would look
    // plausible and be wrong. On the terrain caller the two are the same combatant and this
    // distinction is unobservable.
    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("V1");
    expect(prompt.promptId).toBe(V1_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);

    // The wire routing that follows from `who`: decider's controlling slot + every GM slot.
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    // Alice ISSUED the move and is standing in the blast. She is still not the decider, so her
    // socket sees nothing — which is also why bob, not alice, answers below.
    expect(alice.count("encounter_prompt")).toBe(0);

    // All three systems are valid targets, in frozen index order — the head of this list is the
    // first-valid auto-pick the non-interactive leg takes, and "system:2" is deliberately not it.
    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual(PREFIX_AT_V1);

    // The halt is a `decisions/0094` mode-2 halt: zero entries, so nothing applied — not the
    // mover's own move, not the mine's removal, not the damage anyone took.
    expect(room.state.combatants["B"]!.pos).toEqual(START);
    expect(room.state.combatants["B"]!.current.hp).toBe(20);
    expect(room.state.combatants["mine1"]).toBeDefined();
    expect(room.state.combatants["V1"]!.current.structure).toBe(3);
    expect(room.state.combatants["V2"]!.current.hp).toBe(5);
  });

  test("answering the FIRST victim halts on the SECOND, and the echoed prefix replays the first victim's whole resolution", () => {
    const { room, bob, aliceId, bobId } = arena("mine-trauma-multi", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const first = bob.last("encounter_prompt")!.prompt;
    expect(recordedDiceOf(first)).toEqual(PREFIX_AT_V1);

    // Bob answers — the decider's own slot, not the mover's. The room lets him drive alice's
    // `request_move` because `isVerifiedAnswer` corroborates the `choices` key against the pending
    // decision ledger and finds bob controls the decider it recorded.
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });

    // The re-run walks past V1 (its pick is now recorded) and halts on V2 instead.
    const second = bob.last("encounter_prompt")!.prompt;
    expect(second.who).toBe("V2");
    expect(second.promptId).toBe(V2_PROMPT);
    // The load-bearing line, and the one dangerous terrain cannot reach: the second prompt's
    // recorded log CONTAINS the first victim's entire resolution — burst, every save, V1's pool and
    // category — as a prefix, then V2's own three draws. Nothing was re-rolled and nothing was
    // dropped between the two halts.
    expect(recordedDiceOf(second)).toEqual(PREFIX_AT_V2);
    expect(recordedDiceOf(second)!.slice(0, PREFIX_AT_V1.length)).toEqual(PREFIX_AT_V1);

    // Still nothing applied — two halts, still one un-committed move.
    expect(room.state.combatants["B"]!.pos).toEqual(START);
    expect(room.state.combatants["V1"]!.current.structure).toBe(3);
  });

  test("the fully answered re-submit destroys each victim's CHOSEN system, and the move lands", () => {
    const { room, bob, aliceId, bobId } = arena("mine-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    // Hoisted rather than inlined: an inline literal loses to excess-property checking against the
    // `EncounterIntent` union (`choices` is not on every member).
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
    expect(v1.current.hp).toBe(5);
    expect(v2.current.structure).toBe(2);
    expect(v2.current.hp).toBe(5);

    // The move it halted twice commits on the final re-submit, and the mine goes with it. The
    // mover took its own (saved, halved) share of the blast: 20 - ceil(5/2) = 17.
    expect(room.state.combatants["B"]!.pos).toEqual(STEP);
    expect(room.state.combatants["B"]!.current.hp).toBe(17);
    expect(room.state.combatants["mine1"]).toBeUndefined();
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the eight draws plus tripwires. If a re-submit re-rolled
    // instead of replaying `recordedDice`, V1's save would draw a 99 (a pass, halved damage, no
    // structure point at all) and the assertions below would never land.
    const { room, bob, aliceId, bobId } = arena("mine-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const first = bob.last("encounter_prompt")!.prompt;
    const answeredV1 = { ...first.intent, choices: { [V1_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredV1 });
    const second = bob.last("encounter_prompt")!.prompt;
    const answeredBoth = { ...second.intent, choices: { [V1_PROMPT]: "system:1", [V2_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answeredBoth });

    expect(room.state.combatants["V1"]!.current.structure).toBe(2); // the failed save replayed, not re-rolled
    expect(room.state.combatants["V1"]!.current.resources?.["destroyed:system:1"]).toBe(1);
    expect(room.state.combatants["V2"]!.current.structure).toBe(2);
    expect(room.state.combatants["V2"]!.current.resources?.["destroyed:system:2"]).toBe(1);
  });
});

/**
 * **The paired negative — the permanent fallback leg, pinned for THIS caller.**
 *
 * The raw `move_token` COMMAND is the CLI / AI / test tier (`refereeCommand.ts`'s own copy of the
 * post-move chain, sharing `moveFollowups.ts` with the intent path). It passes neither `choices`
 * nor `interactive`, so the identical detonation resolves deterministically to first-valid with no
 * prompt on any socket. `packages/rules`' `tables.ts` calls that pick *"the permanent fallback leg,
 * not a scope cut"*; this is the pin that keeps it one.
 *
 * It doubles as the control that gives the four tests above their meaning: same fixture, same dice,
 * same cell, and the ONLY difference is which tier issued the move.
 *
 * **Measured non-vacuity** (2026-09-01). Deleting the two lines `choices: ctx.choices,` and
 * `interactive: ctx.interactive,` from `triggerMinesInto`'s `resolveMineDetonation` call in
 * `packages/rules/src/encounter/referee/moveFollowups.ts` — one site, nothing else touched — takes
 * this file to **1 pass / 4 fail**:
 *
 *   - *the prompt's decider is the blast victim…* fails at `bob.last("encounter_prompt")!.prompt`
 *     with *TypeError: undefined is not an object (evaluating 'bob.last("encounter_prompt").prompt')*;
 *   - the other three round-trip cases fail identically on their own first `bob.last(...)` read,
 *     because no prompt was ever raised to answer.
 *
 * The `move_token` control below stayed GREEN under that mutation, which is what localizes the red
 * to the intent path's threading rather than to the fixture, the mine, or the cascade.
 */
describe("the raw move_token command keeps the deterministic first-valid pick on a mine detonation", () => {
  test("no prompt is raised on any socket, and the engine destroys each victim's FIRST valid system", () => {
    const { room, gm, alice, bob, gmid } = arena("mine-trauma-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "move_token", actorId: gmid, combatantId: "B", to: STEP } });

    expect(alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    expect(room.state.combatants["B"]!.pos).toEqual(STEP); // the move committed in one pass — nothing halted
    expect(room.state.combatants["mine1"]).toBeUndefined();
    // First valid by index, on BOTH victims — exactly the head of the option list the interactive
    // path offered. The AI tier answers with the same one (`packages/ai`'s `decidePromptAnswer`),
    // so the three tiers agree by construction rather than by coincidence.
    for (const id of ["V1", "V2"]) {
      const v = room.state.combatants[id]!;
      expect(v.current.structure).toBe(2);
      expect(v.current.resources?.["destroyed:system:0"]).toBe(1);
      expect(v.current.resources?.["destroyed:system:2"]).toBeUndefined();
    }
  });
});

/**
 * **The structure-loss interception window is offered on a mine detonation, and it is offered
 * BEFORE the System Trauma pick** (`projects/silent-equipment-autopick.md` Phase 2, the owed
 * validation bullet).
 *
 * `structureIntercept.ts`'s header claims that ordering holds *by construction* — the window runs
 * in `resolveDamageCascade` between the `structure_delta` push and the `resolveStructureDamage`
 * call, and the resolution replays from the top on every round-trip, so a prompt raised there is
 * always reached first. `backend/src/gmDamageInterceptRoundtrip.integration.test.ts` and its
 * attack-spine sibling exercise that claim through the two callers that already threaded
 * `choices`/`interactive`. This block exercises it through a **third, newly threaded** caller, at
 * the room boundary, on a third party's mech — which is the part "by construction" does not cover:
 * the ordering is only observable at all if the mine's caller threads both parameters, and both are
 * optional the whole way down, so dropping either compiles and merely stops offering the window.
 *
 * The four tests at the top of this file are the control: the identical fixture WITHOUT the frozen
 * affordance record raises System Trauma's prompt first, so "Custom Paint Job came first"
 * cannot be an artefact of the fixture.
 *
 * **The echoed log is what pins the ordering, not just the prompt id.** The interception draws its
 * d6 only inside `outcome`, after an answer is in hand, so the first halt echoes `[5, 20, 1]` —
 * the burst, the mover's save, V1's failed save — and NOT V1's structure pool or category rolls.
 * A prompt id alone could not distinguish "the window ran first" from "the window ran after the
 * table rolled and merely prompted first".
 */
describe("a mine detonation offers Custom Paint Job before the System Trauma pick", () => {
  test("the FIRST prompt is the interception, keyed on the victim, having drawn no table dice", () => {
    const { room, gm, alice, bob, aliceId } = arena("mine-cpj-offer", SCRIPT, { paintJobOnV1: true });

    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });

    const prompt = bob.last("encounter_prompt")!.prompt;
    // The ordering assertion, stated both ways: it IS the interception, and it is NOT System Trauma.
    expect(prompt.promptId).toBe(V1_INTERCEPT_PROMPT);
    expect(prompt.promptId).not.toBe(V1_PROMPT);
    expect(prompt.options.map((o) => o.id)).toEqual(["use", "save"]);
    // Same cross-actor routing the System Trauma pick gets: it is V1's own charge being spent, so
    // V1's controller decides — not alice, who issued the move and is standing in the blast.
    expect(prompt.who).toBe("V1");
    expect(prompt.whoSlotIds).toEqual(["bob"]);
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    expect(alice.count("encounter_prompt")).toBe(0);
    // Burst, mover's save, V1's failed save — and nothing else. V1's structure pool and category
    // d6s have NOT been rolled, which is the "before, not merely first" half of the claim.
    expect(recordedDiceOf(prompt)).toEqual([5, 20, 1]);

    // A mode-2 halt: nothing applied.
    expect(room.state.combatants["B"]!.pos).toEqual(START);
    expect(room.state.combatants["V1"]!.current.structure).toBe(3);
  });

  test("declining it falls through to the SAME victim's System Trauma pick, and the echoed log grows by the two table rolls", () => {
    const { room, bob, aliceId, bobId } = arena("mine-cpj-decline", SCRIPT, { paintJobOnV1: true });
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const offer = bob.last("encounter_prompt")!.prompt;
    expect(offer.promptId).toBe(V1_INTERCEPT_PROMPT);

    // Hoisted rather than inlined — an inline literal loses to excess-property checking against the
    // `EncounterIntent` union, and `bun test` alone would not catch it.
    const declined = { ...offer.intent, choices: { [V1_INTERCEPT_PROMPT]: "save" } };
    room.handle(bobId, { type: "encounter_intent", intent: declined });

    // The replay reaches the window again, resolves it from the recorded `save`, draws nothing for
    // it, and only THEN rolls the Structure Damage table — which halts on the System Trauma pick.
    const trauma = bob.last("encounter_prompt")!.prompt;
    expect(trauma.promptId).toBe(V1_PROMPT);
    expect(trauma.who).toBe("V1");
    expect(trauma.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    // `[5, 20, 1]` then the pool and category d6s — the declined offer contributed no draw, so the
    // interception's own prompt is a strict prefix of the System Trauma one's.
    expect(recordedDiceOf(trauma)).toEqual(PREFIX_AT_V1);
    expect(recordedDiceOf(trauma)!.slice(0, 3)).toEqual([5, 20, 1]);
  });

  test("using it on a 6 ignores the mine's damage — V1 never reaches a System Trauma pick at all", () => {
    // `[burst 5, B save 20, V1 save 1, CPJ d6 6, V2 save 1, V2 pool 3, V2 category 5]`. The d6 sits
    // FOURTH because it is drawn only after the answer — which is the invariant
    // `structureIntercept.ts` warns loudest about, observed here through the mine caller.
    const { room, bob, aliceId, bobId } = arena("mine-cpj-use", [5, 20, 1, 6, 1, 3, 5, 99, 99], { paintJobOnV1: true });
    room.handle(aliceId, { type: "encounter_intent", intent: MOVE });
    const offer = bob.last("encounter_prompt")!.prompt;
    const used = { ...offer.intent, choices: { [V1_INTERCEPT_PROMPT]: "use" } };
    room.handle(bobId, { type: "encounter_intent", intent: used });

    // The cascade skipped V1's whole Structure Damage table and halted on V2 instead — the victim
    // with no paint job. V1's System Trauma prompt was never raised.
    const next = bob.last("encounter_prompt")!.prompt;
    expect(next.promptId).toBe(V2_PROMPT);
    expect(recordedDiceOf(next)).toEqual([5, 20, 1, 6, 1, 3, 5]);

    const answered = { ...next.intent, choices: { [V1_INTERCEPT_PROMPT]: "use", [V2_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const v1 = room.state.combatants["V1"]!;
    expect(v1.current.structure).toBe(3); // the point was given back
    expect(v1.current.hp).toBe(1); // "you return to 1 HP"
    expect(v1.current.affordanceState?.[PAINT_JOB_CONSUMED_KEY]?.uses).toBe(1); // the charge burned
    expect(v1.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(v1.current.resources?.["destroyed:system:1"]).toBeUndefined();
    expect(v1.current.resources?.["destroyed:system:2"]).toBeUndefined();
    // V2, with no paint job, took the ordinary path and lost the system its owner chose.
    expect(room.state.combatants["V2"]!.current.structure).toBe(2);
    expect(room.state.combatants["V2"]!.current.resources?.["destroyed:system:1"]).toBe(1);
  });
});
