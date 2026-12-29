/**
 * The shared thin-websocket round-trip driver — the connect → drive one op →
 * settle → report skeleton every `lvtt` ws family runs on.
 *
 * `session.ts`'s `runOnce` (presence), `encounter-session.ts`'s
 * `runEncounterOnce`, and `game-directive.ts`'s `fireDirective` all need the same
 * machinery: open a throwaway `WebSocket`, hold a `done` latch + a hard timeout +
 * a re-armable settle timer, decode-or-drop each frame, and finish (resolve/reject
 * + close) exactly once. `driveWsRoundTrip` owns all of that; the per-family
 * differences stay seams:
 *   - `onOpen(send)` — the handshake (presence joins implicitly → no-op; encounter
 *     sends `encounter_join`; the game/directive room sends `game_hello`);
 *   - `onMessage(msg, ctl)` — the family's reducer over server frames; it calls
 *     `ctl.send` / `ctl.arm` (re-arm the settle window) / `ctl.finish` (settle now
 *     or fail);
 *   - `result()` — build the typed result from the captured state (or throw to
 *     reject, e.g. "closed before welcome").
 *
 * The settle strategy is shared: after a relevant frame, resolve once the socket
 * has been quiet for `settleMs`; a no-op (e.g. nothing to undo) still resolves via
 * the same arm; a dead server is capped by the hard timeout.
 *
 * **This module is also the single home for the CLI's URL resolution.** `resolveWsUrl`
 * (the `--url`/`LVTT_URL` room resolver all three families use) and `resolveServerUrl`
 * (the `--server`/`LVTT_SERVER` base resolver every verb module uses) live here side by
 * side, both routed through the same {@link normalizeSchemelessUrl}. That co-location is
 * load-bearing: the two envs used to feed two separately-written resolvers in
 * `roster-session.ts` and `game-session.ts`, and they measurably disagreed on what a
 * scheme-less address meant. One home makes "the two agree" structural instead of
 * aspirational. `roster-session.ts` / `game-session.ts` / `game-directive.ts` re-export
 * these so the verb modules keep a single import.
 *
 * **It is also the single home for the CLI's identity resolution.** {@link resolveCredential}
 * turns `--as`/`--host-key`/`LVTT_AS`/`LVTT_HOST_KEY` into the `GameLoginRequest` every
 * `restLogin` call site now takes — see its own doc comment for the precedence ladder
 * (`projects/lvtt-player-credential.md` D1-D4).
 */
import { err, ok, parseUrl, type GameLoginRequest, type Result } from "@lancer-vtt/shared";
import { optionValue, type ParsedArgs } from "./args";

/** Where the server lives by default (the dev backend base). */
export const DEFAULT_SERVER_URL = "ws://localhost:3001";

/** The default GM host key (matches the backend's `LVTT_HOST_KEY` default). */
export const DEFAULT_HOST_KEY = "gm";

/** The schemes we speak — a URL already carrying one of these is passed through untouched. */
const KNOWN_SCHEMES = ["ws://", "wss://", "http://", "https://"];

/** Any `scheme://` at all, so we can tell "no scheme" from "a scheme we don't speak". */
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Hosts a scheme-less address is assumed to reach over plain `ws://`. Everything else
 * gets `wss://`.
 *
 * **Why a split rather than one fixed default:** both deployments we actually run sit on
 * opposite sides of it — dev is `ws://localhost:3001`, prod is `wss://` behind the TLS
 * proxy — so either fixed default would be wrong for one of them. The stderr note is the
 * safety valve: when the guess is wrong the user reads a sentence naming what we assumed
 * instead of decoding a TLS handshake error. If you are here to "simplify" this into a
 * constant, that is the reason not to.
 *
 * Only the **bracketed** IPv6 loopback is listed. Bare `::1` is genuinely ambiguous with
 * `host:port` and must keep falling through — an unbracketed entry here would be dead code.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The host of a scheme-less `host[:port]` authority, minus the port (IPv6 brackets kept). */
function hostOfAuthority(authority: string): string {
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    return close === -1 ? authority : authority.slice(0, close + 1);
  }
  const colon = authority.indexOf(":");
  return colon === -1 ? authority : authority.slice(0, colon);
}

