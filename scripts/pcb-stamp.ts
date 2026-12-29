// Run stamps for the workspace's loopback-PCB log (workspace `projects/loopback-pcb-leak.md`).
//
// macOS 26 leaks kernel TCP PCBs until loopback degrades (the loopback trap in the workspace's
// `agents/memories/e2e-validation.md`). A launchd sampler appends a line a minute to
// `loopback-pcb.jsonl` at the workspace root; `bun run e2e` and `bun run test` append
// `run_start` / `run_end` lines here so PCB jumps can be matched to the run that caused them.
// Each stamp carries the pcbcount read at that instant, so a run's own cost is end minus start.
//
// A stamp is a synchronous append plus one `sysctl` read: it never opens a socket and never
// throws, so it cannot fail or slow a run. Outside the workspace layout (no sampler beside
// `worktrees/`) and without `PCB_LOG`, it is a no-op.

import { appendFileSync, existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const workspaceRoot = resolve(repoRoot, "../..");
const logPath =
  process.env.PCB_LOG ??
  (existsSync(join(workspaceRoot, "scripts/pcb-sample")) ? join(workspaceRoot, "loopback-pcb.jsonl") : null);

function pcbcount(): number | null {
  if (process.platform !== "darwin") return null;
  const out = Bun.spawnSync(["/usr/sbin/sysctl", "-n", "net.inet.tcp.pcbcount"], { stderr: "ignore" });
  const n = Number(out.stdout.toString().trim());
  return out.exitCode === 0 && Number.isFinite(n) ? n : null;
}

export function pcbStamp(event: "run_start" | "run_end", suite: string, exit?: number): void {
  if (logPath === null) return;
  try {
    const line = {
      ts: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      event,
      suite,
      ...(exit === undefined ? {} : { exit }),
      pcbcount: pcbcount(),
      worktree: basename(repoRoot),
      pid: process.pid,
    };
    appendFileSync(logPath, `${JSON.stringify(line)}\n`);
  } catch {
    // Instrumentation only: a failed stamp must never touch the run.
  }
}
