/**
 * **Burn asks you which system dies** (`projects/silent-equipment-autopick.md` Phase 4 step 12+13,
 * the `request_end_turn` intent).
 *
 * RAW hands the System Trauma pick to the mech's owner — Structure Damage Table, Core p.80:
 * *"on a 4-6, a system **of your choice** is destroyed."* Burn is one of the two hazards
 * (alongside reactor meltdown) reachable ONLY from `end_turn`'s own hook chain (`driveEndTurn`),
 * which — unlike `move_token` — had no answer channel at all until this phase: a raw
 * `EncounterCommand` carries no `choices`/`recordedDice`. This file pins the room-boundary proof
 * for burn, the first of Phase 4's two hazards to get one (`decisions/0164` Decision 2).
 *
 * **Why the room boundary and not the rules tier.** Same reason as every prior caller in this
 * project: the halt has to escape `refereeEndTurn`'s catch as a `needsDecision` plan and be routed
 * by `applyEndTurnIntent` into a real `encounter_prompt` frame, and the answered re-submit has to
 * come back in as an ordinary `encounter_intent` carrying `choices` + the echoed `recordedDice`
 * and replay to the same dice, all while the turn stays open. A rules-tier test can see
 * `resolveBurnTick` throw; it cannot see either of those, nor that the turn does not advance while
 * the prompt is unanswered.
 *
 * **The sibling this mirrors** is `dangerousTerrainSystemTraumaRoundtrip.integration.test.ts` —
 * same `FakeSocket`, same trailing-`99` dice tripwire discipline, same
 * `TRAUMA_PROMPT`/`recordedDiceOf` shape, same non-vacuity-control method. The fixture is
 * deliberately similar (same HP/structure numbers) so the dice script and assertions line up
 * one-for-one with a proof this project has already validated twice.
 *
 * **Burn is SAME-ACTOR, unlike mine/bulldoze — verified against the code, not assumed from the
 * brief.** `resolveStructureDamage` throws with `who: target.id`, and burn always damages the
 * SAME combatant that is ending its own turn — there is no third-party victim the way a mine
 * blast or a bulldoze run-over has one. So `decision.who === resolutionSource(echoedIntent)`
 * (both are the ending combatant's own id) is true by construction, and `sendDecisionPrompt`
 * takes its SAME-ACTOR branch (`encounterRoomCore.ts`'s own doc: "a same-actor prompt never gets
 * a card... goes to the one acting socket"), sending to `actorId` alone — never to a separate GM
 * recipient set. This is the same structural limitation `dangerousTerrainSystemTraumaRoundtrip`'s
 * own header does not call out but is equally true of (terrain's damaged combatant is also always
 * the mover). Only the mine/bulldoze proofs can observe cross-actor routing (F3), because only
 * they have a victim distinct from whoever dispatched the intent. **This file therefore asserts
 * what the code actually does — the prompt reaches the burning combatant's own dispatching
 * socket (here, alice, who ends her own mech's turn) and NOT a separately-notified GM** — rather
 * than the "reaches its owner and the GM" phrasing a cross-actor hazard's proof would use.
 *
 * **The non-vacuity control is the raw `end_turn` COMMAND, in the same file (D2).** `choices` and
 * `interactive` are optional the whole way down `RefereeCommandCtx` → `tickBurnInto` →
 * `resolveBurnTick`, so dropping either from `tickBurnInto`'s call still compiles — the only
 * symptom is that the engine silently picks for you again. The command path is the same hazard,
 * the same dice, and no prompt at all, which is what makes "the intent path prompts" mean
 * something. It is also the permanent fallback leg (`packages/rules`' `tables.ts`), so pinning it
 * is a feature pin, not just a control.
 *
 * **Non-vacuity control, MEASURED (2026-09-03).** Deleting the two lines `choices: ctx.choices,`
 * and `interactive: ctx.interactive,` from `tickBurnInto`'s `resolveBurnTick` call in
 * `packages/rules/src/encounter/referee/refereeCommand.ts` — one site, nothing else touched —
 * takes this file to **1 pass / 3 fail**:
 *
 *   - *the failed check halts end_turn and prompts* fails at
 *     `expect(alice.count("encounter_prompt")).toBe(beforeAlice + 1)` — **Expected: 1, Received:
 *     0**;
 *   - the two round-trip cases (the chosen-system apply, and the replay-not-reroll pin) both fail
 *     at `alice.last("encounter_prompt")!.prompt` with *TypeError: undefined is not an object
 *     (evaluating 'alice.last("encounter_prompt").prompt')*, because no prompt was ever raised to
 *     answer.
 *
 * The raw `end_turn` COMMAND control below stayed GREEN under that mutation (1 pass), which is
 * what localizes the red to the intent path's threading rather than to the fixture or the hazard
 * itself. Reverted; `git diff --exit-code` clean on `refereeCommand.ts` before moving on.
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

/** System Trauma's prompt id at the structure value this fixture lands on (3 → 2). */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/** Custom Paint Job's carrier item, its frozen granted-action id, and the scene-usage ledger key the charge burns into. */
const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const PAINT_JOB_CONSUMED_KEY = PAINT_JOB_ACTION;
/** The structure-loss interception's prompt id on `B`, at the SAME structure value {@link TRAUMA_PROMPT} keys on — the one that must come FIRST. */
const INTERCEPT_PROMPT = structureInterceptPromptId("custom_paint_job", "B", 2);

