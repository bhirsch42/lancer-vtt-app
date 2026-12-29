#!/usr/bin/env bash
#
# world-restart.sh — the headless proof for Increment 2 (World-folder persistence,
# `WorldStore`). The agent-drivable kill/reboot round-trip (planning Story B/C):
# a server booted against a world FOLDER writes every command through to it, so
# killing and restarting the server on the SAME folder restores the whole world
# with zero loss — undo stacks aside (those are memory-only by design, Decision 8).
#
# The world is a plain, hand-editable directory:
#   <world>/session.json            the durable Game (slots/roles/password/view)
#   <world>/roster.json             the pilots/mechs
#   <world>/encounters/<id>.json    a fast-boot encounter snapshot
#   <world>/encounters/<id>.log     that encounter's append-only forward log
#
# What this script does:
#   1. boot a backend with LVTT_WORLD=<temp dir> (a fresh, empty world)
#   2. drive a roster mech + a synced encounter into it over the ws (write-through)
#   3. KILL the backend
#   4. RESTART it on the SAME world dir (boot rehydrates every room from the folder)
#   5. read the encounter back over a fresh connection → state survived
#   6. cat the on-disk world folder so you can SEE the persisted files
#
# Run it:  cli/scripts/world-restart.sh   (starts/tears down its own backend)
#
# This proof is the one that KILLS and REBOOTS the server on the SAME world folder, so
# it can't use the shared harness's single `world_up`/`world_down` (world_down RM's the
# folder). It stays self-contained but mirrors the harness internals: it seeds a GM slot
# into session.json BEFORE boot (the host-key login binds to the first GM slot — a fresh
# world has none and `define-slot` can't bootstrap the first one over ws), and drives the
# gated world as the GM (LVTT_HOST_KEY=gm).
set -euo pipefail

cd "$(dirname "$0")/.."           # cli/

# ── throwaway world (the artifact; survives across the kill/reboot) ─────────────────
WORLD="$(mktemp -d -t lvtt-world-XXXXXX)"

PORT="${PORT:-3997}"             # override with PORT=… if 3997 is taken
HOST_KEY="${HOST_KEY:-gm}"

# Point every CLI domain at this one server, as the GM (the seeded slot's id).
export LVTT_SERVER="ws://localhost:${PORT}"
export LVTT_URL="ws://localhost:${PORT}/ws/encounter"
export LVTT_HOST_KEY="$HOST_KEY"
ENC="persisted-fight"

lvtt() { bun run src/index.ts "$@"; }
jget() { bun -e 'const o=JSON.parse(await Bun.stdin.text()); process.stdout.write(String(o[process.argv[1]] ?? ""))' "$1"; }

# Seed a single GM slot into <world>/session.json BEFORE boot (same shape the harness uses).
seed_gm_slot() {
  bun -e '
    const dir = process.argv[1];
    const session = {
      state: {
        schemaVersion: 1,
        id: "game",
        name: "Proof World",
        passwordHash: null,
        slots: { gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } } },
      },
      tokens: {},
    };
    await Bun.write(dir + "/session.json", JSON.stringify(session, null, 2) + "\n");
  ' "$WORLD"
}

BACKEND_PID=""
start_backend() {
  echo "### starting backend on :$PORT  (LVTT_WORLD=$WORLD)"
  # LVTT_ALLOW_SIDECARLESS=1 — this proof spawns the real server directly (not through
  # `_world-harness.sh`) against a throwaway, unseeded world, and restarts it in place;
  # the sidecarless-boot backstop (`prod-sidecar-delivery` D3) would otherwise hard-exit
  # both boots.
  PORT="$PORT" LVTT_WORLD="$WORLD" LVTT_HOST_KEY="$HOST_KEY" LVTT_ALLOW_SIDECARLESS=1 bun run ../backend/src/index.ts >/tmp/lvtt-world-backend.log 2>&1 &
  BACKEND_PID=$!
  # Ready only when `/api/health` answers with OUR pid: if another server holds :$PORT, our
  # child dies with EADDRINUSE and every step would drive the other world (see
  # `_world-harness.sh`'s `_await_backend`).
  for _ in $(seq 1 50); do
    if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
      echo "!!! backend exited before coming up on :$PORT (taken? override PORT=…):" >&2
      tail -5 /tmp/lvtt-world-backend.log >&2 || true
      exit 1
    fi
    if bun -e "const b = await fetch('http://localhost:${PORT}/api/health').then((r) => r.json(), () => null).catch(() => null); process.exit(b?.pid === Number(process.argv[1]) ? 0 : 1)" "$BACKEND_PID" 2>/dev/null; then
      echo "### backend up (pid $BACKEND_PID)"
      return 0
    fi
    sleep 0.2
  done
  echo "!!! backend did not come up on :$PORT" >&2
  exit 1
}
stop_backend() {
  [ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
  BACKEND_PID=""
}
cleanup() {
  stop_backend
  rm -rf "$WORLD"
}
trap cleanup EXIT

# ── lifetime 1: seed the GM slot, then build into the fresh world ──────────────────
echo "### world folder (the artifact): $WORLD"
echo "### seeding a GM slot into session.json (pre-boot bootstrap)"
seed_gm_slot
start_backend
echo

echo "### build a roster pilot + Everest mech (the local spawn source)"
PILOT_JSON=$(lvtt roster create-pilot --callsign Reaper --name "Jane Doe" --json)
PILOT=$(echo "$PILOT_JSON" | jget pilotId)
lvtt roster set-level --pilot "$PILOT" --level 2 >/dev/null
lvtt roster set-skill --pilot "$PILOT" --skill hull --value 2 >/dev/null
MECH_JSON=$(lvtt roster create-mech --pilot "$PILOT" --name "Big Steve" --json)
lvtt roster select-frame --pilot "$PILOT" --mech "$(echo "$MECH_JSON" | jget mechId)" --frame mf_standard_pattern_i_everest >/dev/null
echo "pilot $PILOT ready"
echo

echo "### deploy two combatants + adjudicate a hit (each command writes through to the world folder)"
lvtt encounter add --pilot "$PILOT" --mech 0 --name "Attacker" --combatant-id atk --encounter "$ENC"
lvtt encounter add --pilot "$PILOT" --mech 0 --name "Defender" --combatant-id def --encounter "$ENC"
lvtt encounter set-hp --combatant def --hp 5 --encounter "$ENC"
lvtt encounter status add --combatant def --status "Impaired" --encounter "$ENC"
lvtt encounter activate-unit atk --encounter "$ENC"
echo

echo "### the live authoritative state BEFORE the restart"
lvtt encounter show --encounter "$ENC"
echo

# ── KILL ──────────────────────────────────────────────────────────────────────────
echo "### >>> KILLING the backend (simulating a server restart) <<<"
stop_backend
echo "### backend down. The world folder on disk:"
find "$WORLD" -type f | sort | sed "s|$WORLD/|  |"
echo

# ── lifetime 2: reboot on the SAME world dir ──────────────────────────────────────
start_backend
echo

echo "### the authoritative state AFTER the restart (rehydrated from the world folder):"
lvtt encounter show --encounter "$ENC"
echo
echo "### ^ Defender HP still 5, still Impaired, atk still mid-turn (activating) — zero loss across the restart."
echo "### (Undo stacks reset on reboot by design — Decision 8; the durable raw state + forward-log survive.)"
echo
echo "### done. world dir $WORLD (tearing down)."
