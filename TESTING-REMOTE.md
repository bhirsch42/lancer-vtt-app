# Remote test boxes

Test runs can go to a Linux box over ssh instead of running on this machine. `bun run test`, `bun run e2e` (every form, `--changed` included), `bun run entry-tests` and `bun run proofs` do it on their own when a mode says so; **anything else goes through `bun run remote exec -- <command…>`** (see "Any other command" below). The output streams back live, the runners' summary blocks still print last, and the exit code is the remote run's. A bare `bun test <file>` typed without the wrapper always runs here (nothing intercepts `bun` itself), and dev servers and validation stations always run here.

Nothing here detects whether the box is in use. Whoever sets the mode decides that the box is free for testing.

## The four modes

| Mode | Where a run goes | On infrastructure failure |
| --- | --- | --- |
| `local-only` (the default) | Here. No ssh at all. | n/a |
| `local-first` | Here if this machine's queue has a free slot for the run; otherwise the box if *its* queue has one; otherwise here (waiting in line). | Runs here. |
| `remote-first` | The box if its queue has a free slot; otherwise here. | Runs here. |
| `remote-only` | The box, waiting in its queue if it is full. | Exits 255 naming the host. |

"A free slot" means the run would start at once: nobody is waiting for that resource and its weight fits (`bun run test` and `bun run entry-tests` weigh one `test` slot; `bun run e2e` weighs its job count in `e2e` slots). `bun run proofs` and most `exec` commands take no slot, so they always have one: `local-first` keeps them here, and `remote-first` sends them whenever the box answers.

Infrastructure failure is ssh failing (exit 255: unreachable, refused, or the link dropped), the `git push`, or the sync on the box (`[remote] sync failed on <box>: …`). **A red test on the box is a real red and is never re-run here.** If you suspect a Linux-only red, re-run with `LVTT_REMOTE=local-only` and compare.

Set the mode persistently with `bun run remote mode <mode>`, or for one command with `LVTT_REMOTE=<mode> bun run test`. The env var wins over the file. A brief that names a mode puts it in the env var, so nothing persists past the run.

## Any other command: `bun run remote exec`

```sh
bun run remote exec -- bun test backend/src/foo.test.ts cli/proofs/bar.test.ts   # a batch of test files
bun run remote exec -- bun run typecheck
LVTT_REMOTE=remote-only bun run remote exec -- bun run proofs world-restart
```

It routes the command by the same mode and the same table as the runners, syncs the tree into this worktree's `exec` checkout on the box, runs the command there (resolved on the box's `PATH`), streams its output and exits with its code, then prints `[remote] ran on <box> @ <sha>: exit <code>`. When the mode keeps it here it runs as typed. A command that is itself a queued runner (`bun run test`, `bun run e2e …`, `bun scripts/entry-tests.ts`) is weighed as that runner and takes its slot on whichever box runs it; anything else, a plain `bun test <files>` included, takes no slot, as it doesn't here. Exits 255 and 222 are read as infrastructure (ssh's own failure and a failed sync), so a command that exits with one of those codes on purpose is mistaken for one.

## Setting up a box

Any Linux box will do. This is everything it needs.

1. **Packages on the non-interactive ssh `PATH`:** `bun`, `git`, `flock` (util-linux), GNU `tar` and coreutils, and for e2e a Chrome. Check with `ssh <host> 'command -v bun git flock tar google-chrome-stable'`; a non-interactive shell often has a shorter `PATH` than a login shell, and that is the one that matters.
2. **Key-based ssh from this machine, with no prompt.** The runner uses `BatchMode=yes`, so `ssh -o BatchMode=yes <host> true` must succeed. Give the box an alias in `~/.ssh/config` and use the alias as `host`.
3. **A root directory** for the runner, absolute or relative to the remote home (default `lvtt-runner`). Don't create anything in it: the first run does. Don't point it at an existing checkout; the runner resets and cleans its checkouts on every run.
4. **Chrome for e2e.** The harness finds `/usr/bin/google-chrome`, `/usr/bin/google-chrome-stable`, `/usr/bin/chromium` and the Playwright cache on its own (`resolveChrome` in `frontend/e2e/harness.ts`). Anywhere else (NixOS puts it under `/run/current-system/sw/bin`), set `PLAYWRIGHT_CHROME` in the config's `env`. GPU launch flags for that box go in `E2E_CHROME_ARGS` the same way.
5. **The config file** on this machine, `~/.config/lancer-vtt/remote.json` (`LVTT_REMOTE_CONFIG` names another path):

   ```json
   {
     "mode": "local-only",
     "host": "testbox",
     "root": "lvtt-runner",
     "env": { "PLAYWRIGHT_CHROME": "/run/current-system/sw/bin/google-chrome-stable" }
   }
   ```

   `mode` is what `bun run remote mode` writes. `env` is applied to every run on that box, after the variables forwarded from here.
