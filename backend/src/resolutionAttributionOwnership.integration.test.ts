/**
 * **A player cannot hijack another player's combatant into firing an attack, fully attributed to
 * that other player, by forging entitlement into `resolutionAttribution`'s `defenders` list.**
 *
 * The chain this guards, all in `backend/src/encounterRoom.ts`:
 *
 *  1. `handle`'s `encounter_intent` case calls `resolutionAttribution(msg.intent, id)` to decide
 *     who a resolution is attributed to, then runs `canResolveIntent` against **that redirected
 *     actor**, not the sender — by design, so a genuine cross-actor reaction/checkpoint answer
 *     (Brace, Overwatch's move-checkpoint) can redirect off the answering defender/watcher's
 *     socket onto the attacker/mover.
 *  2. `resolutionAttribution`'s `defenders` list decides whether that redirect fires and who it
 *     targets. Deriving it from the `choices` KEY STRING (`brace:<id>`,
 *     `move_checkpoint:<consumer>:<watcher>`), or from a bare `reactionToward` field's
 *     `intent.target.id`, verifies nothing: **neither shows the server ever raised that prompt.**
 *  3. So a sender could forge a `choices` key shaped like `brace:<mech-it-owns>` (or attach a bare
 *     `reactionToward`) on a FRESH `request_attack` naming ANOTHER player's mech as `attacker`.
 *     The forged key/field alone makes `entitled` true; attribution redirects to the NAMED
 *     ATTACKER's own controller; and the ownership gate right after it asks "does the redirected
 *     actor control the attacker" — tautologically true, since the redirect target IS the
 *     attacker's controller by construction. **The gate would validate the spoofed attribution
 *     instead of catching it.**
 *
 * The wall: every `defenders` entry is corroborated against `EncounterRoom`'s
 * `PendingDecisionLedger`, populated exclusively when the SERVER itself raised a cross-actor
 * prompt (`sendDecisionPrompt`). A forged/never-raised promptId (or target) misses the map and
 * contributes nothing.
 *
 * Two independently forgeable legs are covered, since both feed the same `defenders` list:
 *
 *  - **SUBJECT (`choices`-key forgery)** — bob forges `choices: { "brace:bmech": "brace" }` (a
 *    defender he genuinely controls) onto a fresh attack naming alice's `amech` as attacker.
 *  - **SUBJECT 2 (`reactionToward`-only forgery)** — bob attaches a bare `reactionToward` cell
 *    (no `choices` at all) to a fresh attack naming alice's `amech` as attacker and bob's own
 *    `bmech` as target — trivially satisfying a "target.kind === unit" trust with zero
 *    server-raised prompt behind it.
 *
 * Every absence assertion is preceded by a positive witness that establishes its window (the
 * pre-state proven unchanged, or a real prompt proven raised, before any "nothing happened"
 * claim), and the suite ends with a POSITIVE control proving a genuine, server-raised Brace
 * round-trip still resolves and still attributes to the attacker — a wall that merely denied
 * everything would not be a wall.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message. */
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

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

const RIFLE = {
  id: "mw_plain",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

function playerMech(id: string, slot: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  };
}

