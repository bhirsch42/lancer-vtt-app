// Getting this worktree's exact tree onto the remote box, ready to test.
//
// THE BOX: `<root>/repo.git` is one bare repo holding every object any worktree has pushed (gc
// off, so a run's commit can't be pruned under it). `<root>/wt/<worktree>.<kind>/` is one
// checkout per (Mac worktree, runner kind), whose `.git/objects/info/alternates` points at the
// bare's objects, so a checkout costs no clone. `<root>/locks/<worktree>.<kind>.lock` is flocked
// for the whole sync and run, so a second same-kind run from one worktree waits behind the first.
// `<root>/runs/<id>/` holds one run's logs and screenshots.
//
// ONE RUN: `pushHead` sends HEAD and the Mac's origin/main to refs no checkout has checked out
// (`refs/lvtt/<worktree>.<kind>/{head,main}`), so `receive.denyCurrentBranch` never trips. Then a
// single ssh session runs `remoteScript`: it reads the payload (the `git diff HEAD --binary` and
// a tar of untracked, non-ignored files) off stdin, takes the lock, checks out the pushed sha
// detached by sha (a concurrent push may have moved the ref), sets `origin/main` for
// `--changed`, overlays the dirty state, `git add -A`s it (so `git ls-files` matches the Mac),
// installs when `bun.lock` changed, and `exec`s the runner. Any failure before the exec exits
// SYNC_FAILED, which the caller treats as infrastructure.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "../../shared/src/result";
import { type Env, shq, sshCommand } from "./config";

/** The remote prologue's exit code for "never reached the runner". Runners exit 0/1/2/128+n. */
export const SYNC_FAILED = 222;

export type Push = { sha: string; main: string | null; dirty: boolean };

function git(repo: string, args: string[], env?: Env): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["git", ...args], { cwd: repo, env: env ?? process.env, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString().trim() };
}

/** `<worktree>.<kind>`: the name of this run's checkout and lock on the box. */
export function checkoutName(worktree: string, kind: string): string {
  return `${worktree.replace(/[^A-Za-z0-9._-]/g, "_")}.${kind}`;
}

/**
 * Push HEAD and origin/main into the box's bare repo, creating it on first use. The retries
 * cover the first push (no bare yet) and a ref-lock race with a concurrent same-name push.
 */
export function pushHead(opts: { repo: string; host: string; root: string; name: string; env?: Env }): Result<Push> {
  const env = opts.env ?? process.env;
  const sha = git(opts.repo, ["rev-parse", "HEAD"]).out.trim();
  const mainRev = git(opts.repo, ["rev-parse", "-q", "--verify", "refs/remotes/origin/main"]);
  const main = mainRev.code === 0 ? mainRev.out.trim() : null;
  const specs = [`+${sha}:refs/lvtt/${opts.name}/head`, ...(main ? [`+${main}:refs/lvtt/${opts.name}/main`] : [])];
  const url = `${opts.host}:${opts.root}/repo.git`;
  const pushEnv = { ...env, GIT_SSH_COMMAND: sshCommand(env).join(" ") };
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = git(opts.repo, ["push", "--quiet", "--no-verify", url, ...specs], pushEnv);
    if (r.code === 0) {
      const status = git(opts.repo, ["status", "--porcelain", "--untracked-files=normal"]);
      return ok({ sha, main, dirty: status.out.trim().length > 0 });
    }
    last = r.err.split("\n")[0] ?? "";
    if (attempt === 0) initBare({ host: opts.host, root: opts.root, env });
  }
  return err(`git push to ${url} failed: ${last}`);
}

/** Create `<root>/repo.git` with gc off. Idempotent. */
function initBare(opts: { host: string; root: string; env: Env }): void {
  const bare = `${opts.root}/repo.git`;
  const script = `test -d ${shq(bare)} || { mkdir -p ${shq(opts.root)} && git init -q --bare ${shq(bare)} && git -C ${shq(bare)} config gc.auto 0; }`;
  Bun.spawnSync([...sshCommand(opts.env), opts.host, script], { env: opts.env, stdout: "ignore", stderr: "ignore" });
}

