/**
 * DOM-REALM CONTAINMENT PIN — every test file that installs a happy-DOM realm must take it back down.
 *
 * `@happy-dom/global-registrator`'s `register()` is process-global and permanent: it
 * `defineProperty`s happy-DOM's versions of ~every DOM global (`Response`, `Request`, `Headers`,
 * `fetch`, `WebSocket`, `document`, …) onto `globalThis`. `scripts/test.ts` spawns ONE `bun test`
 * per shard, so a whole shard shares one process — every file that runs after an unpaired
 * `register()` inherits a DOM realm it never asked for.
 *
 * **The damage is cross-realm `Response`, NOT `WebSocket`.** This is the part that sends debuggers
 * to the wrong file. The real-ws integration tests re-serve the backend through `Bun.serve`, whose
 * handler returns `new Response(...)` resolved off the global. Under happy-DOM that global is
 * happy-DOM's `Response`, and Bun rejects it as foreign:
 *
 *     error: Expected a Response object, but received 'Response { bodyUsed: false, ... }'
 *
 * The error names the right class and still fails, which is why it reads as nonsense at the failure
 * site. Don't chase the backend, and don't chase `WebSocket`.
 *
 * **Why a pin and not a convention.** Without it, containment rests on *filename collation* alone.
 * `bun test` walks files in path order (ASCII, capitals first), so registrator files under
 * `frontend/src/routes/` sort after every `frontend/src/lib/` test and their poison lands only on
 * files that already wanted a DOM. That is luck, and it expires the moment someone adds a file that
 * sorts earlier — `RoomInspector.flow.test.tsx` under `lib/` sorts before
 * `remoteEncounter.integration.test.ts` (`R` < `r`).
 *
 * **The required shape** (`lib/encounter/RoomInspector.flow.test.tsx` is the worked example):
 *
 *     const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
 *     if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
 *     // …
 *     afterAll(async () => {
 *       if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
 *     });
 *
 * The ownership guard is not decoration. `unregister()` restores the property descriptors captured
 * at register time, so an *unguarded* unregister tears down a realm an earlier file may still be
 * using. Only the file that registered may unregister.
 *
 * **Scope: what `bun test` discovers.** The walk covers `*.test.ts(x)` / `*.spec.ts(x)` across the
 * whole repo, not just `frontend/`, because the poison is per-shard-process and a registrator under
 * `backend/src` would land in the shard that is almost entirely `Bun.serve`. The `*.e2e.ts` browser
 * flows are deliberately out of scope — `bun run e2e` runs each flow in its own process.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, test } from "bun:test";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** This file's own path — it quotes the registrator specifier in prose and must not flag itself. */
const SELF = relative(REPO_ROOT, import.meta.path).split(sep).join("/");

/**
 * Files permitted to leave a happy-DOM realm installed for the rest of their shard.
 *
 * **Empty is the healthy resting state.** The mechanism exists so the escape hatch is written down
 * rather than improvised, not because it is expected to be used. An entry must carry a `reason`
 * explaining what breaks if the file contains its realm; "it was easier" is not a reason.
 */
const ALLOWLIST: { path: string; reason: string }[] = [];

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "world",
  ".bare",
]);

const TEST_SUFFIXES = [".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx"];

