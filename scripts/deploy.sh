#!/usr/bin/env bash
#
# deploy.sh — build the two artifacts locally and ship them to a server.
#
# This script is deployment-agnostic on purpose: it contains no hostnames, no
# paths, and no secrets. It reads its target from environment variables, which
# you normally keep in a config file. See DEPLOY.md for the server-side shape
# this expects (directory layout, systemd unit, reverse proxy, env file).
#
# Both artifacts are built HERE, on the dev machine, never on the server:
#
#   backend  ->  `bun build --target=bun` produces a self-contained server.js
#   frontend ->  `vite build` produces dist/ (static; the reverse proxy serves it)
#
# That split is deliberate. The server runs one Bun process from a single
# bundled file, so it needs no node_modules and never runs `bun install`; and
# the Vite build peaks well over 1 GB RSS, which is more than a small VPS
# should be asked to find.
#
# The world folder is the server's durable state. With THREE deliberate exceptions
# it is NEVER written by a deploy: rsync targets dist/, server.js, and RELEASE, plus
#
#   world/sidecars/core-rulebook/   the authored core-rulebook overlay pack
#                                   (prod-sidecar-delivery D4 / decisions/0135 D7)
#   world/sidecars/session-one/     our own campaign pack's overlay
#   world/packs/session-one.lcp     our own campaign pack's GM content
#
# each shipped as a release-tracking artifact. The two sidecar arms are scoped to
# exactly their own subdirectory, so every OTHER world/sidecars/* dir is GM content
# this deploy can never reach.
#
# world/packs/ is the sharp one and is treated differently: it holds the GM's
# PURCHASED third-party `.lcp`s, which exist nowhere in this repo. That arm is a
# single-FILE rsync with NO --delete — see the ship block below, where the reasoning
# is spelled out at the line itself. The two packs are ours (terraformer-encounter
# Phase 1); committing our own content is a deliberate departure from the
# never-commit-GM-packs rule, recorded in decisions/.
#
# If the target sits behind a CDN, set $LVTT_DEPLOY_CF_DISTRIBUTION to enable
# the explicit `--invalidate` recovery command. Ordinary deploys deliberately
# leave the edge warm. See "The CDN, if there is one" below.
#
# Usage:
#   scripts/deploy.sh               build, snapshot world, ship, restart, smoke-check
#   scripts/deploy.sh --dry-run     build and show what would ship; change nothing
#   scripts/deploy.sh --status      report what is live on the target; build nothing
#   scripts/deploy.sh --backup      snapshot the target's world/ locally; ship nothing
#   scripts/deploy.sh --no-backup   deploy, skipping the pre-deploy world snapshot
#   scripts/deploy.sh --invalidate  purge the CDN only; build nothing, ship nothing
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# ---------------------------------------------------------------- configuration
#
# Resolution order: the real environment wins, then the first config file found.
# A config file is plain shell (`KEY=value` lines) that this script sources.
#
#   $LVTT_DEPLOY_CONFIG            explicit path
#   $ROOT/.deploy.env              per-checkout (gitignored)
#   ${XDG_CONFIG_HOME:-~/.config}/lancer-vtt/deploy.env
#
for candidate in \
  "${LVTT_DEPLOY_CONFIG:-}" \
  "$ROOT/.deploy.env" \
  "${XDG_CONFIG_HOME:-$HOME/.config}/lancer-vtt/deploy.env"
do
  if [[ -n "$candidate" && -f "$candidate" ]]; then
    # shellcheck disable=SC1090
    source "$candidate"
    CONFIG_FILE="$candidate"
    break
  fi
done

HOST="${LVTT_DEPLOY_HOST:-}"                  # required: ssh target, e.g. deploy@example.com
URL="${LVTT_DEPLOY_URL:-}"                    # required: public base URL, e.g. https://vtt.example.com
REMOTE_DIR="${LVTT_DEPLOY_DIR:-/srv/lancer-vtt}"
SERVICE="${LVTT_DEPLOY_SERVICE:-lancer-vtt}"
RESTART_CMD="${LVTT_DEPLOY_RESTART_CMD:-sudo systemctl restart $SERVICE}"
STATUS_CMD="${LVTT_DEPLOY_STATUS_CMD:-systemctl is-active $SERVICE}"
BACKUP_DIR="${LVTT_DEPLOY_BACKUP_DIR:-$HOME/.local/state/lancer-vtt/world-backups}"
CF_DISTRIBUTION="${LVTT_DEPLOY_CF_DISTRIBUTION:-}"   # optional: CloudFront distribution for manual invalidation

