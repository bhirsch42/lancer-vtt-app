/**
 * The proof neither the fake-server discriminator tests (`cli/src/encounterDrive.test.ts`) nor
 * `encounterDrive.integration.test.ts` supply: a cross-actor decision raised by a **genuinely
 * independent second connected client's own action** — never the drive session's own op —
 * reaching the held GM socket as an unsolicited `prompt` event, answerable over the SAME ops
 * stream, resolving on the SAME dice the server already rolled.
 *
 * `encounterDrive.integration.test.ts`'s Brace is fabricated by the drive session's OWN `intent`
 * op (`id: "fire"` is the drive session's op, and the resulting `prompt` event carries that SAME
 * id — it's the op's own terminal event, not an unsolicited push). That proves the echoed-intent
 * replay, not the push. This file is self-contained (its own `WorldRooms` + Hono app, NOT the
 * singleton `backend/src/index`) and shares that file's harness shape, adding a SECOND raw ws
 * connection driven independently of `runEncounterDrive`.
 *
 * ## The fixture — two players, two mechs, one GM-bound drive session
 *
 * Three slots: `gm` (the drive session, held open the whole test), `p1` (a player who owns the
 * ATTACKER and fires the real `encounter_intent` on ITS OWN raw socket — never through
 * `runEncounterDrive`), and `p2` (a player who owns the DEFENDER but never connects — its slot
 * exists purely so `sendDecisionPrompt`'s `whoSlotIds` has something real to assert, proving the
 * decider-slot computation isn't a no-op just because nobody happens to be logged in as p2).
 * Brace is mech-only (RAW), so the defender is `kind: "mech"`; the attacker is also a player mech
 * (a real player firing a real weapon, not a GM/NPC stand-in) with `controllerSlotId: "p1"`.
 *
 * `sendDecisionPrompt`'s cross-actor branch (decider `"def"` != `resolutionSource(intent)`
 * `"atk"`) routes to the decider's slot (`p2`, not connected — a routed-but-unread send, which is
 * fine and expected) PLUS every currently-connected GM slot — the drive session, which is why it
 * sees the prompt at all. **If it doesn't arrive, that premise is false and this test says so
 * loudly** rather than being contorted to pass.
 *
 * Activation sequencing: the defender activates and ends its turn FIRST (an ordinary attack is
 * hard-rejected out of turn — `economy.ts`'s `checkBudget` — and `gatherReaction` needs the
 * attacker `acting`), only then does the attacker activate.
 *
 * ## The dice budget
 *
 * `scriptedDiceSource` consumes exactly one array slot per `roll()` call regardless of face count
 * and THROWS once exhausted. One full rifle resolve draws exactly 2 dice (1 to-hit + 1 damage;
 * `accuracy: 0`/`count: 1` draw no extras). `DICE = [15, 5, 12, 2, 50, 50, 50, 50]`:
 *
 *   - Indices 0/1 (`15, 5`) are the scripted FIRST resolve (halts on Brace) — a guaranteed hit
 *     against evasion 8, non-crit; damage 5 chosen ODD so Braced's Resistance halving (`Math.ceil`,
 *     "golden rule II") is VISIBLE in the assertion: 5 → 3, not the ambiguous even case.
 *   - The GREEN answer (the drive session's own `answer` op, re-submitting the prompt map's held
 *     `PromptRequest.intent` verbatim + the merged choice) replays `recordedDice` and draws ZERO
 *     new dice — untouched past index 1.
 *   - Indices 2/3 (`12, 2`) are DELIBERATELY DIFFERENT, reserved for the RED witness below (a
 *     rebuilt intent with no `recordedDice` forces a full re-resolve, drawing them fresh) — so a
 *     red run's numbers can never coincidentally match the green ones.
 *   - Indices 4-7 are slack, generously over-scripted so a wrong path fails on a WRONG NUMBER,
 *     never on "fixture under-scripted its dice."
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
  type EncounterIntent,
  type EncounterServerMessage,
  type GameLoginResponse,
  type PromptRequest,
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

const ENC = "enc-drive-pushed";
const ATK = "atk";
const DEF = "def";
const RIFLE = {
  id: "mw_plain",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** [to-hit, damage] for the FIRST resolve (halts on Brace), then [to-hit, damage] for the RED witness's re-roll, then slack — see the file header's "dice budget" section. */