/** alice owns `amech` + `cmech`; bob owns `bmech`. `amech` is the acting unit. */
function setupRoom() {
  const room = new EncounterRoom({
    encounterId: "esc", initial: emptyEncounter("esc", "esc"),
    dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
  });
  const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  for (const c of [playerMech("amech", "alice"), playerMech("bmech", "bob"), playerMech("cmech", "alice")]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "bmech" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmid, combatantId: "bmech" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

function captureWarnings(fn: () => void): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try { fn(); } finally { console.warn = original; }
  return lines;
}

const DENIED = "denied intent from bob (not attacker's controller)";

/** The forged intent at bob's own mech, minus whatever forged entitlement is under test. */
const AT_BMECH = {
  type: "request_attack" as const,
  attacker: "amech",
  target: { kind: "unit" as const, id: "bmech" },
  weapon: "mw_plain",
  accuracy: 0,
};

describe("resolutionAttribution ownership — forged entitlement must not fire another player's combatant", () => {
  test("SUBJECT (choices-key forgery): bob forges choices:{'brace:bmech':'brace'} onto a fresh attack naming alice's amech — DENIED", () => {
    const { room, gm, bobId } = setupRoom();
    expect(room.state.combatants["amech"]!.controllerSlotId).toBe("alice");
    expect(room.state.combatants["bmech"]!.controllerSlotId).toBe("bob");
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    const gmChangesBefore = gm.count("encounter_change");

    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: { ...AT_BMECH, choices: { "brace:bmech": "brace" } } });
    });

    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    const turn = room.state.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.actionUses?.["skirmish"] : undefined).toBeUndefined();
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(0);
  });

  test("POSITIVE CONTROL: the byte-identical attack WITHOUT the forged choices key — DENIED (proves the key was the operative cause)", () => {
    const { room, gm, bobId } = setupRoom();
    const gmChangesBefore = gm.count("encounter_change");

    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: { ...AT_BMECH } });
    });

    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(0);
  });

  test("CONTROL: forged key naming a defender bob does NOT control ('brace:amech') — DENIED", () => {
    const { room, gm, bobId } = setupRoom();
    const gmChangesBefore = gm.count("encounter_change");

    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: { ...AT_BMECH, choices: { "brace:amech": "brace" } } });
    });

    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(0);
  });

  test("REACH: bob fires alice's amech at alice's OTHER mech, pre-declining the victim's own Brace in the same message — DENIED", () => {
    const { room, gm, bobId } = setupRoom();
    expect(room.state.combatants["cmech"]!.controllerSlotId).toBe("alice");
    expect(room.state.combatants["cmech"]!.current.hp).toBe(20);
    const gmChangesBefore = gm.count("encounter_change");

    const warnings = captureWarnings(() => {
      room.handle(bobId, {
        type: "encounter_intent",
        intent: {
          type: "request_attack",
          attacker: "amech",
          target: { kind: "unit", id: "cmech" },
          weapon: "mw_plain",
          accuracy: 0,
          // "brace:bmech" = the forged entitlement key (a defender bob controls, never prompted).
          // "brace:cmech" = pre-declining the VICTIM's own Brace, so nothing pauses for alice.
          choices: { "brace:bmech": "brace", "brace:cmech": "decline" },
        },
      });
    });

    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(room.state.combatants["cmech"]!.current.hp).toBe(20);
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(0);
  });

  test("SUBJECT 2 (reactionToward-only forgery, no choices at all): bob attaches a bare reactionToward to a fresh attack naming alice's amech as attacker — DENIED", () => {
    const { room, gm, bobId } = setupRoom();
    const gmChangesBefore = gm.count("encounter_change");

    const warnings = captureWarnings(() => {
      room.handle(bobId, {
        type: "encounter_intent",
        intent: { ...AT_BMECH, reactionToward: { grid: "square", x: 0, y: 0 } },
      });
    });

    // Denied at the ownership gate — no Brace prompt, no encounter_change, nothing at all.
    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(0);
  });

  test("POSITIVE CONTROL: a genuine, server-raised Brace round-trip still resolves and still attributes to the attacker", () => {
    const { room, gm, bob, bobId, gmid } = setupRoom();

    // The GM legitimately fires the attack; bmech (bob's) is a mech target, so a real Brace
    // prompt is genuinely raised and delivered to bob (its controller).
    room.handle(gmid, { type: "encounter_intent", intent: { ...AT_BMECH } });
    const prompt = bob.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("brace:bmech");
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20); // still un-decremented — the halt is real

    const gmChangesBefore = gm.count("encounter_change");
    const warnings = captureWarnings(() => {
      room.handle(bobId, {
        type: "encounter_intent",
        intent: { ...(prompt!.prompt.intent as typeof AT_BMECH), choices: { "brace:bmech": "decline" } },
      });
    });

    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);
    expect(gm.count("encounter_change") - gmChangesBefore).toBe(1);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(16); // declined — full 4 damage
    expect(gm.last("encounter_change")!.resolution!.actorId).toBe("alice"); // attributed to the attacker's controller
  });
});

