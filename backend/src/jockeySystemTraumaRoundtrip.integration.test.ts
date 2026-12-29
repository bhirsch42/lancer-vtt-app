/**
 * **A Jockey Menu Damage asks the CARRIER's owner which system dies — not the rider who
 * dispatched it** (`projects/silent-equipment-autopick.md` Phase 3 step 9).
 *
 * `backend/src/mineSystemTraumaRoundtrip.integration.test.ts` is the sibling this mirrors and
 * should be read first; only the differences are argued here.
 *
 * **The routing is the whole point, and this caller is the one where getting it wrong looks most
 * plausible.** RAW's Jockey Menu (Core p.75) is an on-foot pilot climbing an enemy mech and
 * wrecking it from the outside; the intent names only the RIDER (`intent.actor`), the rider's slot
 * sends it, the rider's budget pays for it, and every other prompt this room raises off an intent
 * goes to the party that dispatched it. The System Trauma pick does not: it is the CARRIER's mount
 * or system being torn off, so Core p.80's *"of your choice"* and p.79's *"its player (or the GM)"*
 * both name the carrier's owner. `resolveStructureDamage` throws with `who: target.id` and
 * `refereeIdentityAction` never substitutes the actor for it — that is the line under test, and it
 * is asserted three independent ways below:
 *
 *   - `prompt.who` is the carrier, never the rider;
 *   - `prompt.whoSlotIds` is `["bob"]`, the carrier's controller, never `["alice"]`;
 *   - the `encounter_prompt` frame count is 1 on bob, 1 on the GM, and **0 on alice** — the slot
 *     that issued the intent and is standing on the carrier's own cell sees nothing.
 *
 * Bob then sends the answered re-submit of alice's intent, which the room accepts because
 * `isVerifiedAnswer` corroborates the `choices` key against the pending decision ledger and finds
 * bob controls the decider it recorded.
 *
 * **There is no `move_token`-style paired negative here, and that is structural rather than an
 * omission.** Phase 2's three files each pin a raw-COMMAND tier running the identical hazard
 * non-interactively, because `move_token` exists as a command. Jockey Menu does not: it is
 * intent-only, its single production caller is `encounterRoomCore`'s
 * `resolveIdentityActionIntent`, and `refereeIdentityAction` therefore hardcodes
 * `interactive: true` exactly as `refereeGmDamage` does — whose own room-boundary proof
 * (`gmDamageInterceptRoundtrip.integration.test.ts`) has no such control either, for the same
 * reason. What stands in its place are two controls on the identical fixture that localize the
 * halt without inventing a tier: the other two menu options do not halt, and a 1-Structure carrier
 * short-circuits to Destroyed before the table is ever rolled.
 *
 * **Measured non-vacuity, not assumed** (2026-09-01). Deleting the two lines
 * `choices: intent.choices,` and `interactive: true,` from the Damage option's
 * `resolveDamageCascade` call in `packages/rules/src/encounter/referee/refereeIdentityAction.ts`
 * — one site, nothing else touched — takes this file to **2 pass / 3 fail**. All three
 * round-trip cases die on their first `bob.last("encounter_prompt")!.prompt` with
 * *TypeError: undefined is not an object (evaluating 'bob.last("encounter_prompt").prompt')*,
 * because no prompt was ever raised to answer. Both controls in the second `describe` stay GREEN
 * under that mutation — as do all 22 cases of the mine, bulldoze, dangerous-terrain and
 * GM-damage round-trip files — which localizes the red to THIS caller's threading rather than to
 * the fixture, the cascade, or the shared prompt spine. Reverted; 5 pass / 0 fail.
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

/** The acting turn's budget, narrowed off the `Turn` union — same shape `encounterRoom.test.ts` uses. */
function actingBudget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}

const RIDER_CELL: Cell = { grid: "square", x: 0, y: 0 };
const CARRIER_CELL: Cell = { grid: "square", x: 1, y: 0 };

/** The carrier's System Trauma prompt id at the structure value this fixture lands on (3 → 2). */
const CARRIER_PROMPT = systemTraumaPromptId("carrier", 2);