/**
 * Give a scheme-less `host[:port][/path]` the scheme it obviously meant, and say so on stderr.
 *
 * The defect this exists to kill: `LVTT_SERVER=localhost:3001` (the form `deploy/README.md`
 * tells you to export) is *not* rejected by `parseUrl` — WHATWG reads it as an opaque-path URL
 * with protocol `localhost:` and an **empty host** — so it reached the REST login as garbage and
 * came back as `could not reach login endpoint … (is the backend running?)` against a server that
 * was running fine. Worse, the same user mistake took three different code paths depending on the
 * first character: `localhost:3001` parsed (letter-initial ⇒ valid scheme), `10.0.0.5:3001` threw
 * (digit-initial ⇒ invalid scheme), and a bare `localhost` threw too. One mistake, three
 * surprises. Normalizing upstream collapses all three into "it just works, and it told you what
 * it assumed."
 *
 * The rules, in order:
 *   1. empty / whitespace-only ⇒ unchanged (the "env var set to empty" case).
 *   2. already `ws://` / `wss://` / `http://` / `https://` (case-insensitive) ⇒ unchanged, **no
 *      note** — the healthy dev and prod cases stay silent.
 *   3. some *other* `scheme://` (`ftp://`, a typo'd `htp://`) ⇒ unchanged. That is a different
 *      mistake, and prefixing a scheme onto a scheme produces nonsense.
 *   4. otherwise: prefix `ws://` for a loopback host, `wss://` for anything else, and **verify
 *      the candidate parses** before returning it.
 *   5. a candidate that still doesn't parse (`not a url`, `://missing-scheme`) ⇒ fall through to
 *      the raw input, exactly as today, and let the `WebSocket`/`fetch` constructor own the error.
 *
 * Deliberately **not** in scope: improving the message for genuine garbage. That is a different
 * input class and widening to it turns this into a `Result`-signature change across every caller.
 *
 * The note goes to **stderr** via `console.warn` (matching `cli/src/roster.ts`), so it is safe
 * under `--json`, which writes stdout. It prints the **full** normalized URL, not just the scheme,
 * so the line doubles as copy-pasteable config.
 *
 * **It prints once per invocation even though the resolvers chain.** `resolveServerUrl` normalizes
 * and its output is then handed to `resolveWsUrl` as `flagUrl` — which hits rule 2 and stays
 * silent. Don't "fix" the double-resolve with a print-once flag; rule 2 already handles it.
 */
export function normalizeSchemelessUrl(raw: string): string {
  if (raw.trim() === "") return raw;
  const lower = raw.toLowerCase();
  if (KNOWN_SCHEMES.some((scheme) => lower.startsWith(scheme))) return raw;
  if (ANY_SCHEME.test(raw)) return raw;

  const slash = raw.indexOf("/");
  const authority = slash === -1 ? raw : raw.slice(0, slash);
  const host = hostOfAuthority(authority).toLowerCase();
  const scheme = LOOPBACK_HOSTS.has(host) ? "ws://" : "wss://";
  const candidate = `${scheme}${raw}`;
  if (!parseUrl(candidate).ok) return raw;

  console.warn(`lvtt: \`${raw}\` has no scheme — assuming ${candidate}`);
  return candidate;
}

/**
 * Resolve a ws URL: explicit `flagUrl` → `LVTT_URL` env → `defaultUrl`. When the
 * chosen URL has no path component (e.g. `ws://host:3001`), `wsPath` is appended
 * so a host-only `--url` points at the right room.
 */
export type ResolveWsUrlArgs = {
  flagUrl: string | undefined;
  env: Record<string, string | undefined>;
  defaultUrl: string;
  wsPath: string;
};

export function resolveWsUrl(args: ResolveWsUrlArgs): string {
  const { flagUrl, env, defaultUrl, wsPath } = args;
  const raw = normalizeSchemelessUrl(flagUrl ?? env.LVTT_URL ?? defaultUrl);
  // An unparseable URL falls through to `raw` — let the WebSocket constructor surface the error.
  const parsed = parseUrl(raw);
  if (parsed.ok && (parsed.value.pathname === "" || parsed.value.pathname === "/")) {
    parsed.value.pathname = wsPath;
    return parsed.value.toString();
  }
  return raw;
}

/**
 * Resolve the server **base** URL a ws client points at. Precedence: explicit `--server`
 * flag → `LVTT_SERVER` env → `LVTT_URL` env → the dev backend default. The base is
 * path-stripped so the caller owns the per-room suffix (`/ws/game`, `/ws/roster`,
 * `/ws/encounter`) — a single server URL drives every socket.
 *
 * Scheme-less input is normalized first ({@link normalizeSchemelessUrl}); anything that
 * still doesn't parse falls through to the raw string so the WebSocket constructor
 * surfaces the error.
 */
