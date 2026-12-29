/**
 * Unit tests for the `lvtt directive` CLI — the pure dispatch + URL
 * resolution that don't need a live server. The end-to-end ws round-trip (the GM
 * firing real directives at live clients) is the headless `cli/proofs/directive.test.ts`
 * proof + the real-ws `backend/src/directives.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";
import { DEFAULT_GAME_URL, resolveGameUrl } from "./game-directive";
import { runDirective } from "./directive-cli";

describe("directive — game-room URL resolution", () => {
  test("defaults to the dev backend game path; honors --url and appends the path", () => {
    expect(resolveGameUrl(undefined, {})).toBe(DEFAULT_GAME_URL);
    expect(resolveGameUrl(undefined, { LVTT_URL: "ws://host:9 " .trim() })).toBe("ws://host:9/ws/game");
    // A full path is left as-is.
    expect(resolveGameUrl("ws://host:9/ws/game", {})).toBe("ws://host:9/ws/game");
  });
  // cli-socket-url-resolution: an LVTT_URL exported for the encounter socket (the proofs
  // harness) is a server base, never a socket to dial verbatim; LVTT_SERVER outranks it.
  test("derives /ws/game from the server base, never another room's LVTT_URL path", () => {
    expect(resolveGameUrl(undefined, { LVTT_URL: "ws://host:9/ws/encounter" })).toBe("ws://host:9/ws/game");
    expect(resolveGameUrl(undefined, { LVTT_SERVER: "ws://s:1", LVTT_URL: "ws://u:2/ws/encounter" })).toBe("ws://s:1/ws/game");
    expect(resolveGameUrl(undefined, {}, "ws://flag:3")).toBe("ws://flag:3/ws/game");
  });
});

describe("directive — usage errors (no connection needed)", () => {
  test("missing verb is a usage error", async () => {
    const code = await runDirective(parseArgs(["directive"]), true, {});
    expect(code).toBe(2);
  });

  test("unknown verb is a usage error", async () => {
    const code = await runDirective(parseArgs(["directive", "teleport"]), true, {});
    expect(code).toBe(2);
  });

  test("navigate is gone: the screen pin was removed (director-build), so it is an unknown verb", async () => {
    const code = await runDirective(parseArgs(["directive", "navigate", "--screen", "x"]), true, {});
    expect(code).toBe(2);
  });

  test("banner with an unknown --tone is a usage error (before any connection)", async () => {
    const code = await runDirective(parseArgs(["directive", "banner", "--text", "x", "--tone", "loud"]), true, {});
    expect(code).toBe(2);
  });

  test("banner without --text or --clear is a usage error", async () => {
    const code = await runDirective(parseArgs(["directive", "banner"]), true, {});
    expect(code).toBe(2);
  });

  test("fx without a type is a usage error", async () => {
    const code = await runDirective(parseArgs(["directive", "fx"]), true, {});
    expect(code).toBe(2);
  });

  test("--target all combined with a specific slot is a usage error", async () => {
    const code = await runDirective(
      parseArgs(["directive", "glitch", "--target", "all", "--target", "alice"]),
      true,
      {},
    );
    expect(code).toBe(2);
  });

  test("fx with malformed --payload JSON is a usage error", async () => {
    const code = await runDirective(parseArgs(["directive", "fx", "shake", "--payload", "{not json"]), true, {});
    expect(code).toBe(2);
  });

  // player-credential Phase 2.1/2.4: `resolveCredential` runs before any connection is
  // opened, so a malformed --as/--host-key combination is a usage error even against an
  // unreachable server (no live backend needed for this test).
  test("--as and --host-key together is a usage error (CredentialUsageError -> EXIT.usage), never a transport error", async () => {
    const code = await runDirective(
      parseArgs(["directive", "glitch", "--as", "alice", "--host-key", "gm", "--url", "ws://localhost:1"]),
      true,
      {},
    );
    expect(code).toBe(2);
  });
});
