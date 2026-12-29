/**
 * The CLI acceptance harness (`decisions/0182`): a throwaway world served by a REAL backend
 * process, driven by `lvtt` invocations that run in-process through the same `main(argv, env)`
 * the binary runs. It replaced the bash proof harness (`cli/scripts/_world-harness.sh` now serves
 * only the smoke tier); `cli/proofs/README.md` is the recipe for writing a test on it.
 *
 *   const world = await ProofWorld.up({ dice: [15, 6], coreRulebookSidecar: true });
 *   const r = await world.gm("encounter", "show", "--encounter", "e", "--json");
 *   expectOk(r); expect(r.json!.state.combatants.def.current.hp).toBe(7);
 *   await world.down();
 *
 * Why the split:
 *  - The backend is a spawned `bun backend/src/index.ts` on its own port and world folder, so
 *    boot, sidecar loading, the ws wiring and `LVTT_DICE` are exactly production's. An in-process
 *    server would be cleaner than production in the ways that have hidden bugs before.
 *  - The CLI runs in-process, so a call costs a ws round trip instead of a bun startup, and its
 *    exit code and `--json` record come back as values. The subject is still the command
 *    surface: argument parsing, output, exit codes.
 *
 * What a call sees (the same as a bash proof's `lvtt` did): `LVTT_SERVER`, `LVTT_URL` and
 * `LVTT_WORLD` pointing at this world, plus a credential. Output is captured by swapping
 * `console.*` for the length of the call, which is sound because `bun test` runs a file's tests
 * one at a time and the server is another process. Relative paths in arguments resolve against
 * the test process's cwd, which is not `cli/`: pass absolute paths (`CLI_DIR`, `REPO_ROOT`).
 *
 * Who acts is explicit at every call site, never defaulted:
 *  - `world.gm(...)` authenticates with the host key: the GM, who acts on nobody's turn.
 *  - `world.as("alice")(...)` authenticates as a player slot (`LVTT_AS`). Seed the slot with
 *    `playerSlots`.
 *  - `world.cli(env)(...)` passes exactly the credential env you give it, for tests about
 *    credential resolution itself (`--as` vs `LVTT_HOST_KEY`, passwords).
 *  - `world.binary(env)(args, { stdin })` spawns the real `lvtt` binary. Use it only for what
 *    in-process can't do: verbs that read stdin (`encounter drive`) or claims about the binary.
 */
import { mkdtemp, mkdir, cp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect } from "bun:test";
import type { Subprocess } from "bun";
import { main } from "../src/main";
import { EXIT } from "../src/report";

export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const CLI_DIR = join(REPO_ROOT, "cli");
/** The purchased NPC pack fixture the core-rulebook sidecar's `npcf_*` entries resolve against. */
export const NPC_PACK_FIXTURE = join(REPO_ROOT, "packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

const BACKEND_ENTRY = join(REPO_ROOT, "backend/src/index.ts");
const CLI_ENTRY = join(CLI_DIR, "src/index.ts");
const HOST_KEY = "gm";
const BOOT_TIMEOUT_MS = 15_000;
const BOOT_ATTEMPTS = 3;

/**
 * Every proof file calls `setDefaultTimeout(PROOF_TIMEOUT_MS)` at the top (`harness.test.ts`
 * pins it). A ported script makes dozens of round trips and bun's 5s default fires mid-test on a
 * loaded box; the teardown that follows kills the server under the in-flight call, which then
 * reports as a transport error (exit 3, "closed before completing"), not as a timeout. The call
 * has to be in each file: `setDefaultTimeout` binds to the file being loaded, so one call inside
 * this shared module only covers whichever file imported it first.
 */
export const PROOF_TIMEOUT_MS = 60_000;

/** A parsed `--json` record. The CLI's records are plain JSON objects. */
export type JsonRecord = Record<string, any>;

export type LvttResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** The last stdout line that parses as a JSON object, when the call passed `--json`. */
  json: JsonRecord | undefined;
  /** The stderr error record (`{ ok: false, error, ... }`) of a failed `--json` call. */
  error: JsonRecord | undefined;
};

/** Run `lvtt` as one actor. */
export type Lvtt = (...args: string[]) => Promise<LvttResult>;