/**
 * The mech ending its own turn on fire. **Exactly 5 HP against 5 marked burn and 0 armor**
 * (burn ignores armor per RAW), so the failed ENGINEERING check is exactly lethal: 0 HP, one
 * structure point marked, no excess to loop a second row — the identical precision
 * `dangerousTerrainSystemTraumaRoundtrip`'s own `mover()` uses, so the dice script lines up.
 *
 * Three ordinary systems, none `tg_indestructible`, so System Trauma's system branch has a
 * THREE-option target set — two would distinguish a chosen pick from the first-valid one, three
 * leaves the assertion readable when the chosen index is last.
 *
 * By default no capped affordance record, so no structure-loss interception window is eligible and the
 * cascade goes straight to System Trauma — reproducing the interception on every test here would
 * only add a prompt in front of the one under test (mirrors the terrain fixture's own note).
 * `paintJob: true` adds the one frozen cap that makes Custom Paint Job eligible — see the
 * interception `describe` at the bottom, mirroring `mineSystemTraumaRoundtrip`'s own `victim()`
 * flag exactly. Custom Paint Job goes on as `system:3` carrying `tg_indestructible` (as
 * `lancer-data` authors it), so it is NOT a valid System Trauma target and the three-option set
 * above is unchanged — without that tag the two prompts' option lists would differ and "the
 * interception came first" could be confused with "a different prompt came first".
 *
 * No `mechSkills`/`saveBonus`, so `saveBonusFor(c, "engineering")` is 0 and a scripted d20 of 1
 * fails DC 10 honestly — do not pin the save to force the failure (`decisions/0163`).
 */
function mover(opts?: { paintJob?: boolean }): Combatant {
  const paintJob = opts?.paintJob === true;
  return {
    id: "B",
    kind: "mech",
    name: "Steve",
    controllerSlotId: "alice",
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
      // `freezeOverlayAffordances` arm mints from the authored `limitedUses` facet — the ONLY
      // thing that makes the offer eligible.
      ...(paintJob ? { affordances: [grantedAffordance(PAINT_JOB, 0, { limited: { max: 1 } })] } : {}),
    },
    current: { hp: 5, heat: 0, structure: 3, stress: 4, burn: 5 },
    statuses: [],
  };
}

/** A gated room — GM plus alice, who controls the mover — with the mover activated (mid-turn), on fire. */
function arena(encounterId: string, dice: number[], opts?: { paintJob?: boolean }) {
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
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mover(opts) } });
  // B must already be mid-turn — RAW ends only your OWN, currently-active turn, on BOTH the
  // intent and the command tier (unlike `request_move`, which resolves against a hypothetical
  // post-activation preview and needs no real pre-activation).
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "B" } });
  return { room, gm, alice, gmid, aliceId };
}

