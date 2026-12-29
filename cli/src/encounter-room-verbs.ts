import { type EncounterEnvironment, type EncounterGround, ENCOUNTER_ENVIRONMENTS, ENCOUNTER_GROUNDS, encounterGround, isEncounterEnvironment, isEncounterGround } from "@lancer-vtt/domain";
import { errorMessage, err, ok  } from "@lancer-vtt/shared";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { resizeGrid, setEnvironment, setGround } from "./encounter-commands";
import { renderEncounter } from "./encounter-view";
import { runEncounterDrive } from "./encounter-drive";
import { createInterface } from "node:readline";
import { WsGameDriver } from "./game-driver";
import { GameSessionError } from "./game-session";
import { resolveServerUrl } from "./roster-session";
import { CredentialUsageError, resolveCredential } from "./wsRoundTrip";
import { EXIT, type Reporter } from "./report";
import { need, needInt } from "./argHelpers";
import { type EncCtx, drive } from "./encounter-verb-context";

/**
 * `delete-room --encounter <id>` — an **encounter-lifecycle** delete, not a gameplay
 * command inside the room itself. A room's own per-room command history dies with the
 * room, so it can't host the undo of its own deletion; this rides the durable **Game**
 * command bus instead, which is what lets `lvtt game undo` restore a deleted room
 * losslessly (state + forward log, byte-identical).
 *
 * That is also why this verb **never opens `/ws/encounter`**: it authenticates as the GM
 * and drives the delete entirely over `/ws/game`, so `runEncounter` intercepts it ahead of
 * the normal per-room ws dispatch.
 */