/**
 * The jockeying rider — an on-foot pilot, **alice's**. It dispatches the intent, pays the Full
 * action, and shares the carrier's cell. It is the combatant a `who` bug would name.
 */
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
 * The jockeyed carrier — **bob's**, and exactly 4 HP against the Damage option's 4 kinetic with 0
 * armor, so the hit is exactly lethal: 0 HP, one structure point marked, no excess to loop a
 * second row. Three ordinary systems, none `tg_indestructible`, so System Trauma's system branch
 * offers a three-option set and "the chosen one" is distinguishable from "the first valid one".
 *
 * `maxStructure` is settable so the second control can build the 1-Structure case D3 names.
 */
function carrier(maxStructure = 3): Combatant {
  return {
    id: "carrier",
    kind: "mech",
    name: "Anvil",
    controllerSlotId: "bob",
    pos: CARRIER_CELL,
    base: {
      maxHp: 4, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, hull: 1, allegiance: "pc",
      maxStructure, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp: 4, heat: 0, structure: maxStructure, stress: 4 },
    statuses: [],
  };
}

/**
 * A gated room — GM, alice (the rider) and bob (the carrier) — with the Jockeying/Jockeyed pair
 * already seeded and the rider activated.
 *
 * The attach is applied as a raw `apply_resolved` of `jockeyAttachSteps` rather than driven
 * through `request_jockey`, so the scripted dice are free for the resolution under test and no
 * GRIT-vs-HULL contest draw sits in front of the recorded log. The same shortcut
 * `encounterRoom.test.ts`'s own `attachedArena` takes, for the same reason.
 */
