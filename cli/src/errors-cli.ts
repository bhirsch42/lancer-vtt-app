/**
 * `errors-cli.ts` — `lvtt errors`, the review surface for browser crash reports.
 *
 * The reason this feature exists at all: a player says "it went weird during the fight," and
 * this is where you find out what actually threw. Reports land in `<world>/client-errors.jsonl`
 * with their stacks already resolved to original source (`backend/src/clientErrors/`), so what
 * prints here is `PlayerHome.tsx:212`, not `index-B3WV1EK2.js:1:284915`.
 *
 * REST, not a ws room — the crash log is not game state, has no commands and is never
 * broadcast, so there is nothing for a room to own. Reading it is **GM-gated** (host key), even
 * though writing to it isn't: the log carries other players' URLs and user agents.
 *
 * Uses `--server`/`LVTT_SERVER` (never `LVTT_URL`, which addresses the *encounter* socket) —
 * this talks to the server itself, not to a room.
 */
import { EXIT, makeReporter } from "./report";
import { hasFlag, optionValue, type ParsedArgs } from "./args";
import { DEFAULT_HOST_KEY, resolveServerUrl } from "./game-session";
import { errorMessage, httpOriginOf, parseUrl, CLIENT_ERROR_PATH, CLIENT_ERROR_TAIL_DEFAULT, HOST_KEY_HEADER, type ClientErrorListResponse  } from "@lancer-vtt/shared";

export const ERRORS_HELP = `lvtt errors — browser crash reports collected from players' clients

  errors ls [--limit <n>] [--full]     Show the most recent client errors (default ${CLIENT_ERROR_TAIL_DEFAULT})

Reads <world>/client-errors.jsonl through the server. Stacks are symbolicated at capture
time, so frames name original source files rather than the minified bundle.

  --limit <n>   How many of the most recent reports to show.
  --full        Print every stack frame; by default only the first 6 are shown.
  --json        Machine-readable output (the raw records).

Requires the GM host key (--host-key, env LVTT_HOST_KEY, default "${DEFAULT_HOST_KEY}") and a
server (--server, env LVTT_SERVER).`;

/** The stored record, as far as the CLI cares — it only formats these for a human. */
type ErrorRecord = {
  capturedAt?: number;
  receivedAt?: number;
  source?: string;
  message?: string;
  url?: string;
  slotId?: string;
  release?: string;
  stack?: string;
  frames?: { raw?: string; source?: string; sourceLine?: number; sourceColumn?: number; sourceFn?: string; fn?: string }[];
};

/** Default frames shown per report — enough to place the bug, short enough to scan a page of them. */
const FRAME_PREVIEW = 6;

function formatTime(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "unknown time";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

/**
 * Render one frame. A symbolicated frame prints its original source; an unresolved one falls
 * back to the raw line rather than printing nothing — an unmapped frame (a browser extension,
 * a bundle already replaced by a deploy) is still evidence.
 */
function formatFrame(frame: NonNullable<ErrorRecord["frames"]>[number]): string {
  if (frame.source === undefined) return `      ${frame.raw?.trim() ?? "(unparsed frame)"}`;
  const fn = frame.sourceFn ?? frame.fn ?? "(anonymous)";
  const col = frame.sourceColumn === undefined ? "" : `:${frame.sourceColumn}`;
  return `      at ${fn} — ${frame.source}:${frame.sourceLine ?? "?"}${col}`;
}

function printRecord(record: ErrorRecord, full: boolean): void {
  const who = record.slotId ?? "anonymous";
  console.log(`  ${formatTime(record.capturedAt)}  [${record.source ?? "?"}]  ${who}`);
  console.log(`    ${record.message ?? "(no message)"}`);
  if (record.url !== undefined) console.log(`    on ${record.url}`);
  if (record.release !== undefined) console.log(`    release ${record.release.slice(0, 8)}`);
  const frames = record.frames ?? [];
  const shown = full ? frames : frames.slice(0, FRAME_PREVIEW);
  for (const frame of shown) console.log(formatFrame(frame));
  if (!full && frames.length > shown.length) {
    console.log(`      … ${frames.length - shown.length} more frame(s) — re-run with --full`);
  }
  if (frames.length === 0 && record.stack !== undefined) {
    // No frames at all means the stack didn't parse — show it raw rather than swallowing it.
    console.log(`      (unparsed stack) ${record.stack.split("\n")[0]?.trim() ?? ""}`);
  }
  console.log("");
}

export async function runErrors(
  parsed: ParsedArgs,
  json: boolean,
  env: Record<string, string | undefined>,
): Promise<number> {
  const r = makeReporter(json, "errors");
  const verb = parsed.positionals[1] ?? "ls";
  if (verb !== "ls") return r.fail(`unknown errors verb "${verb}" — run \`lvtt errors --help\``, EXIT.usage);

  const flag = optionValue(parsed, "server");
  if (flag === undefined && env.LVTT_SERVER === undefined && env.LVTT_URL === undefined) {
    return r.fail("errors needs a server — pass --server <ws-url> or set LVTT_SERVER", EXIT.usage);
  }
  const hostKey = optionValue(parsed, "host-key") ?? env.LVTT_HOST_KEY ?? DEFAULT_HOST_KEY;
  const rawLimit = Number(optionValue(parsed, "limit"));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : CLIENT_ERROR_TAIL_DEFAULT;

  const serverUrl = resolveServerUrl(flag, env);
  // This was the CLI's one unguarded `new URL(...)`, and it produced the two worst URL
  // failures we had: `LVTT_SERVER=10.0.0.5:3001` threw an uncaught TypeError with no verb
  // context, and `LVTT_SERVER=localhost:3001` reported `could not reach null` (`.origin` on
  // an opaque-path URL is the literal string "null"). `resolveServerUrl`'s normalizer now
  // catches both of those upstream; this guard owns whatever it can't normalize, and turns
  // it into a named usage error instead of a throw.
  const parsedServer = parseUrl(serverUrl);
  if (!parsedServer.ok) {
    return r.fail(`errors ls: \`${serverUrl}\` is not a usable server URL — ${parsedServer.error}`, EXIT.usage);
  }
  const origin = httpOriginOf(serverUrl);
  const url = `${origin}${CLIENT_ERROR_PATH}?limit=${limit}`;

  let response: Response;
  try {
    response = await fetch(url, { headers: { [HOST_KEY_HEADER]: hostKey } });
  } catch (err) {
    return r.fail(`errors ls: could not reach ${origin} — ${errorMessage(err)}`, EXIT.transport);
  }
  if (response.status === 403) return r.fail("errors ls: rejected — this needs the GM host key", EXIT.failed);
  if (!response.ok) return r.fail(`errors ls: server returned ${response.status}`, EXIT.failed);

  const body = (await response.json()) as ClientErrorListResponse;
  const records = body.records as ErrorRecord[];
  const full = hasFlag(parsed, "full");
  r.out(
    () => {
      if (records.length === 0) {
        console.log("(no client errors reported)");
        return;
      }
      console.log(`${records.length} client error(s), oldest first:\n`);
      for (const record of records) printRecord(record, full);
    },
    { ok: true, records },
  );
  return EXIT.ok;
}
