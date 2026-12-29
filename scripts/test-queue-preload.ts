// Queues a hand-run browser flow: a `bun test` whose argv names a `*.e2e.ts` takes one `e2e` slot
// from the machine-wide queue (`./test-queue-lib`) before any test file loads, and waits in line
// when none is free. Under a runner (`bun run e2e`) LVTT_QUEUE_HELD=1 is set and this does nothing.
//
// Preloaded by `./test-preload.ts` (repo root) and by `frontend/bunfig.toml`, because bun reads
// bunfig from the cwd only: `cd frontend && bun test ./e2e/x.e2e.ts` never sees the root one.
// A preload's top-level await doesn't count against bun's test timeout.
//
// Not covered: a substring run (`bun test login`) and probes. Wrap those in
// `bun run queue run e2e 1 -- <cmd>`.
import { afterAll } from "bun:test";
import { acquire } from "./test-queue-lib";

if (process.argv.some((arg) => arg.endsWith(".e2e.ts"))) {
  const held = await acquire("e2e", 1, { cmd: ["bun test", ...process.argv.slice(2)].join(" ") });
  // `bun test` never fires process "exit" hooks; a preload's global afterAll does run. (If it
  // doesn't, the process exit still drops the ticket's lock and the next reap deletes it.)
  afterAll(() => held.release());
}
