/**
 * Step 14's own proof — the browser's end-turn CONTROL, not the engine's hazard rules.
 *
 * `silent-equipment-autopick` Phase 4 step 14 (`decisions/0164` D2) moved every browser
 * `end_turn` dispatch onto the `request_end_turn` INTENT via `RemoteEncounterController.dispatch`'s
 * own override — one seam covering the inspector headers' (`TurnControls`) and the round header's
 * `encounter.dispatch({type:"end_turn",...})` calls and `CombatApp.tsx`'s fallback dispatch, rather
 * than five separate call-site edits. `packages/rules/src/encounter/tables.ts` and
 * `backend/src/burnSystemTraumaRoundtrip.integration.test.ts` already prove burn's own hazard
 * chain halts and replays correctly at the room boundary — that is NOT re-proven here. What
 * neither of those touches is whether the BROWSER's own dispatch call reaches that machinery at
 * all: this file drives the exact call the HUD makes — `controller.dispatch({type:"end_turn",...})`
 * — through the REAL `RemoteEncounterController` class and asserts the wire carries
 * `request_end_turn`, the controller surfaces the resulting System Trauma prompt, `answerPrompt`
 * re-submits it, and the turn completes with the CHOSEN system destroyed — F3's "can this path
 * observe the property" bar: a test that only drove the referee directly, or that stubbed
 * `dispatch` itself, could not tell a correctly-wired browser control from a silently reverted one.
 *
 * **Why a bridge, not `Bun.serve` + `backend/src/index.ts`.** The room-boundary proofs this file
 * mirrors (`burnSystemTraumaRoundtrip.integration.test.ts`) need a SCRIPTED dice source to force
 * the exact failed-save-then-System-Trauma sequence deterministically — Lancer's ENGINEERING
 * check has no fixture that fails on every possible d20 without a scripted source (there is no DC
 * high enough this project's scope allows forcing via statuses/equipment). The real server's own
 * scripting knob, `LVTT_DICE`, is read ONCE at `backend/src/index.ts`'s module load and shared
 * across every room in the process — `selfDestruct.flow.test.ts`/`mineDetonate.flow.test.ts`'s own
 * headers already rule it out for exactly this reason: setting it here would be a process-wide
 * side effect on every OTHER flow test file sharing this `bun test` run. So this file builds a
 * bare `EncounterRoom` directly (`backend/src/encounterRoom`, the SAME class
 * `burnSystemTraumaRoundtrip.integration.test.ts` constructs, with an injected
 * `scriptedDiceSource`) rather than the full served app, and bridges it to a REAL
 * `RemoteEncounterController` with a synchronous in-process `RemoteConnection`/`RoomSocket` pair
 * that encodes/decodes the exact wire messages a real socket would carry. What is proven is
 * genuinely the two REAL classes' wire contract (the controller's dispatch override, `sendIntent`,
 * `answerPrompt`, and the room's `applyEndTurnIntent`/`refereeEndTurn`) — only the transport
 * between them is swapped for a deterministic one, exactly the same trade the room-boundary
 * proofs already make with `FakeSocket`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
import { decode, encode, type EncounterClientMessage, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoleOf, type RoomSocket } from "../../../../backend/src/encounterRoom";
import type { RemoteConnection } from "../remoteController";
import { RemoteEncounterController } from "./remoteEncounterController";

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

/** System Trauma's prompt id at the structure value this fixture lands on (3 → 2) — mirrors `burnSystemTraumaRoundtrip`'s own `TRAUMA_PROMPT`. */
const TRAUMA_PROMPT = systemTraumaPromptId("B", 2);

/**
 * The burning mech, byte-identical in HP/burn/structure/system count to
 * `burnSystemTraumaRoundtrip.integration.test.ts`'s own `mover()` (minus the Custom Paint Job
 * flag, which is that file's own headline case, not this one's) — so the SAME `SCRIPT` below
 * forces the SAME failed-check-then-System-Trauma sequence.
 */
function burningMech(): Combatant {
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
      ],
    },
    current: { hp: 5, heat: 0, structure: 3, stress: 4, burn: 5 },
    statuses: [],
  };
}

