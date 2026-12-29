// Process-group teardown for `scripts/e2e.ts` (and `scripts/test.ts`'s shards): every flow runs as the leader of its OWN process
// group, and the runner kills that whole group when the flow ends and on any runner exit.
//
// WHY: a flow is `bun test` → backend + Playwright Chrome (itself a tree of helpers). Killing only
// the `bun test` pid — or killing the runner and letting the child notice — leaves the Chrome tree
// reparented to PID 1, where it looks exactly like a live e2e session holding the Chrome token. A
// process group names the whole tree at once: `kill(-pgid)` reaches every descendant that did not
// setsid itself, whatever its parent is now.
//
// `detached: true` is what makes the group (Bun calls `setsid()`). The cost is that a terminal ^C
// no longer reaches the flow directly, so `installReaper` forwards SIGINT/SIGTERM/SIGHUP as a group
// kill and then exits; its `exit` hook covers every other way out (`process.exit`, a throw).
// Kept in its own module so `frontend/e2e/reap.pin.test.ts` can exercise it without importing the
// runner, whose top level builds the SPA and spawns flows.

/** Kill every process in group `pgid`. Returns false when the group is already empty. */
export function killGroup(pgid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
}

/** `Bun.spawn` with piped stdout/stderr, but the child leads a new process group whose id is its pid. */
export function spawnInGroup(cmd: string[], opts: { env?: Record<string, string | undefined>; cwd?: string } = {}) {
  return Bun.spawn(cmd, { env: opts.env, cwd: opts.cwd, stdout: "pipe", stderr: "pipe", detached: true });
}

const FORWARDED: Record<string, number> = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };

export type Reaper = {
  /** Start owning group `pgid`: it is killed if the runner exits while it is tracked. */
  track(pgid: number): void;
  /** Kill whatever is left of group `pgid` (the flow's stragglers) and stop tracking it. */
  release(pgid: number): void;
};

/** Install the runner's signal and exit hooks. Call once, before spawning any flow. */
export function installReaper(label = "e2e"): Reaper {
  const live = new Set<number>();
  const reapAll = () => {
    for (const pgid of live) killGroup(pgid);
    live.clear();
  };
  for (const [signal, num] of Object.entries(FORWARDED)) {
    process.on(signal, () => {
      process.stderr.write(`\n[${label}] ${signal}: killing ${live.size} child process group(s)\n`);
      reapAll();
      process.exit(128 + num);
    });
  }
  process.on("exit", reapAll);
  return {
    track: (pgid) => void live.add(pgid),
    release: (pgid) => {
      killGroup(pgid);
      live.delete(pgid);
    },
  };
}
