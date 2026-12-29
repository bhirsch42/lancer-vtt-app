/**
 * Guard: the machine-wide test queue (`../../scripts/test-queue-lib.ts`) holds its capacity, admits
 * in strict FIFO order, reclaims a dead holder's slots, survives a crash inside its mutex, and runs
 * the command anyway when it is broken or switched off.
 *
 * flock semantics only show up across processes, so every case spawns real `test-queue run`
 * subprocesses against a temp `LVTT_QUEUE_DIR` and a `fake` resource. They never touch the real
 * queue, which matters because `bun run test` (which runs this file) already holds a real `test`
 * slot. Plain `.test.ts` in `frontend/e2e/` for the same reason as `reap.pin.test.ts`: it runs in
 * the ordinary `bun run test` shard.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { formatStatus, nextAdmission, type Ticket } from "../../scripts/test-queue-lib";

setDefaultTimeout(30_000);

const CLI = resolve(import.meta.dir, "../../scripts/test-queue.ts");
const FRONTEND = resolve(import.meta.dir, "..");
const REPO = resolve(import.meta.dir, "../..");

let tmp: string;
let spawned: Bun.Subprocess[] = [];

afterEach(() => {
  for (const proc of spawned) proc.kill("SIGKILL");
  spawned = [];
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

function setup(capacity: number): { dir: string; log: string; env: Record<string, string | undefined> } {
  tmp = mkdtempSync(join(tmpdir(), "lvtt-queue-test-"));
  const dir = join(tmp, "q");
  // The suite runs under a real held slot; the queue under test must not see it.
  const { LVTT_QUEUE_HELD: _held, LVTT_QUEUE: _off, ...env } = process.env;
  const out = { dir, log: join(tmp, "log"), env: { ...env, LVTT_QUEUE_DIR: dir } };
  writeFileSync(out.log, "");
  cli(out.env, ["set-capacity", "fake", String(capacity)]);
  return out;
}

function cli(env: Record<string, string | undefined>, args: string[]) {
  const r = Bun.spawnSync(["bun", CLI, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

/** `test-queue run fake <weight> -- sh -c <script>`, tracked for cleanup. */
function run(env: Record<string, string | undefined>, weight: number, script: string): Bun.Subprocess<"ignore", "pipe", "pipe"> {
  const proc = Bun.spawn(["bun", CLI, "run", "fake", String(weight), "--", "sh", "-c", script], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  spawned.push(proc);
  return proc;
}

/** A probe that stamps `start <id>` / `end <id>` around a short sleep. */
const probe = (log: string, id: string, sleepS = 0.3) =>
  `echo "start ${id}" >> ${log}; sleep ${sleepS}; echo "end ${id}" >> ${log}`;

const logLines = (log: string) => readFileSync(log, "utf8").split("\n").filter(Boolean);
const starts = (log: string) => logLines(log).filter((l) => l.startsWith("start ")).map((l) => l.slice(6));
const ticketCount = (dir: string) => (existsSync(join(dir, "tickets")) ? readdirSync(join(dir, "tickets")).length : 0);

async function waitUntil(pred: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

/** The most weight running at once, read from the probes' start/end stamps in log order. */
function peakWeight(log: string, weights: Record<string, number>): number {
  let running = 0;
  let peak = 0;
  for (const line of logLines(log)) {
    const [event, id] = line.split(" ") as [string, string];
    running += event === "start" ? weights[id]! : -weights[id]!;
    peak = Math.max(peak, running);
  }
  return peak;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("admission (pure)", () => {
  const t = (seq: number, weight: number, state: Ticket["state"]): Ticket => ({
    seq,
    resource: "e2e",
    weight,
    state,
    pid: 1,
    worktree: "wt",
    cmd: "bun run e2e",
    enqueuedAt: 0,
    admittedAt: state === "holding" ? 0 : null,
    pgids: [],
  });

  test("a 1-slot waiter never jumps a blocked 2-slot head", () => {
    expect(nextAdmission([t(1, 2, "holding"), t(2, 2, "waiting"), t(3, 1, "waiting")], "e2e", 3)).toBeNull();
  });

  test("the head starts when it fits", () => {
    expect(nextAdmission([t(1, 1, "holding"), t(2, 2, "waiting"), t(3, 1, "waiting")], "e2e", 3)?.seq).toBe(2);
  });

  test("the status block lists holders, then waiters with their place", () => {
    const text = formatStatus([t(4, 2, "holding"), t(5, 1, "waiting")], { capacity: { e2e: 3 } }, 61_000);
    expect(text.split("\n")[0]).toBe("e2e  2/3 held, 1 waiting");
    expect(text).toMatch(/HOLD #4 w2 .* 1m01s$/m);
    expect(text).toMatch(/WAIT #5 w1 .* 1st in line, 1m01s$/m);
  });
});

describe("test-queue run (multi-process)", () => {
  test("six 1-slot runs at capacity 2 never exceed 2, and all complete", async () => {
    const { log, env } = setup(2);
    const ids = ["a", "b", "c", "d", "e", "f"];
    const procs = ids.map((id) => run(env, 1, probe(log, id)));
    const codes = await Promise.all(procs.map((p) => p.exited));
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    expect(starts(log).sort()).toEqual(ids);
    const peak = peakWeight(log, Object.fromEntries(ids.map((id) => [id, 1])));
    expect(peak).toBeLessThanOrEqual(2);
    // Non-vacuous: the queue did run two at once.
    expect(peak).toBe(2);
  });

  test("mixed weights (2, 1, 1, 2) at capacity 3 never exceed 3", async () => {
    const { log, env } = setup(3);
    const weights = { a: 2, b: 1, c: 1, d: 2 };
    const procs = Object.entries(weights).map(([id, w]) => run(env, w, probe(log, id, 0.4)));
    expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
    expect(starts(log).sort()).toEqual(["a", "b", "c", "d"]);
    expect(peakWeight(log, weights)).toBeLessThanOrEqual(3);
  });

  test("waiters start in enqueue order", async () => {
    const { dir, log, env } = setup(1);
    const gate = join(tmp, "gate");
    const holder = run(env, 1, `echo "start h" >> ${log}; while [ ! -f ${gate} ]; do sleep 0.05; done; echo "end h" >> ${log}`);
    await waitUntil(() => starts(log).includes("h"), "the holder to start");
    const waiters = ["w1", "w2", "w3"].map((id, i) => ({ id, i }));
    const procs = [holder];
    for (const { id, i } of waiters) {
      procs.push(run(env, 1, probe(log, id, 0.1)));
      await waitUntil(() => ticketCount(dir) === i + 2, `${id}'s ticket`);
    }
    writeFileSync(gate, "");
    expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
    expect(logLines(log)).toEqual(["start h", "end h", "start w1", "end w1", "start w2", "end w2", "start w3", "end w3"]);
  });

  test("a 1-slot waiter does not jump a blocked 2-slot head", async () => {
    const { dir, log, env } = setup(2);
    const gate = join(tmp, "gate");
    const a = run(env, 1, `echo "start a" >> ${log}; while [ ! -f ${gate} ]; do sleep 0.05; done; echo "end a" >> ${log}`);
    await waitUntil(() => starts(log).includes("a"), "a to start");
    // b needs both slots, so it waits behind a; c would fit beside a but is behind b.
    const b = run(env, 2, probe(log, "b"));
    await waitUntil(() => ticketCount(dir) === 2, "b's ticket");
    const c = run(env, 1, probe(log, "c"));
    await waitUntil(() => ticketCount(dir) === 3, "c's ticket");
    // Two polls and slack: long enough for c to have jumped if it could.
    await Bun.sleep(2500);
    expect(starts(log)).toEqual(["a"]);
    writeFileSync(gate, "");
    expect(await Promise.all([a, b, c].map((p) => p.exited))).toEqual([0, 0, 0]);
    expect(logLines(log)).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  test("a SIGKILLed holder frees its slot within 2 s, and its process group dies", async () => {
    const { dir, log, env } = setup(1);
    const pidFile = join(tmp, "holder-pid");
    const holder = run(env, 1, `echo $$ > ${pidFile}; sleep 30`);
    const ticket = join(dir, "tickets", "1.json");
    // Kill only once the child's group is on the ticket, so the reap has something to kill.
    await waitUntil(
      () => existsSync(ticket) && (JSON.parse(readFileSync(ticket, "utf8") || "{}") as Ticket).pgids?.length > 0,
      "the holder's recorded group",
    );
    await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the holder's child");
    const childPid = Number(readFileSync(pidFile, "utf8"));
    const waiter = run(env, 1, `echo "start w" >> ${log}`);
    await waitUntil(() => ticketCount(dir) === 2, "the waiter's ticket");
    holder.kill("SIGKILL");
    const killedAt = Date.now();
    await waitUntil(() => starts(log).includes("w"), "the waiter to start", 5_000);
    expect(Date.now() - killedAt).toBeLessThan(2_000);
    expect(await waiter.exited).toBe(0);
    expect(cli(env, ["status"]).stdout).not.toContain("#1 ");
    expect(alive(childPid)).toBe(false);
  });

  test("a process killed while holding the mutex does not wedge the next acquirer", async () => {
    const { env } = setup(1);
    const hangFile = join(tmp, "hung");
    const hanger = Bun.spawn(["bun", CLI, "status"], {
      env: { ...env, LVTT_QUEUE_TEST_HANG_IN_MUTEX: hangFile },
      stdout: "ignore",
      stderr: "ignore",
    });
    spawned.push(hanger);
    await waitUntil(() => existsSync(hangFile), "the hanger to take the mutex");
    const next = Bun.spawn(["bun", CLI, "run", "fake", "1", "--", "echo", "ran"], { env, stdout: "pipe", stderr: "pipe" });
    spawned.push(next);
    // Non-vacuous: while the hanger lives, the mutex really is held.
    await Bun.sleep(1500);
    expect(next.exitCode).toBeNull();
    hanger.kill("SIGKILL");
    expect(await next.exited).toBe(0);
    expect(await new Response(next.stdout).text()).toBe("ran\n");
  });
});

describe("fail-open", () => {
  test("a broken queue dir prints DISABLED and still runs the command", () => {
    const { env } = setup(1);
    const file = join(tmp, "not-a-dir");
    writeFileSync(file, "");
    const r = cli({ ...env, LVTT_QUEUE_DIR: join(file, "q") }, ["run", "fake", "1", "--", "sh", "-c", "echo ran; exit 3"]);
    expect(r.stderr).toContain("[queue] DISABLED");
    expect(r.stdout).toBe("ran\n");
    expect(r.code).toBe(3);
  });

  test("a broken FFI library prints DISABLED and still runs the command", () => {
    const { env } = setup(1);
    const r = cli({ ...env, LVTT_QUEUE_TEST_LIBC: join(tmp, "no-such-lib.dylib") }, ["run", "fake", "1", "--", "echo", "ran"]);
    expect(r.stderr).toContain("[queue] DISABLED");
    expect(r.stdout).toBe("ran\n");
    expect(r.code).toBe(0);
  });

  test("LVTT_QUEUE=off and LVTT_QUEUE_HELD=1 run without a ticket", async () => {
    const { dir, log, env } = setup(1);
    for (const extra of [{ LVTT_QUEUE: "off" }, { LVTT_QUEUE_HELD: "1" }]) {
      const proc = Bun.spawn(["bun", CLI, "run", "fake", "1", "--", "sh", "-c", `ls ${join(dir, "tickets")} >> ${log}; echo ran >> ${log}`], {
        env: { ...env, ...extra },
        stdout: "ignore",
        stderr: "pipe",
      });
      spawned.push(proc);
      expect(await proc.exited).toBe(0);
      expect(await new Response(proc.stderr).text()).toBe("");
    }
    // The tickets dir was empty both times the command looked.
    expect(logLines(log)).toEqual(["ran", "ran"]);
  });
});

describe("hand-run flows (preload)", () => {
  // A stand-in flow: stamps that it started, then holds until the test opens the gate.
  function dummyFlow(): { path: string; started: string; gate: string } {
    const started = join(tmp, "flow-started");
    const gate = join(tmp, "flow-gate");
    const path = join(tmp, "dummy.e2e.ts");
    writeFileSync(
      path,
      `import { test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
test("dummy", async () => {
  writeFileSync(${JSON.stringify(started)}, "");
  while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(25);
}, 20_000);
`,
    );
    return { path, started, gate };
  }

  const e2eTickets = (dir: string) =>
    existsSync(join(dir, "tickets"))
      ? readdirSync(join(dir, "tickets")).map((f) => JSON.parse(readFileSync(join(dir, "tickets", f), "utf8")) as Ticket)
      : [];

  for (const [where, cwd] of [["frontend/ (its own bunfig)", FRONTEND], ["the repo root", REPO]] as const) {
    test(`bun test of a .e2e.ts from ${where} holds one e2e slot while it runs`, async () => {
      const { dir, env } = setup(1);
      const flow = dummyFlow();
      const proc = Bun.spawn(["bun", "test", flow.path], { cwd, env, stdout: "ignore", stderr: "pipe" });
      spawned.push(proc);
      await waitUntil(() => existsSync(flow.started), "the flow to start");
      expect(e2eTickets(dir).map((t) => [t.resource, t.weight, t.state])).toEqual([["e2e", 1, "holding"]]);
      writeFileSync(flow.gate, "");
      expect(await proc.exited).toBe(0);
      expect(e2eTickets(dir)).toEqual([]);
    });
  }

  test("under a runner (LVTT_QUEUE_HELD=1) it takes no ticket", async () => {
    const { dir, env } = setup(1);
    const flow = dummyFlow();
    const proc = Bun.spawn(["bun", "test", flow.path], { cwd: FRONTEND, env: { ...env, LVTT_QUEUE_HELD: "1" }, stdout: "ignore", stderr: "ignore" });
    spawned.push(proc);
    await waitUntil(() => existsSync(flow.started), "the flow to start");
    expect(e2eTickets(dir)).toEqual([]);
    writeFileSync(flow.gate, "");
    expect(await proc.exited).toBe(0);
  });
});

describe("orphan watchdog", () => {
  /** Start `test-queue run` under a throwaway `sh` (the "agent shell"), returning both pids. */
  async function underShell(env: Record<string, string | undefined>, script: string) {
    const pidFile = join(tmp, `runner-${spawned.length}`);
    const shell = Bun.spawn(
      ["sh", "-c", `bun ${CLI} run fake 1 -- sh -c ${JSON.stringify(script)} </dev/null >/dev/null 2>&1 & echo $! > ${pidFile}; sleep 60`],
      { env, stdout: "ignore", stderr: "ignore" },
    );
    spawned.push(shell);
    await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the runner's pid");
    return { shell, runner: Number(readFileSync(pidFile, "utf8")) };
  }

  test("a waiter whose parent shell dies leaves the queue within 2 s", async () => {
    const { dir, log, env } = setup(1);
    const holder = run(env, 1, `echo "start h" >> ${log}; sleep 30`);
    await waitUntil(() => starts(log).includes("h"), "the holder to start");
    const { shell, runner } = await underShell(env, `echo "start w" >> ${log}`);
    await waitUntil(() => ticketCount(dir) === 2, "the waiter's ticket");
    shell.kill("SIGKILL");
    const killedAt = Date.now();
    await waitUntil(() => !alive(runner), "the orphaned waiter to exit", 5_000);
    expect(Date.now() - killedAt).toBeLessThan(2_000);
    expect(ticketCount(dir)).toBe(1);
    expect(starts(log)).toEqual(["h"]);
    holder.kill("SIGKILL");
  });

  test("a holder whose parent shell dies kills its command and frees the slot", async () => {
    const { dir, env } = setup(1);
    const childPidFile = join(tmp, "child-pid");
    const { shell, runner } = await underShell(env, `echo $$ > ${childPidFile}; sleep 60`);
    await waitUntil(() => existsSync(childPidFile) && readFileSync(childPidFile, "utf8").trim() !== "", "the holder's command");
    const child = Number(readFileSync(childPidFile, "utf8"));
    shell.kill("SIGKILL");
    await waitUntil(() => !alive(runner) && !alive(child), "the orphaned holder and its command to exit", 5_000);
    expect(ticketCount(dir)).toBe(0);
  });

  test("LVTT_QUEUE_DETACHED=1 keeps an orphaned waiter in line", async () => {
    const { dir, log, env } = setup(1);
    const holder = run(env, 1, `echo "start h" >> ${log}; sleep 30`);
    await waitUntil(() => starts(log).includes("h"), "the holder to start");
    const { shell, runner } = await underShell({ ...env, LVTT_QUEUE_DETACHED: "1" }, "true");
    await waitUntil(() => ticketCount(dir) === 2, "the waiter's ticket");
    shell.kill("SIGKILL");
    await Bun.sleep(2_500);
    expect(alive(runner)).toBe(true);
    expect(ticketCount(dir)).toBe(2);
    process.kill(runner, "SIGKILL");
    holder.kill("SIGKILL");
  });
});