/**
 * The dirty state as one tar: `overlay.diff` (`git diff HEAD --binary`, staged and unstaged) and
 * `untracked.tar` (untracked files git doesn't ignore). ustar and COPYFILE_DISABLE keep macOS
 * metadata out, which GNU tar would otherwise warn about on every run.
 */
export function buildPayload(repo: string): Result<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), "lvtt-remote-payload-"));
  try {
    return payloadIn(repo, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function payloadIn(repo: string, dir: string): Result<Uint8Array> {
  const diff = Bun.spawnSync(["git", "diff", "HEAD", "--binary"], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (diff.exitCode !== 0) return err(`git diff failed: ${diff.stderr.toString().trim()}`);
  writeFileSync(join(dir, "overlay.diff"), diff.stdout);
  const tarEnv = { ...process.env, COPYFILE_DISABLE: "1" };
  const untracked = Bun.spawnSync(["git", "ls-files", "--others", "--exclude-standard", "-z"], { cwd: repo, stdout: "pipe" });
  if (untracked.stdout.length > 0) {
    const tar = Bun.spawnSync(["tar", "--format", "ustar", "--null", "-T", "-", "-cf", join(dir, "untracked.tar")], {
      cwd: repo,
      env: tarEnv,
      stdin: untracked.stdout,
      stderr: "pipe",
    });
    if (tar.exitCode !== 0) return err(`tar of untracked files failed: ${tar.stderr.toString().trim()}`);
  }
  const outer = Bun.spawnSync(["tar", "--format", "ustar", "-cf", "-", "."], { cwd: dir, env: tarEnv, stdout: "pipe", stderr: "pipe" });
  if (outer.exitCode !== 0) return err(`payload tar failed: ${outer.stderr.toString().trim()}`);
  return ok(outer.stdout);
}

export type ScriptOpts = {
  root: string;
  name: string;
  id: string;
  sha: string;
  main: string | null;
  /** The argv to exec in the checkout (`bun scripts/test.ts …`, or any `bun run remote exec` command). */
  command: string[];
  /** Env for the runner. `$RUN` in a value expands to the run dir. */
  env: Record<string, string>;
  /** Link the e2e timing JSON into the run dir. */
  timing: boolean;
};

/** Checkouts unused this long are pruned at each run start. */
export const STALE_CHECKOUT_DAYS = 14;
/** Run dirs kept, newest first. */
export const KEEP_RUNS = 30;

/**
 * Bash that keeps the newest KEEP_RUNS run dirs and drops checkouts untouched for
 * STALE_CHECKOUT_DAYS whose lock is free. `root` is a shell word (quoted or a variable).
 */
export function pruneScript(root: string): string {
  return `ls -1dt ${root}/runs/*/ 2>/dev/null | tail -n +${KEEP_RUNS + 1} | while read -r d; do rm -rf "$d"; echo "[remote] pruned $d" >&2; done
for d in ${root}/wt/*/; do
  [ -d "$d" ] || continue; n=$(basename "$d")
  [ -z "$(find "$d" -maxdepth 0 -mtime +${STALE_CHECKOUT_DAYS})" ] || ! flock -n ${root}/locks/$n.lock rm -rf "$d" || echo "[remote] pruned $d" >&2
done`;
}

/** The bash a run's ssh session executes. Payload arrives on stdin as `<bytes>\n<tar>`. */
export function remoteScript(o: ScriptOpts): string {
  const envArgs = Object.entries(o.env).map(([k, v]) => `${k}=${shq(v).replaceAll("$RUN", `'"$run"'`)}`);
  return `set -uo pipefail
root=${shq(o.root)}; name=${shq(o.name)}; id=${shq(o.id)}; sha=${shq(o.sha)}; main=${shq(o.main ?? "")}
fail() { echo "[remote] sync failed on $(hostname): $*" >&2; exit ${SYNC_FAILED}; }
mkdir -p "$root/wt" "$root/locks" "$root/runs/$id/in" || fail "cannot create $root"
run=$(cd "$root/runs/$id" && pwd)
read -r bytes || fail "no payload"
head -c "$bytes" > "$run/in/payload.tar" || fail "payload read"
${pruneScript('"$root"')}
exec 9>"$root/locks/$name.lock"
if ! flock -n 9; then echo "[remote] $name: another run from this worktree holds the checkout; waiting" >&2; flock 9 || fail "lock"; fi
wt="$root/wt/$name"
if [ ! -d "$wt/.git" ]; then
  git init -q "$wt" && echo "$(cd "$root/repo.git" && pwd)/objects" > "$wt/.git/objects/info/alternates" || fail "init $wt"
fi
cd "$wt" && touch . || fail "cd $wt"
{ git rev-parse -q --verify HEAD >/dev/null && git reset -q --hard; git clean -fdq; } </dev/null || fail "reset"
git checkout -q --detach "$sha" </dev/null || fail "checkout $sha"
[ -z "$main" ] || git update-ref refs/remotes/origin/main "$main" || fail "origin/main"
tar -C "$run/in" -xf "$run/in/payload.tar" || fail "payload untar"
[ ! -s "$run/in/overlay.diff" ] || git apply --binary --whitespace=nowarn "$run/in/overlay.diff" || fail "git apply of the dirty diff"
[ ! -f "$run/in/untracked.tar" ] || tar -xf "$run/in/untracked.tar" || fail "untracked files"
git add -A || fail "git add"
rm -rf "$run/in"
lock_hash=$(git hash-object bun.lock 2>/dev/null)
if [ ! -d node_modules ] || [ "$lock_hash" != "$(cat .git/lvtt-lock-hash 2>/dev/null)" ]; then
  echo "[remote] bun install (bun.lock changed)" >&2
  bun install --frozen-lockfile </dev/null >&2 || fail "bun install"
  echo "$lock_hash" > .git/lvtt-lock-hash
fi
${o.timing ? `timing_json="\${TMPDIR:-/tmp}/lancer-vtt-e2e/timing-$id.json"; ln -sf "$timing_json" "$run/timing.json"` : `timing_json=""`}
# Stdin stays open to the Mac for the whole run: its EOF means the Mac side is gone, however it
# died (a SIGKILL there leaves an orphaned ssh holding the link open, so sshd never notices).
pid=$$
( cat >/dev/null; grep -q bun /proc/$pid/cmdline 2>/dev/null && kill -TERM $pid ) >/dev/null 2>&1 9>&- &
# exec, so sshd's session process is the command's parent and the queue's orphan watchdog fires
# when the link drops.
exec env ${envArgs.join(" ")} \${timing_json:+E2E_TIMING_JSON="$timing_json"} ${o.command.map(shq).join(" ")} </dev/null
`;
}

/** Bytes of the framed payload for stdin. */
export function framePayload(payload: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(`${payload.length}\n`);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head, 0);
  out.set(payload, head.length);
  return out;
}

/** The files the queue CLI needs, shipped to the box for probes (`free`, `status`). */
export function queueTarball(repo: string): Uint8Array {
  const r = Bun.spawnSync(["tar", "--format", "ustar", "-cf", "-", "test-queue.ts", "test-queue-lib.ts", "e2e-reap.ts"], {
    cwd: join(repo, "scripts"),
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdout: "pipe",
  });
  return r.stdout;
}

/** Bash that unpacks `queueTarball` from stdin into a temp dir and runs the queue CLI there. */
export function queueProbeScript(args: string[]): string {
  return `d=$(mktemp -d) && tar -C "$d" -xf - && { bun "$d/test-queue.ts" ${args.map(shq).join(" ")}; rc=$?; rm -rf "$d"; exit $rc; }`;
}
