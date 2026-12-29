// Machine-wide test queue: `bun run test`, `bun run e2e` and `bun run entry-tests` take weighted
// slots from one queue shared by every worktree on the box, and wait in line when none are free.
// Design and the spikes behind it: the workspace's `projects/test-run-queue.md`.
//
// STATE: `~/.local/state/lancer-vtt/test-queue/v1/` (`LVTT_QUEUE_DIR` overrides it; tests always
// do). `mutex` is flocked around every read-modify-write, `seq` is a monotone counter,
// `config.json` holds the capacity per resource, and `tickets/<seq>.json` is one run. Every
// worktree runs its own copy of this file at its own commit, so `v1` only ever gains fields; an
// incompatible change moves to `v2/`.
//
// LIVENESS IS THE KERNEL'S LOCK: a ticket's owner holds LOCK_EX on its own ticket file for life,
// so the kernel drops the lock however the owner dies (SIGKILL included). Every queue operation
// first reaps: a ticket whose lock it can take with LOCK_NB has a dead owner, so it kills the
// ticket's recorded process groups and deletes it. Owners rewrite their ticket IN PLACE (truncate
// and write through the locked fd); a tmp+rename would swap the inode and orphan the lock.
//
// ADMISSION is strict FIFO per resource with counted weights: only the lowest-seq waiter may
// start, and only when its weight fits beside what is held. A 1-slot waiter never jumps a 2-slot
// head. A weight above the capacity is clamped to it.
//
// PROCESS TREES: runners spawn their children in their own process groups and record each pgid
// on the ticket (`trackGroup`), so the reap of a dead runner also kills its Chrome trees and shards.
//
// ORPHAN WATCHDOG: a waiter or holder polls `getppid()` (over FFI: bun caches `process.ppid`) every
// second. When it reads 1, its parent (the agent's shell, a `bun run` wrapper) is gone, so it kills
// its own groups, releases and exits. `LVTT_QUEUE_DETACHED=1` opts out for a deliberate nohup.
//
// FAIL-OPEN: if FFI or the state dir fails, the run prints `[queue] DISABLED: <why>` and runs
// unqueued. `LVTT_QUEUE=off` bypasses the queue on purpose. A runner that holds slots sets
// `LVTT_QUEUE_HELD=1` in its own env, so its children (and a runner wrapped in `test-queue run`)
// don't queue a second time.
//
// The `exit` hook must stay synchronous (sync fs plus sync FFI flock): anything async there never
// runs. Whatever it misses, the next reap covers.

import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dlopen, FFIType } from "bun:ffi";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { killGroup } from "./e2e-reap";

export type Resource = string;

export type Ticket = {
  seq: number;
  resource: Resource;
  weight: number;
  state: "waiting" | "holding";
  pid: number;
  worktree: string;
  cmd: string;
  enqueuedAt: number;
  admittedAt: number | null;
  /** Process groups this run spawned; a reap SIGKILLs them along with the dead ticket. */
  pgids: number[];
};

export type Config = { capacity: Record<Resource, number> };

export const DEFAULT_CAPACITY: Record<Resource, number> = { e2e: 3, test: 2 };
/** A resource with no configured capacity (only tests use one) gets a single slot. */
const UNKNOWN_CAPACITY = 1;
const POLL_MS = 1000;
const REPRINT_MS = 60_000;
const MUTEX_TIMEOUT_MS = 30_000;

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

const worktree = basename(resolve(import.meta.dir, ".."));

export function queueDir(env: Record<string, string | undefined> = process.env): string {
  return env.LVTT_QUEUE_DIR ?? join(homedir(), ".local/state/lancer-vtt/test-queue/v1");
}

// ── Pure core ─────────────────────────────────────────────────────────────────────────────────

/** The waiter that may start now, if any: the lowest-seq waiter, and only when its weight fits. */
export function nextAdmission(tickets: Ticket[], resource: Resource, capacity: number): Ticket | null {
  const mine = tickets.filter((t) => t.resource === resource);
  const held = mine.filter((t) => t.state === "holding").reduce((sum, t) => sum + t.weight, 0);
  const head = mine.filter((t) => t.state === "waiting").sort((a, b) => a.seq - b.seq)[0];
  return head && held + head.weight <= capacity ? head : null;
}