/** Run the `lvtt` binary as one actor, optionally feeding stdin. */
export type LvttBinary = (args: readonly string[], opts?: { stdin?: string }) => Promise<LvttResult>;

type Env = Record<string, string | undefined>;

export type WorldOptions = {
  /** Raw die faces for the server's scripted dice stream (`LVTT_DICE`), verbatim from the script. */
  dice?: readonly number[];
  /** Player slot ids seeded next to the GM slot (the bash harness's `PLAYER_SLOTS`). */
  playerSlots?: readonly string[];
  /** The game's name in `session.json` (the bash harness's `WORLD_NAME`). */
  worldName?: string;
  /** Stage the shipped core-rulebook sidecar and the NPC pack its entries need. */
  coreRulebookSidecar?: boolean;
  /** `.lcp` files copied into `<world>/packs/` before boot (the server loads them; so does the CLI). */
  packs?: readonly string[];
  /** Write further files into the world folder before the first boot. */
  seed?: (worldDir: string) => Promise<void> | void;
  /** Extra env for every CLI call (e.g. `LVTT_THINK_MS`). Credentials don't belong here. */
  cliEnv?: Env;
  /** Extra env for the backend process. */
  serverEnv?: Record<string, string>;
  /**
   * Try this port on the first boot instead of a fresh one. For the harness's own test of a port
   * another server already holds; a proof has no reason to set it.
   */
  firstPort?: number;
};

function lastJsonLine(text: string): JsonRecord | undefined {
  const lines = text.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? "";
    if (!line.startsWith("{")) continue;
    const parsed = parseJson(line);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function parseJson(line: string): JsonRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined; // a human line that happens to start with "{"
  }
  return typeof value === "object" && value !== null ? (value as JsonRecord) : undefined;
}

function result(args: { argv: readonly string[]; exitCode: number; stdout: string; stderr: string }): LvttResult {
  const json = args.argv.includes("--json");
  return {
    exitCode: args.exitCode,
    stdout: args.stdout,
    stderr: args.stderr,
    json: json ? lastJsonLine(args.stdout) : undefined,
    error: json ? lastJsonLine(args.stderr) : undefined,
  };
}

function format(args: readonly unknown[]): string {
  return args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" ");
}

/** Run one `lvtt` invocation in-process, capturing what it prints. */
async function runLvtt(argv: readonly string[], env: Env): Promise<LvttResult> {
  const out: string[] = [];
  const err: string[] = [];
  const saved = { log: console.log, info: console.info, error: console.error, warn: console.warn };
  console.log = (...a: unknown[]) => void out.push(format(a));
  console.info = console.log;
  console.error = (...a: unknown[]) => void err.push(format(a));
  console.warn = console.error;
  const exitCode = await main([...argv], env).finally(() => Object.assign(console, saved));
  return result({ argv, exitCode, stdout: out.join("\n"), stderr: err.join("\n") });
}

/**
 * `lvtt` with no world, no server and no credential, for the local verbs (`overlay`, `pack`) a
 * script ran outside any world. The env is empty, so `--packs` falls back to core + Long Rim.
 */
export const localLvtt: Lvtt = (...args) => runLvtt(args, {});

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new Error("proof harness: could not allocate a port");
  return port;
}

/**
 * The pid of the backend answering on `port`, from `/api/health`, or `undefined` while nothing
 * (or not a backend) answers. Readiness compares it to our child's pid, because "something
 * answers" is not "our server is up": `freePort` releases its probe before the child binds, so
 * under load another lane's backend can take the port first. Our child then dies with
 * EADDRINUSE while the other server answers, and every call would drive that foreign world:
 * one staged without the core-rulebook sidecar, which is how sidecar proofs failed only in
 * loaded sweeps with `has no overlay action …:0` (`sidecar-load-flake-under-load`).
 */
async function healthPid(port: number): Promise<number | undefined> {
  const body: unknown = await fetch(`http://localhost:${port}/api/health`).then(
    (resp) => resp.json(),
    () => undefined,
  ).catch(() => undefined);
  const pid = typeof body === "object" && body !== null && "pid" in body ? body.pid : undefined;
  return typeof pid === "number" ? pid : undefined;
}

