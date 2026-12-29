#!/usr/bin/env bun
// The machine-wide test queue's CLI (`./test-queue-lib` holds the protocol).
//
//   bun run queue                                  # status: holders and waiters per resource
//   bun run queue run <resource> <n> -- <cmd…>     # wait for n slots, run cmd, exit with its code
//   bun run queue set-capacity <resource> <n>      # machine-wide; every worktree reads it
//   bun run queue free <resource> <n>              # exit 0 if n slots would start now, 1 if not
//
// `run` is for what the runners don't queue themselves: a probe, or a substring `bun test login`,
// e.g. `bun run queue run e2e 1 -- bun test ./e2e/login.e2e.ts`. The command runs in its own
// process group, recorded on the ticket, so a reap of a dead `run` kills the whole tree.
import { existsSync } from "node:fs";
import { constants, homedir } from "node:os";
import { join } from "node:path";
import { killGroup } from "./e2e-reap";
import { acquire, capacityOf, formatStatus, hasFreeSlot, queueDir, QueueStore } from "./test-queue-lib";

const USAGE = "usage: test-queue [status] | run <resource> <n> -- <cmd…> | set-capacity <resource> <n> | free <resource> <n>";

/** `./remote/config`'s path, inlined: this file must run with nothing beside it but the queue. */
const configPath = () => process.env.LVTT_REMOTE_CONFIG ?? join(homedir(), ".config/lancer-vtt/remote.json");

function fail(message: string): never {
  process.stderr.write(`test-queue: ${message}\n${USAGE}\n`);
  process.exit(2);
}

function count(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) fail(`expected a positive integer, got ${raw ?? "nothing"}`);
  return n;
}

const [command = "status", ...rest] = process.argv.slice(2);

if (command === "status") {
  const { tickets, config } = new QueueStore(queueDir()).snapshot();
  process.stdout.write(`${formatStatus(tickets, config)}\n`);
  // The remote test box's mode and queue, when one is configured. A dynamic import, because a
  // remote box runs this file shipped alone (`./remote/sync.ts` queueTarball), with no config.
  if (existsSync(configPath()) || process.env.LVTT_REMOTE) {
    const { remoteSection } = await import("./remote/cli");
    process.stdout.write(`${await remoteSection()}\n`);
  }
} else if (command === "free") {
  // A remote box's runner (`./remote/route.ts`) asks this over ssh before sending it a run.
  const [resource, raw] = rest;
  if (!resource) fail("free needs a resource");
  const { tickets, config } = new QueueStore(queueDir()).snapshot();
  const free = hasFreeSlot(tickets, resource, count(raw), capacityOf(config, resource));
  if (!free) process.stdout.write(`${formatStatus(tickets, config)}\n`);
  process.exit(free ? 0 : 1);
} else if (command === "set-capacity") {
  const [resource, raw] = rest;
  if (!resource) fail("set-capacity needs a resource");
  new QueueStore(queueDir()).setCapacity(resource, count(raw));
} else if (command === "run") {
  const [resource, raw, dashes, ...cmd] = rest;
  if (!resource || dashes !== "--" || cmd.length === 0) fail("run needs <resource> <n> -- <cmd…>");
  const held = await acquire(resource, count(raw), { cmd: cmd.join(" ") });
  const child = Bun.spawn(cmd, { env: process.env, stdio: ["inherit", "inherit", "inherit"], detached: true });
  held.ticket?.trackGroup(child.pid);
  const killChild = () => killGroup(child.pid);
  for (const [signal, num] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]] as const) {
    process.on(signal, () => {
      killChild();
      process.exit(128 + num);
    });
  }
  const code = await child.exited;
  // Stragglers the command left in its group die with the slot.
  killChild();
  held.release();
  process.exit(child.signalCode ? 128 + constants.signals[child.signalCode] : code);
} else {
  fail(`unknown command ${command}`);
}