const END_TURN = { type: "request_end_turn", combatantId: "B" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one burn tick that fails and cascades:
 *   1. the ENGINEERING check d20 — `1`, so `1 + 0 < DC 10` and the check fails;
 *   2. the structure pool d6 (`marked` = 1 die, lowest) — `3`, in the 2-4 band ⇒ System Trauma;
 *   3. System Trauma's category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed.
 * The trailing `99`s are the tripwire: any of them showing up in an echoed log or a save total
 * means a draw happened where none was expected.
 */
const SCRIPT = [1, 3, 5, 99, 99];

describe("ending your turn on fire raises the System Trauma pick to the mover's own dispatcher", () => {
  test("the failed check halts end_turn and prompts — nothing applied, the turn has not advanced", () => {
    const { room, alice, gm, aliceId } = arena("burn-trauma-offer", SCRIPT);
    const beforeAlice = alice.count("encounter_prompt");
    const beforeGm = gm.count("encounter_prompt");

    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });

    const prompt = alice.last("encounter_prompt");
    expect(alice.count("encounter_prompt")).toBe(beforeAlice + 1);
    expect(prompt!.prompt.promptId).toBe(TRAUMA_PROMPT);
    expect(prompt!.prompt.who).toBe("B");
    // All three systems are valid targets, in frozen index order — the head of this list is the
    // first-valid auto-pick the non-interactive leg below takes, and "system:2" is deliberately
    // not it.
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    // The echoed prefix is exactly the three draws above: the save d20, the structure pool, the
    // category. No 99 — a fourth value here would mean something drew past the halt point.
    expect(recordedDiceOf(prompt!.prompt)).toEqual([1, 3, 5]);
    // SAME-ACTOR routing (see this file's header): burn always damages the combatant ending its
    // own turn, so the prompt reaches only alice's socket — never a separately-notified GM.
    expect(gm.count("encounter_prompt")).toBe(beforeGm);

    // The halt is real, not decorative: `refereeEndTurn` returned zero entries, so `end_turn`
    // itself did not commit either — B is still mid-turn, still on fire, still at full structure.
    const b = room.state.combatants["B"]!;
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "B" });
    expect(b.current.hp).toBe(5);
    expect(b.current.structure).toBe(3);
    expect(b.current.burn).toBe(5);
    expect(Object.keys(b.current.resources ?? {}).some((k) => k.startsWith("destroyed:"))).toBe(false);
  });

  test("the answered re-submit destroys the CHOSEN system, not the first valid one — and the turn completes", () => {
    const { room, alice, aliceId } = arena("burn-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const prompt = alice.last("encounter_prompt")!.prompt;

    // Hoisted rather than inlined: an inline literal loses to excess-property checking against
    // the `EncounterIntent` union (`choices` is not on every member).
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
    // And the end_turn it halted actually commits on the re-submit — the halt deferred the whole
    // resolution, it did not cancel it. The turn is no longer B's.
    expect(room.state.activation.turn.phase).not.toBe("acting");
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the three draws plus tripwires. If the re-submit re-rolled
    // instead of replaying `recordedDice`, the ENGINEERING save would draw a 99 (a pass, no
    // damage at all, burn cleared) and the structure point below would never land. This is
    // `decisions/0164` Decision 1's whole claim, observed at the room boundary.
    const { room, alice, aliceId } = arena("burn-trauma-replay", SCRIPT);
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
 * **The paired negative — the permanent fallback leg, pinned (D2).**
 *
 * The raw `end_turn` COMMAND is the CLI / AI / test tier (`refereeCommand.ts`'s own
 * `driveEndTurn`, shared with `refereeEndTurn`'s intent path). `applyHookedPlan` passes neither
 * `choices` nor `interactive`, so the identical hazard resolves deterministically to first-valid
 * with no prompt and no round-trip. `packages/rules`' `tables.ts` calls that pick *"the permanent
 * fallback leg, not a scope cut"*; this is the pin that keeps it one — the command tier stays on
 * the deterministic leg by construction.
 *
 * It doubles as the control that gives the three tests above their meaning: same fixture, same
 * dice, and the ONLY difference is which tier issued the end-of-turn.
 */
describe("the raw end_turn command keeps the deterministic first-valid pick", () => {
  test("no prompt is raised, and the engine destroys the FIRST valid system, and the turn advances", () => {
    const { room, alice, gm, gmid } = arena("burn-trauma-cli", SCRIPT);
    const before = alice.count("encounter_prompt") + gm.count("encounter_prompt");

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "B" } });

    expect(alice.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(before);
    const b = room.state.combatants["B"]!;
    expect(room.state.activation.turn.phase).not.toBe("acting"); // the end_turn committed in one pass
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    // First valid by index, which is exactly the head of the option list the interactive path
    // offered — the AI tier answers with the same one (`packages/ai`'s `decidePromptAnswer`), so
    // the three tiers agree by construction rather than by coincidence.
    expect(b.current.resources?.["destroyed:system:0"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:2"]).toBeUndefined();
  });
});

/**
 * **The structure-loss interception window is offered on a burn tick, and it is offered BEFORE
 * the System Trauma pick — the headline this whole project was filed under**
 * (`projects/silent-equipment-autopick.md` Phase 4, "Interception on burn, before the pick";
 * the developer's own bug report against Custom Paint Job on the Fire Horse).
 *
 * Mirrors `mineSystemTraumaRoundtrip.integration.test.ts`'s own interception `describe` and its
 * `paintJob` fixture flag exactly (`structureIntercept.ts`'s header: the window runs in
 * `resolveDamageCascade` between the `structure_delta` push and `resolveStructureDamage`, so a
 * prompt raised there is always reached first BY CONSTRUCTION — this exercises that claim through
 * burn, the caller `tables.ts:754-760` named as dark before this project, on the SAME-actor path
 * `sendDecisionPrompt` takes for burn (unlike mine's cross-actor one).
 *
 * **The echoed log is what pins the ordering, not the prompt id alone** — the interception draws
 * its own d6 only inside `outcome`, after an answer is in hand, so the first halt echoes `[1]` —
 * just the ENGINEERING save — and NOT the structure pool or category d6s. A prompt id alone could
 * not distinguish "the window ran first" from "the window ran after the table rolled and merely
 * prompted first".
 */
describe("a burn tick offers Custom Paint Job before the System Trauma pick", () => {
  test("the FIRST prompt is the interception, having drawn no table dice", () => {
    const { room, gm, alice, aliceId } = arena("burn-cpj-offer", SCRIPT, { paintJob: true });

    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });

    const prompt = alice.last("encounter_prompt")!.prompt;
    // The ordering assertion, stated both ways: it IS the interception, and it is NOT System Trauma.
    expect(prompt.promptId).toBe(INTERCEPT_PROMPT);
    expect(prompt.promptId).not.toBe(TRAUMA_PROMPT);
    expect(prompt.options.map((o) => o.id)).toEqual(["use", "save"]);
    // SAME-actor routing, like burn's own System Trauma pick: it is B's own charge, dispatched by
    // B's own owner ending its own turn.
    expect(prompt.who).toBe("B");
    expect(gm.count("encounter_prompt")).toBe(0);
    // Only the ENGINEERING save has been rolled — the structure pool and category d6s have NOT,
    // which is the "before, not merely first" half of the claim.
    expect(recordedDiceOf(prompt)).toEqual([1]);

    // A mode-2 halt: nothing applied.
    const b = room.state.combatants["B"]!;
    expect(b.current.hp).toBe(5);
    expect(b.current.structure).toBe(3);
  });

  test("declining it falls through to the SAME mech's System Trauma pick, and the echoed log grows by the two table rolls", () => {
    const { room, alice, aliceId } = arena("burn-cpj-decline", SCRIPT, { paintJob: true });
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const offer = alice.last("encounter_prompt")!.prompt;
    expect(offer.promptId).toBe(INTERCEPT_PROMPT);

    // Hoisted rather than inlined — an inline literal loses to excess-property checking against
    // the `EncounterIntent` union.
    const declined = { ...offer.intent, choices: { [INTERCEPT_PROMPT]: "save" } };
    room.handle(aliceId, { type: "encounter_intent", intent: declined });

    // The replay reaches the window again, resolves it from the recorded `save`, draws nothing for
    // it, and only THEN rolls the Structure Damage table — which halts on the System Trauma pick.
    const trauma = alice.last("encounter_prompt")!.prompt;
    expect(trauma.promptId).toBe(TRAUMA_PROMPT);
    expect(trauma.who).toBe("B");
    expect(trauma.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    // `[1]` then the pool and category d6s — the declined offer contributed no draw, so the
    // interception's own prompt is a strict prefix of the System Trauma one's.
    expect(recordedDiceOf(trauma)).toEqual([1, 3, 5]);
    expect(recordedDiceOf(trauma)!.slice(0, 1)).toEqual([1]);
  });

  test("using it on a 6 returns the mech to 1 HP, gives the structure point back, burns the charge, and skips the table — and the turn completes", () => {
    // `[ENGINEERING save 1, CPJ d6 6]` — the d6 sits SECOND because it is drawn only after the
    // answer, which is the invariant `structureIntercept.ts` warns loudest about, observed here
    // through the burn caller.
    const { room, alice, aliceId } = arena("burn-cpj-use", [1, 6, 99, 99], { paintJob: true });
    room.handle(aliceId, { type: "encounter_intent", intent: END_TURN });
    const offer = alice.last("encounter_prompt")!.prompt;
    const used = { ...offer.intent, choices: { [INTERCEPT_PROMPT]: "use" } };
    room.handle(aliceId, { type: "encounter_intent", intent: used });

    // The cascade skipped the whole Structure Damage table — no System Trauma prompt at all, and
    // the turn completed rather than halting again.
    expect(alice.last("encounter_prompt")!.prompt.promptId).toBe(INTERCEPT_PROMPT); // no NEW prompt landed
    const b = room.state.combatants["B"]!;
    expect(b.current.structure).toBe(3); // the point was given back
    expect(b.current.hp).toBe(1); // "you return to 1 HP"
    expect(b.current.affordanceState?.[PAINT_JOB_CONSUMED_KEY]?.uses).toBe(1); // the charge burned
    expect(b.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(b.current.resources?.["destroyed:system:1"]).toBeUndefined();
    expect(b.current.resources?.["destroyed:system:2"]).toBeUndefined();
    expect(room.state.activation.turn.phase).not.toBe("acting"); // the end_turn completed
  });
});