const DICE = [15, 5, 12, 2, 50, 50, 50, 50];

/** A player-owned mech attacker (`controllerSlotId: "p1"` — a REAL player fires this, not the GM/drive session). */
function attackerMech(): Combatant {
  return {
    id: ATK,
    kind: "mech",
    name: ATK,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "p1",
  };
}

/** A player-owned mech defender, owned by a DIFFERENT slot (`p2`) that never connects — Brace is mech-only (RAW). */
function defenderMech(): Combatant {
  return {
    id: DEF,
    kind: "mech",
    name: DEF,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "p2",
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
        name: "Encounter Drive Pushed Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), p1: slot("p1", "Attacker Player", "player"), p2: slot("p2", "Defender Player", "player") },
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

  // Encounter-room ws handler — hello-gated: `encounter_join` must carry a token that verifies
  // to a slot before the room is resolved.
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

/** REST-login (the real `POST /api/game/login` route) as either the GM (`hostKey`) or a player slot. */
async function login(credential: { hostKey: string } | { slotId: string }): Promise<string> {
  const res = await fetch(`${httpUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credential),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as GameLoginResponse;
  return body.token;
}

/**
 * Seed both combatants, then activate+end-turn the DEFENDER before activating the ATTACKER (see
 * the header on why that order is required). Seeded directly via `room.handle` (a throwaway
 * in-process GM connection) — not the real ws sessions this test's interesting half drives over.
 */
function seedFixture(): void {
  const room = world.resolveEncounter(ENC);
  const gmId = room.join({ send: () => {} }, "gm");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: attackerMech() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: defenderMech() } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: DEF } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: DEF } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: ATK } });
  room.leave(gmId);
}

/**
 * A minimal, independent raw ws client — NOT `runEncounterDrive`, NOT the drive session. Joins,
 * waits for `encounter_welcome`, and exposes `fire()` to send exactly one `encounter_intent`. This
 * is the SECOND connected client: its socket, its token, its own `encounter_intent` — the thing
 * that makes the Brace prompt genuinely cross-actor rather than fabricated by the drive session's
 * own op (see the file header).
 */
async function connectPlayer(token: string): Promise<{ ws: WebSocket; close: () => void }> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => ws.send(encode({ type: "encounter_join", encounterId: ENC, token }));
    ws.onmessage = (evt) => {
      const msg = decode<EncounterServerMessage>(String(evt.data));
      if (msg.type === "encounter_welcome") resolve();
      else if (msg.type === "encounter_reject") reject(new Error(`player join rejected: ${msg.reason}`));
    };
    ws.onerror = () => reject(new Error(`player websocket error connecting to ${wsUrl}`));
  });
  return { ws, close: () => ws.close() };
}

/** Poll a predicate against the AUTHORITATIVE room until true (or time out) — the ws round trip is async. */
async function waitFor(pred: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * A connected DECIDER client — like {@link connectPlayer}, but also captures the
 * `encounter_prompt` frame it receives on ITS OWN socket (`promptSeen`), so a test can answer
 * using what the DECIDER itself observed on the wire rather than reusing the drive session's
 * copy of the same broadcast. This is what makes "the decider's owner answers the prompt itself"
 * genuine rather than a relabeling of {@link connectPlayer}.
 */
async function connectDecider(token: string): Promise<{ ws: WebSocket; close: () => void; promptSeen: Promise<PromptRequest> }> {
  let resolvePrompt: (p: PromptRequest) => void = () => {};
  const promptSeen = new Promise<PromptRequest>((resolve) => {
    resolvePrompt = resolve;
  });
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => ws.send(encode({ type: "encounter_join", encounterId: ENC, token }));
    ws.onmessage = (evt) => {
      const msg = decode<EncounterServerMessage>(String(evt.data));
      if (msg.type === "encounter_welcome") resolve();
      else if (msg.type === "encounter_reject") reject(new Error(`decider join rejected: ${msg.reason}`));
      else if (msg.type === "encounter_prompt") resolvePrompt(msg.prompt);
    };
    ws.onerror = () => reject(new Error(`decider websocket error connecting to ${wsUrl}`));
  });
  return { ws, close: () => ws.close(), promptSeen };
}

/**
 * ── TO WITNESS THE RED (do this by hand, then revert — never commit it red) ──────────────────
 *
 * Change the single line below:
 *
 *     const ANSWER_KIND: "echoed" | "rebuilt" = "echoed";
 *   →  const ANSWER_KIND: "echoed" | "rebuilt" = "rebuilt";
 *
 * `expect(toHit!.d20).toBe(15)` is the first assertion the rebuilt path breaks (`Expected: 15`,
 * `Received: 12`). The rebuilt intent carries no `recordedDice`, so the resolution re-runs from
 * scratch and draws index 2 (`12`) instead of replaying the recorded index 0 (`15`) — and every
 * assertion downstream of the prompt (the to-hit total, the damage `preMitigation`/`final`, the
 * defender's authoritative HP) comes back as the SECOND roll's numbers, not the recorded one.
 */
const ANSWER_KIND: "echoed" | "rebuilt" = "echoed";

/** Build the op the DRIVE SESSION sends to answer the pushed Brace prompt — see the red-witness block above. */
function buildAnswerOp(kind: "echoed" | "rebuilt", promptId: string): DriveOp {
  if (kind === "echoed") {
    return { op: "answer", id: "ans", promptId, optionId: "brace" };
  }
  return {
    op: "intent",
    id: "ans",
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

test("a SECOND connected client's own attack raises a cross-actor Brace that reaches the drive session as an unsolicited push, answerable over its ops stream on the SAME dice", async () => {
  seedFixture();

  const gmToken = await login({ hostKey: "gm" });
  const p1Token = await login({ slotId: "p1" });

  const events: DriveEvent[] = [];
  // Positive witness, captured the instant the pushed `prompt` event fires — BEFORE the queued
  // `answer` op is even built (see below: the generator doesn't build it until this resolves).
  // A property on a mutable holder, not a bare `let`, for the same tsc-narrowing reason
  // `encounterDrive.integration.test.ts` documents.
  const witness: { hpAtPromptTime: number | null } = { hpAtPromptTime: null };

  let resolveReady: () => void = () => {};
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let resolvePrompt: (p: DriveEvent & { event: "prompt" }) => void = () => {};
  const promptPromise = new Promise<DriveEvent & { event: "prompt" }>((resolve) => {
    resolvePrompt = resolve;
  });

  // The drive session's OWN ops stream carries exactly ONE line: the answer, and only once the
  // pushed prompt has actually arrived (never built or sent up front — there is nothing of the
  // drive session's own to fire here, unlike `encounterDrive.integration.test.ts`'s "fire" op).
  async function* ops(): AsyncGenerator<string> {
    const prompt = await promptPromise;
    yield JSON.stringify(buildAnswerOp(ANSWER_KIND, prompt.prompt.promptId));
  }

  const drivePromise = runEncounterDrive({
    url: wsUrl,
    encounterId: ENC,
    token: gmToken,
    actorId: "gm",
    ops: ops(),
    emit: (e) => {
      events.push(e);
      if (e.event === "ready") resolveReady();
      if (e.event === "prompt") {
        witness.hpAtPromptTime = world.resolveEncounter(ENC).state.combatants[DEF]!.current.hp;
        resolvePrompt(e);
      }
    },
  });

  // Don't fire the player's attack until the drive session's own socket has actually joined the
  // room — `sendDecisionPrompt`'s GM-slot fan-out reads `this.sockets.keys()` at the moment it
  // fires, so a not-yet-connected GM would simply miss the push (a false negative, not a proof).
  await readyPromise;

  const player = await connectPlayer(p1Token);
  try {
    // ── THE SECOND, GENUINELY INDEPENDENT CLIENT'S OWN ACTION ──────────────────────────────
    // This is a real `encounter_intent` sent on the PLAYER's own socket (`player.ws`), never
    // touching `runEncounterDrive`/the drive session's ops stream. `resolutionAttribution`
    // attributes it to `id` (the player's bound slot, "p1" — no reaction-answer redirect fires
    // for a fresh attack), and the ownership gate (`canResolveIntent`) passes because "p1"
    // controls the attacker it named. Nothing here is the drive session's op.
    player.ws.send(
      encode({
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: ATK, target: { kind: "unit", id: DEF }, weapon: RIFLE.id, accuracy: 0 },
      } satisfies EncounterClientMessage),
    );

    await drivePromise;
  } finally {
    player.close();
  }

  // ── The pushed prompt: no `id` (nothing of the drive session's own was in flight), correctly
  // ── addressed, and carrying the PRE-PROMPT dice — the premise of the whole test.
  const promptEvent = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt");
  if (!promptEvent) {
    throw new Error(
      "2.1's load-bearing premise did NOT hold: the drive session never received the cross-actor prompt raised by the second client's own action. " +
        "sendDecisionPrompt's GM fan-out did not reach this held socket — STOP, this is a dissolved premise, not a test to force green.",
    );
  }
  expect(promptEvent.id).toBeUndefined(); // unsolicited — the drive session sent no op of its own.
  expect(promptEvent.prompt.promptId).toBe(`brace:${DEF}`);
  expect(promptEvent.prompt.who).toBe(DEF);
  expect(promptEvent.prompt.whoSlotIds).toEqual(["p2"]); // the decider's REAL controlling slot, even though p2 never connected.
  const echoedIntent = promptEvent.prompt.intent as { recordedDice?: number[] };
  expect(echoedIntent.recordedDice).toEqual([15, 5]); // the EXACT scripted first-resolve draw.

  // ── Positive witness: genuinely paused (not a race — captured synchronously at prompt time) ──
  expect(witness.hpAtPromptTime).toBe(20);

  // ── The resolution, after the drive session answers over ITS OWN ops stream ────────────────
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
  // and the room are the same fact, not two independently-trusted copies). That payload is a
  // DELTA by default, and the defender is exactly the combatant it must name — its HP and its
  // `Braced` status both moved on this resolution.
  expect(resolved!.stateMode).toBe("delta");
  expect(resolved!.state?.combatants?.[DEF]?.current.hp).toBe(17);
});

/**
 * ── TO WITNESS THE RED for `classifyDecider` (do this by hand, then revert — never commit it
 * red) ────────────────────────────────────────────────────────────────────────────────────────
 *
 * Stub `classifyDecider` in `cli/src/encounter-drive.ts` to claim every decision as our own —
 * the exact defect this test exists to make impossible to miss silently, a drive session that
 * thinks it's clear to answer for a player:
 *
 *     function classifyDecider(_prompt: PromptRequest, _ourSlotId: string | null): PromptDecider {
 *       return "self";
 *     }
 *
 * `expect(promptEvent.decider).toBe("other")` below is the assertion this collapses
 * (`Expected: "other"`, `Received: "self"`).
 */
test("a human decider's OWN answer resolves a cross-actor Brace, and the drive session — never fed an op — never answers it itself", async () => {
  seedFixture();

  const gmToken = await login({ hostKey: "gm" });
  const p1Token = await login({ slotId: "p1" });
  const p2Token = await login({ slotId: "p2" });

  const events: DriveEvent[] = [];

  let resolveReady: () => void = () => {};
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  // The drive session's OWN ops stream yields NOTHING AT ALL, for the whole test — no `answer`,
  // no `intent`, nothing. It doesn't even END until `releaseOps()` fires in the `finally` below,
  // well after every assertion runs; an ended iterable would close the held socket early, and
  // this test needs it held open exactly the way a real GM's drive session would be. The gate is
  // never used to feed an op — only to let `runEncounterDrive` wind down cleanly at the very end.
  let releaseOps: () => void = () => {};
  const opsGate = new Promise<void>((resolve) => {
    releaseOps = resolve;
  });
  async function* ops(): AsyncGenerator<string> {
    await opsGate; // blocks for the whole test — zero lines ever yielded.
  }

  const drivePromise = runEncounterDrive({
    url: wsUrl,
    encounterId: ENC,
    token: gmToken,
    actorId: "gm",
    ops: ops(),
    emit: (e) => {
      events.push(e);
      if (e.event === "ready") resolveReady();
    },
  });

  // Same reasoning as the sibling test above: don't fire until the drive session's socket has
  // actually joined, or `sendDecisionPrompt`'s GM-slot fan-out simply misses it.
  await readyPromise;

  const attacker = await connectPlayer(p1Token);
  // The DECIDER'S OWN socket — genuinely connected, not a stand-in slot that never joins (unlike
  // p2 in the sibling test above). This is the case 2.2 exists to make legible: a human actually
  // at their browser, not merely a slot that could theoretically own the decision.
  const decider = await connectDecider(p2Token);
  try {
    // ── THE ATTACKER'S OWN ACTION, on ITS OWN socket — never touching the drive session ────────
    attacker.ws.send(
      encode({
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: ATK, target: { kind: "unit", id: DEF }, weapon: RIFLE.id, accuracy: 0 },
      } satisfies EncounterClientMessage),
    );

    // ── THE DECIDER'S OWN ANSWER, built from what IT observed on ITS OWN socket (never the
    // drive session's copy of the same broadcast) — merging `choices` itself, the way
    // `remoteEncounterController.ts` does for a real browser. Proves the wait path doesn't just
    // work by accident because nobody but the GM could have answered.
    const promptSeenByDecider = await decider.promptSeen;
    const echoedIntent = promptSeenByDecider.intent as Extract<EncounterIntent, { type: "request_attack" }>;
    const merged: EncounterIntent = {
      ...echoedIntent,
      choices: { ...(echoedIntent.choices ?? {}), [promptSeenByDecider.promptId]: "brace" },
    };
    decider.ws.send(encode({ type: "encounter_intent", intent: merged } satisfies EncounterClientMessage));

    // ── Establish the window BEFORE asserting any negative (or the absence below measures
    // nothing): poll the AUTHORITATIVE room — not a fixed sleep, not the drive session's
    // own emitted events (there's nothing to poll there; an unsolicited `encounter_change` with
    // no op in flight is folded into `heldState` silently and emits nothing, by design — see the
    // file header) — for the resolved Braced HP. Nothing else in this test can move the
    // defender's HP, so once this is true the round trip is structurally complete, and the SAME
    // `encounter_change` broadcast that produced it was sent to every socket in the room,
    // including the drive session's, at the same server-side fan-out. Only past this point does
    // "the drive session emitted nothing" mean the wait path held, rather than "nothing had time
    // to happen yet."
    await waitFor(
      () => world.resolveEncounter(ENC).state.combatants[DEF]!.current.hp === 17,
      "defender HP settling to 17 (20 - ceil(5/2), Braced) after the DECIDER's own answer",
    );
  } finally {
    attacker.close();
    decider.close();
    releaseOps();
    await drivePromise;
  }

  // ── The prompt reached the drive session and is classified correctly: someone ELSE's decision.
  const promptEvent = events.find((e): e is Extract<DriveEvent, { event: "prompt" }> => e.event === "prompt");
  if (!promptEvent) {
    throw new Error(
      "the drive session never received the pushed prompt at all — a dissolved premise, not a test to force green.",
    );
  }
  expect(promptEvent.id).toBeUndefined(); // unsolicited — nothing of the drive session's own was in flight.
  expect(promptEvent.prompt.whoSlotIds).toEqual(["p2"]); // the decider's REAL controlling slot — this time genuinely connected.
  expect(promptEvent.decider).toBe("other"); // ── the load-bearing assertion: a human owns this, we're only the backstop.

  // ── The resolution is genuinely the DECIDER's, on the exact recorded dice (never re-rolled) ──
  const finalState = world.resolveEncounter(ENC).state;
  expect(finalState.combatants[DEF]!.current.hp).toBe(17); // 20 - ceil(5/2) = 17.
  expect(finalState.combatants[DEF]!.statuses.some((s) => s.name === "Braced")).toBe(true);

  // ── The wait path genuinely worked: the drive session's OWN op-terminal channel never fired a
  // `resolved`/`applied`/`rejected` event, because it never had an op in flight to terminate —
  // structurally, not just observationally, since its ops stream never yielded a single line.
  expect(events.some((e) => e.event === "resolved" || e.event === "applied" || e.event === "rejected")).toBe(false);
});