export function resolveServerUrl(
  flagServer: string | undefined,
  env: Record<string, string | undefined>,
): string {
  const raw = normalizeSchemelessUrl(flagServer ?? env.LVTT_SERVER ?? env.LVTT_URL ?? DEFAULT_SERVER_URL);
  const parsed = parseUrl(raw);
  // Not a parseable URL — let the WebSocket constructor surface the error.
  if (!parsed.ok) return raw;
  const u = parsed.value;
  // Strip any path so we own the per-room suffix; keep scheme/host/port.
  u.pathname = "";
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/$/, "");
}

/**
 * Resolve one per-room socket URL (`/ws/encounter`, `/ws/game`, …) from the same server
 * the rest of the invocation talks to. An explicit `--url` is the override and is honored
 * as given (a path-less one gets `wsPath` appended). Otherwise the socket is
 * {@link resolveServerUrl} (`--server` → `LVTT_SERVER` → `LVTT_URL` → default, path
 * stripped) plus `wsPath` — so a session exporting only `LVTT_SERVER` reaches the same
 * world for its room socket as for its REST login and roster reads, and an `LVTT_URL`
 * carrying another room's path (`/ws/encounter`) can't dial the wrong socket.
 */
export function resolveRoomUrl(args: {
  flagUrl: string | undefined;
  flagServer: string | undefined;
  env: Record<string, string | undefined>;
  wsPath: string;
}): string {
  const { flagUrl, flagServer, env, wsPath } = args;
  if (flagUrl !== undefined) return resolveWsUrl({ flagUrl, env: {}, defaultUrl: flagUrl, wsPath });
  return `${resolveServerUrl(flagServer, env)}${wsPath}`;
}

/**
 * A malformed `--as`/`--host-key` combination on the command line — a client-side
 * usage mistake, never sent to the server. Kept distinct from {@link GameLoginError}
 * (a credential the SERVER rejected) so a caller can map it to `EXIT.usage` rather
 * than the transport exit code a bad credential gets once it actually reaches
 * `restLogin` (see `encounter-cli.ts`'s `runEncounter` catch).
 */
export class CredentialUsageError extends Error {}

/**
 * Resolve the CLI's identity for one invocation into the `GameLoginRequest` shape
 * every `restLogin` call site is converging on (`projects/lvtt-player-credential.md`
 * D1/D2/D3/D4). Lives alongside {@link resolveServerUrl}/{@link DEFAULT_HOST_KEY},
 * which it composes with.
 *
 * The ladder, in order, total by construction — flags outrank env, and within a tier
 * the two credentials are mutually exclusive:
 *
 *   1. `--as` AND `--host-key` both given on the command line ⇒ {@link CredentialUsageError}
 *      (a usage error, not a precedence puzzle).
 *   2. `--as <slotId>` ⇒ `{ slotId, password? }` (`--password` flag, else `LVTT_PASSWORD`).
 *   3. `--host-key <key>` ⇒ `{ hostKey }`.
 *   4. `LVTT_AS` env ⇒ `{ slotId, password? }` (same password resolution as rung 2).
 *   5. `LVTT_HOST_KEY` env ⇒ `{ hostKey }`.
 *   6. otherwise ⇒ `{ hostKey: DEFAULT_HOST_KEY }` (`"gm"`).
 *
 * **Rung 2 beating rung 5 is the entire point.** `cli/proofs/harness.ts` and `_world-harness.sh`
 * put `LVTT_HOST_KEY=gm` in every proof's env, so a naive `hostKey ?? slotId`
 * resolution would make `--as alice` a SILENT NO-OP that runs as the GM — exactly
 * the defect this project exists to prevent. Do not "simplify" this ladder.
 *
 * **A bare `--as` (no value) is a usage error, not a silent fallthrough — same
 * treatment for a bare `--host-key`.** `args.ts`'s parser puts a valueless `--key`
 * into `flags`, not `options`, so `--as` with nothing after it, or immediately followed by
 * another `--flag`, lands in `parsed.flags` rather than `parsed.options`. Falling
 * through the ladder in that case would risk the exact silent-GM-fallback this
 * project exists to prevent — the user typed `--as` meaning "as a player" and
 * would get the GM instead with no error at all. Erroring is the honest answer.
 * The rung-1 conflict check below reads BOTH `flags` and `options` for the same
 * reason, so `--as --host-key gm` (bare `--as`) and `--as alice --host-key gm`
 * (valued `--as`) both hit the SAME usage error rather than one of them silently
 * falling through to rung 3.
 */