/**
 * **The keyless direction answer against a SLOTLESS (GM/NPC-owned) attacker.** `isVerifiedAnswer`
 * recognizes the `reactionToward` direction answer via the SAME corroborated
 * `PendingDecisionLedger.directionDecision` lookup `resolutionAttribution`'s `towardDefender` leg uses
 * (`move_toward:<target.id>` → the recorded decider).
 *
 * Why the direction shape needs its own leg rather than riding the ordinary gate: for a
 * genuinely-raised direction prompt, `resolutionAttribution` redirects to the ATTACKER's
 * controller — and a slotless attacker (a GM-driven NPC, the common real-table case) has none, so
 * the `?? senderSlot` fallback hands attribution back to the answering player, who then fails the
 * "controls the attacker" gate. The symptom is the answering player's own reposition click being
 * silently denied, with only the GM able to complete it.
 *
 * NOTE the structural blind spot this pair guards: `promptRoundtrip.integration.test.ts`'s
 * direction suite and `reaction-direction.e2e.ts` both use a PLAYER-owned attacker, whose real
 * controller slot absorbs the redirect — so neither could ever witness this denial. The browser
 * witness is `ace-flight-reachability.e2e.ts`'s reposition test (a hand-built slotless attacker).
 *
 * The leg does not loosen forgery posture: it fires only for a promptId the SERVER itself recorded
 * (`sendDecisionPrompt`), and only for a sender who is the GM or controls the recorded decider —
 * the forged-`reactionToward` SUBJECT 2 above (no prompt ever raised) and the non-decider
 * negative below both still die at the ownership gate.
 */
describe("direction answer vs slotless attacker — the decider's player completes it; a non-decider still cannot", () => {
  const ACE_ID = "t_ace:1";
  const ACE_ENTRY: OverlayEntry = {
    id: ACE_ID,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }] },
    ],
  };
  const OVERLAY_WITH_ACE = { ...SEED_OVERLAY, [ACE_ID]: ACE_ENTRY };

  /** A SLOTLESS attacker — no `controllerSlotId` at all: the GM-driven NPC shape
   *  (`ace-flight-reachability.e2e.ts`'s `attackerMech`, `npcAttackerBraceAttribution`'s subject). */
  const slotlessAttacker = (): Combatant => ({
    id: "npc", kind: "mech", name: "npc",
    pos: { grid: "square", x: 10, y: 10 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [],
  });

  /** Bob's Ace-carrier defender (evasion 20 ⇒ the scripted d20=1 always misses ⇒ the on-miss
   *  direction prompt genuinely raises). */
  const aceDefender = (): Combatant => ({
    id: "bmech", kind: "mech", name: "bmech",
    pos: { grid: "square", x: 0, y: 0 },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 20, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [RIFLE], pilotEffectIds: [ACE_ID],
    },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: "bob",
  });

  function setupSlotlessRoom() {
    const room = new EncounterRoom({ encounterId: "sd", initial: emptyEncounter("sd", "sd"), dice: scriptedDiceSource([1]), roleOf, overlay: OVERLAY_WITH_ACE });
    const gm = new FakeSocket(), bob = new FakeSocket(), mallory = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const bobId = room.join(bob, "bob");
    const malloryId = room.join(mallory, "mallory");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: slotlessAttacker() } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: aceDefender() } });
    // The GM drives the NPC's attack — the real-table shape.
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "npc", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
    return { room, gm, bob, mallory, gmid, bobId, malloryId };
  }

  test("POSITIVE: the decider's own player answers the genuinely-raised direction prompt — resolves, never denied", () => {
    const { room, bob, bobId } = setupSlotlessRoom();
    // Positive witness the server really raised the cross-actor prompt to bob before answering it.
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("move_toward:bmech");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    expect(room.state.combatants["npc"]!.controllerSlotId).toBeUndefined(); // genuinely slotless

    const answered = { ...p!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: answered });
    });

    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);
    // The reaction move landed — the player completed their OWN reposition without the GM.
    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
  });

  test("NEGATIVE: a non-decider player re-submitting the SAME echoed intent + reactionToward is still denied", () => {
    const { room, bob, malloryId } = setupSlotlessRoom();
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined(); // the window: the prompt is genuinely up when mallory tries to answer it

    const answered = { ...p!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    const warnings = captureWarnings(() => {
      room.handle(malloryId, { type: "encounter_intent", intent: answered });
    });

    expect(warnings.some((w) => w.includes("denied intent from mallory (not attacker's controller)"))).toBe(true);
    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 0, y: 0 }); // nothing moved
  });
});