/** Whether a run asking for `weight` would start at once: nobody waiting, and it fits (clamped). */
export function hasFreeSlot(tickets: Ticket[], resource: Resource, weight: number, capacity: number): boolean {
  const mine = tickets.filter((t) => t.resource === resource);
  if (mine.some((t) => t.state === "waiting")) return false;
  const held = mine.reduce((sum, t) => sum + t.weight, 0);
  return held + Math.min(weight, capacity) <= capacity;
}

export function capacityOf(config: Config, resource: Resource): number {
  return config.capacity[resource] ?? UNKNOWN_CAPACITY;
}

function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/** The status block: one line per resource, then one line per ticket. */
export function formatStatus(tickets: Ticket[], config: Config, now = Date.now()): string {
  const resources = [...new Set([...Object.keys(config.capacity), ...tickets.map((t) => t.resource)])].sort();
  const width = Math.max(...resources.map((r) => r.length));
  const lines: string[] = [];
  for (const resource of resources) {
    const mine = tickets.filter((t) => t.resource === resource).sort((a, b) => a.seq - b.seq);
    const holding = mine.filter((t) => t.state === "holding");
    const waiting = mine.filter((t) => t.state === "waiting");
    const held = holding.reduce((sum, t) => sum + t.weight, 0);
    lines.push(`${resource.padEnd(width)}  ${held}/${capacityOf(config, resource)} held, ${waiting.length} waiting`);
    const row = (t: Ticket, tag: string, tail: string) => {
      const cmd = t.cmd.length > 40 ? `${t.cmd.slice(0, 37)}...` : t.cmd;
      lines.push(`  ${tag} #${t.seq} w${t.weight} ${t.worktree.padEnd(14)} pid ${String(t.pid).padEnd(6)} ${cmd.padEnd(40)} ${tail}`);
    };
    for (const t of holding) row(t, "HOLD", duration(now - (t.admittedAt ?? t.enqueuedAt)));
    waiting.forEach((t, i) => row(t, "WAIT", `${ordinal(i + 1)} in line, ${duration(now - t.enqueuedAt)}`));
  }
  return lines.join("\n");
}

// ── FFI shim ──────────────────────────────────────────────────────────────────────────────────

type Libc = { flock(fd: number, op: number): number; getppid(): number };
let libc: Libc | null = null;

function loadLibc(): Libc {
  if (libc) return libc;
  const path =
    process.env.LVTT_QUEUE_TEST_LIBC ?? (process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6");
  const { symbols } = dlopen(path, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    getppid: { args: [], returns: FFIType.i32 },
  });
  libc = { flock: (fd, op) => symbols.flock(fd, op), getppid: () => symbols.getppid() };
  return libc;
}

/** True when this fd now holds an exclusive lock; false when another open file holds one. */
function tryLock(fd: number): boolean {
  return loadLibc().flock(fd, LOCK_EX | LOCK_NB) === 0;
}

// ── The store ─────────────────────────────────────────────────────────────────────────────────

/** One process's view of the queue directory. Every method takes the mutex itself. */
export class QueueStore {
  readonly dir: string;
  private readonly ticketsDir: string;
  private mutexFd: number | null = null;

  constructor(dir: string) {
    this.dir = dir;
    this.ticketsDir = join(dir, "tickets");
    loadLibc();
    mkdirSync(this.ticketsDir, { recursive: true });
  }

  /** Run `body` holding the mutex. Sync, so the `exit` hook can use it. */
  withMutex<T>(body: () => T): T {
    this.mutexFd ??= openSync(join(this.dir, "mutex"), "a");
    const deadline = Date.now() + MUTEX_TIMEOUT_MS;
    while (!tryLock(this.mutexFd)) {
      if (Date.now() > deadline) throw new Error(`mutex busy for ${MUTEX_TIMEOUT_MS / 1000}s`);
      Bun.sleepSync(5);
    }
    try {
      const hang = process.env.LVTT_QUEUE_TEST_HANG_IN_MUTEX;
      if (hang) {
        writeFileSync(hang, String(process.pid));
        for (;;) Bun.sleepSync(1000);
      }
      return body();
    } finally {
      loadLibc().flock(this.mutexFd, LOCK_UN);
    }
  }

  readConfig(): Config {
    try {
      const parsed = JSON.parse(readFileSync(join(this.dir, "config.json"), "utf8")) as Partial<Config>;
      return { capacity: { ...DEFAULT_CAPACITY, ...parsed.capacity } };
    } catch {
      return { capacity: { ...DEFAULT_CAPACITY } };
    }
  }