MODE="deploy"
BACKUP=1
case "${1:-}" in
  --dry-run)    MODE="dry-run"; BACKUP=0 ;;
  --status)     MODE="status" ;;
  --backup)     MODE="backup" ;;
  --invalidate) MODE="invalidate" ;;
  --no-backup)  BACKUP=0 ;;
  "")           ;;
  *) echo "unknown option: $1" >&2; sed -n '/^# Usage:/,/^#$/p' "$0" >&2; exit 2 ;;
esac

die() { echo "FAILED: $*" >&2; exit 1; }

[[ -n "$HOST" ]] || die "LVTT_DEPLOY_HOST is not set.
  Set it in the environment or in a config file (checked: ${CONFIG_FILE:-none found}).
  See DEPLOY.md — 'Pointing the script at a server'."
[[ -n "$URL" || "$MODE" == "backup" ]] || die "LVTT_DEPLOY_URL is not set (needed for the smoke check).
  See DEPLOY.md — 'Pointing the script at a server'."

echo "==> target: $HOST:$REMOTE_DIR  (${URL:-no url})${CONFIG_FILE:+  [config: $CONFIG_FILE]}"

# ------------------------------------------------------------------- primitives

# What the server is running right now, as recorded by the last deploy.
remote_release() {
  ssh "$HOST" "cat $REMOTE_DIR/RELEASE 2>/dev/null" || true
}

# Pull the server's world/ into a local timestamped tarball. This is the only
# copy of the game state that exists off the server, so it runs before every
# deploy by default — a state shape the new code can't read is exactly the
# failure this protects against.
snapshot_world() {
  mkdir -p "$BACKUP_DIR"
  local stamp out
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  out="$BACKUP_DIR/world-$stamp.tgz"
  echo "==> snapshotting $REMOTE_DIR/world -> $out"
  ssh "$HOST" "cd $REMOTE_DIR && tar czf - world" > "$out" \
    || die "world snapshot failed; refusing to deploy over unbacked-up state (use --no-backup to override)"
  echo "    $(du -h "$out" | cut -f1) written"
}

# ------------------------------------------------------------ the CDN, if there is one
#
# Set $LVTT_DEPLOY_CF_DISTRIBUTION to a CloudFront distribution id to enable the
# explicit `--invalidate` command. Ordinary deploys deliberately do NOT purge it:
# unchanged large images under /frames, /tokens, and /forge keep their warm edge cache.
#
# WHY THIS IS A BELT, NOT THE TROUSERS. Correctness after a redeploy does not depend
# on this running. The reverse proxy sends `Cache-Control: no-cache` on index.html and
# every SPA route, so a client always revalidates the one document that NAMES the
# hashed bundles; and those bundles are content-hashed, so a new build publishes new
# URLs that were never cached under the old names. The unhashed static dirs are
# intentionally stable assets, so their cache lifetime is a feature. Use
# `--invalidate` only after deliberately replacing one at the same path.
invalidate_cdn() {
  [[ -n "$CF_DISTRIBUTION" ]] || return 0

  if ! command -v aws >/dev/null 2>&1; then
    echo "    WARNING: aws CLI not found; skipping CDN purge of $CF_DISTRIBUTION" >&2
    echo "    unhashed assets (/frames, /tokens, /forge) may serve stale for up to an hour" >&2
    return 0
  fi

  echo "==> invalidating CDN: $CF_DISTRIBUTION"
  # "/*" is ONE invalidation path for billing, not one per object, so purging
  # everything costs the same as purging a single file. There is no reason to be
  # clever about which paths changed.
  local id
  if id="$(aws cloudfront create-invalidation \
             --distribution-id "$CF_DISTRIBUTION" --paths '/*' \
             --query 'Invalidation.Id' --output text 2>&1)"; then
    echo "    invalidation $id created (propagates in ~1 min; not waited on)"
  else
    echo "    WARNING: CDN purge failed: $id" >&2
    echo "    the deploy itself is fine — index.html is uncached, so the new build IS live." >&2
    echo "    Re-run it when convenient:  scripts/deploy.sh --invalidate" >&2
  fi
}

# ----------------------------------------------------------------------- status