/**
 * The `forced_move_toward:` namespace twin of the slotless-attacker suite just above, and the one
 * scenario that independently discriminates site B (`isVerifiedAnswer`) from site A
 * (`resolutionAttribution`).
 *
 * Why isolating site B needs a slotless suite: in the ordinary (player-owned attacker) cross-actor
 * scenario (`promptRoundtrip.integration.test.ts`'s "cross-actor forced_move_toward twin"), site
 * A's redirect ALREADY makes the ordinary ownership gate pass — it resolves to the attacker's real
 * controller, who genuinely controls the attacker — so a wrong answer from `isVerifiedAnswer` is
 * invisible there: `!verifiedAnswer && !canResolveIntent(...)` short-circuits false either way.
 * Site B's bypass is load-bearing ONLY when the ordinary gate can't otherwise pass, i.e. against a
 * slotless attacker, whose missing `controllerSlotId` sends `resolutionAttribution`'s
 * `?? senderSlot` fallback back to the answering player.
 *
 * The carrier: the SAME `forced_move{target:"attacker", chooser:"target", toward:"chosen"}` shape
 * as the promptRoundtrip suite (on-hit, attacker-sourced gather, `chooser:"target"` override) —
 * but the attacker is a bare, slotless NPC.
 */
describe("forced_move_toward direction answer vs slotless attacker — the decider's player completes it; a non-decider still cannot", () => {
  const SHOVER_ID = "t_test_shover_slotless:1";
  const SHOVER_ENTRY: OverlayEntry = {
    id: SHOVER_ID,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", target: "attacker", chooser: "target", toward: "chosen", dist: 3 }] },
    ],
  };
  const OVERLAY_WITH_SHOVER = { ...SEED_OVERLAY, [SHOVER_ID]: SHOVER_ENTRY };

  /** A SLOTLESS attacker carrying the shove-back trait — no `controllerSlotId` at all. */
  const slotlessShover = (): Combatant => ({
    id: "npc", kind: "mech", name: "npc",
    pos: { grid: "square", x: 10, y: 10 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE], pilotEffectIds: [SHOVER_ID] },
    current: { hp: 20, heat: 0 }, statuses: [],
  });

  /** Bob's plain defender (evasion 8 ⇒ the scripted d20=20 always hits, firing the on-hit clause). */
  const plainDefender = (): Combatant => ({
    id: "bmech", kind: "mech", name: "bmech",
    pos: { grid: "square", x: 0, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: "bob",
  });

  function setupSlotlessShoverRoom() {
    const room = new EncounterRoom({ encounterId: "sd2", initial: emptyEncounter("sd2", "sd2"), dice: scriptedDiceSource([20, 5, 5, 5, 5, 5]), roleOf, overlay: OVERLAY_WITH_SHOVER });
    const gm = new FakeSocket(), bob = new FakeSocket(), mallory = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const bobId = room.join(bob, "bob");
    const malloryId = room.join(mallory, "mallory");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: slotlessShover() } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: plainDefender() } });
    // The GM drives the NPC's attack — the real-table shape.
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "npc", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
    return { room, gm, bob, mallory, gmid, bobId, malloryId };
  }

  test("POSITIVE: the decider's own player answers the genuinely-raised forced_move_toward prompt — resolves, never denied (site B)", () => {
    const { room, bob, bobId } = setupSlotlessShoverRoom();
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("forced_move_toward:bmech");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    expect(room.state.combatants["npc"]!.controllerSlotId).toBeUndefined(); // genuinely slotless

    // (8,10) is 2 spaces from npc's origin (10,10) — within the authored dist:3, so the walk
    // lands exactly on the answered cell (no rounding/clamping to reason about).
    const answered = { ...p!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: answered });
    });

    // THE ASSERTION THAT MATTERS (site B). If `isVerifiedAnswer`'s direction leg checked only
    // `move_toward:${intent.target.id}` — a DIFFERENT namespace and key from the real
    // `forced_move_toward:bmech` entry — it would not recognize this answer as verified,
    // `resolutionAttribution`'s slotless `?? senderSlot` fallback would hand attribution to bob
    // himself, and the ordinary "does bob control the attacker (npc)" gate would deny him for
    // reaching for HIS OWN reaction to someone else's attack.
    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);
    // The shove landed — the player completed their OWN answer without the GM.
    expect(room.state.combatants["npc"]!.pos).toEqual({ grid: "square", x: 8, y: 10 });
  });

  test("NEGATIVE: a non-decider player re-submitting the SAME echoed intent + reactionToward is still denied", () => {
    const { room, bob, malloryId } = setupSlotlessShoverRoom();
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined(); // the window: the prompt is genuinely up when mallory tries to answer it

    const answered = { ...p!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    const warnings = captureWarnings(() => {
      room.handle(malloryId, { type: "encounter_intent", intent: answered });
    });

    expect(warnings.some((w) => w.includes("denied intent from mallory (not attacker's controller)"))).toBe(true);
    expect(room.state.combatants["npc"]!.pos).toEqual({ grid: "square", x: 10, y: 10 }); // nothing moved
  });
});

