// Where a `bun run test` / `e2e` / `entry-tests` runs: here, or on the remote test box. The
// runners call `routeRemote` first thing; it returns to run locally, or runs remotely and exits
// with the remote exit code.
//
//   mode           decides                                         on infrastructure failure
//   local-only     always here; no ssh at all                      —
//   local-first    here if the Mac queue has a free slot, else     here
//                  remote if the box has one, else here
//   remote-first   remote if the box has a free slot, else here    here
//   remote-only    remote (waits in the box's queue)               exit 255, naming the host
//
// "Free slot" means the run would start at once: nobody waiting and its weight fits
// (`hasFreeSlot`). The box answers that over one ssh call that ships it the queue CLI. A red test
// on the box is a real red: only infrastructure failure falls back (`./run.ts`).
import { resolve } from "node:path";
import { capacityOf, hasFreeSlot, queueDir, QueueStore } from "../test-queue-lib";
import { configPath, type Env, loadMode, type Mode, sshCommand } from "./config";
import { type Kind, RUNNERS, runRemote } from "./run";
import { queueProbeScript, queueTarball } from "./sync";

export type Probe = { state: "free" } | { state: "busy" } | { state: "unreachable"; why: string };

export type Decision = { where: "local"; note?: string } | { where: "remote" } | { where: "fail"; why: string };

/** The routing table. `macFree` and `remote` are only called when the mode needs them. */
export function decide(mode: Mode, host: string, probes: { macFree: () => boolean; remote: () => Probe }): Decision {
  if (mode === "local-only") return { where: "local" };
  if (mode === "local-first") {
    if (probes.macFree()) return { where: "local" };
    const remote = probes.remote();
    if (remote.state === "free") return { where: "remote" };
    return { where: "local", note: `the Mac queue is busy and ${host} ${remote.state === "busy" ? "has no free slot either" : `is unreachable (${remote.why})`}` };
  }
  if (mode === "remote-first") {
    const remote = probes.remote();
    if (remote.state === "free") return { where: "remote" };
    return { where: "local", note: remote.state === "busy" ? `${host} has no free slot` : `${host} is unreachable (${remote.why})` };
  }
  return { where: "remote" };
}

/** What an infrastructure failure means under each mode. */
export function onInfraFailure(mode: Mode, host: string, why: string): Decision {
  return mode === "remote-only" ? { where: "fail", why: `${host}: ${why}` } : { where: "local", note: `${host}: ${why}` };
}

/** Ask the box whether `weight` slots of `resource` are free now. One ssh call, 15 s at most. */
export async function probeRemote(o: { repo: string; host: string; resource: string; weight: number; env?: Env }): Promise<Probe> {
  const env = o.env ?? process.env;
  const proc = Bun.spawn([...sshCommand(env), o.host, queueProbeScript(["free", o.resource, String(o.weight)])], {
    env,
    stdin: queueTarball(o.repo),
    stdout: "ignore",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), 15_000);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code === 0) return { state: "free" };
  if (code === 1) return { state: "busy" };
  const stderr = (await new Response(proc.stderr).text()).trim().split("\n").pop() ?? "";
  return { state: "unreachable", why: proc.signalCode ? "probe timed out" : `exit ${code}${stderr ? `: ${stderr}` : ""}` };
}

/** Whether the Mac's own queue would admit this run at once. A queue that's off or broken is free. */
export function macSlotFree(resource: string, weight: number, env: Env = process.env): boolean {
  if (env.LVTT_QUEUE === "off" || env.LVTT_QUEUE_HELD === "1") return true;
  try {
    const { tickets, config } = new QueueStore(queueDir(env)).snapshot();
    return hasFreeSlot(tickets, resource, weight, capacityOf(config, resource));
  } catch {
    return true;
  }
}

const say = (line: string) => process.stderr.write(`[remote] ${line}\n`);

/** One routable run: the checkout kind, the queue slots it takes (`resource: null` takes none), and its argv. */
export type Route = { kind: Kind; resource: string | null; weight: number; command: string[] };

