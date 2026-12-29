/**
 * The `choose_target` cross-actor **attribution** proof — same `EncounterRoom(roleOf)` +
 * `FakeSocket` throwaway-room pattern as `promptRoundtrip.integration.test.ts`'s own cross-actor
 * suites (Brace, the direction prompt), but for a `choose`d atom's `actor: "target"` routing
 * instead of `reactionToward`.
 *
 * What this guards: `resolutionAttribution` (`encounterRoom.ts`) recognizes a
 * defender's Brace answer (`brace:<id>` — self-describing in the KEY) and a reaction-toward
 * answer (degenerate — the ONLY caller is the on-miss reaction move, so the intent's own target
 * IS the decider) as cross-actor, but a bare `choose` atom's `promptId` is AUTHOR CONTENT
 * (`atom.prompt`, e.g. `"hacker:heat_or_push"`) — identical whether `actor` was `"attacker"` or
 * `"target"`, so it self-describes NEITHER. Without the `PendingDecisionLedger`'s decider cache
 * (promptId → decider combatant id, populated at `sendDecisionPrompt` time, the sibling of that
 * ledger's card-target cache), a TARGET's own client re-submitting the answered intent falls
 * through to `senderSlot` (the target) and `canResolveIntent`'s ownership gate denies it (the
 * target doesn't control the attacker). The cache is what lets attribution recognize the SAME
 * cross-actor shape without inventing a new wire message or self-describing key convention
 * (which would also break the `interpretChoose` pin — `sig.promptId` is the bare `atom.prompt`).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hasStatus, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type RequestAttack } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message (mirrors `promptRoundtrip.integration.test.ts`'s own). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

/** The hacker talent's carrier vector: on a tech hit, the
 * TARGET chooses between two branches — each stamps a distinguishable status so the test can
 * read back which branch actually ran off the recorded answer. */
const HACKER_ID = "t_hacker:1";
const HACKER_ENTRY: OverlayEntry = {
  id: HACKER_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true, tech: true },
      effect: [
        {
          op: "choose",
          prompt: "hacker:heat_or_push",
          actor: "target",
          options: [
            { id: "heat", label: "Take 2 Heat", effect: [{ op: "add_status", status: "Marked", target: "target" }] },
            { id: "push", label: "Get pushed", effect: [{ op: "add_status", status: "Buffed", target: "target" }] },
          ],
        },
      ],
    },
  ],
};
/** A neutered INVADE entry (no FRAGMENT SIGNAL `choose`). The referee wall
 * (`legalTechAttackWeaponIds`) requires a tech attack to name a LEGAL tech-attack carrier id, so
 * INVADE's own competing `choose` can't be dodged by firing under a synthetic weapon id naming
 * no real overlay entry. Overriding `act_invade`'s own entry to have no effects keeps the
 * fire path legal while still isolating the hacker's pilot-borne handler as the ONLY `choose` in
 * play — the thing this suite actually tests. */
const BARE_INVADE: OverlayEntry = { id: "act_invade", effects: [] };
const OVERLAY_WITH_HACKER = { ...SEED_OVERLAY, [HACKER_ENTRY.id]: HACKER_ENTRY, [BARE_INVADE.id]: BARE_INVADE };

function mech(id: string, slot: string, opts: { pos: { x: number; y: number }; over?: Partial<Combatant["base"]> }): Combatant {
  const { pos, over = {} } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x: pos.x, y: pos.y },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: slot,
  };
}

/** A gated room: alice controls the attacker (amech, hacker-carrier), bob controls the target (bmech). */
function setupRoom(dice: number[]) {
  const room = new EncounterRoom({ encounterId: "hacker", initial: emptyEncounter("hacker", "hacker"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY_WITH_HACKER });
  const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  room.handle(gmid, {
    type: "encounter_command", seq: 1,
    command: { type: "add_combatant", actorId: gmid, combatant: mech("amech", "alice", { pos: { x: 0, y: 0 }, over: { pilotEffectIds: [HACKER_ID] } }) },
  });
  room.handle(gmid, {
    type: "encounter_command", seq: 1,
    command: { type: "add_combatant", actorId: gmid, combatant: mech("bmech", "bob", { pos: { x: 1, y: 0 }, over: { edef: 5, allegiance: "npc" } }) },
  });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

/** Alice's amech fires a tech attack at bob's bmech, naming the only legal tech-attack carrier
 * id (`act_invade`, per `legalTechAttackWeaponIds`). The room's overlay neuters `act_invade`'s
 * own entry (see {@link BARE_INVADE}) so ONLY the hacker's pilot-borne handler fires on the hit
 * — no competing INVADE `choose` (FRAGMENT SIGNAL) to halt on first. d20 = 10 (+0 attackBonus)
 * vs edef 5 → hit. */
function fireTechAttack(room: EncounterRoom, aliceId: string) {
  room.handle(aliceId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "act_invade", tech: true, accuracy: 0 },
  });
}