/**
 * **The acting sender attributes.**
 *
 * Attribution decides which slot's undo stack a resolution lands on: it feeds
 * `issuerOfEncounterCommand`, which `playerOwnsSharedTop` compares against `callerId`. The defect
 * to guard against is "a co-driver acts and only the OWNER can undo it" — a live undo bug, not a
 * cosmetic misattribution.
 *
 * **Measured: the ORDINARY path never had that defect.** `resolutionAttribution` early-returns
 * `senderSlot` whenever the intent carries no verified reaction/checkpoint answer
 * (`defenders.length === 0`), so a co-driver firing a plain attack is attributed to themselves.
 * The first test below pins that, since nothing else did and it is the case the table actually
 * hits.
 *
 * The co-control branch governs only the narrower **verified-answer** path below the early return,
 * reachable only when the sender both (a) controls a defender/watcher — what `entitled` requires —
 * and (b) controls the source. Under sole control (a) and (b) are mutually exclusive for different
 * units, so the branch is unreachable; co-control is what makes one slot able to satisfy both.
 */
describe("unit-control-assignment C2.4 — the acting sender attributes under co-control", () => {
  const RIFLE_NPC = (id: string, slot: string | null): Combatant => ({
    id, kind: "npc", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  });

  /** `amech`: alice owns, carol co-drives. `target`: a GM-owned NPC (no Brace to complicate it). */
  function setupPlainRoom() {
    const room = new EncounterRoom({
      encounterId: "attr1", initial: emptyEncounter("attr1", "attr1"),
      dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
    });
    const gm = new FakeSocket(), alice = new FakeSocket(), carol = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const carolId = room.join(carol, "carol");
    const shared = { ...playerMech("amech", "alice"), coControllerSlotIds: ["carol"] };
    for (const c of [shared, RIFLE_NPC("grunt", null)]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    return { room, gm, alice, carol, gmid, aliceId, carolId };
  }

  const AT_GRUNT = {
    type: "request_attack" as const,
    attacker: "amech",
    target: { kind: "unit" as const, id: "grunt" },
    weapon: "mw_plain",
    accuracy: 0,
  };

  test("ORDINARY path: a co-driver firing the shared unit can UNDO its own resolution", () => {
    const { room, carolId } = setupPlainRoom();
    room.handle(carolId, { type: "encounter_intent", intent: AT_GRUNT });
    expect(room.state.combatants["grunt"]!.current.hp).toBeLessThan(20); // positive witness

    // Carol acted, so carol undoes — the early return attributes the plain path to the sender.
    room.handle(carolId, { type: "encounter_undo" });
    expect(room.state.combatants["grunt"]!.current.hp).toBe(20);
  });

  test("ORDINARY path: the owner of record firing it undoes it too — control is not transferred by sharing", () => {
    const { room, aliceId } = setupPlainRoom();
    room.handle(aliceId, { type: "encounter_intent", intent: AT_GRUNT });
    expect(room.state.combatants["grunt"]!.current.hp).toBeLessThan(20);

    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["grunt"]!.current.hp).toBe(20);
  });

  /**
   * The narrow case C2.4's new branch actually governs: a VERIFIED reaction answer whose sender
   * controls both the reacting defender and the attacking source. Bob owns the defender and
   * co-drives the attacking ally, so answering the Brace is his to do on both counts — and the
   * resolution it completes should land on HIS stack, not the ally's owner-of-record's.
   */
  function setupSharedAttackerBraceRoom() {
    const room = new EncounterRoom({
      encounterId: "attr2", initial: emptyEncounter("attr2", "attr2"),
      dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
    });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    // The allied unit alice owns and bob co-drives, and bob's own mech as the target.
    const ally = { ...playerMech("ally", "alice"), coControllerSlotIds: ["bob"] };
    for (const c of [ally, playerMech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "ally" } });
    room.handle(bobId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  test("VERIFIED-ANSWER path: the answering sender who also controls the source attributes to ITSELF", () => {
    const { room, bob, bobId } = setupSharedAttackerBraceRoom();
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("brace:bmech");

    const answered = { ...p!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });
    const braced = room.state.combatants["bmech"]!.current.hp;
    expect(braced).toBeLessThan(20); // the resolution really completed

    // THE POINT: bob sent it and bob co-drives the source, so it is bob's to undo. An
    // owner-attributes rule would land it on alice's stack, making bob's undo a no-op.
    room.handle(bobId, { type: "encounter_undo" });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
  });
});

