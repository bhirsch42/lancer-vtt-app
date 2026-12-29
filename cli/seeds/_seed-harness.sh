#!/usr/bin/env bash
#
# _seed-harness.sh — shared boot/seed/stop discipline for the DURABLE world seeds.
#
# This is the persistent sibling of `cli/scripts/_world-harness.sh`. The proof-script
# harness builds a THROWAWAY world in a temp dir and DELETES it on exit (the proof's
# artifact is the transcript, not the world). A *seed* is the opposite: its whole point
# is to leave a real, ready-to-play world folder on disk that `bun run dev` then boots.
# So this harness:
#   - writes to a NAMED, durable world dir (default `<repo-root>/world`, the dev-server
#     default per `backend/src/boot.ts`; override with the first arg to `seed_up`),
#   - RESETS that dir to empty at the start (a seed is a from-scratch re-scaffold, not a
#     merge onto whatever was there), and
#   - KEEPS the world on exit — only the seeding server is stopped.
#
# Like the proof harness, the world is GATED once it has slots, so the CLI drives it as
# the GM (host-key login → `LVTT_HOST_KEY=gm`). The GM slot is seeded into `session.json`
# DIRECTLY before boot — the same chicken/egg bootstrap the proof harness documents
# (`game define-slot` itself needs a GM slot to authenticate, so it can't mint the first
# one over ws).
#
# Usage (source it from a seed script):
#   source "$(dirname "$0")/_seed-harness.sh"
#   seed_up                       # reset <repo-root>/world, seed GM slot, boot, set env
#   seed_up "$HOME/my-world"      # …or seed a named world dir
#   ...drive `lvtt` over ws to build the world...
#   # the server is stopped automatically on EXIT; the world folder SURVIVES.
#
# Env it EXPORTS for the CLI (so every domain resolves to this one server):
#   LVTT_SERVER, LVTT_URL  → the seeding server's base / encounter socket
#   LVTT_HOST_KEY          → "gm" (the host-key the seeded GM slot answers to)
#   LVTT_WORLD             → the durable world folder being seeded (the artifact)
#   SEED_WORLD             → same path, for the seed script to print at the end
#
# Knobs (set BEFORE calling seed_up):
#   PORT       — server port (default: a per-pid value in the 39xx range)
#   HOST_KEY   — the GM host key (default "gm")
#   LVTT_DICE / LVTT_DICE_SEED — read by the BACKEND at boot, so export them before seed_up;
#                exporting next to a later `lvtt attack` line does nothing.

set -euo pipefail

# Capture the caller's cwd BEFORE we cd into cli/, so a RELATIVE world-dir arg to
# seed_up resolves against where the developer ran the seed from — not against cli/.
# (Without this, `cli/seeds/rich.sh world` would silently seed cli/world while the dev
# server boots <repo-root>/world; an easy footgun, since the no-arg default is the
# repo-root world. See seed_up's path resolution.)
_SEED_INVOKE_CWD="$PWD"

# Resolve to cli/ so `bun run src/index.ts` and `../backend/...` work from any caller.
cd "$(dirname "${BASH_SOURCE[0]}")/.."   # cli/seeds/ -> cli/

HOST_KEY="${HOST_KEY:-gm}"
# A per-pid default port keeps a seed run from colliding with a live dev server / proofs.
PORT="${PORT:-$(( 39000 + (RANDOM % 900) ))}"

SEED_WORLD=""
BACKEND_PID=""

# Run the CLI from source.
lvtt() { bun run src/index.ts "$@"; }
# Tiny top-level JSON field extractor (avoids a jq dependency).
jget() { bun -e 'const o=JSON.parse(await Bun.stdin.text()); process.stdout.write(String(o[process.argv[1]] ?? ""))' "$1"; }

# Seed a single GM slot into <world>/session.json BEFORE boot (the bootstrap above).
_seed_gm_slot() {
  bun -e '
    const dir = process.argv[1];
    const session = {
      state: {
        schemaVersion: 1,
        id: "game",
        name: "Lancer VTT",
        passwordHash: null,
        slots: { gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } } },
      },
      tokens: {},
    };
    await Bun.write(dir + "/session.json", JSON.stringify(session, null, 2) + "\n");
  ' "$SEED_WORLD"
}

# Wait until the server accepts a ws connection (or give up after ~10s).
_await_backend() {
  for _ in $(seq 1 50); do
    if bun -e "try { const ws=new WebSocket('ws://localhost:${PORT}/ws/encounter'); ws.onopen=()=>{ws.close();process.exit(0)}; ws.onerror=()=>process.exit(1); setTimeout(()=>process.exit(1),200) } catch { process.exit(1) }" 2>/dev/null; then
      return 0
    fi
    sleep 0.2
  done
  echo "!!! backend did not come up on :$PORT — see /tmp/lvtt-seed-backend.log" >&2
  return 1
}

