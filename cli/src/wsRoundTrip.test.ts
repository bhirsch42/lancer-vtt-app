/**
 * The URL-resolution half of `wsRoundTrip.ts` — `normalizeSchemelessUrl` and the two
 * resolvers that route through it — plus the identity-resolution half,
 * `resolveCredential` (`projects/lvtt-player-credential.md`, Phase 1).
 *
 * **Why the URL half exists.** `LVTT_SERVER=localhost:3001` — the form `deploy/README.md`
 * tells you to export — used to fail with `could not reach login endpoint … (is the
 * backend running?)` against a server that was running fine. There was no test on either
 * resolver at all, so nothing pinned that. The matrix below is the defect's full shape:
 * ONE user mistake ("I typed a host, not a URL") took THREE different code paths depending
 * on the input's first character, because WHATWG splits on scheme-*shape*, not
 * scheme-*presence*:
 *
 *   - `localhost:3001`  — letter-initial ⇒ parsed, as protocol `localhost:` + path `3001`
 *   - `10.0.0.5:3001`   — digit-initial ⇒ **threw** (`10.0.0.5:` isn't a legal scheme)
 *   - `localhost`       — no colon at all ⇒ **threw**
 *
 * All three now normalize. The other load-bearing assertion here is the **agreement**
 * one: `LVTT_SERVER` and `LVTT_URL` must resolve a scheme-less address identically. They
 * measurably didn't before the two resolvers were given one home, and that divergence is
 * the regression this file exists to prevent recurring.
 *
 * Pure — no server, no socket. `driveWsRoundTrip` itself is exercised by the real-ws
 * integration suites; only the resolvers (and now the credential ladder) are
 * unit-testable in isolation.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseArgs } from "./args";
import {
  CredentialUsageError,
  DEFAULT_HOST_KEY,
  DEFAULT_SERVER_URL,
  normalizeSchemelessUrl,
  resolveCredential,
  resolveServerUrl,
  resolveWsUrl,
} from "./wsRoundTrip";

/** Captured stderr notes for the assertion under test; `console.warn` is restored after each. */
let warnings: string[] = [];
const realWarn = console.warn;

beforeEach(() => {
  warnings = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
});

afterEach(() => {
  console.warn = realWarn;
});

describe("normalizeSchemelessUrl — the acceptance matrix", () => {
  // [input, expected output, expects a note]
  const NORMALIZED: Array<[string, string]> = [
    // Loopback ⇒ ws://. `localhost:3001` is the reported defect; `127.0.0.1`/`[::1]` are the
    // digit- and bracket-initial forms that used to throw instead of mis-parsing.
    ["localhost:3001", "ws://localhost:3001"],
    ["127.0.0.1:3001", "ws://127.0.0.1:3001"],
    ["localhost", "ws://localhost"],
    ["[::1]:3001", "ws://[::1]:3001"],
    // Non-loopback ⇒ wss://, because the only non-loopback deployment we run is behind TLS.
    ["10.0.0.5:3001", "wss://10.0.0.5:3001"],
    ["example.test:3001", "wss://example.test:3001"],
    ["vtt.example.com", "wss://vtt.example.com"],
    // A scheme-less address may carry a path; the split is on the first `/`, so the host
    // lookup still sees `localhost` and the path rides along untouched.
    ["localhost:3001/ws/game", "ws://localhost:3001/ws/game"],
  ];

  for (const [input, expected] of NORMALIZED) {
    test(`\`${input}\` ⇒ \`${expected}\`, with a note naming the full URL`, () => {
      expect(normalizeSchemelessUrl(input)).toBe(expected);
      expect(warnings).toHaveLength(1);
      // The note must carry the WHOLE normalized URL, not just the scheme — it doubles as
      // the line you paste back into your config.
      expect(warnings[0]).toContain(expected);
      expect(warnings[0]).toContain("has no scheme");
    });
  }

  const UNTOUCHED = [
    "ws://localhost:3001",
    "wss://vtt.example.com",
    // Scheme matching is case-insensitive: a shouted scheme is still a scheme.
    "WSS://Vtt.Example",
    "http://localhost:3001",
    "https://vtt.example.com",
  ];

  for (const input of UNTOUCHED) {
    test(`\`${input}\` is already schemed ⇒ untouched and SILENT`, () => {
      expect(normalizeSchemelessUrl(input)).toBe(input);
      expect(warnings).toEqual([]);
    });
  }

  const FALLTHROUGH = [
    // A real scheme we don't speak is a *different* mistake — prefixing `wss://` onto it
    // produces nonsense, so rule 3 leaves it for the WebSocket constructor to reject.
    "ftp://host",
    "htp://host",
    // Genuine garbage keeps today's behaviour, deliberately: improving its message is a
    // different input class and a `Result`-signature change across every caller.
    "not a url",
    "",
    "   ",
    "://missing-scheme",
    // Bare unbracketed IPv6 is genuinely ambiguous with `host:port`, so it must NOT be in
    // the loopback set — only `[::1]` is reachable there.
    "::1",
  ];

  for (const input of FALLTHROUGH) {
    test(`\`${input}\` falls through to raw, SILENTLY`, () => {
      expect(normalizeSchemelessUrl(input)).toBe(input);
      expect(warnings).toEqual([]);
    });
  }
});