if [[ "$MODE" == "status" ]]; then
  echo "==> service"
  ssh "$HOST" "$STATUS_CMD" || true
  echo "==> deployed release"
  release="$(remote_release)"
  if [[ -n "$release" ]]; then
    echo "$release" | sed 's/^/    /'
  else
    echo "    (no RELEASE file — deployed before this script stamped versions, or never deployed)"
  fi
  echo "==> local HEAD"
  echo "    $(git rev-parse --short HEAD) on $(git rev-parse --abbrev-ref HEAD)"
  deployed_sha="$(echo "$release" | sed -n 's/^sha=//p')"
  if [[ -n "$deployed_sha" ]]; then
    if git merge-base --is-ancestor "$deployed_sha" HEAD 2>/dev/null; then
      echo "    live is $(git rev-list --count "$deployed_sha"..HEAD) commit(s) behind this checkout"
    else
      echo "    live sha is not an ancestor of HEAD (different branch, or not fetched)"
    fi
  fi
  echo "==> content (world/sidecars/core-rulebook)"
  deployed_sidecar_tree="$(echo "$release" | sed -n 's/^sidecar_tree=//p')"
  local_sidecar_tree="$(git rev-parse HEAD:packs/core-rulebook/sidecar)"
  if [[ -z "$deployed_sidecar_tree" ]]; then
    # A RELEASE written before this project stamped sidecar_tree=. Not a
    # backward-compat ladder — one guard line for a box's existing file.
    echo "    content: unknown (pre-stamp release)"
  elif [[ "$deployed_sidecar_tree" == "$local_sidecar_tree" ]]; then
    echo "    content: current ($deployed_sidecar_tree)"
  else
    echo "    content: behind (deployed $deployed_sidecar_tree, local $local_sidecar_tree)"
  fi
  # The second pack (terraformer-encounter Phase 1.4). Stamped over the WHOLE
  # packs/session-one tree, not just its sidecar/, because this pack ships two
  # artifacts from one source dir — the built .lcp (from content/) and the overlay
  # (sidecar/) — and one tree hash covering both is what "is prod current?" means
  # here. The built .lcp is gitignored, so the hash is of tracked source only.
  echo "==> content (world/packs/session-one.lcp + world/sidecars/session-one)"
  deployed_s1_tree="$(echo "$release" | sed -n 's/^session_one_tree=//p')"
  local_s1_tree="$(git rev-parse HEAD:packs/session-one)"
  if [[ -z "$deployed_s1_tree" ]]; then
    echo "    session-one: unknown (pre-stamp release, or never shipped)"
  elif [[ "$deployed_s1_tree" == "$local_s1_tree" ]]; then
    echo "    session-one: current ($deployed_s1_tree)"
  else
    echo "    session-one: behind (deployed $deployed_s1_tree, local $local_s1_tree)"
  fi
  if [[ -n "$CF_DISTRIBUTION" ]]; then
    echo "==> cdn"
    echo "    distribution $CF_DISTRIBUTION (manual invalidation only)"
  fi
  if [[ -n "$URL" ]]; then
    echo "==> smoke"
    echo "    GET $URL/api/game/slots -> $(curl -s -o /dev/null -w '%{http_code}' "$URL/api/game/slots")"
  fi
  exit 0
fi

# ----------------------------------------------------------------------- backup

if [[ "$MODE" == "backup" ]]; then
  snapshot_world
  exit 0
fi

# ------------------------------------------------------------------- invalidate

if [[ "$MODE" == "invalidate" ]]; then
  [[ -n "$CF_DISTRIBUTION" ]] \
    || die "LVTT_DEPLOY_CF_DISTRIBUTION is not set — there is no CDN to purge.
  Set it in the environment or in a config file (checked: ${CONFIG_FILE:-none found})."
  invalidate_cdn
  exit 0
fi

# -------------------------------------------------------------------- preflight
#
# Fail before the build, not after it — a two-minute build followed by an ssh
# error is a bad trade.

echo "==> preflight"
ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" "test -d $REMOTE_DIR" \
  || die "cannot reach $HOST, or $REMOTE_DIR does not exist there.
  For a first deploy, provision the server first — DEPLOY.md, 'Standing up a server'."
echo "    ssh ok, $REMOTE_DIR present"

previous="$(remote_release | sed -n 's/^short=//p')"
echo "    currently live: ${previous:-unknown}"