async function writeSession(worldDir: string, opts: WorldOptions): Promise<void> {
  const slot = (id: string, name: string, role: "gm" | "player") => ({
    id,
    name,
    role,
    viewState: { activeBanner: null },
  });
  const slots: Record<string, ReturnType<typeof slot>> = { gm: slot("gm", "GM", "gm") };
  for (const id of opts.playerSlots ?? []) slots[id] = slot(id, id.charAt(0).toUpperCase() + id.slice(1), "player");
  const state = { schemaVersion: 1, id: "game", name: opts.worldName ?? "Proof World", passwordHash: null, slots };
  await writeFile(join(worldDir, "session.json"), `${JSON.stringify({ state, tokens: {} }, null, 2)}\n`);
}

/** Stage `packs/core-rulebook/sidecar` and the NPC `.lcp` its `npcf_*` entries resolve against. */
export async function stageCoreRulebookSidecar(worldDir: string): Promise<void> {
  await mkdir(join(worldDir, "sidecars/core-rulebook"), { recursive: true });
  await cp(join(REPO_ROOT, "packs/core-rulebook/sidecar"), join(worldDir, "sidecars/core-rulebook"), { recursive: true });
  await stagePacks(worldDir, [NPC_PACK_FIXTURE]);
}

/** Copy `.lcp` files into `<world>/packs/`. */
export async function stagePacks(worldDir: string, packs: readonly string[]): Promise<void> {
  await mkdir(join(worldDir, "packs"), { recursive: true });
  for (const pack of packs) await cp(pack, join(worldDir, "packs", basename(pack)));
}

export class ProofWorld {
  /**
   * Every world booted and not yet `down`ed. A proof holds one world at a time: `up` refuses while
   * one is live, because a second boot overwrites the test's `world` handle and `afterEach` then
   * never stops the first backend or removes its folder. (No exit-time reaper: `bun test` never
   * fires `process.on("exit")`, so refusing the boot is the only reliable guard.)
   */
  private static readonly live = new Set<ProofWorld>();
  private backend: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  private backendLog = "";
  private port = 0;

  private constructor(
    readonly dir: string,
    private readonly opts: WorldOptions,
    private dice: readonly number[] | undefined,
  ) {}

  /** Create the world folder, seed it, and boot the backend on it. */
  static async up(opts: WorldOptions = {}): Promise<ProofWorld> {
    const stale = [...ProofWorld.live].map((w) => w.dir);
    if (stale.length > 0) {
      throw new Error(`proof harness: a world is still live (${stale.join(", ")}); down() it before booting another`);
    }
    const dir = await mkdtemp(join(tmpdir(), "lvtt-proof-"));
    await writeSession(dir, opts);
    if (opts.coreRulebookSidecar === true) await stageCoreRulebookSidecar(dir);
    if (opts.packs !== undefined) await stagePacks(dir, opts.packs);
    await opts.seed?.(dir);
    const world = new ProofWorld(dir, opts, opts.dice);
    await world.start();
    ProofWorld.live.add(world);
    return world;
  }

  /** The server's base ws URL (`LVTT_SERVER`). */
  get server(): string {
    return `ws://localhost:${this.port}`;
  }

  /** The env every CLI call gets, before its credential. */
  private baseEnv(): Env {
    return {
      LVTT_SERVER: this.server,
      LVTT_URL: `${this.server}/ws/encounter`,
      LVTT_WORLD: this.dir,
      LVTT_WS_SETTLE_MS: process.env.LVTT_WS_SETTLE_MS,
      ...this.opts.cliEnv,
    };
  }

  /** `lvtt` as the GM, authenticated by host key. */
  readonly gm: Lvtt = (...args) => runLvtt(args, { ...this.baseEnv(), LVTT_HOST_KEY: HOST_KEY });

  /** `lvtt` as a named player slot (`LVTT_AS`). */
  as(slotId: string): Lvtt {
    return (...args) => runLvtt(args, { ...this.baseEnv(), LVTT_AS: slotId });
  }

  /** `lvtt` with exactly this credential env (no host key unless you pass one). */
  cli(credential: Env): Lvtt {
    return (...args) => runLvtt(args, { ...this.baseEnv(), ...credential });
  }