export function resolveCredential(parsed: ParsedArgs, env: Record<string, string | undefined>): GameLoginRequest {
  const asPresent = parsed.flags.has("as") || parsed.options.has("as");
  const hostKeyPresent = parsed.flags.has("host-key") || parsed.options.has("host-key");

  if (asPresent && hostKeyPresent) {
    throw new CredentialUsageError("--as and --host-key are mutually exclusive — pick one identity");
  }

  if (asPresent) {
    const slotId = optionValue(parsed, "as");
    if (slotId === undefined) throw new CredentialUsageError("--as requires a <slotId> value");
    return withPassword({ slotId }, parsed, env);
  }

  if (hostKeyPresent) {
    const hostKey = optionValue(parsed, "host-key");
    if (hostKey === undefined) throw new CredentialUsageError("--host-key requires a <key> value");
    return { hostKey };
  }

  if (env.LVTT_AS !== undefined && env.LVTT_AS !== "") {
    return withPassword({ slotId: env.LVTT_AS }, parsed, env);
  }

  if (env.LVTT_HOST_KEY !== undefined && env.LVTT_HOST_KEY !== "") {
    return { hostKey: env.LVTT_HOST_KEY };
  }

  return { hostKey: DEFAULT_HOST_KEY };
}

/**
 * Attach `--password`/`LVTT_PASSWORD` to a slot credential, omitting the field
 * entirely when neither is set — never `{ password: undefined }`. `restLogin`
 * JSON-encodes this object over the wire, and while `JSON.stringify` itself drops an
 * `undefined`-valued key, building the object with one is still a footgun for
 * anything (a test's `toStrictEqual`, a future direct-property read) that inspects
 * the object before it hits the wire.
 */
function withPassword(base: { slotId: string }, parsed: ParsedArgs, env: Record<string, string | undefined>): GameLoginRequest {
  const password = optionValue(parsed, "password") ?? env.LVTT_PASSWORD;
  return password !== undefined ? { ...base, password } : base;
}

/** The production settle window (ms of socket quiet before a round-trip resolves). */
const DEFAULT_SETTLE_MS = 60;

/**
 * The settle window when the caller passes none: `LVTT_WS_SETTLE_MS` if it's a valid
 * non-negative number, else {@link DEFAULT_SETTLE_MS}. The env override exists for the
 * test runner — frames arrive sub-millisecond on localhost, so the 60ms quiet-window is
 * pure dead time across the hundreds of CLI round-trips the suite drives (set to a small
 * value in the test preload). Production leaves it unset and keeps the safe 60ms.
 *
 * Exported (not just `driveWsRoundTrip`'s own internal default) so `encounter-drive.ts`'s
 * held-socket loop — which can't route through `driveWsRoundTrip` itself, since that helper
 * closes the socket on settle and a drive session must hold it across many ops — resolves
 * the SAME env-aware default rather than a second hardcoded copy of this rule.
 */
export function defaultSettleMs(): number {
  const raw = process.env.LVTT_WS_SETTLE_MS;
  if (raw === undefined || raw === "") return DEFAULT_SETTLE_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SETTLE_MS;
}

/**
 * The default hard timeout on one round trip (ms). It was 5000 until a loaded machine and a
 * slow server overran it (developer ruling 2026-10-01, `projects/cli-ws-client.md`).
 *
 * **An expired round trip is never retried.** The command may already have applied on the
 * server, so re-sending it could apply it twice; the caller gets the timeout error instead.
 */
export const DEFAULT_TIMEOUT_MS = 15_000;

let roundTripTimeoutMs = DEFAULT_TIMEOUT_MS;

/**
 * Resolve one invocation's round-trip timeout: `--timeout <ms>` → `LVTT_TIMEOUT_MS` →
 * {@link DEFAULT_TIMEOUT_MS}. A value that isn't a positive number is an error (a usage
 * mistake), not a silent fall back to the default.
 */