/** The route for one of the queued runners (`RUNNERS`) with these arguments. */
export function runnerRoute(kind: Exclude<Kind, "exec">, weight: number, args: string[]): Route {
  return { kind, resource: RUNNERS[kind].resource, weight, command: ["bun", RUNNERS[kind].runner, ...args] };
}

/**
 * The route for an arbitrary `bun run remote exec` command. A command that is itself a queued
 * runner (`bun run test`, `bun scripts/e2e.ts …`) weighs what that runner takes, so the mode
 * reads the right queue; it then takes its slot on whichever box it runs. Anything else (a plain
 * `bun test <files>`, `bun run typecheck`) takes no slot, as it doesn't here.
 */
export function execRoute(command: string[]): Route {
  const [bin, first, second, ...rest] = command;
  // `bun run <script>`, or the runner file itself; `bun test …` is the raw test runner, not a runner.
  const direct = first?.match(/^(?:\.\/)?scripts\/([\w-]+)\.ts$/)?.[1];
  const name = bin !== "bun" ? undefined : first === "run" ? second : direct;
  const tail = first === "run" ? rest : [second ?? "", ...rest].filter(Boolean);
  if (name === "test" || name === "entry-tests") return { kind: "exec", resource: "test", weight: 1, command };
  if (name === "e2e") return { kind: "exec", resource: "e2e", weight: e2eWeight(tail), command };
  return { kind: "exec", resource: null, weight: 0, command };
}

/** `bun run e2e`'s slot count: `--jobs N`, else `E2E_JOBS`, else 1 for `--changed` and 2 otherwise. */
function e2eWeight(args: string[], env: Env = process.env): number {
  const at = args.indexOf("--jobs");
  const n = Number(at >= 0 ? args[at + 1] : env.E2E_JOBS);
  return Math.max(1, n || (args.includes("--changed") ? 1 : 2));
}

/**
 * The runners' hook (and `bun run remote exec`'s). Returns when the run belongs here; otherwise
 * runs it on the box and exits with its code. With no config and no `LVTT_REMOTE` it returns at
 * once, printing nothing.
 */
export async function routeRemote(route: Route): Promise<void> {
  const repo = resolve(import.meta.dir, "../..");
  const resolved = loadMode();
  if (!resolved.ok) {
    say(resolved.error);
    process.exit(2);
  }
  const { config, mode } = resolved.value;
  if (mode === "local-only") return;
  const host = config.host;
  if (!host) {
    const why = `no "host" in ${configPath()}`;
    const d = onInfraFailure(mode, "remote", why);
    if (d.where === "fail") {
      say(`mode=${mode}: ${why}`);
      process.exit(255);
    }
    say(`mode=${mode}: falling back to local: ${why}`);
    return;
  }
  const { resource, weight } = route;
  // `decide` is synchronous; ask the box up front, and only when the table will read the answer.
  // A run that takes no slot always has one; the probe then only proves the box answers (a
  // one-slot ask of the unused resource "none" always fits), which is quicker to fail than the push.
  const macFree = mode === "local-first" && resource ? macSlotFree(resource, weight) : true;
  const probe = mode === "remote-first" || !macFree ? await probeRemote({ repo, host, resource: resource ?? "none", weight: resource ? weight : 1 }) : null;
  let decision = decide(mode, host, { macFree: () => macFree, remote: () => probe! });
  if (decision.where === "remote") {
    say(`mode=${mode} → ${host}`);
    const result = await runRemote({ repo, config, kind: route.kind, command: route.command });
    if (result.kind === "ran") {
      // The runners print RAN ON in their summary; an arbitrary command has no summary.
      if (route.kind === "exec") say(`ran on ${result.ranOn}: exit ${result.code}`);
      process.exit(result.code);
    }
    decision = onInfraFailure(mode, host, result.why);
  }
  if (decision.where === "fail") {
    say(`mode=${mode}: ${decision.why}`);
    process.exit(255);
  }
  if (decision.where === "local" && decision.note) say(`mode=${mode}: falling back to local: ${decision.note}`);
}
