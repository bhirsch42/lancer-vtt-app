/**
 * A REAL backend, over REAL websockets, driving `runEncounterDrive`
 * (`cli/src/encounter-drive.ts`) in-process, firing an
 * attack that raises a **cross-actor Brace**, answering it over the ops stream, and asserting the
 * resolved damage matches the dice the server rolled BEFORE the prompt — not a re-roll.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton `backend/src/index`), so it
 * can't collide with sibling real-ws tests over the shared module / `process.env` — mirrors
 * `encounter-cli.integration.test.ts`'s harness, trimmed to just the encounter ws route (this
 * file never touches the roster socket) plus the real REST `POST /api/game/login` route
 * (`mountGameLogin`), since `runEncounterDrive` is driven directly here (not through the
 * `encounter-cli.ts` wrapper) and needs a real reclaim token to present in `encounter_join`.
 *
 * ## The fixture: two GM-owned combatants, no player slot needed
 *
 * `sendDecisionPrompt` (`encounterRoom.ts`) routes a cross-actor decision to the decider's
 * controlling slot PLUS every connected GM slot; when the decider (the defender) has no
 * `controllerSlotId`, the recipient set collapses to "every GM slot" — which is exactly the
 * connection this test drives over. So the attacker AND the defender are both GM-owned (neither
 * carries `controllerSlotId`) — the simplest fixture that still produces a genuinely cross-actor
 * prompt (decider `"def"` != `resolutionSource(intent)` `"atk"`), no second player slot required.
 *
 * The activation sequencing is copied verbatim from `npcAttackerBraceAttribution.integration.test.ts`'s
 * `setupRoom` (read that file's header first) — its documented gotcha is real: an ordinary
 * (non-reaction) attack is hard-rejected out of turn by `economy.ts`'s `checkBudget`, and
 * `gatherReaction` returns `NO_REACTION` unless the ATTACKER's `activation.turn.phase ===
 * "acting"`. So the defender activates and ends its turn FIRST, only then does the attacker
 * activate — skipping this gives a silent reject or no prompt at all.
 *
 * ## The dice budget (read `dice.ts`'s `scriptedDiceSource` before touching this)
 *
 * `scriptedDiceSource` ignores face count — EVERY `roll()` call (a d20 to-hit, a 1d6 damage die)
 * consumes exactly one array slot, in order, and THROWS once exhausted ("fixture under-scripted
 * its dice"). The rifle fixture below draws exactly 2 dice per FULL resolve (1 to-hit + 1 damage;
 * `accuracy: 0` draws no extra accuracy dice, `count: 1` draws no extra damage dice):
 *
 *   - The FIRST resolve (halts on Brace) draws indices 0/1 and records them onto the echoed
 *     intent's `recordedDice` (`refereeIntent.ts`: `{ ...intent, recordedDice: recordingDice.log() }`).
 *   - The GREEN answer (the drive's own `answer` op, re-submitting the ECHOED intent byte-identical
 *     plus the merged `choices`) replays `recordedDice` and draws ZERO new dice — the room's
 *     `DiceSource` is untouched past index 1.
 *   - The RED answer (a REBUILT `request_attack` intent with `choices` set directly, no
 *     `recordedDice`) re-runs resolution from scratch and draws indices 2/3 fresh — a SECOND
 *     to-hit + damage roll, this time already pre-answered so it resolves straight through
 *     without a second halt.
 *
 * `DICE = [15, 5, 12, 2, 50, 50]`: indices 0/1 are the scripted first-resolve roll (a guaranteed
 * hit against evasion 8, non-crit; damage 5 chosen ODD specifically so Braced's Resistance halving
 * — `Math.ceil(dmg / 2)`, "golden rule II: always round up" (`resolve.ts`'s `mitigate`) — is
 * VISIBLE in the assertion: 5 → 3, not the ambiguous even-number case where ceil and floor agree.
 * Indices 2/3 are DELIBERATELY DIFFERENT (12, 2) so a red run's numbers can never coincidentally
 * match the green ones. Indices 4/5 are slack, never drawn by either path — this test verifies
 * that by construction (both paths draw exactly 2 or 4 total), not by assumption.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  GAME_LOGIN_PATH,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type GameLoginResponse,
} from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { runEncounterDrive, type DriveEvent, type DriveOp } from "../../cli/src/encounter-drive";

const compendium = loadCoreCompendium();

const ENC = "enc-drive-brace";
const ATK = "atk";
const DEF = "def";
/**
 * A combatant that takes **no part in the fight at all** — never activated, never targeted, never
 * a decider. It is the honest subject of "a mid-fight event omits an UNTOUCHED combatant". The
 * ATTACKER can't play that role: firing writes `current.resources.attack_ordinal_this_turn` onto
 * it, so a delta correctly names it.
 */