export function resolveTimeoutMs(flag: string | undefined, env: Record<string, string | undefined>): Result<number> {
  const fromEnv = env.LVTT_TIMEOUT_MS === "" ? undefined : env.LVTT_TIMEOUT_MS;
  const raw = flag ?? fromEnv;
  if (raw === undefined) return ok(DEFAULT_TIMEOUT_MS);
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return err(`${flag !== undefined ? "--timeout" : "LVTT_TIMEOUT_MS"} must be a positive number of milliseconds, got "${raw}"`);
  }
  return ok(n);
}

/**
 * Set the timeout every round trip in this invocation uses when its caller passes none.
 * `main` sets it once per invocation from {@link resolveTimeoutMs}, so one in-process call's
 * `--timeout` never leaks into the next.
 */
export function setRoundTripTimeoutMs(ms: number): void {
  roundTripTimeoutMs = ms;
}

/** The current invocation's round-trip timeout (also bounds `encounter-drive.ts`'s held socket). */
export function defaultTimeoutMs(): number {
  return roundTripTimeoutMs;
}

/** The control surface a family's `onMessage`/`onOpen` drives the socket through. */
export type RoundTripControl = {
  /** Send a frame (the caller encodes). */
  send(data: string): void;
  /** (Re)arm the settle timer: finish after `settleMs` of quiet. */
  arm(): void;
  /** Finish now: resolve (via `result()`), or reject if an error is given. */
  finish(err?: Error): void;
}

/**
 * Connect to `url`, run `onOpen` on socket open, feed every decoded frame to
 * `onMessage`, and resolve with `result()` once the family signals settle (or
 * reject on transport error / hard timeout). Decoding is the caller's job inside
 * `onMessage` (it knows its server-message type); a malformed frame the caller
 * drops never reaches here.
 *
 * Exactly one of resolve/reject fires (the `done` latch); the socket is always
 * closed. `makeError(message)` builds the family's transport-error type.
 */
export function driveWsRoundTrip<Result>(
  url: string,
  opts: {
    settleMs?: number;
    timeoutMs?: number;
    makeError: (message: string) => Error;
    onOpen: (ctl: RoundTripControl) => void;
    onMessage: (data: string, ctl: RoundTripControl) => void;
    result: () => Result;
  },
): Promise<Result> {
  const settleMs = opts.settleMs ?? defaultSettleMs();
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs();

  return new Promise<Result>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      reject(opts.makeError(`could not open ${url}: ${String(err)}`));
      return;
    }

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let done = false;

    const hardTimeout = setTimeout(() => {
      finish(opts.makeError(`timed out after ${timeoutMs}ms talking to ${url}`));
    }, timeoutMs);

    function finish(err?: Error): void {
      if (done) return;
      done = true;
      clearTimeout(hardTimeout);
      if (settleTimer) clearTimeout(settleTimer);
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
      if (err) {
        reject(err);
        return;
      }
      try {
        resolve(opts.result());
      } catch (resultErr) {
        reject(resultErr instanceof Error ? resultErr : opts.makeError(String(resultErr)));
      }
    }

    function arm(): void {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => finish(), settleMs);
    }

    const ctl: RoundTripControl = {
      send: (data) => ws.send(data),
      arm,
      finish,
    };

    ws.onopen = () => opts.onOpen(ctl);

    ws.onerror = () => {
      finish(opts.makeError(`websocket error connecting to ${url} (is the backend running?)`));
    };

    ws.onclose = () => {
      if (!done) finish(opts.makeError(`connection to ${url} closed before completing`));
    };

    ws.onmessage = (evt: MessageEvent) => {
      if (done) return;
      // `onMessage` (a family's reducer, e.g. `encounter-session.ts`'s `build` dispatch) can
      // throw a driver-side `*SessionError` for a LOCAL resolution reject (an unknown ref, an
      // ambiguous weapon) — a deliberate, ordinary control-flow path, not a bug. Uncaught,
      // that throw escapes this raw event-listener
      // callback: it never reaches the `Promise` executor's reject (`ws.onmessage` isn't inside
      // the synchronous frame the Promise constructor ran), so it surfaces as an unhandled
      // exception AND the round-trip still hangs to the hard timeout (nobody ever called
      // `finish`) — the worst of both. Catch it here and route it through the SAME `finish(err)`
      // path a thrown `result()` already uses (just below), so a local reject fails FAST and
      // clean, exactly like any other transport/op error this driver reports.
      try {
        opts.onMessage(String(evt.data), ctl);
      } catch (err) {
        finish(err instanceof Error ? err : opts.makeError(String(err)));
      }
    };
  });
}