# Resolve a world-dir argument to an absolute path. No arg → <repo-root>/world (the
# dev-server default); an absolute arg is used as-is; a RELATIVE arg resolves against the
# caller's cwd (captured pre-cd as $_SEED_INVOKE_CWD), so it lands where the developer
# expects rather than inside cli/.
_resolve_world() {
  case "${1:-}" in
    "") echo "$(cd .. && pwd)/world" ;;
    -*) echo "seed: '$1' looks like a flag — seed scripts take the world dir positionally (e.g. cli/seeds/minimal.sh /path/to/world)" >&2; return 2 ;;
    /*) echo "$1" ;;
    *)  echo "$_SEED_INVOKE_CWD/$1" ;;
  esac
}

# Boot a server against an ALREADY-BUILT world and export the CLI env — the additive
# sibling of `seed_up`, for a script that ADDS something to a world someone is already
# using rather than scaffolding one from scratch.
#
# The distinction is not stylistic. `seed_up` opens by deleting the target directory,
# which is correct for a from-scratch seed and catastrophic for "drop this encounter into
# my dev world": it would take the developer's other encounters, roster and staged packs
# with it. A script whose job is to add one thing must not be able to remove everything
# else, so it gets a boot path that has no `rm` in it at all.
#
#   $1 — the world dir to stage into (same resolution rules as `seed_up`).
#
# Requires the world to already exist and carry a GM slot; a missing one is a hard, named
# failure pointing at `cli/seeds/minimal.sh` rather than a silent re-bootstrap, because
# quietly writing a fresh `session.json` over a real world's slots is the same data loss
# by a different route.
#
# A script needing pre-boot file staging (a `.lcp` into <world>/packs/) defines
# `stage_content_hook` before calling; it runs with $SEED_WORLD in scope, before boot.
stage_up() {
  SEED_WORLD="$(_resolve_world "${1:-}")"
  export SEED_WORLD

  if [ ! -d "$SEED_WORLD" ]; then
    echo "!!! no world folder at $SEED_WORLD — build one first (cli/seeds/minimal.sh), then stage into it." >&2
    return 1
  fi
  if ! grep -q '"role" *: *"gm"' "$SEED_WORLD/session.json" 2>/dev/null; then
    echo "!!! $SEED_WORLD/session.json has no GM slot — this staging path deliberately will not" >&2
    echo "!!! create one, since overwriting a real world's session.json loses its slots." >&2
    echo "!!! Build the world with cli/seeds/minimal.sh first." >&2
    return 1
  fi

  export LVTT_WORLD="$SEED_WORLD"
  echo "### staging into EXISTING world (nothing is reset): $SEED_WORLD"

  if declare -F stage_content_hook >/dev/null 2>&1; then
    echo "### running stage_content_hook (pre-boot world content)"
    stage_content_hook "$SEED_WORLD"
  fi

  echo "### starting staging backend on :$PORT  (LVTT_WORLD=$SEED_WORLD)"
  env PORT="$PORT" LVTT_WORLD="$SEED_WORLD" LVTT_HOST_KEY="$HOST_KEY" LVTT_ALLOW_SIDECARLESS=1 \
    bun run ../backend/src/index.ts >/tmp/lvtt-seed-backend.log 2>&1 &
  BACKEND_PID=$!
  _await_backend
  echo "### backend up (pid $BACKEND_PID)"

  export LVTT_SERVER="ws://localhost:${PORT}"
  export LVTT_URL="ws://localhost:${PORT}/ws/encounter"
  export LVTT_HOST_KEY="$HOST_KEY"
}

# Reset the target world dir, seed the GM slot, boot the server, export the CLI env.
#   $1 — the world dir to seed. Default: <repo-root>/world (the dev-server default).
#        See `_resolve_world` for how the argument is resolved.
seed_up() {
  SEED_WORLD="$(_resolve_world "${1:-}")"
  export SEED_WORLD

  echo "### resetting world folder (a seed is a from-scratch re-scaffold): $SEED_WORLD"
  rm -rf "$SEED_WORLD"
  mkdir -p "$SEED_WORLD"

  export LVTT_WORLD="$SEED_WORLD"
  echo "### seeding a GM slot into session.json (pre-boot bootstrap)"
  _seed_gm_slot

  # Optional pre-boot world content (e.g. staging a GM `.lcp` into <world>/packs/ so
  # NPC spawns resolve, and the server serves the pack to clients on join). A seed that
  # needs it defines `seed_content_hook` before calling seed_up; we run it here with
  # $SEED_WORLD in scope, BEFORE boot (packs are validated once at boot).
  if declare -F seed_content_hook >/dev/null 2>&1; then
    echo "### running seed_content_hook (pre-boot world content)"
    seed_content_hook "$SEED_WORLD"
  fi

  echo "### starting seeding backend on :$PORT  (LVTT_WORLD=$SEED_WORLD)"
  # LVTT_ALLOW_SIDECARLESS=1 — see the matching comment in `cli/scripts/_world-harness.sh`.
  # Not every seed script defines a `seed_content_hook` that stages sidecar content, and
  # the sidecarless-boot backstop (`prod-sidecar-delivery` D3) now hard-exits a real server
  # that loaded zero sidecar overlay entries; this is the deliberate opt-out for those.
  # A seed whose features live in the core-rulebook sidecar overlay must stage it in its
  # seed_content_hook (copy packs/core-rulebook/sidecar into <world>/sidecars/core-rulebook/);
  # cli/seeds/deployables.sh is the worked example. Without it every overlay-driven behavior
  # silently never fires.
  env PORT="$PORT" LVTT_WORLD="$SEED_WORLD" LVTT_HOST_KEY="$HOST_KEY" LVTT_ALLOW_SIDECARLESS=1 \
    bun run ../backend/src/index.ts >/tmp/lvtt-seed-backend.log 2>&1 &
  BACKEND_PID=$!
  _await_backend
  echo "### backend up (pid $BACKEND_PID)"

  # Point every CLI domain at this one seeding server, as the GM (the gated world needs it).
  export LVTT_SERVER="ws://localhost:${PORT}"
  export LVTT_URL="ws://localhost:${PORT}/ws/encounter"
  export LVTT_HOST_KEY="$HOST_KEY"
}

# Stop the seeding server — but KEEP the world folder (the whole point of a seed).
seed_down() {
  [ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
  BACKEND_PID=""
}

trap seed_down EXIT