export const vDeleteRoom = async (
  parsed: ParsedArgs,
  r: Reporter,
  env: Record<string, string | undefined>,
): Promise<number> => {
  const encounterId = need({ r, parsed, key: "encounter", verb: "delete-room" });
  if (encounterId === null) return EXIT.usage;
  const flagServer = optionValue(parsed, "server") ?? optionValue(parsed, "url");
  const serverUrl = resolveServerUrl(flagServer, env);
  try {
    // A malformed --as/--host-key combination never opens a connection — a usage
    // error, not a transport failure. `WsGameDriver`/`runGameOnce` refuse a
    // resolved non-GM credential by name (delete-room rides the GM-only Game
    // command bus) before anything is sent.
    const credential = resolveCredential(parsed, env);
    const game = await WsGameDriver.connect({ serverUrl, credential });
    const result = await game.deleteRoom(encounterId);
    if (!result.ok) return r.fail(`delete-room: ${result.error}`, EXIT.failed);
    r.out(
      () => console.log(`deleted encounter room ${encounterId} (undo with: lvtt game undo)`),
      { ok: true, encounterId, undoState: game.undoState() },
    );
    return EXIT.ok;
  } catch (err) {
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    // Auth / transport failure over `/ws/game` (bad credential, non-GM role, no GM
    // slot, unreachable server) — exit 3, mirroring every other GM-authenticated
    // verb in this file.
    if (err instanceof GameSessionError) return r.fail(err.message, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
};

/** `resize-grid --width <n> --height <n>` — set the 2d-square grid's extent (reducer is the wall). */
export const vResizeGrid = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const width = needInt({ r: ctx.r, parsed, key: "width", verb: "resize-grid" });
  if (width === null) return EXIT.usage;
  const height = needInt({ r: ctx.r, parsed, key: "height", verb: "resize-grid" });
  if (height === null) return EXIT.usage;
  return drive(
    ctx,
    (actorId) => resizeGrid(actorId, width, height),
    (res) => ctx.r.out(() => console.log(`grid → ${width}×${height}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `environment --set <zero_g|underwater> | --clear` — set or clear the encounter's
 * environment/hazard tag (GM-only). The `scene_environment` effects-DSL predicate is the
 * consumer — see {@link SetEnvironmentCommand}'s own doc comment for why the command exists.
 */
export const vEnvironment = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const setFlag = optionValue(parsed, "set");
  const clearFlag = hasFlag(parsed, "clear");
  const setGiven = setFlag !== undefined;
  if (setGiven === clearFlag) {
    return ctx.r.fail(
      `environment: needs exactly one of --set <${ENCOUNTER_ENVIRONMENTS.map((e) => e.value).join("|")}> or --clear`,
      EXIT.usage,
    );
  }
  let environment: EncounterEnvironment | null = null;
  if (setFlag !== undefined) {
    if (!isEncounterEnvironment(setFlag)) {
      return ctx.r.fail(
        `environment: unknown environment "${setFlag}" (known: ${ENCOUNTER_ENVIRONMENTS.map((e) => e.value).join(", ")})`,
        EXIT.usage,
      );
    }
    environment = setFlag;
  }
  return drive(
    ctx,
    (actorId) => setEnvironment(actorId, environment),
    (res) => ctx.r.out(() => console.log(`environment → ${environment ?? "none"}\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );
};

/**
 * `ground set <forest-floor|dust|deck>` / `ground clear` — set the encounter's map ground, or clear
 * it back to forest floor (GM-only; `terrain-tile-art` ruling 8). Art only: the terrain layer paints
 * it under every untiled cell.
 */
export const vGround = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const [sub, id] = parsed.positionals.slice(2);
  const known = ENCOUNTER_GROUNDS.map((g) => g.value).join("|");
  let ground: EncounterGround | null;
  if (sub === "clear" && id === undefined) ground = null;
  else if (sub === "set" && id !== undefined) {
    if (!isEncounterGround(id)) return ctx.r.fail(`ground: unknown ground "${id}" (known: ${known})`, EXIT.usage);
    ground = id;
  } else return ctx.r.fail(`ground: usage: ground set <${known}> | ground clear`, EXIT.usage);
  return drive(
    ctx,
    (actorId) => setGround(actorId, ground),
    (res) => ctx.r.out(() => console.log(`ground → ${encounterGround(res.state)}`), { ok: true, state: res.state, undoState: res.undoState }),
  );
};

export const vUndo = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(
    ctx,
    () => ({ type: "undo" }),
    (res) => ctx.r.out(() => console.log(`undo issued.\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );

export const vRedo = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(
    ctx,
    () => ({ type: "redo" }),
    (res) => ctx.r.out(() => console.log(`redo issued.\n${renderEncounter(res.state)}`), {
      ok: true,
      state: res.state,
      undoState: res.undoState,
    }),
  );

/**
 * `decisions` (GM) — list every decision the room is waiting on: the cross-actor prompts
 * (Brace, Overwatch, System Trauma, …) the server raised and nobody has answered. The recovery view
 * for a resolution parked on a decider whose client dropped; answer one with `force-answer`.
 */
export const vDecisions = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> =>
  drive(
    ctx,
    () => ({ type: "list_decisions" }),
    (res) => {
      const decisions = res.decisions ?? [];
      const lines = decisions.map((p) => {
        const who = res.state.combatants[p.who]?.name ?? p.who;
        const opts = p.answerKind === "direction" ? "(direction — answer on the map)" : p.options.map((o) => o.id).join(" | ");
        return `  ${p.promptId}  ${who} · ${p.title ?? p.prompt}  [${opts}]`;
      });
      ctx.r.out(
        () => console.log(decisions.length === 0 ? "no outstanding decisions" : `outstanding decisions:\n${lines.join("\n")}`),
        { ok: true, decisions },
      );
    },
  );

/**
 * `force-answer --prompt <promptId> [--option <id>]` (GM) — answer an outstanding decision on its
 * absent decider's behalf. The server supplies the parked intent; the answer defaults to the
 * prompt's `decline` option. The resolution is one ordinary undoable command.
 */
export const vForceAnswer = async (parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const promptId = need({ r: ctx.r, parsed, key: "prompt", verb: "force-answer" });
  if (promptId === null) return EXIT.usage;
  const optionId = optionValue(parsed, "option");
  return drive(
    ctx,
    () => ({ type: "force_decision", promptId, ...(optionId !== undefined ? { optionId } : {}) }),
    (res) => {
      const next = res.prompt;
      if (next) {
        return ctx.r.out(
          () => console.log(`force-answer ${promptId}: answered; the resolution now waits on "${next.promptId}" (see: decisions)`),
          { ok: false, needsDecision: next, promptId },
        );
      }
      ctx.r.out(() => console.log(`force-answer ${promptId}: ${optionId ?? "decline"}\n${renderEncounter(res.state)}`), {
        ok: true,
        promptId,
        state: res.state,
        undoState: res.undoState,
      });
    },
  );
};

/**
 * `drive` — hold one `/ws/encounter` socket open for the whole fight instead of the usual
 * one-shot connect/command/exit: reads NDJSON ops from stdin, writes NDJSON events to stdout, one
 * line each way, flushed per event. All the substance (the held socket, the settle discipline,
 * the prompt map + `answer` merge) lives in `encounter-drive.ts`'s `runEncounterDrive`, which
 * deliberately never touches `process.*` itself — this is the ONLY place that wiring happens, so
 * `runEncounterDrive` stays drivable in-process by a test. `encounter-drive.ts`'s header carries
 * the design: why a held socket, the settle discipline, the delta rendering.
 *
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE DRIVE RECIPE — how an agent actually runs a fight through this verb
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## 0. THE TRAP, FIRST: DO NOT PIPE A PRE-WRITTEN OP SCRIPT INTO THIS VERB
 *
 * The obvious shape —
 *
 *     printf '%s\n' '{"op":"intent",…}' '{"op":"answer","promptId":"brace:def",…}' | lvtt encounter drive …
 *
 * — is what `cli/scripts/encounter-drive.sh` does, and it works there for exactly one reason: that
 * script pins `LVTT_DICE`, so it KNOWS the attack hits and KNOWS a Brace will be offered. **With
 * real dice you do not know that, and the script is wrong roughly half the time** — on a measured
 * 10-combatant round, 4 of 10 attacks missed, raised no Brace at all, and every pre-queued
 * `answer` came back as an error:
 *
 *     EVENT: resolved fire  {"op":"to_hit",…,"d20":1,…,"result":"miss"}
 *     EVENT: error    ans   answer: unknown promptId "brace:def"
 *
 * The attack terminated as `resolved`, not `prompt` — so there was nothing to answer, and the
 * pre-queued answer was garbage. **An agent MUST write one op, READ its terminal event, branch on
 * `event`, and only then decide what to write next.** A prompt is a fact you discover, never one
 * you predict.
 *
 * ## 1. OPEN THE SESSION — a FIFO for stdin, a file for stdout, and three footguns
 *
 * The session must outlive each op, so stdin cannot be a pipe from a finished `printf`. A FIFO is
 * the shape that works from a shell:
 *
 *     OUT=$(mktemp); FIFO=$(mktemp -u); mkfifo "$FIFO"
 *     exec 3<>"$FIFO"                                        # (a) — read-write, NOT 3>
 *     lvtt encounter drive --encounter "$ENC" < "$FIFO" > "$OUT" 2>&1 3>&- &   # (b) — close fd 3 in the child
 *     DRIVE=$!
 *     send() { printf '%s\n' "$1" >&3; }
 *
 *   - **(a) `exec 3>"$FIFO"` DEADLOCKS.** Opening a FIFO write-only blocks until a reader attaches,
 *     and the reader is the very next line you have not run yet. Read-write (`3<>`) returns
 *     immediately and is required.
 *   - **(b) Every child you background INHERITS fd 3**, so it is a second writer on the FIFO and
 *     the parent's later `exec 3>&-` closes only one of the two. Put `3>&-` in the child's
 *     redirection list.
 *   - **(c) CLOSING THE FIFO DOES NOT STOP THE SESSION — you MUST send `{"op":"close"}`.** A
 *     `node:readline` async iterator over a FIFO stdin never observes EOF when the last writer
 *     closes. **This is runtime behaviour, not a design choice here, and not a Bun-only quirk** —
 *     Bun and Node hang identically, and a raw `process.stdin` `"end"` listener never fires
 *     either. It is specific to FIFOs: the same reader over an ordinary pipe or a regular file
 *     reaches EOF and exits normally, and `cat` on the very same FIFO exits fine. The runtime
 *     holds fd 0 read-only, so it is not keeping a writer of its own alive; it simply never
 *     surfaces the zero-length read as `end`. **Switching runtimes is not a fix. End every
 *     session with `{"op":"close"}`.**
 *
 * Then block until the session has joined — every assertion after this is meaningless before it:
 *
 *     until grep -q '"event":"ready"' "$OUT"; do sleep 0.1; done
 *
 * ## 2. THE READ LOOP — one op, one terminal event, then branch
 *
 * Give every op an `"id"`; it is echoed on that op's terminal event and is the only correlation the
 * stream carries. Write the op, poll `$OUT` for a line containing that id, parse it, branch on
 * `event`. Exactly one terminal event per op, always:
 *
 *   - `applied`   — a command/undo/redo/state/close landed. Carries `events` + `undoState`.
 *   - `resolved`  — an intent (or an `answer` re-submitting one) resolved. Carries
 *                   `resolutionSteps`; **read the numbers here**.
 *   - `prompt`    — resolution HALTED on a decision. Not an error. Read `prompt.promptId` and
 *                   `prompt.options[].id` off the event (never guess an option id), and
 *                   `decider` (`"self"|"other"|"unowned"`) before deciding whether to answer at
 *                   all: `"other"` means a human player owns it and you are only the GM backstop.
 *   - `halted`    — a `request_move` parked on a reaction someone ELSE decides (the GM or another
 *                   player got the prompt; you did not). Carries `combatantId`; nothing moved. Wait
 *                   for `paused` with `combatantId: null`, then read state.
 *   - `rejected`  — the authority refused it. `reason` + `category`. The op is spent.
 *   - `error`     — the session refused it locally (bad envelope, unknown promptId, post-drop).
 *   - `board`     — the answer to `{"op":"board"}`.
 *
 * Three events arrive with **no `id`** and are never any op's terminal event, so a loop that keys
 * on ids must not be confused by them: `ready` (once, at the top), `paused` (table-wide "who is
 * halted", `combatantId: null` clears it — the server emits it for a move-checkpoint halt, and you
 * will see it BEFORE the terminal `prompt` for that same halt), and `closed` (§5).
 *
 * An unsolicited `prompt` with no `id` is a **cross-actor decision raised by someone else's
 * action** — this GM-bound socket is copied on every decision at the table. It is real work, not
 * noise; answer it with an ordinary `answer` op.
 *
 * ## 3. THE OP VOCABULARY — eight shapes, and nothing else documents them
 *
 * Ops are RAW WIRE SHAPES passed straight through, not a second argv-shaped grammar (a deliberate
 * ruling — see `encounter-drive.ts`'s {@link DriveOp} doc). So the *type* is the schema:
 *
 *     {"op":"intent",  "id":"…", "intent":  <EncounterIntent>}     shared/src/index.ts
 *     {"op":"command", "id":"…", "command": <EncounterCommand>}    packages/domain/src/encounter/commands.ts
 *     {"op":"answer",  "id":"…", "promptId":"…", "optionId":"…"}   optionId for "options" / "combatant" (a combatant id)…
 *     {"op":"answer",  "id":"…", "promptId":"…", "toward":{"x":…,"y":…}}   …toward for "direction"
 *     {"op":"undo",    "id":"…"}
 *     {"op":"redo",    "id":"…"}
 *     {"op":"state",   "id":"…"}      always a FULL snapshot; resets the delta baseline
 *     {"op":"board",   "id":"…"}      the rendered digest; carries no state payload at all
 *     {"op":"close",   "id":"…"}      the only clean shutdown (see §1(c))
 *
 * `id` is optional everywhere but you always want it. Every op EXCEPT `state` and `board` also
 * takes `"state": "full" | "delta" | "none"` on the envelope, overriding the `"delta"` default for
 * that op's terminal event. A typo in that field is a loud `error`, never a silent fallback.
 *
 * **How a guess fails — this is why you read the types.** `end_turn` looks like it needs no
 * argument, so the shape a reader would guess is `{"op":"command","command":{"type":"end_turn"}}`,
 * which comes back:
 *
 *     {"event":"rejected","id":"guess","reason":"unknown combatant undefined","category":"illegal"}
 *
 * That names neither the op nor the missing field — it is the reducer reporting a lookup of
 * `undefined`. The real shape is `{"type":"end_turn","combatantId":"atk"}`, and it then comes back
 * `applied`. Same for `activate_unit`. **When a command is rejected for something that reads like
 * a missing id, go read the command's type definition; do not retry variations.**
 *
 * ## 4. WHAT TO READ BETWEEN OPS — `board`, not `state`
 *
 * A terminal event's `state` is a **shallow delta by default** (`stateMode: "full"|"delta"|"none"`
 * says which) — it tells you what MOVED, not what the board LOOKS LIKE. For the picture, ask for
 * the digest:
 *
 *   - **`{"op":"board"}` is the between-ops glance.** `renderEncounter`'s rendered block as one
 *     string — ids, names, HP/heat/structure/stress, statuses, position, the round/activation
 *     header. Costs no wire round-trip, carries no state payload, and **does not touch the delta
 *     baseline**, so it is free of consequences and safe to call constantly. On a 2-combatant
 *     encounter it measured ~390 B against ~4 KB for the full-snapshot line.
 *   - **`{"op":"state"}` only when you genuinely need the typed snapshot** — parsing rather than
 *     reading, or re-syncing a consumer that applies deltas. It always answers `stateMode:"full"`
 *     and **RESETS the delta baseline**, which is exactly what makes it a reliable re-sync, and
 *     also what makes it the expensive habit: at 10 combatants a full snapshot is ~19–26 KB, and
 *     asking for one per op is how a session's stream ends up almost entirely snapshots.
 *
 * `board` is the glance; `state` is the source.
 *
 * ## 5. WHAT A DEAD SESSION LOOKS LIKE — and that recovery is a restart
 *
 * If the socket drops (the server restarts, the network dies) the session says so and then stops
 * being useful, deliberately:
 *
 *   1. a **`closed`** event naming the cause and the ws close code — e.g.
 *      `connection to ws://…/ws/encounter closed unexpectedly (code 1006): Connection ended`;
 *   2. **every following op is refused** with an `error` — `state` and `board` included, precisely
 *      because those two would otherwise answer confidently from the stale snapshot;
 *   3. the process **exits 3** (`EXIT.transport`).
 *
 * **A read loop MUST branch on `event === "closed"` and stop driving.** There is no reconnect, and
 * there deliberately never will be one at this layer: a decision pending at the drop is gone, so a
 * reconnected session could not resume what it was holding. **Recovery is re-running `lvtt
 * encounter drive`, not waiting.** And do not read the exit code as the signal — you learn the
 * session died from the `closed` event on stdout, long before the process ends.
 */
export const vDrive = async (_parsed: ParsedArgs, ctx: EncCtx): Promise<number> => {
  const stdinLines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const outcome = await runEncounterDrive({
    url: ctx.url,
    encounterId: ctx.encounterId,
    token: ctx.token,
    actorId: ctx.actorId,
    ops: stdinLines,
    emit: (event) => process.stdout.write(`${JSON.stringify(event)}\n`),
  });
  stdinLines.close();
  // A session whose socket dropped mid-fight must not exit 0: a backgrounded drive process is
  // exactly where a green exit code gets believed without anyone reading the stream. The drop was
  // already reported on stdout as a `closed` event; this is the process-level half, and it lives
  // here rather than in `runEncounterDrive`, which stays `process.*`-free so a test can drive it
  // in-process. `EXIT.transport`, not `EXIT.failed` — nothing was rejected, the connection died.
  if (outcome.dropped !== null) return ctx.r.fail(outcome.dropped.reason, EXIT.transport);
  return EXIT.ok;
};
