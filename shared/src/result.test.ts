import { describe, expect, test } from "bun:test";
import { errorMessage, httpOriginOf, parseJson, parseUrl } from "./index";

/**
 * `parseJson` is the one caught `JSON.parse` in the codebase, so these tests care about
 * exactly two things: that the failure arm is reachable for every way real input goes bad,
 * and that a rejection NEVER escapes as a throw (the whole point of moving it onto `Result`).
 */
describe("parseJson", () => {
  test("parses a well-formed object", () => {
    const r = parseJson<{ a: number }>('{"a":1}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.a).toBe(1);
  });

  test("parses the non-object JSON values too — arrays, numbers, strings, booleans", () => {
    expect(parseJson<number[]>("[1,2]")).toEqual({ ok: true, value: [1, 2] });
    expect(parseJson<number>("3")).toEqual({ ok: true, value: 3 });
    expect(parseJson<string>('"hi"')).toEqual({ ok: true, value: "hi" });
    expect(parseJson<boolean>("true")).toEqual({ ok: true, value: true });
  });

  test("returns err — not a throw — on malformed input", () => {
    const r = parseJson<unknown>("{nope");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });

  test("returns err on empty string (the shape a missing storage value degrades to)", () => {
    expect(parseJson<unknown>("").ok).toBe(false);
  });

  test("returns err on a truncated document", () => {
    expect(parseJson<unknown>('{"a":').ok).toBe(false);
  });

  test("no input throws — the failure is always on the Result channel", () => {
    for (const raw of ["", "{nope", "undefined", "NaN", "{'a':1}", '{"a":1}garbage']) {
      expect(() => parseJson<unknown>(raw)).not.toThrow();
    }
  });

  test("`null` parses to ok(null) — JSON's null is a value, not a failure", () => {
    // Documented boundary behavior: callers that treat null as absent narrow it themselves.
    expect(parseJson<unknown>("null")).toEqual({ ok: true, value: null });
  });
});

/**
 * `parseUrl` is the one caught `new URL(...)` in the codebase. Its four call sites all discard the
 * message and fall back to the raw input, so the property that matters is the same one `parseJson`
 * has: **no input shape escapes as a throw**, because each of those call sites relies on getting a
 * value back rather than having to guard the guard.
 */
describe("parseUrl — the one caught `new URL`", () => {
  test("parses the real server-base shapes the CLI resolves", () => {
    for (const raw of ["ws://localhost:3001", "wss://host:443/ws/game", "http://example.test", "https://a.b/c?d=1#e"]) {
      expect(parseUrl(raw).ok).toBe(true);
    }
  });

  test("returns err — never throws — for every way a server base goes bad", () => {
    // `""` is the live case: an env var set to empty. `example.test` is a hostname typed
    // without a scheme, which is the most common way a `--server` flag goes wrong.
    for (const raw of ["", "   ", "not a url", "://missing-scheme", "ws://", "example.test"]) {
      expect(() => parseUrl(raw)).not.toThrow();
      expect(parseUrl(raw).ok).toBe(false);
    }
  });

  test("TRAP: `host:port` without a scheme PARSES, as scheme `host:` with an empty host", () => {
    // Measured, not assumed. WHATWG reads `localhost:3001` as protocol `localhost:` + an
    // EMPTY host + path `3001` — an opaque-path (cannot-be-a-base) URL — so a
    // `--server localhost:3001` / `LVTT_SERVER=localhost:3001` does NOT take the unparseable
    // fallback path. Pinned here so the next reader doesn't assume the guard catches it: on an
    // opaque-path URL a caller's `pathname = ""` strip is a silent NO-OP, and `.origin` is the
    // literal string `"null"`, which is how this shape used to reach the network as garbage.
    //
    // `parseUrl` is not the thing that fixes it, and shouldn't be — it validates the *parse*,
    // not whether you should connect. `cli/src/wsRoundTrip.ts`'s `normalizeSchemelessUrl` is
    // what now catches this upstream, giving a scheme-less `host[:port]` a real `ws://`/`wss://`
    // scheme (and saying so on stderr) before either resolver sees it. These assertions pin
    // WHATWG's behaviour and stay green regardless.
    const r = parseUrl("localhost:3001");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.protocol).toBe("localhost:");
    expect(r.value.host).toBe("");
    expect(r.value.pathname).toBe("3001");
  });

  test("the relative form resolves against a base", () => {
    const r = parseUrl("/ws/game", "ws://localhost:3001");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.pathname).toBe("/ws/game");
  });

  test("a parsed URL is mutable — the call sites rewrite protocol/pathname on the returned value", () => {
    const r = parseUrl("wss://host:443/ws/game?x=1#y");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    r.value.protocol = "https:";
    r.value.pathname = "";
    r.value.search = "";
    r.value.hash = "";
    expect(r.value.toString().replace(/\/$/, "")).toBe("https://host");
  });
});

