// One remote run: push and sync (`./sync.ts`), run the runner over ssh with its output streamed
// straight through, copy the run dir back, and report the remote exit code untouched.
//
// INFRASTRUCTURE vs A RED: ssh's own failures exit 255 and the sync prologue exits SYNC_FAILED;
// those (and a failed push or payload) are `infra`, which `./route.ts` may fall back on. Every
// other exit code is the runner's verdict and is never re-run locally.
//
// ARTIFACTS: the run's `TEST_LOG_DIR`, `E2E_SHOT_DIR` and timing JSON live under
// `<root>/runs/<id>/` on the box; afterwards the whole dir is copied to
// `$TMPDIR/lancer-vtt-remote/<id>/` and one line maps one to the other, because the paths the
// remote summary prints are remote paths.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Env, forwardedEnv, type RemoteConfig, remoteRoot, shq, sshCommand } from "./config";
import { buildPayload, checkoutName, framePayload, pushHead, remoteScript, SYNC_FAILED } from "./sync";

/** A checkout kind on the box: one per runner, plus `exec` for `bun run remote exec`. */
export type Kind = "test" | "e2e" | "entry" | "proofs" | "exec";

/** Each runner and the queue resource it takes, here and on the box (`null`: it takes none). */
export const RUNNERS: Record<Exclude<Kind, "exec">, { runner: string; resource: string | null }> = {
  test: { runner: "scripts/test.ts", resource: "test" },
  e2e: { runner: "scripts/e2e.ts", resource: "e2e" },
  entry: { runner: "scripts/entry-tests.ts", resource: "test" },
  proofs: { runner: "scripts/proofs.ts", resource: null },
};

/** `localDir` is where the run dir was copied back, when the copy worked. */
export type RemoteResult = { kind: "ran"; code: number; ranOn: string; localDir?: string } | { kind: "infra"; why: string };

/** Exit-code mapping: what ssh's exit means for the run. An ssh killed by a signal gave no verdict. */
export function classifyExit(code: number, signal: string | null = null): { kind: "ran"; code: number } | { kind: "infra"; why: string } {
  if (signal) return { kind: "infra", why: `ssh was killed (${signal}) before the box reported` };
  if (code === 255) return { kind: "infra", why: "ssh exited 255 (connection failed or dropped)" };
  if (code === SYNC_FAILED) return { kind: "infra", why: "the remote sync failed (see the [remote] line above)" };
  return { kind: "ran", code };
}

function runId(name: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  return `${stamp}-${name}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Run `command` (argv, resolved on the box's PATH) in this worktree's `kind` checkout on the box. */
export async function runRemote(o: { repo: string; config: RemoteConfig; kind: Kind; command: string[]; env?: Env }): Promise<RemoteResult> {
  const env = o.env ?? process.env;
  const host = o.config.host!;
  const root = remoteRoot(o.config);
  const name = checkoutName(basename(o.repo), o.kind);
  const id = runId(name);

  const pushed = pushHead({ repo: o.repo, host, root, name, env });
  if (!pushed.ok) return { kind: "infra", why: pushed.error };
  const push = pushed.value;
  const payload = buildPayload(o.repo);
  if (!payload.ok) return { kind: "infra", why: payload.error };

  const ranOn = `${host} @ ${push.sha.slice(0, 9)}${push.dirty ? "+dirty" : ""}`;
  const script = remoteScript({
    root,
    name,
    id,
    sha: push.sha,
    main: push.main,
    command: o.command,
    env: {
      ...forwardedEnv(env),
      ...o.config.env,
      LVTT_REMOTE: "local-only",
      LVTT_RAN_ON: ranOn,
      TEST_LOG_DIR: "$RUN/test-logs",
      E2E_SHOT_DIR: "$RUN/shots",
    },
    timing: o.kind === "e2e",
  });

  const proc = Bun.spawn([...sshCommand(env), host, script], { env, stdin: "pipe", stdout: "inherit", stderr: "inherit" });
  // Stdin stays open for the run: the box takes its EOF as "the Mac side is gone".
  proc.stdin.write(framePayload(payload.value));
  await proc.stdin.flush();
  const kill = () => proc.kill("SIGTERM");
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
    const handler = () => {
      kill();
      process.exit(128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const)[signal]);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });
  process.on("exit", kill);
  const code = await proc.exited;
  for (const [signal, handler] of handlers) process.off(signal, handler);
  process.off("exit", kill);

  const result = classifyExit(code, proc.signalCode);
  if (result.kind === "infra") return result;
  return { ...result, ranOn, localDir: await pullRunDir({ host, root, id, env }) };
}

/** Copy `<root>/runs/<id>/` to `$TMPDIR/lancer-vtt-remote/<id>/` and print the mapping. Best effort. */
async function pullRunDir(o: { host: string; root: string; id: string; env: Env }): Promise<string | undefined> {
  const local = join(tmpdir(), "lancer-vtt-remote", o.id);
  mkdirSync(local, { recursive: true });
  const remoteDir = `${o.root}/runs/${o.id}`;
  const tarOut = Bun.spawn([...sshCommand(o.env), o.host, `tar -C ${shq(remoteDir)} -chf - .`], { env: o.env, stdout: "pipe", stderr: "ignore" });
  const bytes = await new Response(tarOut.stdout).arrayBuffer();
  const untar = Bun.spawnSync(["tar", "-C", local, "-xf", "-"], { stdin: new Uint8Array(bytes), stderr: "ignore" });
  const ok = (await tarOut.exited) === 0 && untar.exitCode === 0;
  process.stderr.write(`[remote] run dir ${o.host}:${remoteDir} → ${ok ? local : `${local} (copy failed)`}\n`);
  return ok ? local : undefined;
}