  /** The real `lvtt` binary (a `bun cli/src/index.ts` process), with this credential env. */
  binary(credential: Env): LvttBinary {
    return async (args, opts = {}) => {
      const env = { ...(process.env as Env), ...this.baseEnv(), ...credential };
      const proc = Bun.spawn(["bun", CLI_ENTRY, ...args], {
        cwd: CLI_DIR,
        env,
        stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return result({ argv: args, exitCode, stdout: stdout.trimEnd(), stderr: stderr.trimEnd() });
    };
  }

  /** Boot the backend, retrying on a fresh port if another process took the one we picked. */
  private async start(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      this.port = attempt === 1 && this.opts.firstPort !== undefined ? this.opts.firstPort : await freePort();
      if (await this.tryStart()) return;
      await this.stop();
      if (attempt >= BOOT_ATTEMPTS) {
        throw new Error(`proof harness: backend did not come up (${BOOT_ATTEMPTS} attempts)\n${this.backendLog}`);
      }
    }
  }

  private async tryStart(): Promise<boolean> {
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      PORT: String(this.port),
      LVTT_WORLD: this.dir,
      LVTT_HOST_KEY: HOST_KEY,
      LVTT_ALLOW_SIDECARLESS: "1",
      ...this.opts.serverEnv,
    };
    delete env.LVTT_DICE;
    if (this.dice !== undefined) env.LVTT_DICE = this.dice.join(",");
    const proc = Bun.spawn(["bun", BACKEND_ENTRY], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    this.backend = proc;
    void this.drain(proc.stdout);
    void this.drain(proc.stderr);
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (Date.now() < deadline && proc.exitCode === null) {
      if ((await healthPid(this.port)) === proc.pid) return true;
      await Bun.sleep(25);
    }
    return false;
  }

  private async drain(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) this.backendLog += decoder.decode(r.value);
  }

  /** Everything the backend has printed so far, for a failure message. */
  get log(): string {
    return this.backendLog;
  }

  private async stop(): Promise<void> {
    const proc = this.backend;
    if (proc === undefined) return;
    proc.kill();
    await proc.exited;
    this.backend = undefined;
  }

  /**
   * Kill the server and boot a new one on the same world folder, as a real restart does.
   * `dice` replaces the scripted stream for the new process.
   */
  async restart(opts: { dice?: readonly number[] } = {}): Promise<void> {
    await this.stop();
    if (opts.dice !== undefined) this.dice = opts.dice;
    await this.start();
  }

  /** Stop the server and delete the world folder. Call it in `afterEach`. */
  async down(): Promise<void> {
    ProofWorld.live.delete(this);
    await this.stop();
    await rm(this.dir, { recursive: true, force: true });
  }
}

function describe(result: LvttResult): string {
  return `exit ${result.exitCode}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}`;
}

/** Assert a call succeeded (exit 0) and return it. The message carries the call's output. */
export function expectOk(result: LvttResult): LvttResult {
  expect(result.exitCode, `expected exit 0, got ${describe(result)}`).toBe(EXIT.ok);
  return result;
}

/**
 * Assert a call was REJECTED: exit exactly 1 (not a usage error, not a needs-decision halt),
 * with `reason` (case-insensitive) in its stdout or stderr. Either half alone passes on the
 * wrong gate.
 */
export function expectRejected(result: LvttResult, reason: string): LvttResult {
  expect(result.exitCode, `expected a rejection (exit 1), got ${describe(result)}`).toBe(EXIT.failed);
  expect(`${result.stdout}\n${result.stderr}`.toLowerCase()).toContain(reason.toLowerCase());
  return result;
}

/** Assert a call halted on an unanswered prompt: exit exactly 4, having applied nothing. */
export function expectNeedsDecision(result: LvttResult): LvttResult {
  expect(result.exitCode, `expected a needs-decision halt (exit 4), got ${describe(result)}`).toBe(EXIT.needsDecision);
  return result;
}

/** Assert a call failed with exactly this exit code (usage 2, transport 3, …). */
export function expectExit(result: LvttResult, code: number): LvttResult {
  expect(result.exitCode, `expected exit ${code}, got ${describe(result)}`).toBe(code);
  return result;
}