describe("ll0-dsl-primitives-6 P1 gap (b2) — choose_target cross-actor attribution over the real room", () => {
  test("the prompt ships to the TARGET's controller (bob) + the GM — never the attacker's bystander (alice)", () => {
    const { room, gm, alice, bob, aliceId } = setupRoom([10]);
    fireTechAttack(room, aliceId);

    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.promptId).toBe("hacker:heat_or_push");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    expect(p!.prompt.options.map((o) => o.id)).toEqual(["heat", "push"]);
    // The GM holds the SAME cross-actor prompt (the cross-actor backstop).
    expect(gm.last("encounter_prompt")?.prompt.promptId).toBe("hacker:heat_or_push");
    // The attacker's own controller (alice) — a bystander to a decision routed at the TARGET —
    // never gets a copy (mirrors Brace's/the direction-prompt's own same asymmetry).
    expect(alice.last("encounter_prompt")).toBeUndefined();
  });

  test("bob (the TARGET, a DIFFERENT player from the attacker's controller) answers — resolves, attributes to alice, passes the ownership gate", () => {
    const { room, bob, aliceId, bobId } = setupRoom([10]);
    fireTechAttack(room, aliceId);

    const echoed = bob.last("encounter_prompt")!.prompt.intent as RequestAttack;
    // bob's OWN client re-submits — without the decider cache this falls through to `senderSlot`
    // ("bob"), and the ownership gate (bob doesn't control amech) denies it outright.
    room.handle(bobId, { type: "encounter_intent", intent: { ...echoed, choices: { "hacker:heat_or_push": "push" } } });

    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Buffed")).toBe(true);
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Marked")).toBe(false);

    // Attributed to the ATTACKER (alice) — the resolution broadcast carries her as `actorId`,
    // exactly like Brace/the direction-prompt's own cross-actor attribution. (NOTE: the
    // broadcast's `resolution.promptIds` auto-dismiss echo is a SEPARATE, pure-function concern —
    // `refereeIntent.ts`'s `isCrossActorAnsweredPrompt` — which does NOT recognize this
    // cross-actor shape; that's a client-UX nicety (stale-modal auto-dismiss), not the
    // ownership-gate correctness this file is about, and it structurally CAN'T reuse
    // the `PendingDecisionLedger` (a per-room, per-connection cache) from a pure function with no
    // room-state access. Not asserted here.)
    const change = bob.last("encounter_change");
    expect(change?.resolution?.actorId).toBe("alice");
  });

  test("the OTHER branch (heat) round-trips identically — proves the fix isn't option-shaped", () => {
    const { room, bob, aliceId, bobId } = setupRoom([10]);
    fireTechAttack(room, aliceId);
    const echoed = bob.last("encounter_prompt")!.prompt.intent as RequestAttack;
    room.handle(bobId, { type: "encounter_intent", intent: { ...echoed, choices: { "hacker:heat_or_push": "heat" } } });
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Marked")).toBe(true);
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Buffed")).toBe(false);
  });

  test("undo lands on the ATTACKER's shared stack (the GM rewinds it) — proves the attribution, not just the ownership pass", () => {
    const { room, bob, aliceId, bobId, gmid } = setupRoom([10]);
    fireTechAttack(room, aliceId);
    const echoed = bob.last("encounter_prompt")!.prompt.intent as RequestAttack;
    room.handle(bobId, { type: "encounter_intent", intent: { ...echoed, choices: { "hacker:heat_or_push": "push" } } });
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Buffed")).toBe(true);

    room.handle(gmid, { type: "encounter_undo" });
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Buffed")).toBe(false);
  });

  test("a bystander (controls neither mech) can NOT answer on the target's behalf — DENIED no-op", () => {
    const { room, bob, aliceId } = setupRoom([10]);
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    fireTechAttack(room, aliceId);
    const echoed = bob.last("encounter_prompt")!.prompt.intent as RequestAttack;

    room.handle(malloryId, { type: "encounter_intent", intent: { ...echoed, choices: { "hacker:heat_or_push": "push" } } });

    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Buffed")).toBe(false);
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Marked")).toBe(false);
  });

  test("the GM may answer the target's decision using its OWN received copy (mirrors the direction-prompt's GM-answers case)", () => {
    const { room, gm, gmid, aliceId } = setupRoom([10]);
    fireTechAttack(room, aliceId);
    const echoed = gm.last("encounter_prompt")!.prompt.intent as RequestAttack;
    room.handle(gmid, { type: "encounter_intent", intent: { ...echoed, choices: { "hacker:heat_or_push": "heat" } } });
    expect(hasStatus(room.state.combatants["bmech"]!.statuses, "Marked")).toBe(true);
  });
});