/**
 * `errorMessage` is the message-extraction half of every `catch` in the repo. The cases that
 * matter are the NON-`Error` ones: a thrown string, a thrown object, `undefined`, and a value
 * whose `toString` is hostile — because those are what a bare `err.message` would render as
 * `undefined` and what a bare `String(err)` renders as `"Error: …"` for the `Error` case.
 */
describe("errorMessage", () => {
  test("an Error yields its bare message, without the class-name prefix String() would add", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage(new TypeError("nope"))).toBe("nope");
    expect(String(new Error("boom"))).toBe("Error: boom"); // the arm we deliberately do NOT take
  });

  test("a subclass carrying extra fields still yields just the message", () => {
    class LoginError extends Error {
      constructor(message: string, readonly reason: string) {
        super(message);
      }
    }
    expect(errorMessage(new LoginError("rejected (401)", "bad_credential"))).toBe("rejected (401)");
  });

  test("non-Error throws are stringified rather than becoming undefined", () => {
    expect(errorMessage("a bare string")).toBe("a bare string");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(undefined)).toBe("undefined");
    expect(errorMessage(null)).toBe("null");
    expect(errorMessage({ code: "ENOENT" })).toBe("[object Object]");
  });

  test("it is what parseJson and parseUrl report, so the wrappers and the call sites agree", () => {
    const bad = parseJson("{");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(typeof bad.error).toBe("string");
    const badUrl = parseUrl("://");
    expect(badUrl.ok).toBe(false);
    if (!badUrl.ok) expect(typeof badUrl.error).toBe("string");
  });
});

/**
 * `httpOriginOf` is the deduped `httpOriginFromWs`/`httpOrigin` pair. The behaviour worth
 * pinning is the scheme mapping (secure in ⇒ secure out) and that an unparseable input comes
 * back untouched, because both call sites rely on `fetch` surfacing that error rather than
 * this helper inventing one.
 */
describe("httpOriginOf", () => {
  test("ws maps to http and wss to https", () => {
    expect(httpOriginOf("ws://localhost:3001")).toBe("http://localhost:3001");
    expect(httpOriginOf("wss://play.example:443")).toBe("https://play.example");
  });

  test("an http(s) input keeps its own security level", () => {
    expect(httpOriginOf("http://localhost:3001")).toBe("http://localhost:3001");
    expect(httpOriginOf("https://play.example")).toBe("https://play.example");
  });

  test("path, query and fragment are stripped so the caller owns the suffix", () => {
    expect(httpOriginOf("ws://localhost:3001/ws/game?x=1#y")).toBe("http://localhost:3001");
  });

  test("an unparseable base comes back unchanged, for fetch to reject on its own terms", () => {
    expect(httpOriginOf("not a url")).toBe("not a url");
    expect(httpOriginOf("")).toBe("");
  });

  test("the `host:port` trap lands here too, and MEASURES benign — pinned, not fixed", () => {
    // `localhost:3001` parses (protocol `localhost:`, empty host, path `3001` — see the
    // parseUrl suite above), so this does NOT take the unparseable-fallback branch. It comes
    // back unchanged anyway, for a reason worth writing down: WHATWG forbids reassigning
    // `protocol` between a non-special and a special scheme, and forbids setting `pathname` on
    // an opaque-path URL, so BOTH mutations are silently ignored and `toString()` returns the
    // input. Net effect is identical to the fallback branch, and identical before and after the
    // Phase 3 dedupe — `fetch` still gets `localhost:3001/api/game/login` and rejects it itself.
    expect(httpOriginOf("localhost:3001")).toBe("localhost:3001");
  });
});