6. **The box's queue capacities.** The box runs its own copy of the test queue (`scripts/test-queue-lib.ts`) under its own capacities, default `test 2` / `e2e 3`. Set them for the box's size with `bun run remote queue set-capacity e2e 4`.
7. **Check it:** `bun run remote status` prints the mode, whether the host answers, the box's bun, git, Chrome and `flock`, its run dirs and checkouts, and its queue.
8. **First run:** `LVTT_REMOTE=remote-only bun run test`. The first push from a machine sends the repo's whole history (a few hundred MB) once; later pushes send only new objects.

## Reading a remote run

- `[remote] mode=remote-first → testbox` is printed before a run goes remote. A fallback prints one `[remote] mode=<m>: falling back to local: <why>` line, then the ordinary local run.
- The runners' summary block carries `RAN ON: testbox @ <sha>+dirty` (`+dirty` when uncommitted changes went along); `exec` prints the same after the command.
- Log and screenshot paths inside the summary are paths **on the box**. After the run one line maps the box's run dir to a local copy: `[remote] run dir testbox:lvtt-runner/runs/<id> → $TMPDIR/lancer-vtt-remote/<id>`. The copy holds `test-logs/` (the shard or proof-script logs), `shots/` (`E2E_SHOT_DIR`) and, for e2e, `timing.json`.
- `bun run queue` shows this machine's queue, then (when a config file exists or `LVTT_REMOTE` is set) the mode and the box's queue, with a 2 s budget for the box.

## How a run works

1. `git push` over ssh sends `HEAD` and this machine's `origin/main` into `<root>/repo.git`, a bare repo with gc off, as `refs/lvtt/<worktree>.<kind>/{head,main}`. Nothing goes to GitHub, and nothing needs committing first.
2. One ssh session runs a bash prologue (`remoteScript` in `scripts/remote/sync.ts`). It reads the dirty state off stdin (`git diff HEAD --binary` plus a tar of untracked, non-ignored files), takes `flock` on `<root>/locks/<worktree>.<kind>.lock`, and in `<root>/wt/<worktree>.<kind>/` (a checkout whose objects come from the bare repo via `alternates`) resets, cleans, checks out the pushed sha detached, sets `origin/main`, applies the dirty state and `git add -A`s it so `git ls-files` sees what this machine sees. It runs `bun install --frozen-lockfile` only when `bun.lock` changed.
3. The prologue `exec`s the runner (`bun scripts/test.ts …`), so sshd is its parent: when the link drops, the queue's orphan watchdog kills the run. Stdin stays open to this machine for the whole run, and its EOF also kills the run, which covers this side being SIGKILLed.
4. On the box the run takes slots from the box's own queue; it takes none here.

Each Mac worktree gets one checkout per kind (`test`, `e2e`, `entry`, `proofs`, `exec`), so a second same-kind run from one worktree waits for the first (it prints that it is waiting), while runs from different worktrees or of different kinds proceed in parallel. Each run start keeps the newest 30 run dirs and removes checkouts unused for 14 days; `bun run remote prune` does the same on demand.

Env crosses as an allowlist (`forwardedEnv` in `scripts/remote/config.ts`): `E2E_*` and `LVTT_*` except `LVTT_QUEUE*` and `LVTT_REMOTE*`, plus `CLAUDECODE` / `AI_AGENT` so `bun test` stays as quiet as it is here.

## Troubleshooting

- **`falling back to local: testbox is unreachable (exit 255: …)`** — the box is off, asleep or off the network. `ssh -o BatchMode=yes <host> true` shows the real error.
- **`[remote] sync failed on <box>: <step>`** — the prologue stopped at `<step>`. `bun install` usually means the box has no network or a too-old bun; `git apply of the dirty diff` means the checkout is not at the pushed commit, so remove `<root>/wt/<worktree>.<kind>` and re-run.
- **`another run from this worktree holds the checkout; waiting`** — a same-kind run from this worktree is still going on the box. The lock is a kernel `flock`, so it dies with its holder and is never stale; `bun run remote queue` and `ssh <host> pgrep -fl "bun test|chrome"` show what holds it.
- **A red only on the box** — re-run with `LVTT_REMOTE=local-only`. Known Linux differences: software rendering makes e2e flows slower (see `E2E_CHROME_ARGS`), and the six flows that launch their own browser hard-code SwiftShader.
- **The box went to sleep, rebooted or dropped off the network** — this looks like an ssh connect timeout (and, on Tailscale, the peer showing offline). `remote-first` and `local-first` fall back to running here with one line; `remote-only` fails loudly; a run already in flight ends as infrastructure failure. A test box has to stay awake and reachable to be useful: turn off suspend-on-idle and suspend-on-lock, or set up wake-on-LAN.
- **The box fills up** — `bun run remote prune`, or remove `<root>` entirely; the next run rebuilds it.