function arena(encounterId: string, dice: number[], maxStructure = 3) {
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
  add(carrier(maxStructure));
  const steps = jockeyAttachSteps(room.state, "rider", "carrier");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: gmid, steps, kind: "jockey" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "rider" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

const DAMAGE = { type: "request_jockey_menu", actor: "rider", choice: "damage" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * The dice, in draw order, for one Damage option that lands exactly lethal:
 *
 *   1. the Structure Damage pool d6 — `3`, in the 2-4 band ⇒ System Trauma;
 *   2. the category d6 — `5`, in the 4-6 band ⇒ a SYSTEM is destroyed ⇒ **the halt**.
 *
 * The 4 kinetic itself is flat (RAW's Jockey Menu names the number), so nothing is drawn ahead of
 * the pool — which is why the echoed log at the halt is exactly these two faces. The trailing
 * `99`s are the tripwire: a `99` reaching the pool would leave the 2-4 band entirely, so a
 * re-submit that re-rolled instead of replaying could not reproduce this row.
 */
const SCRIPT = [3, 5, 99, 99];

describe("a Jockey Menu Damage raises the System Trauma pick to the CARRIER's owner, not the rider's", () => {
  test("the prompt's decider is the carrier, and it reaches the carrier's controller + the GM — never the rider's controller", () => {
    const { room, gm, alice, bob, aliceId } = arena("jockey-trauma-offer", SCRIPT);

    room.handle(aliceId, { type: "encounter_intent", intent: DAMAGE });

    // THE assertion this file exists for, stated three independent ways.
    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("carrier");
    expect(prompt.who).not.toBe("rider");
    expect(prompt.promptId).toBe(CARRIER_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);

    // The wire routing that follows from `who`: decider's controlling slot + every GM slot. Alice
    // DISPATCHED this intent, pays its Full action, and her pilot is standing on the carrier's own
    // cell. She is still not the decider, so her socket sees nothing.
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    expect(alice.count("encounter_prompt")).toBe(0);

    // All three systems are valid targets, in frozen index order — the head of this list is the
    // first-valid pick the engine used to make silently, and "system:2" is deliberately not it.
    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual([3, 5]);

    // A `decisions/0094` mode-2 halt: zero entries, so nothing applied — not the damage, not the
    // structure point, and not the rider's Full action.
    const c = room.state.combatants["carrier"]!;
    expect(c.current.hp).toBe(4);
    expect(c.current.structure).toBe(3);
    expect(actingBudget(room.state)?.actions).toBe(2);
  });

  test("the answered re-submit destroys the carrier's CHOSEN system, and the action lands", () => {
    const { room, bob, aliceId, bobId } = arena("jockey-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: DAMAGE });
    // Hoisted rather than inlined — an inline literal loses to excess-property checking against
    // the `EncounterIntent` union, and `bun test` alone would not catch it.
    const prompt = bob.last("encounter_prompt")!.prompt;
    const answered = { ...prompt.intent, choices: { [CARRIER_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const c = room.state.combatants["carrier"]!;
    // The whole point of the project, on the jockeyed mech: its owner's pick, not the engine's.
    expect(c.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(c.current.resources?.["destroyed:system:0"]).toBeUndefined();
    // The structure point landed and HP reset to full (the hit was exactly lethal, no excess).
    expect(c.current.structure).toBe(2);
    expect(c.current.hp).toBe(4);
    // The Full action the halt withheld is spent on the committing pass, not twice and not never.
    expect(actingBudget(room.state)?.actions).toBe(0);
  });

  test("the re-submit replays the recorded dice rather than re-rolling — the second run reproduces the first", () => {
    // The scripted source holds ONLY the two draws plus tripwires. A re-submit that re-rolled would
    // draw 99 for the pool, which is outside the 2-4 System Trauma band entirely, so neither the
    // structure point nor the chosen destruction below could land.
    const { room, bob, aliceId, bobId } = arena("jockey-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: DAMAGE });
    const prompt = bob.last("encounter_prompt")!.prompt;
    const answered = { ...prompt.intent, choices: { [CARRIER_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const c = room.state.combatants["carrier"]!;
    expect(c.current.structure).toBe(2);
    expect(c.current.resources?.["destroyed:system:1"]).toBe(1);
  });
});

/**
 * **The two controls that stand in for Phase 2's `move_token` negative** — see this file's header
 * for why a command-tier control does not exist on this path.
 *
 * Together they localize the halt: it is the Damage option's cascade that raises it, and only when
 * the carrier actually reaches the Structure Damage table's 2-4 band. Neither control changes the
 * fixture or the dice; only the menu option, or the carrier's structure track, differs.
 */
describe("the halt is localized to the Damage option, and to carriers that actually reach the table", () => {
  test("Distract and Shred resolve in one pass on the identical fixture — no prompt on any socket", () => {
    for (const choice of ["distract", "shred"] as const) {
      const { room, gm, alice, bob, aliceId } = arena(`jockey-trauma-${choice}`, SCRIPT);
      const intent = { type: "request_jockey_menu", actor: "rider", choice } as const;
      room.handle(aliceId, { type: "encounter_intent", intent });

      expect(alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(0);
      // Applied in one pass — the Full action is spent and the carrier took the option's own effect.
      expect(actingBudget(room.state)?.actions).toBe(0);
      expect(room.state.combatants["carrier"]!.current.hp).toBe(4); // neither option deals HP damage
    }
    // Shred cannot halt HERE because this carrier has a heat track: the Overheating/Stress table
    // has no "of your choice" row, so heat itself owes no pick. Since Phase 3 step 10 the conduit
    // no longer drops `choices`/`interactive`, and a Shred against a carrier with NO heat track
    // (heat taken as Energy damage) can reach System Trauma — that arm is proven in
    // `heatConduitSystemTraumaRoundtrip.integration.test.ts`, with this case as its heat-track-ful
    // control.
  });

  test("a 1-Structure carrier is destroyed outright by the same hit — the table is never rolled and no prompt is raised", () => {
    // D3's bound on prompt volume, pinned rather than reasoned about: a combatant whose last
    // structure point is marked is destroyed before `resolveStructureDamage` runs at all
    // (`tables.ts`'s short-circuit), so only extra-Structure carriers can ever raise this prompt.
    const { room, gm, alice, bob, aliceId } = arena("jockey-trauma-onestructure", SCRIPT, 1);

    room.handle(aliceId, { type: "encounter_intent", intent: DAMAGE });

    expect(alice.count("encounter_prompt") + bob.count("encounter_prompt") + gm.count("encounter_prompt")).toBe(0);
    const c = room.state.combatants["carrier"]!;
    expect(c.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(c.current.resources?.["destroyed:system:0"]).toBeUndefined();
  });
});