  /** Must be called under the mutex. Written with defaults on first use. */
  private writeConfig(config: Config): void {
    const path = join(this.dir, "config.json");
    writeFileSync(`${path}.tmp`, `${JSON.stringify(config)}\n`);
    renameSync(`${path}.tmp`, path);
  }

  setCapacity(resource: Resource, n: number): void {
    this.withMutex(() => {
      const config = this.readConfig();
      config.capacity[resource] = n;
      this.writeConfig(config);
    });
  }

  /**
   * Under the mutex: delete every ticket whose owner is dead (its lock is free), SIGKILLing its
   * recorded process groups first, and return the live ones. `own` is skipped (our own lock
   * would refuse us anyway, but there is no reason to probe it).
   */
  private reap(own: number | null): Ticket[] {
    const live: Ticket[] = [];
    for (const name of readdirSync(this.ticketsDir)) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.ticketsDir, name);
      // Tickets are only created and deleted under the mutex we hold, so this open can't race.
      const fd = openSync(path, "r");
      try {
        const text = readFileSync(fd, "utf8");
        const ticket = text ? (JSON.parse(text) as Ticket) : null;
        if (ticket?.seq === own) {
          live.push(ticket);
        } else if (tryLock(fd)) {
          for (const pgid of ticket?.pgids ?? []) killGroup(pgid);
          unlinkSync(path);
        } else if (ticket) {
          live.push(ticket);
        }
      } catch {
        // A live owner's half-written ticket can't be seen here (writes happen under the mutex);
        // an unparsable one with a dead owner was already unlinked above.
      } finally {
        closeSync(fd);
      }
    }
    return live.sort((a, b) => a.seq - b.seq);
  }

  /** The live tickets (reaping the dead) and the config. */
  snapshot(): { tickets: Ticket[]; config: Config } {
    return this.withMutex(() => ({ tickets: this.reap(null), config: this.readConfig() }));
  }

  /** Enqueue a waiting ticket owned (and locked) by this process. */
  enqueue(fields: Pick<Ticket, "resource" | "weight" | "cmd">): OwnTicket {
    return this.withMutex(() => {
      this.reap(null);
      const seqPath = join(this.dir, "seq");
      const seq = (existsSync(seqPath) ? Number(readFileSync(seqPath, "utf8")) || 0 : 0) + 1;
      writeFileSync(seqPath, String(seq));
      if (!readdirSync(this.dir).includes("config.json")) this.writeConfig(this.readConfig());
      const fd = openSync(join(this.ticketsDir, `${seq}.json`), "w");
      if (!tryLock(fd)) throw new Error(`could not lock new ticket #${seq}`);
      const ticket: Ticket = {
        seq,
        ...fields,
        state: "waiting",
        pid: process.pid,
        worktree,
        enqueuedAt: Date.now(),
        admittedAt: null,
        pgids: [],
      };
      const own = new OwnTicket(this, fd, ticket);
      own.write();
      return own;
    });
  }

  /** Under the mutex: admit `own` if it is next in line and fits. Returns the live tickets. */
  tryAdmit(own: OwnTicket): { admitted: boolean; tickets: Ticket[]; config: Config } {
    return this.withMutex(() => {
      const tickets = this.reap(own.ticket.seq);
      const config = this.readConfig();
      const next = nextAdmission(tickets, own.ticket.resource, capacityOf(config, own.ticket.resource));
      if (next?.seq === own.ticket.seq) {
        own.ticket.state = "holding";
        own.ticket.admittedAt = Date.now();
        own.write();
        const fresh = tickets.map((t) => (t.seq === own.ticket.seq ? own.ticket : t));
        return { admitted: true, tickets: fresh, config };
      }
      return { admitted: false, tickets, config };
    });
  }

  /** Under the mutex: delete our own ticket, then drop its lock. */
  remove(own: OwnTicket): void {
    this.withMutex(() => rmSync(this.ticketPath(own.ticket.seq), { force: true }));
  }

  ticketPath(seq: number): string {
    return join(this.ticketsDir, `${seq}.json`);
  }
}

/** A ticket this process owns: the open, locked fd is what keeps it alive. */
export class OwnTicket {
  constructor(
    private readonly store: QueueStore,
    private fd: number | null,
    readonly ticket: Ticket,
  ) {}

  /** Rewrite the ticket in place through the locked fd. Call under the mutex. */
  write(): void {
    if (this.fd === null) return;
    const buf = Buffer.from(`${JSON.stringify(this.ticket)}\n`);
    ftruncateSync(this.fd, 0);
    writeSync(this.fd, buf, 0, buf.length, 0);
  }

