/**
 * The headless-vs-room differential — the SECOND, complementary half of the byte-identity proof:
 * the golden (`refereeForwardLogGolden.test.ts`) pins the room's behavior against a committed
 * fixture; this test proves the room's transport walk adds nothing a HEADLESS caller (no
 * `EncounterRoom`, no sockets, no server) doesn't reproduce on its own — the guarantee a future
 * unit-AI planner relies on. Neither test alone would catch every regression: the differential
 * alone would pass if BOTH paths drifted identically through a shared codepath; the snapshot
 * alone doesn't prove a headless caller reproduces the room.
 *
 * **The method.** One scripted, fully deterministic fight (a plain data array of
 * `encounter_command`/`encounter_intent` steps — the exact same intent/command surface a live
 * client drives) is run TWICE on the SAME scripted dice values:
 *   1. **The room side** (`driveRoom`): the real `EncounterRoom`, driven through its public
 *      `handle(...)` over a fake socket — mirrors `refereeForwardLogGolden.test.ts`'s harness
 *      verbatim (`FakeSocket`/`room.join`/`room.handle`).
 *   2. **The headless side** (`driveHeadless`): a bare `EncounterHistory` (`@lancer-vtt/domain`)
 *      driven by a small **test-local** dispatcher (`adjudicate`, below) that routes each
 *      scripted step to the correct referee entry point EXACTLY the way the room's own `handle`/
 *      `resolveIntentAfterReveal` do (`backend/src/encounterRoom.ts`), applies the returned
 *      `RefereePlan.entries` through the SAME real `EncounterHistory.applyCommand` the room uses
 *      (byte-identical by construction: same commands, same reducer, same order), and never
 *      touches sockets/broadcast/persistence.
 *
 * `expect(headless.log).toEqual(room.log)` AND `expect(headless.finalState).toEqual(room.finalState)`
 * both have to hold — see the two assertions at the bottom.
 *
 * **Why `adjudicate` lives here, not in `packages/rules`.** The room's dispatch table (which
 * intent/command type routes to which referee entry point) is inline in
 * `EncounterRoom.handle`/`resolveIntentAfterReveal`. A shared top-level `adjudicate(state,
 * intentOrCommand, ctx) → RefereePlan` dispatcher would have to REPLACE the room's own dispatch
 * to be a real single source of truth — a refactor of validated code this test doesn't need. So
 * this file's `adjudicate` is a **test-local reproduction of ONLY the routing this scenario's
 * script uses** (nine hooked commands' `refereeCommand` branch, the `GenericResolutionIntent`
 * `refereeIntent` branch, and the plain-apply fallback for `add_combatant`) — not a
 * general-purpose dispatcher, and not exported. It deliberately mirrors `handle`'s command switch
 * and `resolveIntentAfterReveal`'s generic-path tail rather than inventing new routing logic, so
 * a future reader can diff it against the room source directly.
 *
 * **The shared gate ladder (budget/once-per-turn-ledger/granted-activate/actor-status/
 * mid-attack-lock) is SKIPPED here, by design** — the transport boundary keeps it room-side
 * (`resolveIntentAfterReveal`, never exported), so the scenario scripts only already-legal
 * actions and the gate would be a pass-through. This scenario's `request_barrage` sequence is
 * copied verbatim from `refereeForwardLogGolden.test.ts`'s own proven-legal script (that file's
 * room run already passes the REAL ladder every time it runs), so skipping it doesn't let the
 * headless run apply anything the room would have rejected. This is comparable, not weakened:
 * the ladder's OWN job (budget/turn/status legality) is a fast pre-dice reject in front of
 * machinery the underlying reducer independently re-enforces when the referee's scratch pass
 * applies `spend_action`/`apply_resolved` through the REAL reducer — every game-rule constraint
 * is enforced in exactly one place, the reducer, and the room's pre-check is a fast-fail, not a
 * second source of truth. If this script ever stops being provably legal, the ROOM run's own
 * assertions (the fixture's `.state` checks below) would catch it — a rejected intent silently
 * produces a fight that doesn't match the expected end state, not a silent divergence between
 * the two runs.
 *
 * **`needsDecision` handling.** The contract (the iterate-pure re-submit protocol) is: on a
 * `needsDecision`, re-submit the SAME intent with the answer recorded and let the whole
 * resolution re-run. This scenario's script — like the golden's — never produces one (no
 * Hidden/Brace-eligible targets, no interactive `choose` atoms, no checkpoint-haltable moves —
 * the engagement move is a raw `move_token` COMMAND, which
 * has no checkpoint gather at all; that's `refereeMove`'s `request_move` INTENT-path concern,
 * deliberately not exercised here). `adjudicate` below still checks for one on every referee
 * call and THROWS a descriptive error rather than silently dropping it — fail loud, not fail
 * silent, if the scenario ever drifts into needing one; no fabricated recorded-choice machinery
 * is built for a path this scenario doesn't exercise.
 *
 * **The scenario's coverage** (four distinct referee shapes, all landing in ONE fight on ONE
 * dice script):
 *   - **destruction consequences**: the Barrage opener wounds, the continuation (after a
 *     mid-lock `move_token`) kills `def` — `spawnDestructionConsequences` → `spawnWrecks`'s
 *     1-Structure streamlined mech→object conversion (`refereeIntent`'s generic path).
 *   - **a `move_token` with a LANDED `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` step (engagement)**: `mover` (pc)
 *     moves from two cells away into footprint-adjacency with `foe` (a genuinely HOSTILE npc),
 *     producing a real `engagementRecomputer` `spatial_engagement` entry — unlike the barrage
 *     fight's own single-sided mid-lock move, which lands zero engagement steps
 *     (`refereeCommand`'s `move_token` branch).
 *   - **an `activate_unit` with a start-of-turn hook**: `sav`'s `save_ends` Stunned status
 *     triggers the A6 turn-start re-save (`refereeCommand`'s `activate_unit` branch).
 *   - **an `end_turn` with a burn tick + the turn-end status expiry**: `brn`'s `current.burn`
 *     fires the A6 end-of-turn ENGINEERING check AND its `target_next_turn_end` Slowed status
 *     fires the turn-end status expiry (`refereeCommand`'s `turn_ended` rules).
 *
 * **The engagement subplot forces real R4 side-alternation, unlike the golden.** `foe`
 * carries `allegiance: "npc"` (a genuine hostile, unlike the golden's own `def`, which is
 * `kind: "npc"` but `allegiance: "pc"` specifically to stay off the npc activation pool) — so
 * once it exists, `end_turn` flips `activeSide` the moment the OTHER side has an able un-acted
 * combatant (`packages/domain/src/encounter/reducer.ts`'s `endTurn`). `mover` activates and
 * moves FIRST (before any pc `end_turn` can flip the side), then ends its own turn — which DOES
 * flip to `npc` since `foe` is able+un-acted — so `foe` takes its own (no-op, no-dice) full
 * turn to hand activeSide back to `pc` before the rest of the fight (`sav`/`atk`/`brn`, verbatim
 * from the golden) proceeds uninterrupted (npc side is fully spent for the round after
 * `foe`'s own `end_turn`, so nothing flips again).
 */
