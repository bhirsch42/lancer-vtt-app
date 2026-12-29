/**
 * `lvtt` — the Lancer VTT command-line client and the first driver of every
 * operation (CLI-first). It constructs Commands from `@lancer-vtt/shared`,
 * submits them to a running game over the websocket, and reports the
 * authoritative result. The server owns the truth; this is a thin intent driver.
 *
 * Agent ergonomics:
 *  - `--json` gives a stable, scriptable output shape on stdout (errors as JSON
 *    on stderr) so a coding agent can parse results deterministically.
 *  - exit codes are stable: 0 ok, 1 operation failed, 2 usage error, 3 transport,
 *    4 needs a decision (halted on an unanswered prompt, having applied nothing).
 *  - `--help` / `<cmd> --help` is a readable help surface.
 */
import type { Command } from "@lancer-vtt/shared";
import { hasFlag, optionValue, optionValues, parseArgs, type ParsedArgs } from "./args";
import { setNameForTargets } from "./commands";
import {
  CHAT_HELP,
  CODEX_HELP,
  COMMAND_HELP,
  DIRECTIVE_HELP,
  ENCOUNTER_HELP,
  GAME_HELP,
  OVERLAY_HELP,
  ROSTER_HELP,
  TOP_HELP,
} from "./help";
import { runEncounter } from "./encounter-cli";
import { runOverlay } from "./overlay-cli";
import { runPack, PACK_HELP } from "./pack-cli";
import { runGame } from "./game-cli";
import { runCodex } from "./codex-cli";
import { runChat } from "./chat-cli";
import { runErrors, ERRORS_HELP } from "./errors-cli";
import { runWorld, WORLD_HELP } from "./world-cli";
import { runDirective } from "./directive-cli";
import { runRoster } from "./roster-cli";
import { resolve as resolveSelector, specFromFlags, SelectorError } from "./selectors";
import { resolveUrl, runOnce, SessionError } from "./session";
import { EXIT, makeReporter, type Reporter } from "./report";
import { resolveTimeoutMs, setRoundTripTimeoutMs } from "./wsRoundTrip";
import { errorMessage } from "@lancer-vtt/shared";

/** A command handler returns the exit code; it does its own output. */
type Handler = (parsed: ParsedArgs, ctx: Ctx) => Promise<number>;

type Ctx = {
  json: boolean;
  url: string;
  /** The shared reporter bound to (`json`, "") — the top-level presence family. */
  r: Reporter;
}

function out(ctx: Ctx, human: () => void, json: unknown): void {
  ctx.r.out(human, json);
}

type FailArgs = {
  ctx: Ctx;
  message: string;
  code: number;
  extra?: Record<string, unknown>;
};

function fail(args: FailArgs): number {
  const { ctx, message, code, extra = {} } = args;
  return ctx.r.fail(message, code, extra);
}

// ── Handlers ─────────────────────────────────────────────────────────────────

const cmdLs: Handler = async (_parsed, ctx) => {
  const res = await runOnce(ctx.url, null);
  out(
    ctx,
    () => {
      console.log(`participants (${res.participants.length}):`);
      for (const p of res.participants) {
        const mark = p.id === res.you.id ? " (you)" : "";
        console.log(`  ${p.id}\t${p.name}${mark}`);
      }
    },
    { ok: true, you: res.you.id, participants: res.participants },
  );
  return EXIT.ok;
};

const cmdStatus: Handler = async (_parsed, ctx) => {
  const res = await runOnce(ctx.url, null);
  const u = res.undoState;
  out(
    ctx,
    () => {
      console.log(`participants: ${res.participants.length}`);
      console.log(`can undo: ${u.canUndo}${u.undoLabel ? ` (${u.undoLabel})` : ""}`);
      console.log(`can redo: ${u.canRedo}${u.redoLabel ? ` (${u.redoLabel})` : ""}`);
    },
    { ok: true, participants: res.participants.length, undoState: u },
  );
  return EXIT.ok;
};

