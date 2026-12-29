#!/usr/bin/env bash
#
# _world-harness.sh — boot a throwaway world and server for the bash smoke tier
# (`decisions/0182`). Acceptance tests live in `cli/proofs/*.test.ts` on
# `cli/proofs/harness.ts`; this file only serves the smoke scripts that need the real
# `lvtt` binary as a shell process.
#
# The host-key login binds to the game's first GM slot, and a fresh world has none,
# so `world_up` writes `session.json` with one GM slot before boot.
#
# Usage:
#   source "$(dirname "$0")/_world-harness.sh"
#   world_up        # mktemp world, seed the GM slot, boot the server, export the CLI env
#   ...drive lvtt...
#   # teardown runs on EXIT (kills the server, removes the world)
#
# Exports LVTT_SERVER, LVTT_URL, LVTT_HOST_KEY and LVTT_WORLD. Knobs, set before
# world_up: PORT (default a random 39xxx port), LVTT_DICE (passed to the server).
#
# `world_seed_core_rulebook_sidecar <world>` is also used by `cli/maps/stage-canopy-drop.sh`
# (in a subshell), and is the only sanctioned way to stage the core-rulebook sidecar from bash
# (`cli/src/proofSidecarStaging.pin.test.ts`).

set -euo pipefail

# Resolve to cli/ so `bun run src/index.ts` and `../backend/...` work from any caller.
# Capture this file's dir as an absolute path BEFORE the cd: a relative BASH_SOURCE would
# resolve against the new cwd afterwards.
_WORLD_HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$_WORLD_HARNESS_DIR/.."   # cli/

HOST_KEY="gm"
PORT_PINNED="${PORT:-}"
PORT="${PORT:-$(( 39000 + (RANDOM % 900) ))}"
LVTT_WORLD=""
BACKEND_PID=""

# Run the CLI from source.
lvtt() { bun run src/index.ts "$@"; }
# Tiny JSON field extractor (avoids a jq dependency). Takes a dotted path (`state.round`);
# a top-level key reads exactly as before.
jget() { bun -e 'const o=JSON.parse(await Bun.stdin.text()); let v=o; for (const k of process.argv[1].split(".")) v=v?.[k]; process.stdout.write(v==null?"":String(v))' "$1"; }

# Stage `packs/core-rulebook/sidecar` AND the NPC `.lcp` its `npcf_*` entries resolve against.
# The two always travel together: a sidecar staged without the pack loads with those entries
# unresolvable, silently under LVTT_ALLOW_SIDECARLESS. Paths resolve relative to this file.
world_seed_core_rulebook_sidecar() {
  local world="$1"
  local repo_root
  repo_root="$(cd "$_WORLD_HARNESS_DIR/../.." && pwd)"
  local npc_lcp="$repo_root/packages/compendium/test/fixtures/lancer-npc-data-v3.lcp"
  [ -f "$npc_lcp" ] || { echo "!!! missing NPC pack fixture: $npc_lcp" >&2; exit 1; }
  mkdir -p "$world/sidecars/core-rulebook" "$world/packs"
  cp -r "$repo_root/packs/core-rulebook/sidecar/." "$world/sidecars/core-rulebook/"
  cp "$npc_lcp" "$world/packs/"
}

_seed_gm_slot() {
  cat > "$LVTT_WORLD/session.json" <<'JSON'
{
  "state": {
    "schemaVersion": 1,
    "id": "game",
    "name": "Proof World",
    "passwordHash": null,
    "slots": { "gm": { "id": "gm", "name": "GM", "role": "gm", "viewState": { "activeBanner": null } } }
  },
  "tokens": {}
}
JSON
}

# Wait until OUR server answers: `/api/health` must carry BACKEND_PID. Any answer is not enough —
# under load another world's backend can already hold the random port, our child then dies with
# EADDRINUSE, and a ws-connects check would pass against the foreign world (the
# `sidecar-load-flake-under-load` root cause). Returns 1 if our child exits or ~10s pass.
_await_backend() {
  for _ in $(seq 1 50); do
    kill -0 "$BACKEND_PID" 2>/dev/null || return 1
    if bun -e "const b = await fetch('http://localhost:${PORT}/api/health').then((r) => r.json(), () => null).catch(() => null); process.exit(b?.pid === Number(process.argv[1]) ? 0 : 1)" "$BACKEND_PID" 2>/dev/null; then
      return 0
    fi
    sleep 0.2
  done
  return 1
}

world_up() {
  LVTT_WORLD="$(mktemp -d -t lvtt-world-XXXXXX)"
  export LVTT_WORLD
  echo "### world folder: $LVTT_WORLD"
  _seed_gm_slot
  # A random port can be taken; retry on a fresh one (a caller-pinned PORT gets one try).
  local attempts=3
  [ -n "${PORT_PINNED:-}" ] && attempts=1
  for attempt in $(seq 1 "$attempts"); do
    echo "### starting backend on :$PORT${LVTT_DICE+ (LVTT_DICE=$LVTT_DICE)}"
    # LVTT_ALLOW_SIDECARLESS=1: a throwaway world stages no sidecar, and the sidecarless-boot
    # backstop would otherwise refuse to boot it. `env` carries LVTT_DICE only when it is set.
    env PORT="$PORT" LVTT_WORLD="$LVTT_WORLD" LVTT_HOST_KEY="$HOST_KEY" LVTT_ALLOW_SIDECARLESS=1 ${LVTT_DICE+LVTT_DICE="$LVTT_DICE"} \
      bun run ../backend/src/index.ts >"$LVTT_WORLD.backend.log" 2>&1 &
    BACKEND_PID=$!
    if _await_backend; then
      export LVTT_SERVER="ws://localhost:${PORT}"
      export LVTT_URL="ws://localhost:${PORT}/ws/encounter"
      export LVTT_HOST_KEY="$HOST_KEY"
      return 0
    fi
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
    echo "### backend did not come up on :$PORT (attempt $attempt):" >&2
    tail -5 "$LVTT_WORLD.backend.log" >&2 || true
    PORT="$(( 39000 + (RANDOM % 900) ))"
  done
  echo "!!! backend did not come up after $attempts attempt(s)" >&2
  return 1
}

world_down() {
  [ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
  [ -n "$LVTT_WORLD" ] && rm -rf "$LVTT_WORLD" "$LVTT_WORLD.backend.log" || true
}

trap world_down EXIT