describe("resolveServerUrl", () => {
  test("normalizes a scheme-less LVTT_SERVER — the reported defect", () => {
    // Before the normalizer this returned `localhost:3001` unchanged (opaque-path URLs
    // ignore the pathname strip), and the REST login then blamed a healthy backend.
    expect(resolveServerUrl(undefined, { LVTT_SERVER: "localhost:3001" })).toBe("ws://localhost:3001");
    expect(warnings).toHaveLength(1);
  });

  test("normalizes a scheme-less --server flag, which outranks the env", () => {
    expect(resolveServerUrl("10.0.0.5:3001", { LVTT_SERVER: "localhost:3001" })).toBe("wss://10.0.0.5:3001");
  });

  test("still strips the path so the caller owns the per-room suffix", () => {
    expect(resolveServerUrl(undefined, { LVTT_SERVER: "localhost:3001/ws/game" })).toBe("ws://localhost:3001");
  });

  test("an already-schemed URL resolves silently", () => {
    expect(resolveServerUrl(undefined, { LVTT_SERVER: "wss://vtt.example.com" })).toBe(
      "wss://vtt.example.com",
    );
    expect(warnings).toEqual([]);
  });

  test("falls back through LVTT_URL to the dev default, and the default is silent", () => {
    expect(resolveServerUrl(undefined, { LVTT_URL: "ws://host:1234" })).toBe("ws://host:1234");
    expect(resolveServerUrl(undefined, {})).toBe(DEFAULT_SERVER_URL);
    expect(warnings).toEqual([]);
  });

  test("un-normalizable input falls through to raw, exactly as before", () => {
    expect(resolveServerUrl(undefined, { LVTT_SERVER: "not a url" })).toBe("not a url");
  });
});

describe("resolveWsUrl", () => {
  test("normalizes a scheme-less LVTT_URL and still appends the room path", () => {
    const url = resolveWsUrl({
      flagUrl: undefined,
      env: { LVTT_URL: "localhost:3001" },
      defaultUrl: "ws://localhost:3001",
      wsPath: "/ws/game",
    });
    expect(url).toBe("ws://localhost:3001/ws/game");
  });

  test("an already-schemed URL with no path still gets the room path, silently", () => {
    const url = resolveWsUrl({
      flagUrl: "wss://vtt.example.com",
      env: {},
      defaultUrl: "ws://localhost:3001",
      wsPath: "/ws/roster",
    });
    expect(url).toBe("wss://vtt.example.com/ws/roster");
    expect(warnings).toEqual([]);
  });
});