const cmdSetName: Handler = async (parsed, ctx) => {
  const name = optionValue(parsed, "name-to");
  if (name === undefined) {
    return fail({ ctx, message: "set-name requires --name-to <new-name>", code: EXIT.usage });
  }
  let spec;
  try {
    spec = specFromFlags({
      all: hasFlag(parsed, "all"),
      id: optionValues(parsed, "id"),
      name: optionValue(parsed, "name"),
    });
  } catch (err) {
    if (err instanceof SelectorError) return fail({ ctx, message: err.message, code: EXIT.usage });
    throw err;
  }

  // Resolve targets against the *current authoritative state*: read a snapshot,
  // resolve selector → ids, build the command, then submit it. (A snapshot read
  // and a submit are two short-lived connections; fine for a one-shot CLI.)
  const snapshot = await runOnce(ctx.url, null);
  let targetIds: string[];
  try {
    targetIds = resolveSelector(spec, { participants: snapshot.participants });
  } catch (err) {
    if (err instanceof SelectorError) return fail({ ctx, message: err.message, code: EXIT.usage });
    throw err;
  }
  const command: Command = setNameForTargets(targetIds, name);

  const result = await runOnce(ctx.url, () => ({ type: "command", command }));
  out(
    ctx,
    () => {
      console.log(`renamed ${targetIds.length} participant(s) to "${name}":`);
      for (const p of result.participants.filter((x) => targetIds.includes(x.id))) {
        console.log(`  ${p.id}\t${p.name}`);
      }
      console.log(`undo: ${result.undoState.canUndo} (${result.undoState.undoLabel ?? "—"})`);
    },
    {
      ok: true,
      command,
      targets: targetIds,
      participants: result.participants,
      undoState: result.undoState,
    },
  );
  return EXIT.ok;
};

const cmdUndo: Handler = async (_parsed, ctx) => {
  const before = await runOnce(ctx.url, null);
  if (!before.undoState.canUndo) {
    out(ctx, () => console.log("nothing to undo"), {
      ok: true,
      noop: true,
      undoState: before.undoState,
    });
    return EXIT.ok;
  }
  const res = await runOnce(ctx.url, () => ({ type: "undo" }));
  out(
    ctx,
    () => {
      console.log("undone.");
      console.log(`can undo: ${res.undoState.canUndo}  can redo: ${res.undoState.canRedo}`);
    },
    { ok: true, noop: false, participants: res.participants, undoState: res.undoState },
  );
  return EXIT.ok;
};

const cmdRedo: Handler = async (_parsed, ctx) => {
  const before = await runOnce(ctx.url, null);
  if (!before.undoState.canRedo) {
    out(ctx, () => console.log("nothing to redo"), {
      ok: true,
      noop: true,
      undoState: before.undoState,
    });
    return EXIT.ok;
  }
  const res = await runOnce(ctx.url, () => ({ type: "redo" }));
  out(
    ctx,
    () => {
      console.log("redone.");
      console.log(`can undo: ${res.undoState.canUndo}  can redo: ${res.undoState.canRedo}`);
    },
    { ok: true, noop: false, participants: res.participants, undoState: res.undoState },
  );
  return EXIT.ok;
};

const HANDLERS: Record<string, Handler> = {
  ls: cmdLs,
  status: cmdStatus,
  "set-name": cmdSetName,
  undo: cmdUndo,
  redo: cmdRedo,
};

/**
 * The sub-family registry — one row per `lvtt <family> <verb>` family, each a
 * `{ help, run }` pair, which the dispatch loop in `main` keys on. `run` is the
 * family runner (it owns its own ctx, authority model, and transport handling);
 * overlay's sync runner is adapted to the common `(parsed, json, env)` shape.
 */
type Subsystem = {
  help: string;
  run: (parsed: ParsedArgs, json: boolean, env: Record<string, string | undefined>) => Promise<number> | number;
}

const SUBSYSTEMS: Record<string, Subsystem> = {
  // SERVER-authoritative / ws-client families.
  roster: { help: ROSTER_HELP, run: runRoster },
  game: { help: GAME_HELP, run: runGame },
  // The codex reveals ride the SAME `game_command` path as `game` above (they are
  // `GameState` commands) — a separate family for the vocabulary, not a separate domain.
  codex: { help: CODEX_HELP, run: runCodex },
  encounter: { help: ENCOUNTER_HELP, run: runEncounter },
  directive: { help: DIRECTIVE_HELP, run: runDirective },
  chat: { help: CHAT_HELP, run: runChat },
  // LOCAL family: read-only coverage analysis + the sidecar pack toolchain (export/validate).
  overlay: { help: OVERLAY_HELP, run: (parsed, json, env) => runOverlay(parsed, json, env) },
  // LOCAL family: compile a pack's TypeScript source into its sidecar.
  pack: { help: PACK_HELP, run: (parsed, json) => runPack(parsed, json) },
  // READ-ONLY diagnostics over REST: the browser crash log.
  errors: { help: ERRORS_HELP, run: runErrors },
  // READ-ONLY diagnostics over REST: what the world's own content load actually accepted.
  world: { help: WORLD_HELP, run: runWorld },
};