  /** Record a process group this run spawned, so a reap of this ticket kills it. */
  trackGroup(pgid: number): void {
    this.store.withMutex(() => {
      this.ticket.pgids.push(pgid);
      this.write();
    });
  }

  untrackGroup(pgid: number): void {
    this.store.withMutex(() => {
      this.ticket.pgids = this.ticket.pgids.filter((p) => p !== pgid);
      this.write();
    });
  }

  /** Delete the ticket and drop its lock. Sync and idempotent: safe from the `exit` hook. */
  release(): void {
    if (this.fd === null) return;
    this.store.remove(this);
    this.abandon();
  }

  /** Drop the lock without touching the queue; the next reap deletes the ticket. */
  abandon(): void {
    if (this.fd === null) return;
    closeSync(this.fd);
    this.fd = null;
  }
}

// ── acquire ───────────────────────────────────────────────────────────────────────────────────

/** What a runner holds once `acquire` returns. `weight` is what it may actually use. */
export type Held = {
  weight: number;
  /** Null when the queue is off, disabled, or a parent already holds the slots. */
  ticket: OwnTicket | null;
  release(): void;
};

const say = (line: string) => process.stderr.write(`[queue] ${line}\n`);

let watching = false;

/** Exit when the parent dies (Design §7): reap our own groups, release, say why. Idempotent. */
function watchParent(ticket: OwnTicket): void {
  if (watching || process.env.LVTT_QUEUE_DETACHED === "1") return;
  const { getppid } = loadLibc();
  // Already reparented at start: launched detached on purpose (nohup from a shell that exited).
  if (getppid() === 1) return;
  watching = true;
  setInterval(() => {
    if (getppid() !== 1) return;
    say(`#${ticket.ticket.seq}: parent process exited; killing ${ticket.ticket.pgids.length} process group(s) and leaving the queue`);
    for (const pgid of ticket.ticket.pgids) killGroup(pgid);
    ticket.release();
    process.exit(129);
  }, POLL_MS).unref();
}

function unqueued(weight: number): Held {
  return { weight, ticket: null, release() {} };
}

/**
 * Take `weight` slots of `resource`, waiting in line until they are free. Prints the status block
 * when it starts waiting, whenever the holders or its place change, and once a minute. Releases on
 * process exit. Never throws: any queue failure runs the caller unqueued.
 */
export async function acquire(resource: Resource, weight: number, opts: { cmd: string }): Promise<Held> {
  if (process.env.LVTT_QUEUE === "off") return unqueued(weight);
  if (process.env.LVTT_QUEUE_HELD === "1") return unqueued(weight);
  let own: OwnTicket | null = null;
  try {
    const store = new QueueStore(queueDir());
    const capacity = capacityOf(store.snapshot().config, resource);
    if (weight > capacity) {
      say(`${resource}: asked for ${weight} slots, capacity is ${capacity}; taking ${capacity}`);
      weight = capacity;
    }
    own = store.enqueue({ resource, weight, cmd: opts.cmd });
    const ticket = own;
    process.on("exit", () => ticket.release());
    watchParent(ticket);
    let lastShown = "";
    let lastPrintAt = 0;
    for (;;) {
      const { admitted, tickets, config } = store.tryAdmit(own);
      if (admitted) {
        if (lastShown) say(`#${own.ticket.seq} admitted after ${duration(Date.now() - own.ticket.enqueuedAt)}`);
        break;
      }
      const mine = tickets.filter((t) => t.resource === resource);
      const shape = mine.map((t) => `${t.seq}:${t.state}`).join(",");
      if (shape !== lastShown || Date.now() - lastPrintAt >= REPRINT_MS) {
        const place = mine.filter((t) => t.state === "waiting").findIndex((t) => t.seq === own!.ticket.seq) + 1;
        say(`#${own.ticket.seq} waiting for ${weight} ${resource} slot(s), ${ordinal(place)} in line`);
        process.stderr.write(`${formatStatus(tickets, config)}\n`);
        lastShown = shape;
        lastPrintAt = Date.now();
      }
      await Bun.sleep(POLL_MS);
    }
  } catch (err) {
    say(`DISABLED: ${(err as Error).message}`);
    own?.abandon();
    return unqueued(weight);
  }
  // Bun.spawn snapshots the env at startup unless given `env: process.env`, so runners pass it.
  process.env.LVTT_QUEUE_HELD = "1";
  const held = own;
  return { weight, ticket: held, release: () => held.release() };
}