/**
 * **A GM-owned source carrying a CONTROL GRANT attributes to its granted DRIVER, not to
 * whoever answered the defender's prompt** (`unit-control-assignment` G.2.3, `decisions/0179`).
 *
 * The shape the ruling introduced and nothing else in this file covers: `controllerSlotId: null`
 * with a non-empty co-list — "the GM owns it of record, a player drives it." (Kept on the PC side
 * here so the fixture needs no phase fiat; the side is irrelevant to attribution, and the hostile
 * NPC-phase twin is proven end to end in `grantedNpcTurn.integration.test.ts`.) Before G.2.3 the
 * fallback below read the scalar, found `null`, and fell through to `?? senderSlot`, so a granted
 * player's own attack was attributed to the DEFENDER's controller — the player being shot at.
 * It reads `controllersOf` now, which is owner-first and empty for an ungranted GM-owned unit, so
 * every other case is byte-identical (the slotless-attacker describe above is the witness).
 */
describe("unit-control-assignment G.2.3 — a granted GM-owned source attributes to its driver", () => {
  const grantedAlly = (id: string, grantee: string): Combatant => ({
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: null, coControllerSlotIds: [grantee],
  });

  /** alice drives a GM-owned unit by grant; bob owns the mech it shoots at and answers Brace. */
  function setupGrantedSourceRoom() {
    const room = new EncounterRoom({
      encounterId: "attr3", initial: emptyEncounter("attr3", "attr3"),
      dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
    });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    for (const c of [grantedAlly("granted", "alice"), playerMech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "granted" } });
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "granted", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  test("bob answers the Brace on his own mech; the resolution is attributed to ALICE, the granted driver", () => {
    const { room, gm, bob, bobId } = setupGrantedSourceRoom();
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("brace:bmech");

    const answered = { ...p!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });
    expect(room.state.combatants["bmech"]!.current.hp).toBeLessThan(20); // the resolution completed

    // THE POINT. The defender answered, so `senderSlot` is bob — and bob is precisely who the
    // old scalar fallback credited with the attack that hurt him.
    expect(gm.last("encounter_change")!.resolution!.actorId).toBe("alice");
  });

  test("THE CONTROL — the same fixture with NO grant still falls back to the sender (the GM-driven NPC case is untouched)", () => {
    const room = new EncounterRoom({
      encounterId: "attr4", initial: emptyEncounter("attr4", "attr4"),
      dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
    });
    const gm = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const bobId = room.join(bob, "bob");
    const ungranted: Combatant = { ...grantedAlly("granted", "alice"), coControllerSlotIds: [] };
    for (const c of [ungranted, playerMech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "granted" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "granted", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
    const p = bob.last("encounter_prompt")!;
    const answered = { ...p.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });
    expect(room.state.combatants["bmech"]!.current.hp).toBeLessThan(20);
    // No grant ⇒ `controllersOf` is empty ⇒ the original `?? senderSlot` behavior, unchanged.
    expect(gm.last("encounter_change")!.resolution!.actorId).toBe("bob");
  });
});

describe("a permission-denied intent relays a rejection frame to its sender", () => {
  test("bob fires alice's amech (no forgery) — bob gets encounter_command_rejected{category:permission}; nobody else hears it", () => {
    const { room, gm, alice, bob, bobId } = setupRoom();
    const bobRejectsBefore = bob.count("encounter_command_rejected");

    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: AT_BMECH }, bob);
    });

    expect(warnings.some((w) => w.includes(DENIED))).toBe(true);
    expect(bob.count("encounter_command_rejected") - bobRejectsBefore).toBe(1);
    const rejection = bob.last("encounter_command_rejected")!;
    expect(rejection.category).toBe("permission");
    expect(rejection.reason).toBe("request_attack denied (not controller)");
    expect(alice.count("encounter_command_rejected")).toBe(0);
    expect(gm.count("encounter_command_rejected")).toBe(0);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
  });
});