// ── Entry ────────────────────────────────────────────────────────────────────

/**
 * Run one `lvtt` invocation and return its exit code. Re-entrant: the process env is
 * a parameter, nothing here exits the process, and all output goes through `console`
 * (the in-process proof harness, `cli/proofs/harness.ts`, captures it per call).
 */
export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const parsed = parseArgs(argv);
  const json = hasFlag(parsed, "json");
  const [command, ...rest] = parsed.positionals;

  // Top-level help / no command.
  if (command === undefined || command === "help") {
    const sub = command === "help" ? rest[0] : undefined;
    if (sub === "roster") {
      console.log(ROSTER_HELP);
    } else if (sub === "game") {
      console.log(GAME_HELP);
    } else if (sub === "codex") {
      console.log(CODEX_HELP);
    } else if (sub === "encounter") {
      console.log(ENCOUNTER_HELP);
    } else if (sub === "overlay") {
      console.log(OVERLAY_HELP);
    } else if (sub === "pack") {
      console.log(PACK_HELP);
    } else if (sub === "directive") {
      console.log(DIRECTIVE_HELP);
    } else if (sub === "chat") {
      console.log(CHAT_HELP);
    } else if (sub === "world") {
      console.log(WORLD_HELP);
    } else if (sub && COMMAND_HELP[sub]) {
      console.log(COMMAND_HELP[sub]);
    } else {
      console.log(TOP_HELP);
    }
    return EXIT.ok;
  }

  // `--timeout <ms>` / `LVTT_TIMEOUT_MS` bound every websocket round trip this invocation makes.
  // A bare `--timeout` parses as a flag; hand it on as "" so it fails as a usage error.
  const timeout = resolveTimeoutMs(parsed.flags.has("timeout") ? "" : optionValue(parsed, "timeout"), env);
  if (!timeout.ok) {
    const ctx: Ctx = { json, url: "", r: makeReporter(json, "") };
    return fail({ ctx, message: timeout.error, code: EXIT.usage });
  }
  setRoundTripTimeoutMs(timeout.value);

  // Each sub-family owns a self-contained verb dispatch (its own `run*` runner —
  // see the registry above). They're routed here, before the top-level presence
  // command table: print the family help on `--help`/no-verb, else run the family
  // (catching any escaped error as an op failure). The per-family authority model
  // + transport handling lives inside each runner; this is just the fan-out.
  const sub = SUBSYSTEMS[command];
  if (sub) {
    if (hasFlag(parsed, "help", "h") || rest[0] === undefined) {
      console.log(sub.help);
      return EXIT.ok;
    }
    try {
      return await sub.run(parsed, json, env);
    } catch (err) {
      const ctx: Ctx = { json, url: "", r: makeReporter(json, "") };
      return fail({ ctx, message: errorMessage(err), code: EXIT.failed });
    }
  }

  const handler = HANDLERS[command];
  if (!handler) {
    const ctx: Ctx = { json, url: "", r: makeReporter(json, "") };
    return fail({ ctx, message: `unknown command "${command}" — run \`lvtt --help\``, code: EXIT.usage });
  }

  // Per-command help.
  if (hasFlag(parsed, "help", "h")) {
    console.log(COMMAND_HELP[command] ?? TOP_HELP);
    return EXIT.ok;
  }

  const ctx: Ctx = { json, url: resolveUrl(optionValue(parsed, "url"), env), r: makeReporter(json, "") };

  try {
    return await handler(parsed, ctx);
  } catch (err) {
    if (err instanceof SessionError) {
      return fail({ ctx, message: err.message, code: EXIT.transport });
    }
    return fail({ ctx, message: errorMessage(err), code: EXIT.failed });
  }
}