/** An import (static or dynamic) of the registrator module — not a mere mention in prose. */
const IMPORTS_REGISTRATOR = /(?:from|import\s*\()\s*["']@happy-dom\/global-registrator["']/;

/** `const NAME = !GlobalRegistrator.isRegistered;` — captures the ownership flag's identifier. */
const OWNERSHIP_FLAG = /const\s+([A-Za-z_$][\w$]*)\s*=\s*!\s*GlobalRegistrator\s*\.\s*isRegistered\b/;

const UNREGISTER_CALL = /GlobalRegistrator\s*\.\s*unregister\s*\(/;

type Verdict =
  | { ok: true }
  | { ok: false; problem: string };

/** Classify one file's source. Pure, so the inline fixtures below can exercise it directly. */
export function classifySource(source: string): Verdict {
  if (!IMPORTS_REGISTRATOR.test(source)) return { ok: true };

  const flag = OWNERSHIP_FLAG.exec(source);
  if (flag === null) {
    return {
      ok: false,
      problem:
        "registers a happy-DOM realm without an ownership flag — expected " +
        "`const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;`",
    };
  }

  const flagName = flag[1]!;
  if (!UNREGISTER_CALL.test(source)) {
    return { ok: false, problem: "registers a happy-DOM realm and never calls GlobalRegistrator.unregister()" };
  }

  // The unregister must be guarded by the same flag — an unguarded one tears down a realm an
  // earlier file may still be using.
  const guarded = source
    .split("\n")
    .some((line) => UNREGISTER_CALL.test(line) && line.includes(flagName));
  if (!guarded) {
    return {
      ok: false,
      problem: `calls GlobalRegistrator.unregister() without guarding it on \`${flagName}\` — only the file that registered may unregister`,
    };
  }

  return { ok: true };
}

function walkTestFiles(dir: string, out: string[]): void {
  // `isDirectory()` is false for a symlink, so the workspace's `projects/`/`roadmap/` symlinks are
  // skipped rather than followed out of the repo.
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkTestFiles(join(dir, entry.name), out);
    } else if (entry.isFile() && TEST_SUFFIXES.some((s) => entry.name.endsWith(s))) {
      out.push(join(dir, entry.name));
    }
  }
}

const scanned: string[] = [];
walkTestFiles(REPO_ROOT, scanned);

const allowed = new Set(ALLOWLIST.map((e) => e.path));

const registrators: string[] = [];
const violations: { path: string; problem: string }[] = [];
for (const absolute of scanned) {
  const path = relative(REPO_ROOT, absolute).split(sep).join("/");
  if (path === SELF) continue;
  const source = readFileSync(absolute, "utf8");
  if (!IMPORTS_REGISTRATOR.test(source)) continue;
  registrators.push(path);
  if (allowed.has(path)) continue;
  const verdict = classifySource(source);
  if (!verdict.ok) violations.push({ path, problem: verdict.problem });
}

describe("DOM-realm containment", () => {
  test("every happy-DOM registrator file unregisters its own realm", () => {
    const report = violations
      .map((v) => `  ${v.path}\n      ${v.problem}`)
      .join("\n");
    expect(
      violations.length === 0 ? "" : report,
      "A test file installs a happy-DOM realm and leaves it installed for the rest of its `bun test` " +
        "shard. Every file that runs after it inherits happy-DOM's `Response`/`fetch`/`WebSocket`, and " +
        "any test that re-serves the backend through `Bun.serve` then fails with " +
        "`Expected a Response object, but received 'Response { ... }'` — an error that names the right " +
        "class, still fails, and points nowhere near the cause. Fix by pairing the registration:\n" +
        "    const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;\n" +
        "    if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();\n" +
        "    afterAll(async () => { if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister(); });\n" +
        "See this file's header for the full mechanism. Offending files:",
    ).toBe("");
  });

  test("every allowlist entry names a real registrator file and carries a reason", () => {
    // Self-draining, like `EXPECTED_RED_FLOWS` in scripts/e2e-flows.ts: a stale entry fails rather
    // than silently exempting nothing.
    for (const entry of ALLOWLIST) {
      expect(registrators, `allowlisted path is not a happy-DOM registrator file: ${entry.path}`).toContain(entry.path);
      expect(entry.reason.trim().length, `allowlist entry ${entry.path} has an empty reason`).toBeGreaterThan(0);
    }
  });

  test("the walk actually reaches the test suite", () => {
    // A walker that silently finds nothing would make the pin above a test that cannot fail. Assert
    // it sees a real suite and at least one real registrator, rather than a hard count that rots.
    expect(scanned.length).toBeGreaterThan(100);
    expect(registrators.length).toBeGreaterThan(0);
  });
});

describe("DOM-realm containment classifier", () => {
  const REGISTER_IMPORT = 'import { GlobalRegistrator } from "@happy-dom/global-registrator";\n';

  test("passes a file with the guarded register/unregister pair", () => {
    const source =
      REGISTER_IMPORT +
      "const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;\n" +
      "if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();\n" +
      "afterAll(async () => { if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister(); });\n";
    expect(classifySource(source)).toEqual({ ok: true });
  });

  test("fails the uncontained idiom this pin exists to catch", () => {
    const source =
      REGISTER_IMPORT + "if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();\n";
    const verdict = classifySource(source);
    expect(verdict.ok).toBe(false);
  });

  test("fails a register/unregister pair whose unregister is unguarded", () => {
    const source =
      REGISTER_IMPORT +
      "const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;\n" +
      "if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();\n" +
      "afterAll(async () => { await GlobalRegistrator.unregister(); });\n";
    const verdict = classifySource(source);
    expect(verdict.ok).toBe(false);
  });

  test("ignores a file that only mentions the registrator in prose", () => {
    // `noDynamicImport.pin.test.ts` and `lib/sfx/gesturePrime.pin.test.ts` both discuss
    // `GlobalRegistrator` at length without importing it. Neither may be flagged.
    const source = "/** happy-DOM's GlobalRegistrator.register() is process-wide. */\nexport const x = 1;\n";
    expect(classifySource(source)).toEqual({ ok: true });
  });
});
