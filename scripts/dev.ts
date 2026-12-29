#!/usr/bin/env bun
// Dev launcher: parses `--portOffset N` and runs the workspace dev tasks with a
// uniform port shift so multiple full stacks can run side by side.
//
//   bun run dev                  # backend :3001, frontend :5173
//   bun run dev --portOffset 1   # backend :3002, frontend :5174  (-> proxies :3002)
//   bun run dev -o 2             # backend :3003, frontend :5175  (-> proxies :3003)
//
// The offset is passed to the child tasks as LVTT_PORT_OFFSET; backend
// (src/index.ts) and frontend (vite.config.ts) each apply it to their base port.

function parsePortOffset(argv: string[]): number {
  // Accept `--portOffset N`, `--portOffset=N`, `-o N`, `-o=N`, and a leading `--`.
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  for (let i = 0; i < args.length; i++) {
    // `i < args.length` already guarantees this index is populated; `!` is the house idiom
    // under `noUncheckedIndexedAccess` (~2502 existing `]!` sites across backend/packages/frontend).
    const arg = args[i]!;
    const m = arg.match(/^(?:--portOffset|-o)(?:=(.*))?$/);
    if (!m) continue;
    const raw = m[1] ?? args[++i];
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      console.error(`dev: --portOffset expects a non-negative integer, got ${JSON.stringify(raw)}`);
      process.exit(1);
    }
    return n;
  }
  return 0;
}

const offset = parsePortOffset(process.argv.slice(2));

const child = Bun.spawn(["bun", "--filter", "*", "dev"], {
  stdio: ["inherit", "inherit", "inherit"],
  env: { ...process.env, LVTT_PORT_OFFSET: String(offset) },
});

process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));

process.exit(await child.exited);

// This file uses top-level `await` but has no imports or exports, so TypeScript does not
// treat it as a module (TS1375). The empty export makes it one; it emits nothing.
export {};