describe("the two envs agree — the regression this project exists to prevent", () => {
  // `LVTT_SERVER` and `LVTT_URL` feed two different resolvers. Before they shared a home
  // they disagreed on scheme-less input: `LVTT_URL` surfaced a decent error naming the
  // scheme, `LVTT_SERVER` surfaced a misleading "is the backend running?". Now the only
  // difference between them is `resolveWsUrl`'s room-path append.
  // [input, the base both must agree on, what the room resolver appends to it]
  const AGREEMENT: Array<[string, string, string]> = [
    ["localhost:3001", "ws://localhost:3001", "/ws/game"],
    ["10.0.0.5:3001", "wss://10.0.0.5:3001", "/ws/game"],
    ["vtt.example.com", "wss://vtt.example.com", "/ws/game"],
    // Garbage agrees too: both fall through to the raw input, and neither appends a path.
    ["not a url", "not a url", ""],
  ];

  for (const [input, base, appended] of AGREEMENT) {
    test(`\`${input}\` resolves to the same base through LVTT_SERVER and LVTT_URL`, () => {
      expect(resolveServerUrl(undefined, { LVTT_SERVER: input })).toBe(base);
      expect(
        resolveWsUrl({
          flagUrl: undefined,
          env: { LVTT_URL: input },
          defaultUrl: "ws://unused",
          wsPath: "/ws/game",
        }),
      ).toBe(`${base}${appended}`);
    });
  }

  test("the double-resolve chain prints the note ONCE, not twice", () => {
    // The real call shape: `chat-cli.ts` resolves the server base, then hands the
    // already-normalized value to `resolveWsUrl` as `flagUrl`. The second pass hits the
    // already-schemed rule and stays silent — no print-once flag needed.
    const base = resolveServerUrl(undefined, { LVTT_SERVER: "localhost:3001" });
    const room = resolveWsUrl({ flagUrl: base, env: {}, defaultUrl: base, wsPath: "/ws/game" });
    expect(room).toBe("ws://localhost:3001/ws/game");
    expect(warnings).toHaveLength(1);
  });
});

