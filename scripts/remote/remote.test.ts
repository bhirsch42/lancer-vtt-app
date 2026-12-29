/**
 * The remote test box runner (`./config.ts`, `./route.ts`, `./sync.ts`, `./run.ts`): mode
 * resolution, the routing table, exit-code mapping, and a whole sync-and-run against a fake ssh.
 *
 * The fake ssh (`LVTT_REMOTE_SSH`) drops every argument but the last and runs it with bash in a
 * temp "home" and a fresh env (as sshd would; `LVTT_QUEUE_DIR` stands in for the box's own), so the remote prologue, the git push and the artifact copy all run for real, on
 * this machine. macOS has no `flock` binary, so the fake home's PATH carries a stub; the real
 * locking and the kill-the-Mac-side behaviour are checked live on a Linux box (`TESTING-REMOTE.md`).
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ok } from "../../shared/src/result";
import { type Env, forwardedEnv, loadMode, resolveMode, writeConfig } from "./config";
import { decide, execRoute, onInfraFailure, type Probe, probeRemote, runnerRoute } from "./route";
import { classifyExit, runRemote } from "./run";
import { SYNC_FAILED } from "./sync";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "../..");
const MODES = ["local-only", "local-first", "remote-first", "remote-only"] as const;

describe("mode resolution", () => {
  test("LVTT_REMOTE beats the file, the file beats the default", () => {
    expect(resolveMode({ LVTT_REMOTE: "remote-only" }, { mode: "local-first" })).toEqual(ok({ mode: "remote-only", source: "LVTT_REMOTE" }));
    expect(resolveMode({}, { mode: "local-first" })).toEqual(ok({ mode: "local-first", source: "config" }));
    expect(resolveMode({}, {})).toEqual(ok({ mode: "local-only", source: "default" }));
    expect(resolveMode({ LVTT_REMOTE: "" }, {})).toEqual(ok({ mode: "local-only", source: "default" }));
  });

  test("an unknown mode is an error, not a silent default", () => {
    expect(resolveMode({ LVTT_REMOTE: "remote" }, {})).toEqual({ ok: false, error: expect.stringContaining('unknown mode "remote"') });
    expect(resolveMode({}, { mode: "sometimes" as never })).toEqual({ ok: false, error: expect.stringContaining('unknown mode "sometimes"') });
  });

  test("the config file: absent is empty, unreadable JSON is an error naming the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lvtt-remote-config-"));
    try {
      const path = join(dir, "remote.json");
      expect(loadMode({ LVTT_REMOTE_CONFIG: path })).toEqual(ok({ config: {}, mode: "local-only", source: "default" }));
      writeConfig({ mode: "remote-first" }, { LVTT_REMOTE_CONFIG: path });
      writeConfig({ host: "box" }, { LVTT_REMOTE_CONFIG: path });
      expect(loadMode({ LVTT_REMOTE_CONFIG: path })).toEqual(ok({ config: { mode: "remote-first", host: "box" }, mode: "remote-first", source: "config" }));
      writeFileSync(path, "{ nope");
      expect(loadMode({ LVTT_REMOTE_CONFIG: path })).toEqual({ ok: false, error: expect.stringContaining(path) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the remote run gets an allowlist of the Mac env, never the queue or remote knobs", () => {
    const env: Env = {
      E2E_JOBS: "3",
      E2E_SHOT_DIR: "/mac/shots",
      LVTT_WS_SETTLE_MS: "15",
      LVTT_QUEUE_HELD: "1",
      LVTT_QUEUE: "off",
      LVTT_QUEUE_DIR: "/mac/q",
      LVTT_REMOTE: "remote-only",
      LVTT_REMOTE_SSH: "ssh",
      CLAUDECODE: "1",
      HOME: "/Users/me",
      PATH: "/mac/bin",
    };
    expect(forwardedEnv(env)).toEqual({ E2E_JOBS: "3", LVTT_WS_SETTLE_MS: "15", CLAUDECODE: "1" });
  });
});

describe("the routing table", () => {
  type Row = { mode: (typeof MODES)[number]; macFree: boolean; remote: Probe["state"] };
  const rows: Row[] = MODES.flatMap((mode) =>
    [true, false].flatMap((macFree) => (["free", "busy", "unreachable"] as const).map((remote) => ({ mode, macFree, remote }))),
  );

  function route(row: Row) {
    const asked = { mac: 0, remote: 0 };
    const decision = decide(row.mode, "box", {
      macFree: () => (asked.mac++, row.macFree),
      remote: () => (asked.remote++, row.remote === "unreachable" ? { state: "unreachable", why: "exit 255" } : { state: row.remote }),
    });
    return { where: decision.where, asked };
  }

  const expected = (row: Row): "local" | "remote" => {
    if (row.mode === "local-only") return "local";
    if (row.mode === "local-first") return !row.macFree && row.remote === "free" ? "remote" : "local";
    if (row.mode === "remote-first") return row.remote === "free" ? "remote" : "local";
    return "remote";
  };

  test.each(rows.map((r) => [`${r.mode} mac=${r.macFree ? "free" : "busy"} box=${r.remote}`, r] as const))("%s", (_, row) => {
    const { where, asked } = route(row);
    expect(where).toBe(expected(row));
    // local-only and remote-only never probe; local-first asks the box only when the Mac is busy.
    expect(asked.mac).toBe(row.mode === "local-first" ? 1 : 0);
    expect(asked.remote).toBe(row.mode === "remote-first" || (row.mode === "local-first" && !row.macFree) ? 1 : 0);
  });

  test("a fallback says why", () => {
    expect(decide("remote-first", "box", { macFree: () => true, remote: () => ({ state: "busy" }) })).toEqual({ where: "local", note: "box has no free slot" });
    expect(decide("remote-first", "box", { macFree: () => true, remote: () => ({ state: "unreachable", why: "exit 255" }) })).toEqual({
      where: "local",
      note: "box is unreachable (exit 255)",
    });
  });

  test("infrastructure failure falls back except under remote-only", () => {
    expect(onInfraFailure("local-first", "box", "push failed").where).toBe("local");
    expect(onInfraFailure("remote-first", "box", "push failed").where).toBe("local");
    expect(onInfraFailure("remote-only", "box", "push failed")).toEqual({ where: "fail", why: "box: push failed" });
  });
});

describe("bun run remote exec", () => {
  test("a queued runner weighs what it takes; anything else takes no slot", () => {
    const of = (cmd: string) => {
      const r = execRoute(cmd.split(" "));
      return [r.kind, r.resource, r.weight];
    };
    expect(of("bun run test")).toEqual(["exec", "test", 1]);
    expect(of("bun scripts/test.ts")).toEqual(["exec", "test", 1]);
    expect(of("bun run entry-tests talents/")).toEqual(["exec", "test", 1]);
    expect(of("bun run e2e")).toEqual(["exec", "e2e", 2]);
    expect(of("bun run e2e --changed")).toEqual(["exec", "e2e", 1]);
    expect(of("bun ./scripts/e2e.ts --jobs 3 login-handshake")).toEqual(["exec", "e2e", 3]);
    expect(of("bun test backend/src/a.test.ts cli/proofs/b.test.ts")).toEqual(["exec", null, 0]);
    expect(of("bun run typecheck")).toEqual(["exec", null, 0]);
    expect(of("bun run proofs")).toEqual(["exec", null, 0]);
  });

  test("bun run proofs routes as its own slotless runner", () => {
    expect(runnerRoute("proofs", 0, ["world-restart"])).toEqual({
      kind: "proofs",
      resource: null,
      weight: 0,
      command: ["bun", "scripts/proofs.ts", "world-restart"],
    });
  });
});

describe("exit-code mapping", () => {
  test("the runner's exit code passes through; 255, a failed sync and a killed ssh are infrastructure", () => {
    expect(classifyExit(0)).toEqual({ kind: "ran", code: 0 });
    expect(classifyExit(1)).toEqual({ kind: "ran", code: 1 });
    expect(classifyExit(143)).toEqual({ kind: "ran", code: 143 });
    expect(classifyExit(255).kind).toBe("infra");
    expect(classifyExit(SYNC_FAILED).kind).toBe("infra");
    expect(classifyExit(137, "SIGKILL").kind).toBe("infra");
  });
});

// ── Against a fake ssh ────────────────────────────────────────────────────────────────────────

let tmp: string;
let home: string;
let mac: string;
let env: Env;

function sh(cwd: string, script: string): string {
  const r = Bun.spawnSync(["bash", "-c", script], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${script}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "lvtt-remote-test-"));
  home = join(tmp, "home");
  const bin = join(tmp, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  // The fake ssh: the command is always the last argument (git adds options before the host).
  writeFileSync(
    join(bin, "ssh"),
    `#!/bin/bash\n[ -n "$FAKE_SSH_DOWN" ] && { echo "ssh: connect to host box: Operation timed out" >&2; exit 255; }\necho "$*" >> "${tmp}/ssh.log"\nfor last; do :; done\ncd "${home}" && exec env -i HOME="${home}" PATH="${bin}:$PATH" \${LVTT_QUEUE_DIR:+LVTT_QUEUE_DIR="$LVTT_QUEUE_DIR"} bash -c "$last"\n`,
  );
  // `flock -n <file> <cmd…>` runs the command; `flock [-n] <fd>` succeeds.
  writeFileSync(join(bin, "flock"), `#!/bin/bash\n[ "$1" = -n ] && shift\nshift\n[ $# -gt 0 ] && exec "$@"\nexit 0\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  chmodSync(join(bin, "flock"), 0o755);

  // The "Mac" worktree: a runner that reports what it sees into its log dir, then exits $RUN_EXIT.
  mac = join(tmp, "mac-wt");
  mkdirSync(join(mac, "scripts"), { recursive: true });
  writeFileSync(join(mac, ".gitignore"), "node_modules\nignored.txt\n");
  writeFileSync(join(mac, "package.json"), `{ "name": "fake", "private": true }\n`);
  writeFileSync(join(mac, "kept.txt"), "committed\n");
  writeFileSync(join(mac, "doomed.txt"), "to be deleted\n");
  writeFileSync(
    join(mac, "scripts/test.ts"),
    `import { mkdirSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
const git = (...a: string[]) => Bun.spawnSync(["git", ...a]).stdout.toString().trim();
mkdirSync(process.env.TEST_LOG_DIR!, { recursive: true });
writeFileSync(process.env.TEST_LOG_DIR + "/report.json", JSON.stringify({
  args: process.argv.slice(2),
  files: git("ls-files").split("\\n"),
  kept: readFileSync("kept.txt", "utf8"),
  originMain: git("rev-parse", "refs/remotes/origin/main"),
  head: git("rev-parse", "HEAD"),
  env: Object.fromEntries(["LVTT_RAN_ON", "LVTT_REMOTE", "LVTT_QUEUE_HELD", "E2E_JOBS", "BOX_ONLY", "E2E_SHOT_DIR"].map((k) => [k, process.env[k] ?? null])),
}));
process.exit(Number(process.env.RUN_EXIT ?? 0));
`,
  );
  sh(mac, "bun install --silent >/dev/null 2>&1; git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init && git update-ref refs/remotes/origin/main HEAD");
  env = { ...process.env, LVTT_REMOTE_SSH: join(bin, "ssh"), E2E_JOBS: "3", LVTT_QUEUE_HELD: "1" };
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const report = (dir: string | undefined) => JSON.parse(readFileSync(join(dir!, "test-logs/report.json"), "utf8"));

describe("a run against a fake ssh", () => {
  test("the dirty tree reaches the box: modified, deleted and untracked files, and origin/main", async () => {
    writeFileSync(join(mac, "kept.txt"), "edited, not committed\n");
    rmSync(join(mac, "doomed.txt"));
    writeFileSync(join(mac, "brand-new.txt"), "untracked\n");
    writeFileSync(join(mac, "ignored.txt"), "never shipped\n");
    const result = await runRemote({
      repo: mac,
      config: { host: "box", root: "~/runner", env: { BOX_ONLY: "yes" } },
      kind: "test",
      command: ["bun", "scripts/test.ts", "--flag", "it's quoted"],
      env,
    });
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.code).toBe(0);
    const r = report(result.localDir);
    expect(r.args).toEqual(["--flag", "it's quoted"]);
    expect(r.kept).toBe("edited, not committed\n");
    expect(r.files).toContain("brand-new.txt");
    expect(r.files).not.toContain("doomed.txt");
    expect(r.files).not.toContain("ignored.txt");
    expect(r.head).toBe(sh(mac, "git rev-parse HEAD"));
    expect(r.originMain).toBe(sh(mac, "git rev-parse origin/main"));
    expect(r.env.LVTT_RAN_ON).toBe(`box @ ${sh(mac, "git rev-parse HEAD").slice(0, 9)}+dirty`);
    expect(r.env.LVTT_REMOTE).toBe("local-only");
    expect(r.env.LVTT_QUEUE_HELD).toBeNull();
    expect(r.env.E2E_JOBS).toBe("3");
    expect(r.env.BOX_ONLY).toBe("yes");
    expect(r.env.E2E_SHOT_DIR).toBe(join(realpathSync(home), "runner/runs", result.localDir!.split("/").pop()!, "shots"));
    expect(existsSync(join(home, "runner/wt/mac-wt.test/brand-new.txt"))).toBe(true);
  });

  test("the next run starts from a clean checkout and passes a red through", async () => {
    rmSync(join(mac, "brand-new.txt"));
    sh(mac, "git checkout -q kept.txt doomed.txt");
    const result = await runRemote({ repo: mac, config: { host: "box", root: "runner", env: { RUN_EXIT: "1" } }, kind: "test", command: ["bun", "scripts/test.ts"], env });
    expect(result).toMatchObject({ kind: "ran", code: 1 });
    if (result.kind !== "ran") return;
    const r = report(result.localDir);
    expect(r.files).not.toContain("brand-new.txt");
    expect(r.files).toContain("doomed.txt");
    expect(r.kept).toBe("committed\n");
    expect(r.env.LVTT_RAN_ON).toBe(`box @ ${sh(mac, "git rev-parse HEAD").slice(0, 9)}`);
    expect(existsSync(join(home, "runner/wt/mac-wt.test/brand-new.txt"))).toBe(false);
  });

  test("an exec command runs in its own checkout with the tree, and its exit code comes back", async () => {
    writeFileSync(join(mac, "exec-only.txt"), "untracked\n");
    const result = await runRemote({
      repo: mac,
      config: { host: "box", root: "runner" },
      kind: "exec",
      command: ["sh", "-c", "git ls-files --error-unmatch exec-only.txt >/dev/null && exit 7"],
      env,
    });
    rmSync(join(mac, "exec-only.txt"));
    expect(result).toMatchObject({ kind: "ran", code: 7 });
    expect(existsSync(join(home, "runner/wt/mac-wt.exec/exec-only.txt"))).toBe(true);
  });

  test("a sync that fails on the box is infrastructure, not a red", async () => {
    // A file where the checkout should be: `git init` fails inside the prologue.
    mkdirSync(join(home, "broken/wt"), { recursive: true });
    writeFileSync(join(home, "broken/wt/mac-wt.test"), "not a directory\n");
    const result = await runRemote({ repo: mac, config: { host: "box", root: "broken" }, kind: "test", command: ["bun", "scripts/test.ts"], env });
    expect(result).toEqual({ kind: "infra", why: expect.stringContaining("sync failed") });
  });

  test("an unreachable box is infrastructure", async () => {
    const result = await runRemote({ repo: mac, config: { host: "box", root: "runner" }, kind: "test", command: ["bun", "scripts/test.ts"], env: { ...env, FAKE_SSH_DOWN: "1" } });
    expect(result.kind).toBe("infra");
    if (result.kind === "infra") expect(result.why).toContain("git push");
  });
});

describe("the box's queue probe", () => {
  test("free on an empty queue, busy while a holder fills it, unreachable when ssh fails", async () => {
    const queueDir = join(tmp, "box-queue");
    const boxEnv = { ...env, LVTT_QUEUE_DIR: queueDir, LVTT_QUEUE_HELD: undefined };
    expect(await probeRemote({ repo: REPO, host: "box", resource: "fake", weight: 1, env: boxEnv })).toEqual({ state: "free" });
    Bun.spawnSync(["bun", join(REPO, "scripts/test-queue.ts"), "set-capacity", "fake", "1"], { env: boxEnv });
    const holder = Bun.spawn(["bun", join(REPO, "scripts/test-queue.ts"), "run", "fake", "1", "--", "sleep", "30"], { env: boxEnv, stdout: "ignore", stderr: "ignore" });
    try {
      const deadline = Date.now() + 15_000;
      let probe = await probeRemote({ repo: REPO, host: "box", resource: "fake", weight: 1, env: boxEnv });
      while (probe.state === "free" && Date.now() < deadline) {
        await Bun.sleep(100);
        probe = await probeRemote({ repo: REPO, host: "box", resource: "fake", weight: 1, env: boxEnv });
      }
      expect(probe).toEqual({ state: "busy" });
    } finally {
      holder.kill("SIGKILL");
    }
    const down = await probeRemote({ repo: REPO, host: "box", resource: "fake", weight: 1, env: { ...boxEnv, FAKE_SSH_DOWN: "1" } });
    expect(down.state).toBe("unreachable");
    if (down.state === "unreachable") expect(down.why).toContain("Operation timed out");
  });
});

describe("bun run remote exec, end to end", () => {
  const CLI = join(import.meta.dir, "cli.ts");
  function exec(extraEnv: Env, cmd: string[]) {
    const { LVTT_REMOTE: _m, ...base } = env;
    const r = Bun.spawnSync(["bun", CLI, "exec", "--", ...cmd], { env: { ...base, ...extraEnv }, stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  }

  test("local-only runs the command here, keeps its exit code, and never calls ssh", () => {
    rmSync(join(tmp, "ssh.log"), { force: true });
    const r = exec({ LVTT_REMOTE_CONFIG: join(tmp, "absent.json") }, ["sh", "-c", 'echo "here $LVTT_REMOTE"; exit 5']);
    expect(r).toEqual({ code: 5, stdout: "here local-only\n", stderr: "" });
    expect(existsSync(join(tmp, "ssh.log"))).toBe(false);
  });

  // A red on the box passing through is the `kind: "exec"` runRemote case above; driving it through
  // the CLI would push this whole repo into the fake box on every suite run.
  test("infrastructure failure falls back under remote-first and is loud under remote-only", () => {
    const config = join(tmp, "exec-remote.json");
    writeFileSync(config, JSON.stringify({ mode: "remote-first", host: "box", root: "runner" }));
    const fallback = exec({ LVTT_REMOTE_CONFIG: config, FAKE_SSH_DOWN: "1" }, ["sh", "-c", "echo here; exit 4"]);
    expect(fallback.code).toBe(4);
    expect(fallback.stdout).toBe("here\n");
    expect(fallback.stderr).toMatch(/falling back to local: box is unreachable/);
    const loud = exec({ LVTT_REMOTE_CONFIG: config, LVTT_REMOTE: "remote-only", FAKE_SSH_DOWN: "1" }, ["sh", "-c", "echo here"]);
    expect(loud.code).toBe(255);
    expect(loud.stdout).toBe("");
  });
});

describe("routeRemote, end to end through a runner hook", () => {
  /** A stand-in runner: the real hook, then "ran locally". */
  function hook(extraEnv: Env) {
    const script = `import { routeRemote, runnerRoute } from ${JSON.stringify(join(import.meta.dir, "route.ts"))}; await routeRemote(runnerRoute("test", 1, [])); console.log("ran locally");`;
    const { LVTT_REMOTE: _m, ...base } = env;
    const r = Bun.spawnSync(["bun", "-e", script], { env: { ...base, ...extraEnv }, stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  }

  test("with no config file and no LVTT_REMOTE it prints nothing and never calls ssh", () => {
    rmSync(join(tmp, "ssh.log"), { force: true });
    const r = hook({ LVTT_REMOTE_CONFIG: join(tmp, "absent.json") });
    expect(r).toEqual({ code: 0, stdout: "ran locally\n", stderr: "" });
    expect(existsSync(join(tmp, "ssh.log"))).toBe(false);
  });

  test("remote-first with the box down falls back with one line; remote-only fails naming the host", () => {
    const config = join(tmp, "remote.json");
    writeFileSync(config, JSON.stringify({ mode: "remote-first", host: "box", root: "runner" }));
    const fallback = hook({ LVTT_REMOTE_CONFIG: config, FAKE_SSH_DOWN: "1" });
    expect(fallback.code).toBe(0);
    expect(fallback.stdout).toBe("ran locally\n");
    expect(fallback.stderr.trim().split("\n")).toEqual([expect.stringMatching(/^\[remote\] mode=remote-first: falling back to local: box is unreachable/)]);

    const loud = hook({ LVTT_REMOTE_CONFIG: config, LVTT_REMOTE: "remote-only", FAKE_SSH_DOWN: "1" });
    expect(loud.code).toBe(255);
    expect(loud.stdout).toBe("");
    expect(loud.stderr).toContain("mode=remote-only: box:");
  });
});