/** A healthy mech — no burn, no hazard of any kind — for the paired negative (nothing to halt on). */
function healthyMech(): Combatant {
  return {
    id: "H",
    kind: "mech",
    name: "Healthy",
    controllerSlotId: "alice",
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** The exact draw sequence `burnSystemTraumaRoundtrip`'s `SCRIPT` uses: the ENGINEERING save (fails), the structure pool die, System Trauma's category die. No trailing tripwire — nothing may draw past these three in this file's own scenario. */
const SCRIPT = [1, 3, 5];

/**
 * Bridge a REAL `RemoteEncounterController` to a REAL `EncounterRoom` with an in-process,
 * synchronous `RemoteConnection`/`RoomSocket` pair — no network socket, no `backend/src/index.ts`
 * singleton. `join()` is called (not the wire's `encounter_join` handshake, which this bare
 * `EncounterRoom` — unlike the hello-gated production stack — has no notion of at all) and its
 * own synchronous welcome send is what seeds the controller, exactly mirroring
 * `browserMatchHandle.test.ts`'s `connectedController()` precedent of feeding a welcome directly
 * rather than round-tripping a join message no lower-level room object understands.
 */
function bridgeController(room: EncounterRoom, encounterId: string, slotId: string): { controller: RemoteEncounterController; sent: EncounterClientMessage[] } {
  const sent: EncounterClientMessage[] = [];
  let controller!: RemoteEncounterController;
  const roomSocket: RoomSocket = {
    send: (data: string) => controller.handle(decode<EncounterServerMessage>(data)),
  };
  let actorId!: string;
  const conn: RemoteConnection = {
    send: (data: string) => {
      const msg = decode<EncounterClientMessage>(data);
      sent.push(msg);
      room.handle(actorId, msg);
    },
    close: () => {},
    token: "bridge-token",
  };
  controller = new RemoteEncounterController(encounterId, conn);
  actorId = room.join(roomSocket, slotId);
  return { controller, sent };
}

/**
 * A gated room — GM plus alice — with `combatant` already activated (mid-turn), mirroring
 * `burnSystemTraumaRoundtrip`'s own `arena()`. Setup goes straight through `room.handle(gmId, …)`,
 * never a GM-side `RemoteEncounterController`, for the same reason `burnSystemTraumaRoundtrip`
 * itself never builds one for its GM `FakeSocket`: only ALICE's controller is under test here, and
 * a GM controller would reconcile its own broadcast back onto itself (a harmless but noisy
 * "dropped unacked command… already exists" console line on every setup command).
 */
function arena(encounterId: string, dice: number[], combatant: Combatant) {
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource(dice),
  });
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant } });
  // `combatant` must already be mid-turn — RAW ends only your OWN, currently-active turn.
  room.handle(gmId, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmId, combatantId: combatant.id } });
  const { controller: alice, sent: aliceSent } = bridgeController(room, encounterId, "alice");
  return { room, alice, aliceSent };
}

describe("the browser's end-turn control (step 14) — the SAME call the inspector headers and the round header make", () => {
  test("ending a burning mech's own turn is sent as request_end_turn, halts on the System Trauma prompt, and answerPrompt destroys the CHOSEN system", async () => {
    const { alice, aliceSent } = arena("step14-halt", SCRIPT, burningMech());

    // The exact call every HUD end-turn button makes — `encounter.dispatch`, which is
    // `UseEncounter.dispatch`, which is `controller.dispatch` directly (no CombatApp wrapper
    // involved; see `remoteEncounterController.ts`'s `dispatch` override doc).
    const result = alice.dispatch({ type: "end_turn", actorId: alice.actorId!, combatantId: "B" });
    expect(result.ok).toBe(true);

    // What the SERVER actually received — a `request_end_turn` INTENT, never the raw command.
    expect(aliceSent).toEqual([{ type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "B" } }]);

    // The controller holds the System Trauma prompt — nothing applied while it's outstanding.
    const prompt = alice.prompt;
    expect(prompt).not.toBeNull();
    expect(prompt!.promptId).toBe(TRAUMA_PROMPT);
    expect(prompt!.who).toBe("B");
    expect(prompt!.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(alice.getSnapshot().state.activation.turn).toMatchObject({ phase: "acting", actor: "B" });
    expect(alice.getSnapshot().state.combatants["B"]!.current.hp).toBe(5); // untouched — the halt applied nothing

    // `answerPrompt` — the SAME method the shipped PromptModal calls — re-submits with `choices`.
    const answered = alice.answerPrompt("system:2");
    expect(answered).toBe(true);
    expect(alice.prompt).toBeNull(); // answered prompt is cleared

    // The wire carried the re-submitted intent with `choices` recorded, replaying (not re-rolling)
    // the same three dice.
    const resubmit = aliceSent.at(-1)!;
    expect(resubmit).toEqual({
      type: "encounter_intent",
      intent: { type: "request_end_turn", combatantId: "B", choices: { [TRAUMA_PROMPT]: "system:2" }, recordedDice: SCRIPT },
    });

    // The turn completes with the CHOSEN system destroyed — never the first-valid auto-pick.
    const b = alice.getSnapshot().state.combatants["B"]!;
    expect(b.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(b.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(b.current.structure).toBe(2);
    expect(b.current.hp).toBe(5);
    expect(alice.getSnapshot().state.activation.turn.phase).not.toBe("acting");
  });

  test("the paired negative — a healthy mech's end_turn, nothing to halt on, ends identically to before: sent as the intent, no prompt, turn advances immediately", () => {
    const { alice, aliceSent } = arena("step14-clean", [], healthyMech());

    const result = alice.dispatch({ type: "end_turn", actorId: alice.actorId!, combatantId: "H" });
    expect(result.ok).toBe(true);

    // Still sent as the intent (the reroute is unconditional at the control), but nothing halts —
    // the healthy mech draws no dice at all, so an empty scripted source is sufficient proof no
    // draw happened (a real draw against `[]` would throw).
    expect(aliceSent).toEqual([{ type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "H" } }]);
    expect(alice.prompt).toBeNull();
    expect(alice.getSnapshot().state.activation.turn.phase).not.toBe("acting");
  });
});