# ----------------------------------------------------------------------- build

echo "==> building backend bundle"
mkdir -p build
bun build backend/src/index.ts --target=bun --outfile=build/server.js

echo "==> validating sidecar pack"
# `--packs packages/compendium/test/fixtures` is NOT optional here. As of 2026-09-03 the
# sidecar carries `npcf_*` entries that key on ids the purchased NPC pack provides — a
# bare invocation resolves core + Long Rim only (see `resolvePacksDir`) and those entries
# read as missing content. Prod carries the real pack in `world/packs/`; this fixture dir
# holds the same tracked `lancer-npc-data-v3.lcp` bytes every test harness stages, so the
# gate validates against the same ids prod will actually have loaded.
bun run cli/src/index.ts overlay validate packs/core-rulebook/sidecar --packs packages/compendium/test/fixtures \
  || die "sidecar pack failed validation; refusing to ship it"

# The second pack (terraformer-encounter Phase 1). Its .lcp is a BUILD ARTIFACT, not a
# tracked file — `content/*.json` is the source and `.gitignore` excludes `*.lcp` — so it
# is built here, in the build phase, exactly like build/server.js. It must be built BEFORE
# the sidecar validation just below, because that sidecar's entry ids resolve only against
# this pack's own npc_features.
#
# `--packs packs/session-one` is NOT optional here. Without it `overlay validate` builds
# its compendium from `resolvePacksDir(undefined, env)` — nothing — and every session-one
# entry reads as missing content. The core-rulebook line above gets away with a bare
# invocation only because core/Long-Rim data is compiled in.
echo "==> building session-one content pack"
bun run packs/session-one/scripts/build-lcp.ts || die "session-one .lcp failed to build/round-trip; refusing to ship it"
bun run cli/src/index.ts overlay validate packs/session-one/sidecar --packs packs/session-one \
  || die "session-one sidecar failed validation; refusing to ship it"

echo "==> building frontend"
bun run --filter '@lancer-vtt/frontend' build

# Stamp the build so the server can always answer "what is running here?".
# Kept out of dist/ deliberately: dist/ is served publicly, and this names a
# private repo's commits.
# Tracked modifications only. Untracked files can't reach the build — anything
# that pulls one in is itself a tracked file that would show as modified — and
# counting them means a stray scratch dir marks every deploy dirty, which makes
# the flag mean nothing.
dirty="no"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || dirty="yes"
cat > build/RELEASE <<EOF
sha=$(git rev-parse HEAD)
short=$(git rev-parse --short HEAD)
branch=$(git rev-parse --abbrev-ref HEAD)
dirty=$dirty
sidecar_tree=$(git rev-parse HEAD:packs/core-rulebook/sidecar)
session_one_tree=$(git rev-parse HEAD:packs/session-one)
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
built_by=$(id -un)@$(hostname -s)
EOF
[[ "$dirty" == "no" ]] || echo "    NOTE: building from a dirty working tree (recorded in RELEASE)"

# ------------------------------------------------------------------------ ship

if [[ "$MODE" == "dry-run" ]]; then
  echo "==> dry run: the following would ship to $HOST:$REMOTE_DIR"
  rsync -az --dry-run --itemize-changes --delete frontend/dist/ "$HOST:$REMOTE_DIR/dist/"
  rsync -az --dry-run --itemize-changes build/server.js build/RELEASE "$HOST:$REMOTE_DIR/"
  # The sidecar rsync's dry-run twin. Deliberately does NOT run the `mkdir -p`
  # the real ship path uses just below — that mkdir itself writes to the box,
  # and --dry-run must stay read-only. Consequence, accepted: a --dry-run
  # against a genuinely fresh box (remote world/sidecars/core-rulebook/ doesn't
  # exist yet) can fail on this one line. Our box already has the dir
  # (prod-sidecar-delivery D2) — don't "fix" this by having dry-run create it.
  rsync -az --dry-run --itemize-changes --delete packs/core-rulebook/sidecar/ "$HOST:$REMOTE_DIR/world/sidecars/core-rulebook/"
  # session-one's two dry-run twins.
  #
  # The fresh-box caveat above turns out NOT to bite this sidecar arm: measured against
  # the live box on 2026-08-09, when world/sidecars/session-one/ did not yet exist, the
  # dry-run reported `created directory .../world/sidecars/session-one` and succeeded —
  # rsync simulates creating the destination root itself. So no `mkdir` is owed here, and
  # this stays read-only. (Don't generalize that to the core-rulebook line above; its
  # caveat is recorded from its own history, not re-tested here.)
  #
  # The .lcp arm needs no remote dir of its own (world/packs/ always exists on a booted
  # box) and, like the real ship path, carries NO --delete.
  rsync -az --dry-run --itemize-changes --delete packs/session-one/sidecar/ "$HOST:$REMOTE_DIR/world/sidecars/session-one/"
  rsync -az --dry-run --itemize-changes packs/session-one/session-one.lcp "$HOST:$REMOTE_DIR/world/packs/"
  [[ -n "$CF_DISTRIBUTION" ]] && echo "==> dry run: CDN remains warm (manual purge: scripts/deploy.sh --invalidate)"
  echo "==> dry run: nothing changed on the server"
  exit 0