import { describe, expect, test } from "bun:test";
import { decode, type EncounterClientMessage, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { emptyEncounter, EncounterHistory, type Combatant, type EncounterCommand } from "@lancer-vtt/domain";
import {
  GENERIC_INTENT_TYPES,
  HOOKED_COMMAND_TYPES,
  MOVE_CHECKPOINT_CONSUMERS,
  SEED_OVERLAY,
  scriptedDiceSource,
  refereeCommand,
  refereeIntent,
  type GenericResolutionIntent,
  type RefereeHookedCommand,
} from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records every decoded message it's sent (mirrors `refereeForwardLogGolden.test.ts`). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

// ── The fight's combatants ──────────────────────────────────────────────────────────────────

/** The Barrage attacker: two Range-5 kinetic rifles, guaranteed-hit evasion for the fixed dice script. */
const attacker: Combatant = {
  id: "atk",
  kind: "mech",
  name: "Attacker",
  pos: { grid: "square", x: 0, y: 0 },
  base: {
    maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
    weapons: [
      { id: "w1", name: "Rifle A", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
      { id: "w2", name: "Rifle B", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
    ],
  },
  current: { hp: 20, heat: 0 },
  statuses: [],
};

/**
 * The Barrage target: a 1-Structure NPC, HP tuned so the OPENER wounds and the CONTINUATION
 * kills (`tables.ts`'s `maxStructure === 1` streamlined destroy). `allegiance: "pc"` (not the
 * RAW-typical `"npc"`) keeps it off the npc side's activation pool, exactly like
 * `refereeForwardLogGolden.test.ts`'s own `defender` — see that file's header for the rationale.
 */
const defender: Combatant = {
  id: "def",
  kind: "npc",
  name: "Defender",
  pos: { grid: "square", x: 3, y: 0 },
  base: {
    maxHp: 5, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    maxStructure: 1, maxStress: 4, allegiance: "pc",
  },
  current: { hp: 5, heat: 0, structure: 1, stress: 4 },
  statuses: [],
};

/** Carries a `save_ends` Stunned status — its `activate_unit` fires the A6 turn-start re-save. */
const saver: Combatant = {
  id: "sav",
  kind: "mech",
  name: "Saver",
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [{ name: "Stunned", expiry: { kind: "save_ends" } }],
};

/**
 * Carries `current.burn` (fires the A6 end-of-turn ENGINEERING check on ITS OWN `end_turn`) AND
 * a `target_next_turn_end` status (fires `turn_ended`'s status-expiry rule on that
 * SAME `end_turn`).
 */
const burner: Combatant = {
  id: "brn",
  kind: "mech",
  name: "Burner",
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc" },
  current: { hp: 20, heat: 0, structure: 4, stress: 4, burn: 3 },
  statuses: [{ name: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" } }],
};

/** The engagement mover: a plain pc mech, placed two cells from `foe` — out of engagement range. */
const mover: Combatant = {
  id: "mvr",
  kind: "mech",
  name: "Mover",
  pos: { grid: "square", x: 0, y: 5 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

/**
 * The genuinely HOSTILE bystander `mover` moves adjacent to — `allegiance: "npc"` (unlike this
 * file's `defender`, which is `kind: "npc"` but `allegiance: "pc"` to stay off the npc pool).
 * Its mere presence forces real R4 side-alternation once activated (see this file's header) —
 * given its own no-op, no-dice full turn immediately after `mover`'s, to hand `activeSide`
 * back to `pc` before the rest of the fight.
 */
const foe: Combatant = {
  id: "foe",
  kind: "npc",
  name: "Foe",
  pos: { grid: "square", x: 2, y: 5 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 0, size: 1, attackBonus: 0, allegiance: "npc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

/** One step of the scripted fight — a command or an intent, applied identically to both runs. */
type ScriptStep =
  | { readonly step: "command"; readonly command: EncounterCommand }
  | { readonly step: "intent"; readonly intent: EncounterIntent };

const ACTOR = "gm";

/** `add_combatant` for each seeded combatant, in order — no referee involvement (not a hooked command). */
function seedSteps(): ScriptStep[] {
  return [attacker, defender, saver, burner, mover, foe].map((c) => ({
    step: "command",
    command: { type: "add_combatant", actorId: ACTOR, combatant: c },
  }));
}

/**
 * The scripted fight: one flat, ordered list of commands/intents, driven identically by both
 * `driveRoom` and `driveHeadless`. This is the SINGLE source of truth for "what happens" — both
 * runs replay the exact same array, so any divergence in the two logs is a real adjudication
 * drift, never a script-authoring mismatch between two hand-copied scenarios.
 */
function script(): ScriptStep[] {
  const cmd = (command: EncounterCommand): ScriptStep => ({ step: "command", command });
  const intent = (intent: EncounterIntent): ScriptStep => ({ step: "intent", intent });
  return [
    ...seedSteps(),

    // ── The engagement subplot: mover activates + moves into footprint-adjacency with the
    // hostile foe FIRST (before any pc end_turn could flip activeSide), then ends its own turn
    // (which DOES flip to npc, since foe is able+un-acted), then foe takes its own no-op,
    // no-dice turn to hand activeSide back to pc. ──
    cmd({ type: "activate_unit", actorId: ACTOR, combatantId: "mvr" }),
    cmd({ type: "move_token", actorId: ACTOR, combatantId: "mvr", to: { grid: "square", x: 1, y: 5 } }),
    cmd({ type: "end_turn", actorId: ACTOR, combatantId: "mvr" }),
    cmd({ type: "activate_unit", actorId: ACTOR, combatantId: "foe" }),
    cmd({ type: "end_turn", actorId: ACTOR, combatantId: "foe" }),

    // ── sav's whole turn: activate (fires the save_ends re-save) then end (no burn/observers). ──
    cmd({ type: "activate_unit", actorId: ACTOR, combatantId: "sav" }),
    cmd({ type: "end_turn", actorId: ACTOR, combatantId: "sav" }),

    // ── atk's turn: Barrage opener, a mid-lock move (post-move recompute, zero landed steps —
    // single-sided at this point in the fight, same as the golden's own mid-lock move), then
    // the killing continuation. ──
    cmd({ type: "activate_unit", actorId: ACTOR, combatantId: "atk" }),
    intent({ type: "request_barrage", attacker: "atk", weapon: "w1", mounts: ["w1", "w2"], target: { kind: "unit", id: "def" }, accuracy: 0 }),
    cmd({ type: "move_token", actorId: ACTOR, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } }),
    intent({ type: "request_barrage", attacker: "atk", weapon: "w2", target: { kind: "unit", id: "def" }, accuracy: 0 }),
    cmd({ type: "end_turn", actorId: ACTOR, combatantId: "atk" }),

    // ── brn's turn: activate (no-op), end (burn tick + the status-expiry turn-end observer). ──
    cmd({ type: "activate_unit", actorId: ACTOR, combatantId: "brn" }),
    cmd({ type: "end_turn", actorId: ACTOR, combatantId: "brn" }),
  ];
}

/**
 * Every die the fight draws, in EXACT draw order — verbatim from
 * `refereeForwardLogGolden.test.ts`'s own dice script (the engagement subplot draws none: a
 * status-free `activate_unit`/`move_token`/`end_turn` never rolls). Each run gets its OWN
 * `scriptedDiceSource` instance over the SAME values — a scripted source is stateful/consumed
 * in draw order, so the two runs can't share one instance.
 */
function diceScript(): number[] {
  return [
    // sav's activate_unit -> A6 save_ends re-save: d20=15, save+0 = 15 >= DC10 -> PASS.
    15,
    // barrage opener (w1 -> def): to-hit d20=15 (hits), damage 1d6=4 -> def hp 5 -> 1.
    15, 4,
    // barrage continuation (w2 -> def, after the mid-lock move): to-hit d20=15 (hits),
    // damage 1d6=4 -> def hp 1 -> -3 -> 1-Structure streamlined destroy.
    15, 4,
    // brn's end_turn -> A6 burn tick: ENGINEERING d20=1, save+0 = 1 < DC10 -> FAIL -> burn persists.
    1,
  ];
}

// ── Run 1: the real room, over a fake socket (mirrors `refereeForwardLogGolden.test.ts`). ──

function driveRoom(): EncounterRoom {
  const room = new EncounterRoom({
    encounterId: "enc-referee-differential",
    initial: emptyEncounter("enc-referee-differential", "enc-referee-differential", "2d-square"),
    dice: scriptedDiceSource(diceScript()),
  });
  const socket = new FakeSocket();
  const aid = room.join(socket, ACTOR);
  for (const s of script()) {
    const msg: EncounterClientMessage =
      s.step === "command"
        ? { type: "encounter_command", seq: 1, command: s.command }
        : { type: "encounter_intent", intent: s.intent };
    room.handle(aid, msg);
  }
  return room;
}

// ── Run 2: headless — no `EncounterRoom`, no sockets, no server. ──

// `HOOKED_COMMAND_TYPES`/`GENERIC_INTENT_TYPES` are imported from `@lancer-vtt/rules` (above) —
// the ONE exported source of truth for the nine `refereeCommand`-hooked command types and the
// seven `GenericResolutionIntent` types `refereeIntent` composes, mirroring
// `backend/src/encounterRoom.ts`'s `handle`/`resolveIntentAfterReveal` dispatch. Never re-copy
// them here as a literal `Set`.

/**
 * The test-local dispatcher: routes one scripted step to the referee entry point the room would
 * use, applies the returned plan's entries through the REAL `history` (in order — the plan's
 * `broadcastRider` is transport-only and irrelevant to apply order/state), and throws loudly on
 * anything this scenario doesn't script (a rejection, a
 * needsDecision, or an intent/command type outside the two routed families) — see this file's
 * header for why this is a deliberate test-local reproduction of the room's own routing, not a
 * general-purpose `packages/rules` dispatcher.
 */
function adjudicate(history: EncounterHistory, s: ScriptStep, dice: ReturnType<typeof scriptedDiceSource>): void {
  const ctx = { actorId: ACTOR, dice, overlay: SEED_OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS };

  if (s.step === "command") {
    if (!HOOKED_COMMAND_TYPES.has(s.command.type)) {
      // Not one of the nine referee-hooked commands (e.g. `add_combatant`) — the room's own
      // fallback (`handle`'s trailing `return this.applyCommand(command, id, ...)`) is a plain
      // apply with no referee composition at all.
      unwrap(history.applyCommand(s.command, ACTOR));
      return;
    }
    const plan = refereeCommand(history.state, s.command as RefereeHookedCommand, ctx);
    if (plan.rejection !== undefined) {
      throw new Error(`headless differential: unexpected refereeCommand rejection for ${s.command.type}: ${plan.rejection.message}`);
    }
    if (plan.needsDecision !== undefined) {
      throw new Error(`headless differential: unexpected needsDecision from refereeCommand for ${s.command.type} — this scenario scripts no decisions`);
    }
    for (const entry of plan.entries) unwrap(history.applyCommand(entry.command, ACTOR));
    return;
  }

  // s.step === "intent"
  if (!GENERIC_INTENT_TYPES.has(s.intent.type)) {
    throw new Error(`headless differential: unrouted intent type ${s.intent.type} — this test-local dispatcher only routes the generic resolve() family this scenario uses`);
  }
  const plan = refereeIntent(history.state, s.intent as GenericResolutionIntent, ctx);
  if (plan.rejection !== undefined) {
    throw new Error(`headless differential: unexpected refereeIntent rejection for ${s.intent.type}: ${plan.rejection.message}`);
  }
  if (plan.needsDecision !== undefined) {
    throw new Error(`headless differential: unexpected needsDecision from refereeIntent for ${s.intent.type} — this scenario scripts no decisions`);
  }
  for (const entry of plan.entries) unwrap(history.applyCommand(entry.command, ACTOR));
}

function driveHeadless(): EncounterHistory {
  const history = new EncounterHistory({
    state: emptyEncounter("enc-referee-differential", "enc-referee-differential", "2d-square"),
  });
  const dice = scriptedDiceSource(diceScript());
  for (const s of script()) adjudicate(history, s, dice);
  return history;
}

describe("headless-referee-extraction 4.1 — the headless-vs-room differential", () => {
  test("the same scripted multi-turn fight over the same dice produces an identical forward log AND identical final state, driven through the room vs. driven headless", () => {
    const room = driveRoom();
    const headless = driveHeadless();

    // Sanity: the scenario actually covers what its header claims — fails loudly, not silently,
    // if the script's shape ever drifts out from under the dice script above.
    expect(room.state.combatants["def:wreck"]).toBeDefined(); // destruction consequences -> spawnWrecks
    expect(room.state.combatants["def"]!.pos).toBeNull(); // unplaced on kill
    expect(room.state.combatants["mvr"]!.statuses.some((st) => st.name === "Engaged")).toBe(true); // landed engagementRecomputer
    expect(room.state.combatants["foe"]!.statuses.some((st) => st.name === "Engaged")).toBe(true);
    expect(room.state.combatants["sav"]!.statuses.some((st) => st.name === "Stunned")).toBe(false); // A6 save_ends cleared
    expect(room.state.combatants["brn"]!.current.hp).toBe(17); // A6 burn tick damage landed
    expect(room.state.combatants["brn"]!.statuses.some((st) => st.name === "Slowed")).toBe(false); // the turn-end status expiry fired

    // The differential's two assertions.
    expect(headless.resolvedLog()).toEqual(room.retainedLog());
    expect(headless.state).toEqual(room.state);
  });

  test("both drives are individually deterministic across repeated runs (the dice script fully accounts for every draw)", () => {
    const roomA = driveRoom().retainedLog();
    const roomB = driveRoom().retainedLog();
    expect(roomA).toEqual(roomB);
    const headlessA = driveHeadless().resolvedLog();
    const headlessB = driveHeadless().resolvedLog();
    expect(headlessA).toEqual(headlessB);
  });
});