describe("resolveCredential — the six-rung precedence ladder (player-credential Phase 1, D3)", () => {
  /** Parse just the flags/options a credential resolves from (the verb/positionals don't matter here). */
  const p = (...args: string[]) => parseArgs(["encounter", "move", ...args]);

  test("THE LOAD-BEARING CASE — --as alice resolves to {slotId:\"alice\"} even with LVTT_HOST_KEY=gm in env, NOT {hostKey:\"gm\"}", () => {
    // `cli/proofs/harness.ts` and `_world-harness.sh` put LVTT_HOST_KEY=gm in every proof's env. If rung 2
    // (`--as`) didn't outrank rung 5 (`LVTT_HOST_KEY` env), `--as alice` would be a
    // SILENT NO-OP that authenticates as the GM instead of alice — the exact defect
    // this project exists to prevent.
    const cred = resolveCredential(p("--as", "alice"), { LVTT_HOST_KEY: "gm" });
    expect(cred).toEqual({ slotId: "alice" });
    expect(cred).not.toEqual({ hostKey: "gm" });
    // Not just "equal ignoring extra undefined keys" — the password field must be
    // genuinely ABSENT, not present-and-undefined (see `withPassword`'s doc comment).
    expect(Object.keys(cred)).toEqual(["slotId"]);
  });

  test("rung 1 — --as and --host-key both given (valued) is a usage error, not a precedence puzzle", () => {
    expect(() => resolveCredential(p("--as", "alice", "--host-key", "gm"), {})).toThrow(CredentialUsageError);
  });

  test("rung 1 — a BARE --as (no value) still conflicts with --host-key: --as --host-key gm", () => {
    // args.ts's parser puts a valueless `--key` into `flags`, not `options`, because
    // the next token is itself a `--flag`. The conflict check must catch this too —
    // it must not silently fall through to rung 3 just because --as carries no value.
    const parsed = p("--as", "--host-key", "gm");
    expect(parsed.flags.has("as")).toBe(true);
    expect(parsed.options.has("as")).toBe(false);
    expect(() => resolveCredential(parsed, {})).toThrow(CredentialUsageError);
  });

  test("rung 2 — a BARE --as with no value at all is a usage error, never a silent fallthrough", () => {
    // e.g. `lvtt encounter move --as` at the end of argv, or --as followed by a
    // positional the parser still treats as a flag boundary... here just end-of-argv.
    const parsed = p("--as");
    expect(parsed.flags.has("as")).toBe(true);
    expect(() => resolveCredential(parsed, { LVTT_HOST_KEY: "gm" })).toThrow(CredentialUsageError);
  });

  test("rung 2 — --as <slotId> alone resolves to {slotId}, no password", () => {
    const cred = resolveCredential(p("--as", "alice"), {});
    expect(cred).toEqual({ slotId: "alice" });
    expect(Object.keys(cred)).toEqual(["slotId"]);
  });

  test("rung 2 — --as <slotId> --password <pw> attaches the flag password", () => {
    const cred = resolveCredential(p("--as", "alice", "--password", "hunter2"), {});
    expect(cred).toEqual({ slotId: "alice", password: "hunter2" });
  });

  test("rung 2 — --as <slotId> falls back to LVTT_PASSWORD when --password is absent", () => {
    const cred = resolveCredential(p("--as", "alice"), { LVTT_PASSWORD: "envpw" });
    expect(cred).toEqual({ slotId: "alice", password: "envpw" });
  });

  test("rung 2 — the --password FLAG outranks LVTT_PASSWORD env", () => {
    const cred = resolveCredential(p("--as", "alice", "--password", "flagpw"), { LVTT_PASSWORD: "envpw" });
    expect(cred).toEqual({ slotId: "alice", password: "flagpw" });
  });

  test("rung 3 — --host-key <key> alone resolves to {hostKey}", () => {
    const cred = resolveCredential(p("--host-key", "mykey"), {});
    expect(cred).toEqual({ hostKey: "mykey" });
  });

  test("rung 3 — a BARE --host-key with no value is a usage error (same treatment as bare --as)", () => {
    const parsed = p("--host-key");
    expect(parsed.flags.has("host-key")).toBe(true);
    expect(() => resolveCredential(parsed, {})).toThrow(CredentialUsageError);
  });

  test("rung 3 — --host-key outranks LVTT_AS/LVTT_HOST_KEY env entirely", () => {
    const cred = resolveCredential(p("--host-key", "flagkey"), { LVTT_AS: "bob", LVTT_HOST_KEY: "envkey" });
    expect(cred).toEqual({ hostKey: "flagkey" });
  });

  test("rung 4 — LVTT_AS env (no flags) resolves to {slotId}", () => {
    const cred = resolveCredential(p(), { LVTT_AS: "bob" });
    expect(cred).toEqual({ slotId: "bob" });
    expect(Object.keys(cred)).toEqual(["slotId"]);
  });

  test("rung 4 beats rung 5 — LVTT_AS outranks LVTT_HOST_KEY when both are set in env, no flags", () => {
    const cred = resolveCredential(p(), { LVTT_AS: "bob", LVTT_HOST_KEY: "gm" });
    expect(cred).toEqual({ slotId: "bob" });
  });

  test("rung 4 — LVTT_AS combines with LVTT_PASSWORD when no --password flag is given", () => {
    const cred = resolveCredential(p(), { LVTT_AS: "bob", LVTT_PASSWORD: "envpw" });
    expect(cred).toEqual({ slotId: "bob", password: "envpw" });
  });

  test("rung 5 — LVTT_HOST_KEY env (no flags, no LVTT_AS) resolves to {hostKey}", () => {
    const cred = resolveCredential(p(), { LVTT_HOST_KEY: "mykey" });
    expect(cred).toEqual({ hostKey: "mykey" });
  });

  test("rung 6 — nothing given at all falls back to {hostKey: DEFAULT_HOST_KEY}", () => {
    const cred = resolveCredential(p(), {});
    expect(cred).toEqual({ hostKey: DEFAULT_HOST_KEY });
  });

  test("empty-string env vars are treated as unset (fall through), matching the rest of the CLI's env handling", () => {
    expect(resolveCredential(p(), { LVTT_AS: "", LVTT_HOST_KEY: "" })).toEqual({ hostKey: DEFAULT_HOST_KEY });
  });
});
