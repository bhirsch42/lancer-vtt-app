#!/usr/bin/env bash
#
# stage-into-world.sh — put `packs/session-one` into a world folder. Build, then stage,
# both halves, idempotently.
#
#   packs/session-one/scripts/stage-into-world.sh [<world-dir>]
#
# `<world-dir>` defaults to `<repo-root>/world`, the default dev world (`resolveWorldDir`
# with `LVTT_WORLD` unset). Re-running is safe and is the normal way to pick up an edit.
#
# ── WHY THIS EXISTS: NOTHING ELSE PUTS THIS PACK IN A LOCAL WORLD ──
#
# Production is covered — `scripts/deploy.sh` rsyncs both artifacts to the box directly.
# Local dev is not, and the reason is worth stating because it is not the obvious one:
# `backend/src/world/sidecarAutoSync.ts` syncs `packs/core-rulebook/sidecar` and nothing
# else, BY NAME. It also never touches `<world>/packs/` at all — core-rulebook does not
# need it, because core/Long-Rim data is compiled into the app. This pack needs BOTH:
#
#   session-one.lcp   ->  <world>/packs/session-one.lcp        (the GM content)
#   sidecar/          ->  <world>/sidecars/session-one/        (the engine-logic overlay)
#
# and `session-one.lcp` is a gitignored BUILD ARTIFACT that does not exist until built. So
# a freshly-cloned repo booted with a local world has neither half.
#
# ── DO NOT "FIX" THIS BY LOOPING sidecarAutoSync OVER packs/* ──
#
# That change is silently WORSE than no change, and there is a comment at
# `sidecarAutoSync.ts` saying so. Short version: a synced sidecar whose `.lcp` is absent
# fails `requireSidecarContent`, which sits INSIDE the try in `backend/src/world/rooms.ts`
# — so the whole session-one sidecar is dropped, `sidecarAcceptedEntryCount` never gets
# incremented for it, and because core-rulebook still contributes a positive count the
# sidecarless-boot backstop cannot fire. Server boots clean, rig spawns, one line scrolls
# past in the boot log, bulldoze silently never fires. Read the full note at
# `sidecarAutoSync.ts` before touching this.
#
# ── ONE DEFINITION OF "STAGED", DELIBERATELY ──
#
# Every proof that needs this pack in a world calls THIS script rather than copying
# the three lines: `cli/proofs/terraformer.test.ts`, `cli/proofs/session-one-spawn.test.ts`
# (both via their `seed` hooks) and `cli/proofs/player-rig-handoff.test.ts`.
# There were four hand-copied copies before this existed, which is the drift shape that
# already cost this project a Speed-12 stand-in rig. If the staging shape changes, it
# changes here, once.
#
set -euo pipefail

PACK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$PACK_DIR/../.." && pwd)"
LCP="$PACK_DIR/session-one.lcp"
SIDECAR_NAME="session-one"

WORLD="${1:-$REPO_ROOT/world}"

# Build from the tracked `content/` sources every time. It is ~40ms and it is what makes
# staging mean "what the pack SAYS", not "whatever artifact was left on disk last time".
# `build-lcp.ts` round-trips its own output through the production `zipToRawPack` reader,
# so a corrupt build fails here rather than at boot.
bun run "$PACK_DIR/scripts/build-lcp.ts" >/dev/null
[ -f "$LCP" ] || { echo "!!! stage-into-world: build produced no $LCP" >&2; exit 1; }

mkdir -p "$WORLD/packs" "$WORLD/sidecars/$SIDECAR_NAME"
cp "$LCP" "$WORLD/packs/"
# `cp -R <dir>/.` copies the CONTENTS, so a re-run refreshes in place rather than nesting a
# `sidecar/` dir inside the target. Files removed from the source are NOT pruned — this is
# additive, unlike deploy.sh's `--delete`-scoped rsync. Wipe the dir if you need exactness.
cp -R "$PACK_DIR/sidecar/." "$WORLD/sidecars/$SIDECAR_NAME/"

OVERLAY_COUNT=$(find "$WORLD/sidecars/$SIDECAR_NAME/overlay" -name '*.json' 2>/dev/null | wc -l | tr -d ' ')
echo "staged $WORLD/packs/$(basename "$LCP")"
echo "staged $WORLD/sidecars/$SIDECAR_NAME/ ($OVERLAY_COUNT overlay file(s))"
