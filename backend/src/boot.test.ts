/**
 * Boot invariants:
 *   - boot **fails** without a GM credential (host key present-but-blank);
 *   - boot **succeeds** (default `"gm"`) when the credential is unset, so memory-mode dev
 *     and a fresh world still boot — the "no accidental deadlock" guarantee;
 *   - a **zero-player** world boots but yields a loud warning; a world with a player slot
 *     boots quietly.
 */
import { describe, expect, test } from "bun:test";
import { isAbsolute, join } from "node:path";
import type { ActorRole } from "@lancer-vtt/domain";
import { resolveHostKey, noPlayerSlotsWarning, resolveWorldDir, isAllowedWsOrigin } from "./boot";

const slot = (role: ActorRole) => ({ role });

describe("resolveHostKey — boot requires a GM credential", () => {
  test("unset → defaults to \"gm\" (memory-mode dev + fresh world still boot)", () => {
    expect(resolveHostKey(undefined)).toBe("gm");
  });

  test("a non-empty operator key is used verbatim (trimmed)", () => {
    expect(resolveHostKey("secret")).toBe("secret");
    expect(resolveHostKey("  spaced  ")).toBe("spaced");
  });

  test("present-but-blank → throws a descriptive fail-to-boot (no GM ⇒ deadlock refused)", () => {
    expect(() => resolveHostKey("")).toThrow(/refusing to boot without a GM credential/);
    expect(() => resolveHostKey("   ")).toThrow(/LVTT_HOST_KEY is set but empty/);
  });
});

describe("noPlayerSlotsWarning — zero-player world boots but warns", () => {
  test("no slots at all → warns (a bare/fresh world)", () => {
    const warning = noPlayerSlotsWarning({});
    expect(warning).not.toBeNull();
    expect(warning).toContain("lvtt game define-slot");
  });

  test("only a gm slot, no players → warns", () => {
    expect(noPlayerSlotsWarning({ gm: slot("gm") })).toContain("no players defined");
  });

  test("at least one player slot → no warning (boots quietly)", () => {
    expect(noPlayerSlotsWarning({ gm: slot("gm"), alice: slot("player") })).toBeNull();
  });
});

describe("resolveWorldDir — the server always resolves a world folder", () => {
  // A stand-in for `index.ts`'s `import.meta.dir` (backend/src/), kept absolute so the
  // default resolves to an absolute repo-root-relative path independent of cwd.
  const MODULE_DIR = "/srv/lancer-vtt/backend/src";

  test("unset → <repo-root>/world resolved from the module dir, not cwd", () => {
    expect(resolveWorldDir(undefined, MODULE_DIR)).toBe(join(MODULE_DIR, "..", "..", "world"));
    // ...and that lands on the repo root's `world/` (up two from backend/src/).
    expect(resolveWorldDir(undefined, MODULE_DIR)).toBe("/srv/lancer-vtt/world");
  });

  test("blank/whitespace → same default (treated as unset)", () => {
    expect(resolveWorldDir("", MODULE_DIR)).toBe("/srv/lancer-vtt/world");
    expect(resolveWorldDir("   ", MODULE_DIR)).toBe("/srv/lancer-vtt/world");
  });

  test("explicit absolute LVTT_WORLD wins, verbatim (trimmed)", () => {
    expect(resolveWorldDir("/tmp/foo", MODULE_DIR)).toBe("/tmp/foo");
    expect(resolveWorldDir("  /tmp/foo  ", MODULE_DIR)).toBe("/tmp/foo");
  });

  test("explicit relative LVTT_WORLD is made absolute (against cwd)", () => {
    const out = resolveWorldDir("my-world", MODULE_DIR);
    expect(isAbsolute(out)).toBe(true);
    expect(out).toBe(join(process.cwd(), "my-world"));
  });
});

describe("isAllowedWsOrigin — ws upgrade Origin guard (rest-login-handshake, Phase 2)", () => {
  test("a missing/empty Origin is allowed (non-browser client: CLI, tests, server-to-server)", () => {
    expect(isAllowedWsOrigin(undefined, undefined)).toBe(true);
    expect(isAllowedWsOrigin("", undefined)).toBe(true);
    expect(isAllowedWsOrigin(undefined, "https://play.example")).toBe(true);
  });

  test("dev default (no allowlist): loopback origins allowed, foreign rejected", () => {
    expect(isAllowedWsOrigin("http://localhost:5173", undefined)).toBe(true);
    expect(isAllowedWsOrigin("http://localhost:3001", undefined)).toBe(true);
    expect(isAllowedWsOrigin("http://127.0.0.1:8080", undefined)).toBe(true);
    expect(isAllowedWsOrigin("http://evil.example", undefined)).toBe(false);
    expect(isAllowedWsOrigin("https://play.example", undefined)).toBe(false);
  });

  test("an explicit allowlist matches exactly (and is the only thing allowed)", () => {
    const allow = "https://play.example, https://staging.example";
    expect(isAllowedWsOrigin("https://play.example", allow)).toBe(true);
    expect(isAllowedWsOrigin("https://staging.example", allow)).toBe(true);
    // Loopback is NOT auto-allowed once an allowlist is configured (production posture).
    expect(isAllowedWsOrigin("http://localhost:5173", allow)).toBe(false);
    expect(isAllowedWsOrigin("https://evil.example", allow)).toBe(false);
  });

  test("an unparseable Origin is rejected (dev default)", () => {
    expect(isAllowedWsOrigin("not a url", undefined)).toBe(false);
  });
});
