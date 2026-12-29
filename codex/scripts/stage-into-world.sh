#!/usr/bin/env bash
#
# stage-into-world.sh — put a repo-versioned codex source into a world folder as
# `<world>/codex.json`. Validate, then copy, idempotently.
#
#   codex/scripts/stage-into-world.sh [<world-dir>] [<source-file>]
#
# `<world-dir>` defaults to `<repo-root>/world`, the default dev world (`resolveWorldDir`
# with `LVTT_WORLD` unset). `<source-file>` defaults to `codex/session-one.codex.json`;
# pass another to stage a different campaign's codex. Re-running is safe and is the normal
# way to pick up an edit.
#
# ── WHY THIS EXISTS ──
#
# Nothing else puts the codex in a world. `sidecarAutoSync.ts` syncs the core-rulebook
# sidecar BY NAME and touches nothing else; `packs/session-one/scripts/stage-into-world.sh`
# stages that pack's two halves and knows nothing about the codex. The codex is a third,
# separate channel — plain authored prose, no compendium semantics — so it gets its own
# one-line staging step rather than being folded into either of those.
#
# ── ONE DEFINITION OF "STAGED", DELIBERATELY ──
#
# Any proof or seed that needs a codex in a world calls THIS script rather than
# copying the `cp`. That is the same discipline `packs/session-one/scripts/stage-into-world.sh`
# documents at length, for the same reason: hand-copied staging drifts, and the drift is
# invisible until someone at the table notices the wrong content.
#
# ── VALIDATE BEFORE COPYING, NOT AFTER ──
#
# A present-but-broken `<world>/codex.json` is a HARD FAIL-TO-BOOT (deliberately — see
# `decisions/0157`), so staging a broken file would take the server down at the next boot
# rather than at the moment of the mistake. We run the real `validateCodexContent` gate —
# the same function the server runs — over the source first, and refuse to copy if it
# rejects. Never swap this for a `cp` "to keep it simple": the point is that the mistake
# surfaces here, next to the edit that caused it.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

WORLD="${1:-$REPO_ROOT/world}"
SOURCE="${2:-$REPO_ROOT/codex/session-one.codex.json}"

[ -f "$SOURCE" ] || { echo "!!! stage-into-world: no codex source at $SOURCE" >&2; exit 1; }

# The production gate (`parseCodexFile`), run over the source. Its own script file rather
# than a `bun -e` one-liner: an eval'd script has no package context and cannot resolve the
# `@lancer-vtt/domain` workspace import.
bun "$SCRIPT_DIR/validate-codex.ts" "$SOURCE"

mkdir -p "$WORLD"
cp "$SOURCE" "$WORLD/codex.json"
echo "staged $WORLD/codex.json (from $(basename "$SOURCE"))"