fi

(( BACKUP )) && snapshot_world

echo "==> shipping to $HOST:$REMOTE_DIR"
# --delete on dist/ so removed assets don't linger. The code rsyncs (dist/,
# server.js, RELEASE) are scoped to the artifact paths — neither can reach
# world/. The content rsyncs below are the deliberate world/ exceptions
# (prod-sidecar-delivery D4, extended by terraformer-encounter Phase 1.4). Each
# --delete is scoped to exactly ONE world/sidecars/<name>/ subdirectory, so a
# GM-supplied sibling pack under any other name is a different subdirectory this
# deploy can never touch, and nothing here reaches anything else under world/
# (roster, encounters, forward logs, session state).
rsync -az --delete frontend/dist/ "$HOST:$REMOTE_DIR/dist/"
rsync -az build/server.js build/RELEASE "$HOST:$REMOTE_DIR/"

# The dev Mac's rsync predates --mkpath, so the remote dir must exist before
# rsync can create files under it — not optional tidiness. This also covers
# standing up a fresh box's world/sidecars/core-rulebook/ for the first time
# (DEPLOY.md "Standing up a server").
ssh "$HOST" "mkdir -p $REMOTE_DIR/world/sidecars/core-rulebook"
rsync -az --delete packs/core-rulebook/sidecar/ "$HOST:$REMOTE_DIR/world/sidecars/core-rulebook/"

# ── the second pack: session-one (terraformer-encounter Phase 1.4) ────────────────
#
# Its OVERLAY ships exactly like core-rulebook's — its own subdir, its own --delete,
# scoped so it can never reach a sibling.
ssh "$HOST" "mkdir -p $REMOTE_DIR/world/sidecars/session-one"
rsync -az --delete packs/session-one/sidecar/ "$HOST:$REMOTE_DIR/world/sidecars/session-one/"
#
# Its .lcp is the FIRST thing this deploy has ever written into world/packs/, and that
# dir is different in kind from world/sidecars/: it holds the GM's PURCHASED third-party
# packs — paid content that exists nowhere in this repo and that a deploy must never be
# able to destroy. So this is a single-FILE rsync with **NO --delete**, deliberately.
#
# DO NOT "tidy" this into a directory sync with --delete to match the arms above. A
# `--delete` on world/packs/ would erase every GM pack the repo doesn't happen to carry
# — i.e. all of them — on the next deploy. Naming one file means the blast radius is
# exactly that one file, and a stale session-one.lcp is overwritten in place.
rsync -az packs/session-one/session-one.lcp "$HOST:$REMOTE_DIR/world/packs/"

echo "==> restarting: $RESTART_CMD"
ssh "$HOST" "$RESTART_CMD"

# ------------------------------------------------------------------ smoke check
#
# Poll rather than sleep-then-check: the process needs a moment to bind, and how
# long depends on how many content packs the world folder validates at boot.

echo "==> smoke check"
code=000
for _ in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/game/slots" || echo 000)
  [[ "$code" == "200" ]] && break
  sleep 1
done
echo "    GET $URL/api/game/slots -> $code"
if [[ "$code" != "200" ]]; then
  echo "--- last 40 lines of the service log ---" >&2
  ssh "$HOST" "sudo journalctl -u $SERVICE -n 40 --no-pager" >&2 || true
  die "expected 200 from $URL/api/game/slots. The pre-deploy world snapshot is in $BACKUP_DIR."
fi

echo "==> deployed: ${previous:-unknown} -> $(git rev-parse --short HEAD)   $URL"