const BYS = "bystander";
const RIFLE = {
  id: "mw_plain",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** [to-hit, damage] for the FIRST resolve (halts on Brace), then [to-hit, damage] for a hypothetical RED re-roll, then slack — see the file header's "dice budget" section. */
const DICE = [15, 5, 12, 2, 50, 50];

/** A GM-owned NPC attacker — no `controllerSlotId` (see the header: neither combatant has one). */
function attackerNpc(): Combatant {
  return {
    id: ATK,
    kind: "npc",
    name: ATK,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A GM-owned mech defender — Brace is mech-only (RAW), so this must be `kind: "mech"`, and (deliberately) also carries no `controllerSlotId`. */
function defenderMech(): Combatant {
  return {
    id: DEF,
    kind: "mech",
    name: DEF,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** The uninvolved third party — same shape as the defender, on the attacker's own side so it is never a target, and never activated. */
function bystanderNpc(): Combatant {
  return {
    id: BYS,
    kind: "npc",
    name: BYS,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

function freshStore(): InMemoryWorldStore {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Encounter Drive Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
    },
  });
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let httpUrl: string;
let wsUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium, diceFor: () => scriptedDiceSource(DICE) });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  mountGameLogin(app, world.game);

  // Encounter-room ws handler — hello-gated, mirroring `index.ts` /
  // `encounter-cli.integration.test.ts`'s own harness: `encounter_join` carries a token that
  // must verify to a slot; the socket binds to the verified slot before the room is resolved.
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let id: string | undefined;
      let socket: RoomSocket | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "encounter_join") {
            if (room !== undefined) return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: (d) => ws.send(d) };
            id = room.join(socket, slotId);
            return;
          }
          if (room === undefined || id === undefined) return;
          void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  httpUrl = `http://localhost:${server.port}`;
  wsUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterEach(() => {
  server.stop(true);
});

/** REST-login as the GM (the real `POST /api/game/login` route `mountGameLogin` mounts) — the reclaim token a raw `runEncounterDrive` caller (not going through `encounter-cli.ts`) must obtain itself before it can `encounter_join`. */
async function gmToken(): Promise<string> {
  const res = await fetch(`${httpUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostKey: "gm" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as GameLoginResponse;
  return body.token;
}

/**
 * Sequence the fixture exactly like `npcAttackerBraceAttribution.integration.test.ts`'s
 * `setupRoom`: seed both combatants, then activate+end-turn the DEFENDER before activating the
 * ATTACKER — an ordinary attack is hard-rejected out of turn, and `gatherReaction` needs the
 * attacker `acting`. Seeded directly via `room.handle` (mirrors `encounter-cli.integration.test.ts`'s
 * `seedAndActivate` — a throwaway in-process GM connection, not the real ws session this test's
 * interesting half drives over).
 */
function seedFixture(): void {
  const room = world.resolveEncounter(ENC);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: attackerNpc() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: defenderMech() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: bystanderNpc() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: DEF } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: DEF } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: ATK } });
  room.leave(gmId);
}

/**
 * Build the op that answers the Brace prompt — the ONE knob that flips this test from its proven
 * green path to a red witness. See the block comment directly above the test for the exact edit
 * and the exact expected failures.
 *
 *  - `"echoed"` (green, what ships): the drive's own `answer` op. `runEncounterDrive` looks the
 *    held `PromptRequest` up by `promptId` and re-submits `prompt.intent` VERBATIM (with `choices`
 *    merged in) — the intent the authority echoed back WITH `recordedDice` still attached. Zero
 *    new dice drawn (see the file header).
 *  - `"rebuilt"` (red witness, never shipped): a hand-built `request_attack` intent — same
 *    attacker/target/weapon/accuracy, `choices` set directly. This is what a naive re-
 *    implementation (or a hand-typed CLI re-run) would send instead of holding the echoed intent.
 *    No `recordedDice` ⇒ the WHOLE resolution re-runs from scratch, drawing indices 2/3 fresh.
 */
function buildAnswerOp(kind: "echoed" | "rebuilt", id: string, promptId: string): DriveOp {
  if (kind === "echoed") {
    return { op: "answer", id, promptId, optionId: "brace" };
  }
  return {
    op: "intent",
    id,
    intent: {
      type: "request_attack",
      attacker: ATK,
      target: { kind: "unit", id: DEF },
      weapon: RIFLE.id,
      accuracy: 0,
      choices: { [promptId]: "brace" },
    },
  };
}

/**
 * ── TO WITNESS THE RED (do this by hand, then revert — never commit it red) ──────────────────
 *
 * Flip `ANSWER_KIND` below from `"echoed"` to `"rebuilt"`.
 *
 * `expect(toHit!.d20).toBe(15)` is the first assertion that breaks — the resolution re-ran from
 * scratch and drew index 2 (`12`) instead of replaying the recorded index 0 (`15`). Restoring
 * THAT one line wouldn't fix the test either: `toHit!.total` comes back `12`, the damage step's
 * `final` comes back `1` (a fresh 1d6=2, Braced-halved `ceil(2/2)=1`, not `3`), and the
 * defender's authoritative HP comes back `19` (not `17`) — every number downstream of the prompt
 * is the SECOND roll's, because the rebuilt intent carries no `recordedDice` and forces a full
 * re-resolve (see the file header's dice-budget section).
 */
const ANSWER_KIND: "echoed" | "rebuilt" = "echoed";

test("a real backend drives a cross-actor Brace over runEncounterDrive, and the resolved damage matches the PRE-PROMPT dice, not a re-roll", async () => {
  seedFixture();
  const token = await gmToken();

  const events: DriveEvent[] = [];
  // Positive witness, captured the instant the `prompt` event fires — BEFORE the queued `answer`
  // op is even looked at (the drive loop processes ops strictly sequentially, so this read is
  // guaranteed to land while the resolution is still genuinely paused). Proves the halt is real,
  // not merely inferred from "a prompt event exists somewhere in the log". A property on a mutable
  // holder object (not a bare `let`) — tsc's control-flow narrowing doesn't track a closure-only
  // reassignment across the `await` below, and would otherwise narrow a bare `let` back to its
  // `null` initializer at the read site.
  const witness: { hpAtPromptTime: number | null } = { hpAtPromptTime: null };

  async function* ops(): AsyncGenerator<string> {
    yield JSON.stringify({
      op: "intent",
      id: "fire",
      intent: { type: "request_attack", attacker: ATK, target: { kind: "unit", id: DEF }, weapon: RIFLE.id, accuracy: 0 },
    } satisfies DriveOp);
    // The drive loop awaits `fire`'s own terminal event (a `prompt`) before it even looks at the
    // next queued line — see `encounter-drive.ts`'s "Serialization" doc — so this is safe to
    // queue up front rather than reacting to the collected events mid-flight.
    yield JSON.stringify(buildAnswerOp(ANSWER_KIND, "ans", `brace:${DEF}`));
  }

  await runEncounterDrive({
    url: wsUrl,
    encounterId: ENC,
    token,
    actorId: "gm",
    ops: ops(),
    emit: (e) => {
      events.push(e);
      if (e.event === "prompt") {
        witness.hpAtPromptTime = world.resolveEncounter(ENC).state.combatants[DEF]!.current.hp;
      }
    },
  });

  // ── The prompt itself: cross-actor, correctly addressed, and carrying the PRE-PROMPT dice ──
  const promptEvent = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt");
  expect(promptEvent).toBeDefined();
  expect(promptEvent!.id).toBe("fire"); // this session's OWN op, not an unsolicited copy.
  expect(promptEvent!.prompt.promptId).toBe(`brace:${DEF}`);
  expect(promptEvent!.prompt.who).toBe(DEF);
  const echoedIntent = promptEvent!.prompt.intent as { recordedDice?: number[] };
  expect(echoedIntent.recordedDice).toEqual([15, 5]); // the EXACT scripted first-resolve draw.

  // ── Positive witness: genuinely paused (not a race — captured synchronously at prompt time) ──
  expect(witness.hpAtPromptTime).toBe(20);

  // ── The resolution, after the answer round-trip ──────────────────────────────────────────
  const resolved = events.find((e): e is Extract<DriveEvent, { event: "resolved" }> => e.event === "resolved" && e.id === "ans");
  expect(resolved).toBeDefined();

  const toHit = resolved!.resolutionSteps.find((s) => s.op === "to_hit");
  expect(toHit).toBeDefined();
  expect(toHit!.d20).toBe(15);
  expect(toHit!.total).toBe(15); // bonus 0, accuracy 0 — total is the raw d20.
  expect(toHit!.result).toBe("hit"); // 15 >= evasion 8, and < 20 (not a crit).

  const damage = resolved!.resolutionSteps.find((s) => s.op === "damage");
  expect(damage).toBeDefined();
  expect(damage!.preMitigation).toBe(5); // the scripted 1d6 draw, unmodified.
  expect(damage!.resisted).toBe(true); // Braced applied Resistance.
  expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3 — golden rule II, round UP.

  // ── The authoritative state: the exact arithmetic result, not a re-rolled one ──────────────
  const finalState = world.resolveEncounter(ENC).state;
  expect(finalState.combatants[DEF]!.current.hp).toBe(17); // 20 - 3.
  expect(finalState.combatants[DEF]!.statuses.some((s) => s.name === "Braced")).toBe(true);

  // The `resolved` event's own echoed state agrees with the authoritative read above (the wire
  // and the room are the same fact, not two independently-trusted copies).
  expect(resolved!.stateMode).toBe("delta"); // delta is the default
  expect(resolved!.state?.combatants?.[DEF]?.current.hp).toBe(17);

  // ── The delta names the combatant that MOVED and omits the one that didn't ───────────────────
  //
  // Deliberately a PAIR. A bare "the bystander is absent" assertion would be a hollow negative —
  // it passes just as happily against an empty delta, a broken diff, or a `resolved` event that
  // carries no state at all. So the window is established first, by the positive half: the two
  // combatants that DID change are both named, with the real post-resolution numbers.
  const delta = resolved!.state as { combatants?: Record<string, unknown> };
  expect(Object.keys(delta.combatants ?? {}).sort()).toEqual([ATK, DEF]); // ← the window (positive).
  expect(Object.hasOwn(delta.combatants ?? {}, BYS)).toBe(false); // ← the absence, inside that window.
  // No `base` block for a combatant that took no part. `base` is ~78% of a combatant's bytes and
  // provably never moved across a measured round, but the saving is bought by the DELTA, not by a
  // `base`-shaped special case: DEF's entry right here carries its full `base`, exactly as it must,
  // since `edit_combatant_base` can legitimately move a base mid-fight.
  expect(JSON.stringify(resolved!.state)).not.toContain(`"${BYS}"`);
  expect(JSON.stringify(delta.combatants?.[DEF])).toContain('"base"');

  // The bytes, since bytes are the whole point — but stated as a DERIVED bound rather than a magic
  // fraction, because the win here is modest by construction (two of three combatants changed).
  // The bound: whatever else the delta contains, it must be smaller than the full snapshot by at
  // least the bystander it omits. A regression that quietly went back to emitting the whole board
  // fails this even though `stateMode` would still read `"delta"`.
  const deltaBytes = JSON.stringify(resolved!.state).length;
  const fullBytes = JSON.stringify(finalState).length;
  const bystanderBytes = JSON.stringify(finalState.combatants[BYS]).length;
  expect(deltaBytes).toBeLessThan(fullBytes - bystanderBytes);
});

/**
 * The REAL-backend positive witness that a dropped socket is loud and terminal.
 *
 * The transport-tier version (`cli/src/encounterDrive.test.ts`, the two `dropTarget` tests) proves
 * the contract against a fake authority that closes on cue. This one proves it against the thing
 * that actually happens on game night: a real server process, holding a real room, killed out from
 * under a real held socket mid-session.
 *
 * **It is a positive witness of the honest failure, not an assertion that "no error happened".**
 * Three things must be TRUE, in this order, and the first is the window that makes the rest mean
 * anything:
 *
 *   1. a `{"op":"state"}` read BEFORE the kill answers normally, with the real board — so the
 *      session was genuinely healthy and the refusal below is measuring the drop, not a session
 *      that never worked;
 *   2. the kill produces a `closed` event naming the cause (the regression it guards produced
 *      **zero events** — `finishInflight` returns immediately with no `inflight`, and `rejectReady`
 *      is spent);
 *   3. `state` AND `board` after the kill both REFUSE. The regression had `state` come back as an
 *      ordinary `applied` carrying the stale snapshot — indistinguishable from a live read, and the
 *      actual harm: a confidently wrong answer about the board.
 *
 * ── TO WITNESS THE RED (do this by hand, then revert — never commit it red) ─────────────────────
 *
 * Delete the `if (dropped !== null) { … }` refusal guard at the top of `processOp` in
 * `cli/src/encounter-drive.ts` — breaking the SHIPPED code, not inverting an expected constant.
 *
 * Sequencing note: the ops generator awaits between yields (the drive loop drains it eagerly into
 * an internal queue, so awaiting inside it doesn't block the loop). That is what makes the kill
 * land at an exact point — after the live read has been answered, before the post-drop reads are
 * written — with no sleeps and no polling for a duration.
 */
test("3.5: a real backend killed under a live drive session emits `closed`, and `state`/`board` after the drop REFUSE instead of answering from the stale snapshot", async () => {
  seedFixture();
  const token = await gmToken();
  const events: DriveEvent[] = [];

  /** Poll until `pred` holds; throws a labelled error rather than hanging the suite if it never does. */
  async function until(pred: () => boolean, label: string): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timed out waiting for ${label} — events: ${events.map((e) => e.event).join(",")}`);
  }

  async function* ops(): AsyncGenerator<string> {
    yield JSON.stringify({ op: "state", id: "live" } satisfies DriveOp);
    await until(() => events.some((e) => e.event === "applied" && e.id === "live"), "the pre-kill state read");
    server.stop(true); // ← the kill: force-closes the held ws along with the server.
    await until(() => events.some((e) => e.event === "closed"), "the `closed` event");
    yield JSON.stringify({ op: "state", id: "after-drop" } satisfies DriveOp);
    yield JSON.stringify({ op: "board", id: "board-after-drop" } satisfies DriveOp);
  }

  const outcome = await runEncounterDrive({ url: wsUrl, encounterId: ENC, token, actorId: "gm", ops: ops(), emit: (e) => events.push(e) });

  // ── (1) the window: the session was genuinely live, and `state` genuinely answered ───────────
  const live = events.find((e): e is Extract<DriveEvent, { event: "applied" }> => e.event === "applied" && e.id === "live");
  expect(live).toBeDefined();
  expect(live!.stateMode).toBe("full");
  expect((live!.state as { combatants: Record<string, { current: { hp: number } }> }).combatants[DEF]!.current.hp).toBe(20);

  // ── (2) the drop is LOUD: a distinct event, naming the cause ─────────────────────────────────
  const closed = events.find((e): e is Extract<DriveEvent, { event: "closed" }> => e.event === "closed");
  expect(closed).toBeDefined();
  expect(closed!.reason).toContain(wsUrl);
  expect(typeof closed!.code).toBe("number");

  // ── (3) the drop is TERMINAL: both reads refuse, and neither answers from the corpse ─────────
  for (const id of ["after-drop", "board-after-drop"]) {
    const refusal = events.find((e): e is Extract<DriveEvent, { event: "error" }> => e.event === "error" && e.id === id);
    expect(refusal).toBeDefined();
    expect(refusal!.message).toContain("session closed");
  }
  expect(events.some((e) => e.event === "applied" && e.id === "after-drop")).toBe(false);
  expect(events.some((e) => e.event === "board")).toBe(false);

  // …and the drop reaches the CALLER, which is the only path to a non-zero process exit — the
  // drive loop is `process.*`-free, so `encounter-cli.ts`'s `vDrive` maps this to `EXIT.transport`
  // (proven end to end through the real binary in `cli/scripts/encounter-drive.sh`'s final leg).
  expect(outcome.dropped).not.toBeNull();
  expect(outcome.dropped!.reason).toContain(wsUrl);
});
