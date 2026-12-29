#!/usr/bin/env bun
// The remote test box's CLI (the how-to is `TESTING-REMOTE.md` at the repo root).
//
//   bun run remote mode [<mode>]       # print the mode in force, or persist one to the config file
//   bun run remote status              # mode, host reachability, the box's bun/git/Chrome and queue
//   bun run remote queue [<args…>]     # the box's own `bun run queue` (status, set-capacity, free)
//   bun run remote prune               # drop old run dirs and stale checkouts on the box now
//   bun run remote exec -- <cmd…>      # any command, routed by the mode like `bun run test` is
//
// `exec` is how anything other than the runners goes to the box: a batch of test files
// (`bun run remote exec -- bun test backend/src/a.test.ts cli/proofs/b.test.ts`), `bun run
// typecheck`, a probe. It syncs the tree into this worktree's `exec` checkout and runs the command
// there, or runs it here when the mode says so.
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";
import { configPath, type Env, isMode, loadMode, MODES, remoteRoot, shq, sshCommand, writeConfig } from "./config";
import { execRoute, routeRemote } from "./route";
import { pruneScript, queueProbeScript, queueTarball } from "./sync";

const repo = resolve(import.meta.dir, "../..");
const USAGE = `usage: remote mode [${MODES.join("|")}] | status | queue [<args…>] | prune | exec -- <cmd…>`;

function fail(message: string): never {
  process.stderr.write(`remote: ${message}\n${USAGE}\n`);
  process.exit(2);
}

/** Run `script` on the box; resolves with its exit code and output, or null on timeout. */
async function onBox(o: { host: string; script: string; stdin?: Uint8Array; timeoutMs: number; env?: Env }) {
  const proc = Bun.spawn([...sshCommand(o.env, Math.max(1, Math.floor(o.timeoutMs / 1000))), o.host, o.script], {
    stdin: o.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), o.timeoutMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return proc.signalCode ? null : { code, out: out.trimEnd(), err: err.trim() };
}

/**
 * The `bun run queue` remote section: the mode, then the box's queue status (2 s budget). Empty
 * when there is no config file and no `LVTT_REMOTE`, so a box with no remote setup sees no change.
 */
export async function remoteSection(env: Env = process.env): Promise<string> {
  if (!existsSync(configPath(env)) && !env.LVTT_REMOTE) return "";
  const resolved = loadMode(env);
  if (!resolved.ok) return `remote: ${resolved.error}`;
  const { config, mode, source } = resolved.value;
  const lines = [`remote: mode ${mode} (${source === "config" ? configPath(env) : source}), host ${config.host ?? "(none)"}`];
  if (config.host) {
    const r = await onBox({ host: config.host, script: queueProbeScript(["status"]), stdin: queueTarball(repo), timeoutMs: 2000, env });
    if (r && r.code === 0) lines.push(...r.out.split("\n").map((l) => `  ${l}`));
    else lines.push(`  ${config.host}: ${r ? `unreachable (exit ${r.code}${r.err ? `: ${r.err.split("\n").pop()}` : ""})` : "no answer within 2s"}`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const resolved = loadMode();
  if (!resolved.ok) fail(resolved.error);
  const { config, mode, source } = resolved.value;
  const needHost = (): string => config.host ?? fail(`no "host" in ${configPath()}`);

  if (command === "mode") {
    const [next] = rest;
    if (next !== undefined) {
      if (!isMode(next)) fail(`unknown mode "${next}"`);
      writeConfig({ mode: next });
    }
    process.stdout.write(`${next ?? mode}${next ? " (saved)" : ""}\n`);
    if (source === "LVTT_REMOTE") process.stdout.write(`LVTT_REMOTE=${mode} overrides the file in this shell\n`);
    process.stdout.write(`config: ${configPath()}\n`);
  } else if (command === "status") {
    process.stdout.write(`mode:   ${mode} (${source})\nconfig: ${configPath()}${existsSync(configPath()) ? "" : " (missing)"}\n`);
    if (!config.host) process.exit(0);
    const root = remoteRoot(config);
    process.stdout.write(`host:   ${config.host}\nroot:   ${root}\n`);
    const chrome = config.env?.PLAYWRIGHT_CHROME ?? "google-chrome-stable";
    const probe = await onBox({
      host: config.host,
      timeoutMs: 10_000,
      script: `echo "box:    $(uname -sr), $(nproc 2>/dev/null) cpus, load $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"; echo "bun:    $(bun --version 2>&1)"; echo "git:    $(git --version 2>&1)"; echo "chrome: $(${shq(chrome)} --version 2>&1 | head -1)"; echo "flock:  $(command -v flock || echo MISSING)"; echo "runs:   $(ls ${shq(`${root}/runs`)} 2>/dev/null | wc -l), checkouts: $(ls ${shq(`${root}/wt`)} 2>/dev/null | tr '\\n' ' ')"`,
    });
    if (!probe || probe.code !== 0) {
      process.stdout.write(`reach:  UNREACHABLE (${probe ? `exit ${probe.code}: ${probe.err}` : "timed out"})\n`);
      process.exit(1);
    }
    process.stdout.write(`reach:  ok\n${probe.out}\n`);
    const queue = await onBox({ host: config.host, script: queueProbeScript(["status"]), stdin: queueTarball(repo), timeoutMs: 10_000 });
    process.stdout.write(`queue:\n${queue?.out.split("\n").map((l) => `  ${l}`).join("\n") ?? "  (no answer)"}\n`);
  } else if (command === "queue") {
    const r = Bun.spawnSync([...sshCommand(), needHost(), queueProbeScript(rest.length ? rest : ["status"])], {
      stdin: queueTarball(repo),
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exit(r.exitCode);
  } else if (command === "prune") {
    const root = remoteRoot(config);
    const script = `${pruneScript(shq(root))}; true`;
    const r = Bun.spawnSync([...sshCommand(), needHost(), script], { stdout: "inherit", stderr: "inherit" });
    process.exit(r.exitCode);
  } else if (command === "exec") {
    const [dashes, ...cmd] = rest;
    if (dashes !== "--" || cmd.length === 0) fail("exec needs -- <cmd…>");
    await routeRemote(execRoute(cmd));
    // Here: run it as typed. LVTT_REMOTE=local-only so a runner inside doesn't route a second time.
    const child = Bun.spawn(cmd, { env: { ...process.env, LVTT_REMOTE: "local-only" }, stdio: ["inherit", "inherit", "inherit"] });
    for (const [signal, num] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]] as const) {
      process.on(signal, () => {
        child.kill(signal);
        process.exit(128 + num);
      });
    }
    const code = await child.exited;
    process.exit(child.signalCode ? 128 + constants.signals[child.signalCode] : code);
  } else {
    fail(command ? `unknown command ${command}` : "missing command");
  }
}
